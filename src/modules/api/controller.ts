import { Request, Response } from 'express';
import { Op, Transaction, UniqueConstraintError } from 'sequelize';
import sanitizeHtml from 'sanitize-html';
import sequelize from '../../config/database.ts';
import {
  Evento, Secretaria, Municipio, User, Solicitacao, SolicitacaoComentario, IntegracaoRequisicao,
} from '../../database/models/index.ts';
import { notificar } from '../../lib/notificacao.ts';
import { normalizeDescricao } from '../../lib/sanitize-html.ts';
import { hashToken, DOMINIO_INTEGRACAO } from '../../lib/integracoes.ts';
import { auditar, erroApi, type ContextoIntegracao } from '../../middlewares/api-auth.middleware.ts';
import { STATUS_PERMITIDOS, gravarStatus, avisarStatus } from '../solicitacoes/status.service.ts';

// Mesma lista oferecida no formulário de nova solicitação.
export const TIPOS_MIDIA = ['Nota', 'Release', 'Post para Redes Sociais', 'Arte Gráfica', 'Vídeo', 'Foto', 'Outros'];
const PRIORIDADES = ['baixa', 'media', 'alta'];

const contexto = (req: Request) => (req as any).integracao as ContextoIntegracao;

class ErroApi extends Error {
  status: number;
  codigo: string;
  constructor(mensagem: string, codigo = 'parametro_invalido', status = 400) {
    super(mensagem);
    this.codigo = codigo;
    this.status = status;
  }
}

// Trata erros sem registrar corpo, parâmetros ou SQL nos logs.
const rota = (nome: string, fn: (req: Request, res: Response) => Promise<unknown>) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error: any) {
      if (error instanceof ErroApi) { erroApi(res, error.status, error.codigo, error.message); return; }
      if (error?.name === 'SequelizeTimeoutError') {
        res.set('Retry-After', '2');
        erroApi(res, 503, 'ocupado', 'Banco ocupado. Repita a requisição (com a mesma Idempotency-Key).');
        return;
      }
      console.error(`API ${nome} error:`, error?.name);
      erroApi(res, 500, 'erro_interno', 'Erro interno');
    }
  };

// Escritas em fila: evita disputa entre tentativas simultâneas no mesmo processo.
let fila: Promise<unknown> = Promise.resolve();
function emFila<T>(fn: () => Promise<T>): Promise<T> {
  const r = fila.then(fn, fn);
  fila = r.catch(() => {});
  return r;
}

const emTransacao = <T>(fn: (t: Transaction) => Promise<T>): Promise<T> =>
  sequelize.transaction(
    sequelize.getDialect() === 'sqlite' ? { type: Transaction.TYPES.IMMEDIATE } : {},
    fn
  );

// ── Leitura de parâmetros ───────────────────────────────────────────────────

function texto(valor: unknown, campo: string): string | undefined {
  if (valor === undefined || valor === null || valor === '') return undefined;
  if (typeof valor !== 'string') throw new ErroApi(`${campo} inválido`);
  return valor;
}

function inteiro(valor: unknown, campo: string): number | undefined {
  if (valor === undefined || valor === null || valor === '') return undefined;
  const n = Number(valor);
  if (!['string', 'number'].includes(typeof valor) || !Number.isInteger(n) || n < 1) {
    throw new ErroApi(`${campo} inválido`);
  }
  return n;
}

function data(valor: unknown, campo: string): string | undefined {
  const v = texto(valor, campo);
  if (v === undefined) return undefined;
  const d = new Date(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || !d.toISOString().startsWith(v)) {
    throw new ErroApi(`${campo} deve estar no formato AAAA-MM-DD`);
  }
  return v;
}

function intervalo(de?: string, ate?: string) {
  if (!de && !ate) return undefined;
  const filtro: any = {};
  if (de) filtro[Op.gte] = new Date(`${de}T00:00:00`);
  if (ate) filtro[Op.lte] = new Date(`${ate}T23:59:59.999`);
  return filtro;
}

const textoPuro = (html: string | null | undefined) =>
  sanitizeHtml(String(html || '').replace(/<\/(p|li|h2|h3)>|<br\s*\/?>/gi, '$&\n'), { allowedTags: [], allowedAttributes: {} })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    .trim();

// ── Escopo de município (sempre vem da credencial, nunca do cliente) ────────

// Exige o município na solicitação E na secretaria: dado inconsistente não vaza.
const incluirSecretaria = (mid: number) => ({
  model: Secretaria,
  as: 'secretaria',
  attributes: ['id', 'nome', 'cor'],
  where: { municipio_id: mid },
  required: true,
});

async function buscarSolicitacao(numero: unknown, mid: number, transaction?: Transaction) {
  const id = inteiro(numero, 'numero');
  const sol = id
    ? await Solicitacao.findOne({ where: { id, municipio_id: mid }, include: [incluirSecretaria(mid)], transaction })
    : null;
  // Mesma resposta para "não existe" e "é de outro município".
  if (!sol) throw new ErroApi('Solicitação não encontrada', 'nao_encontrada', 404);
  return sol;
}

const serializar = (s: any) => ({
  id: s.id,
  numero: s.id,
  titulo: s.titulo,
  descricao: s.descricao,
  prioridade: s.prioridade,
  tipo_midia: s.tipo_midia,
  status: s.status,
  prazo: s.prazo,
  secretaria: s.secretaria ? { id: s.secretaria.id, nome: s.secretaria.nome, cor: s.secretaria.cor } : null,
  criado_em: s.createdAt,
  atualizado_em: s.updatedAt,
});

// ── Municípios e secretarias ────────────────────────────────────────────────

export const listMunicipios = rota('listMunicipios', async (req, res) => {
  const { municipioId } = contexto(req);
  const m: any = await Municipio.findByPk(municipioId);
  await auditar(req, 'municipios.listar', 'municipio', municipioId);
  res.json({ total: 1, data: [{ id: m.id, nome: m.nome, estado: m.estado }] });
});

export const listSecretarias = rota('listSecretarias', async (req, res) => {
  const { municipioId } = contexto(req);
  const lista: any[] = await Secretaria.findAll({ where: { municipio_id: municipioId, ativo: true }, order: [['nome', 'ASC']] });
  await auditar(req, 'secretarias.listar', 'municipio', municipioId);
  res.json({ total: lista.length, data: lista.map((s) => ({ id: s.id, nome: s.nome, cor: s.cor, municipio_id: municipioId })) });
});

// ── Eventos ─────────────────────────────────────────────────────────────────
// Query: status, de, ate, secretaria_id, limit (máx. 100)
export const listEventos = rota('listEventos', async (req, res) => {
  const { municipioId } = contexto(req);
  const q = req.query;
  const where: any = { arquivado: false, municipio_id: municipioId };

  const status = texto(q.status, 'status');
  if (status) where.status = status;
  const secretariaId = inteiro(q.secretaria_id, 'secretaria_id');
  if (secretariaId) where.secretaria_id = secretariaId;
  const periodo = intervalo(data(q.de, 'de'), data(q.ate, 'ate'));
  if (periodo) where.data_inicio = periodo;

  const eventos = await Evento.findAll({
    where,
    include: [{ ...incluirSecretaria(municipioId), required: false }],
    order: [['data_inicio', 'ASC']],
    limit: Math.min(inteiro(q.limit, 'limit') || 50, 100),
    attributes: ['id', 'titulo', 'descricao', 'local', 'data_inicio', 'data_fim', 'tipo', 'status', 'secretaria_id', 'createdAt'],
  });
  await auditar(req, 'eventos.listar', 'evento');

  res.json({
    total: eventos.length,
    data: eventos.map((e: any) => ({
      id: e.id,
      titulo: e.titulo,
      descricao: e.descricao,
      local: e.local,
      data_inicio: e.data_inicio,
      data_fim: e.data_fim,
      tipo: e.tipo,
      status: e.status,
      secretaria: e.secretaria ? { id: e.secretaria.id, nome: e.secretaria.nome, cor: e.secretaria.cor } : null,
      criado_em: e.createdAt,
    })),
  });
});

// ── Solicitações ────────────────────────────────────────────────────────────
// Query: status, prioridade, tipo_midia, secretaria_id, q, criado_de, criado_ate,
//        prazo_de, prazo_ate, pagina, limit (máx. 100)
export const listSolicitacoes = rota('listSolicitacoes', async (req, res) => {
  const { municipioId } = contexto(req);
  const q = req.query;
  const where: any = { municipio_id: municipioId };

  for (const campo of ['status', 'prioridade', 'tipo_midia'] as const) {
    const v = texto(q[campo], campo);
    if (v) where[campo] = v;
  }
  const secretariaId = inteiro(q.secretaria_id, 'secretaria_id');
  if (secretariaId) where.secretaria_id = secretariaId;
  const busca = texto(q.q, 'q');
  if (busca) where.titulo = { [Op.like]: `%${busca}%` };
  const criado = intervalo(data(q.criado_de, 'criado_de'), data(q.criado_ate, 'criado_ate'));
  if (criado) where.createdAt = criado;
  const prazoDe = data(q.prazo_de, 'prazo_de');
  const prazoAte = data(q.prazo_ate, 'prazo_ate');
  if (prazoDe || prazoAte) {
    where.prazo = { ...(prazoDe && { [Op.gte]: prazoDe }), ...(prazoAte && { [Op.lte]: prazoAte }) };
  }

  const porPagina = Math.min(inteiro(q.limit, 'limit') || 50, 100);
  const pagina = inteiro(q.pagina, 'pagina') || 1;

  const { rows, count } = await Solicitacao.findAndCountAll({
    where,
    include: [incluirSecretaria(municipioId)],
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: porPagina,
    offset: (pagina - 1) * porPagina,
  });
  await auditar(req, 'solicitacoes.listar', 'solicitacao');

  res.json({
    total: rows.length, // mantido como antes: itens nesta resposta
    paginacao: { pagina, por_pagina: porPagina, total_registros: count, total_paginas: Math.ceil(count / porPagina) },
    data: rows.map(serializar),
  });
});

export const showSolicitacao = rota('showSolicitacao', async (req, res) => {
  const { municipioId } = contexto(req);
  const sol: any = await buscarSolicitacao(req.params.numero, municipioId);
  const historico: any[] = await SolicitacaoComentario.findAll({
    where: { solicitacao_id: sol.id },
    include: [{ model: User, as: 'autor', attributes: ['nome', 'email'] }],
    order: [['createdAt', 'ASC'], ['id', 'ASC']],
  });
  await auditar(req, 'solicitacao.consultar', 'solicitacao', sol.id);

  res.json({
    ...serializar(sol),
    descricao: textoPuro(sol.descricao),
    link_publicacao: sol.link_publicacao,
    historico: historico.map((h) => ({
      tipo: h.tipo,
      texto: textoPuro(h.texto) || null,
      anexo: h.arquivo_nome,
      autor: h.autor ? { nome: h.autor.nome, tipo: h.autor.email.endsWith(DOMINIO_INTEGRACAO) ? 'integracao' : 'usuario' } : null,
      data: h.createdAt,
    })),
  });
});

// Body: { titulo, descricao, secretaria_id, tipo_midia, prioridade?, prazo? }
// Header: Idempotency-Key (obrigatório nas credenciais de integração)
export const createSolicitacao = rota('createSolicitacao', async (req, res) => {
  const ctx = contexto(req);
  const body = req.body && typeof req.body === 'object' ? req.body : {};

  const titulo = texto(body.titulo, 'titulo')?.trim();
  const descricao = texto(body.descricao, 'descricao')?.trim();
  const tipoMidia = texto(body.tipo_midia, 'tipo_midia')?.trim();
  if (!titulo || !descricao || !body.secretaria_id || !tipoMidia) {
    throw new ErroApi('Campos obrigatórios: titulo, descricao, secretaria_id, tipo_midia', 'campos_obrigatorios');
  }
  // Algumas telas embutem o título em <script>; sinais de tag não são aceitos.
  if (titulo.length > 200 || /[<>]/.test(titulo)) throw new ErroApi('titulo: até 200 caracteres, sem "<" ou ">"');
  if (descricao.length > 20_000) throw new ErroApi('descricao: até 20000 caracteres');
  if (ctx.legada ? /[<>]/.test(tipoMidia) || tipoMidia.length > 100 : !TIPOS_MIDIA.includes(tipoMidia)) {
    throw new ErroApi(`tipo_midia inválido. Use: ${TIPOS_MIDIA.join(', ')}`);
  }
  let prioridade = texto(body.prioridade, 'prioridade') || 'media';
  if (!PRIORIDADES.includes(prioridade)) {
    if (!ctx.legada) throw new ErroApi(`prioridade inválida. Use: ${PRIORIDADES.join(', ')}`);
    prioridade = 'media'; // comportamento anterior da chave legada
  }
  const prazo = data(body.prazo, 'prazo') || null;
  const secretariaId = inteiro(body.secretaria_id, 'secretaria_id')!;

  const chave = req.get('Idempotency-Key')?.trim();
  if (chave && !/^[\x21-\x7e]{8,128}$/.test(chave)) {
    throw new ErroApi('Idempotency-Key deve ter de 8 a 128 caracteres, sem espaços', 'chave_invalida');
  }
  if (!chave && !ctx.legada) throw new ErroApi('Envie o header Idempotency-Key', 'idempotency_key_obrigatoria');

  const corpoHash = hashToken(JSON.stringify([titulo, descricao, secretariaId, tipoMidia, prioridade, prazo]));

  // Devolve o resultado original se a chave já foi usada por esta integração.
  const repetida = async (): Promise<boolean> => {
    const anterior: any = await IntegracaoRequisicao.findOne({ where: { integracao_id: ctx.id, chave } });
    if (!anterior) return false;
    if (anterior.corpo_hash !== corpoHash) {
      throw new ErroApi('Idempotency-Key já usada com outro conteúdo', 'chave_reutilizada', 409);
    }
    const sol: any = await Solicitacao.findOne({
      where: { id: anterior.solicitacao_id, municipio_id: ctx.municipioId },
      include: [incluirSecretaria(ctx.municipioId)],
    });
    await auditar(req, 'solicitacao.criar_repetida', 'solicitacao', anterior.solicitacao_id);
    res.set('Idempotency-Replayed', 'true').status(200).json({
      operacao: 'criar_solicitacao',
      resultado: 'repetida',
      numero: anterior.solicitacao_id,
      id: anterior.solicitacao_id,
      // Excluída depois da criação: não é recriada.
      ...(sol
        ? { titulo: sol.titulo, status: sol.status, secretaria: { id: sol.secretaria.id, nome: sol.secretaria.nome }, criado_em: sol.createdAt }
        : { status: 'excluida' }),
    });
    return true;
  };

  const criada = await emFila(async () => {
    if (chave && (await repetida())) return null;

    const secretaria: any = await Secretaria.findOne({ where: { id: secretariaId, municipio_id: ctx.municipioId, ativo: true } });
    if (!secretaria) {
      await auditar(req, 'negado:secretaria', 'secretaria', secretariaId);
      throw new ErroApi('Secretaria não encontrada', 'secretaria_nao_encontrada', 404);
    }

    try {
      const sol: any = await emTransacao(async (t) => {
        const nova: any = await Solicitacao.create({
          titulo,
          descricao: normalizeDescricao(descricao),
          prioridade,
          tipo_midia: tipoMidia,
          prazo,
          secretaria_id: secretaria.id,
          municipio_id: ctx.municipioId,
          criado_por: ctx.usuarioId,
          status: 'pendente',
        }, { transaction: t });
        if (chave) {
          await IntegracaoRequisicao.create(
            { integracao_id: ctx.id, chave, corpo_hash: corpoHash, solicitacao_id: nova.id },
            { transaction: t }
          );
        }
        await SolicitacaoComentario.create(
          { solicitacao_id: nova.id, autor_id: ctx.usuarioId, tipo: 'evento', texto: `Chamado aberto pela integração "${ctx.nome}".` },
          { transaction: t }
        );
        await auditar(req, 'solicitacao.criar', 'solicitacao', nova.id, t);
        return nova;
      });
      return { sol, secretaria };
    } catch (error) {
      // Outro processo gravou a mesma chave no intervalo: a transação foi desfeita.
      if (chave && error instanceof UniqueConstraintError && (await repetida())) return null;
      throw error;
    }
  });
  if (!criada) return;

  const { sol, secretaria } = criada;
  // Avisa somente a equipe do município da credencial.
  User.findAll({ where: { role: ['admin', 'secom'], ativo: true, municipio_id: ctx.municipioId }, attributes: ['id'] })
    .then((equipe: any[]) => Promise.allSettled(equipe.map((u) => notificar(u.id, {
      titulo: '📋 Nova solicitação (integração)',
      corpo: `${titulo} (${tipoMidia})`,
      url: `/solicitacoes/${sol.id}`,
      tipo: 'solicitacao_nova',
    }))))
    .catch(() => {});

  res.status(201).json({
    operacao: 'criar_solicitacao',
    resultado: 'criada',
    numero: sol.id,
    id: sol.id,
    titulo: sol.titulo,
    status: sol.status,
    secretaria: { id: secretaria.id, nome: secretaria.nome },
    criado_em: sol.createdAt,
  });
});

// Body: { status }. Repetir o status atual não gera histórico nem aviso.
export const updateStatus = rota('updateStatus', async (req, res) => {
  const ctx = contexto(req);
  const status = req.body?.status;
  if (!STATUS_PERMITIDOS.includes(status)) {
    throw new ErroApi(`Status inválido. Use: ${STATUS_PERMITIDOS.join(', ')}`, 'status_invalido');
  }

  const r = await emFila(() => emTransacao(async (t) => {
    const sol: any = await buscarSolicitacao(req.params.numero, ctx.municipioId, t);
    const anterior: string = sol.status;
    const mudou = anterior !== status;
    if (mudou) await gravarStatus(sol.id, status, ctx.usuarioId, t);
    await auditar(req, mudou ? `solicitacao.status:${status}` : 'solicitacao.status_sem_alteracao', 'solicitacao', sol.id, t);
    return { id: sol.id as number, anterior, mudou };
  }));

  if (r.mudou) {
    await avisarStatus(r.id, status, { id: ctx.usuarioId, nome: ctx.usuarioNome }).catch(() => {});
  }
  res.json({
    operacao: 'atualizar_status',
    resultado: r.mudou ? 'atualizada' : 'sem_alteracao',
    numero: r.id,
    status_anterior: r.anterior,
    status,
  });
});
