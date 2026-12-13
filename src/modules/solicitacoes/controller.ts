import { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import SolicitacaoRepository from './repository.ts';
import { Secretaria, Solicitacao, SolicitacaoComentario, SolicitacaoImagem, User, Evento, EventoResponsavel, Municipio, AcaoPlanejamento } from '../../database/models/index.ts';
import { sseBroker } from '../../lib/sse.ts';
import { notificar, notificarRole } from '../../lib/notificacao.ts';
import { secretariaWhere, municipioWhere, getActiveMid, podeAcessar } from '../../lib/municipio-filter.ts';
import { sanitizeDescricao, normalizeDescricao } from '../../lib/sanitize-html.ts';
import { vinculoValido } from '../planejamento/acesso.ts';
import { filtrarResponsaveis } from '../../lib/responsaveis.ts';
import { STATUS_PERMITIDOS, gravarStatus, avisarStatus } from './status.service.ts';

function parseIds(raw: any): number[] {
  if (!raw) return [];
  return (Array.isArray(raw) ? raw : [raw]).map(Number).filter(Boolean);
}

// Arquivo recebido do multer (evitamos o tipo global Express.Multer.File, que não
// resolve neste projeto por falta de @types/multer — ver mesmo padrão em eventos/controller.ts).
type UploadedFile = { filename: string; originalname: string };

// Remove um arquivo físico apontado por uma URL pública (ex: /uploads/solicitacoes/xyz.png).
function deleteFile(urlPath: string | null | undefined) {
  if (!urlPath) return;
  try {
    const abs = path.join(process.cwd(), 'public', urlPath);
    if (fs.existsSync(abs)) fs.unlinkSync(abs);
  } catch {}
}

// Carrega a solicitação de req.params.id; `negado` traz o status HTTP da recusa.
async function buscarComAcesso(req: Request) {
  const sol: any = await SolicitacaoRepository.findById(Number(req.params.id));
  const negado = !sol ? 404 : podeAcessar((req as any).session.user, sol) ? 0 : 403;
  return { sol, negado };
}

const recusarJson = (res: Response, status: number) =>
  res.status(status).json({ ok: false, error: status === 404 ? 'Não encontrado' : 'Sem permissão' });

// O multer grava antes de o controller rodar: apaga o que veio numa requisição recusada.
function descartarUploads(req: Request) {
  const { file, files } = req as any;
  for (const f of [file, ...(Array.isArray(files) ? files : [])]) {
    if (!f?.path) continue;
    try { fs.unlinkSync(f.path); } catch {}
  }
}

// Anexa novos arquivos enviados como imagens da galeria (ordem contínua a partir do máximo atual),
// e define a "capa" (arte_final_url/nome) só se ainda não houver nenhuma imagem antes deste upload.
async function appendImagens(id: number, files: UploadedFile[]) {
  if (!files.length) return;
  const maxOrdem = (await SolicitacaoImagem.max('ordem', { where: { solicitacao_id: id } })) as number | null;
  const base = (typeof maxOrdem === 'number' ? maxOrdem : -1) + 1;
  await SolicitacaoImagem.bulkCreate(
    files.map((f, i) => ({
      solicitacao_id: id,
      url: `/uploads/solicitacoes/${f.filename}`,
      nome: f.originalname,
      ordem: base + i,
    }))
  );
  const sol = await Solicitacao.findByPk(id);
  if (sol && !(sol as any).arte_final_url) {
    await Solicitacao.update(
      { arte_final_url: `/uploads/solicitacoes/${files[0].filename}`, arte_final_nome: files[0].originalname },
      { where: { id } }
    );
  }
}

// Resincroniza a "capa" (arte_final_url/nome) com a primeira imagem restante da galeria.
async function resyncCapa(id: number) {
  const primeira = await SolicitacaoImagem.findOne({ where: { solicitacao_id: id }, order: [['ordem', 'ASC']] });
  await Solicitacao.update(
    { arte_final_url: (primeira as any)?.url ?? null, arte_final_nome: (primeira as any)?.nome ?? null },
    { where: { id } }
  );
}

export const list = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const { q, status: filtroStatus, prioridade: filtroPrioridade, tipo: filtroTipo } = req.query as Record<string, string>;
    const page = Math.max(1, Number(req.query.page) || 1);
    const perPage = 20;

    const { Op } = await import('sequelize');

    const mid = getActiveMid(req);
    let where: any = secretariaWhere(user, {}, mid);
    if (q) where.titulo = { [Op.like]: `%${q}%` };
    if (filtroStatus) where.status = filtroStatus;
    if (filtroPrioridade) where.prioridade = filtroPrioridade;
    if (filtroTipo) where.tipo_midia = filtroTipo;

    const { count, rows: solicitacoes } = await SolicitacaoRepository.findAndCountAll(where, perPage, (page - 1) * perPage);
    solicitacoes.forEach((s: any) => { s.descricao = normalizeDescricao(s.descricao); });

    // summary counts (all, ignoring pagination)
    const allSolics = await SolicitacaoRepository.findAll(secretariaWhere(user, {}, mid));
    allSolics.forEach((s: any) => { s.descricao = normalizeDescricao(s.descricao); });
    const counts: Record<string, number> = {};
    ['pendente','aprovado','produção','concluído','cancelado','finalizado'].forEach(s => {
      counts[s] = allSolics.filter((x: any) => x.status === s).length;
    });

    // contagem de pendentes por tipo de mídia — alimenta as abas do modo lista
    const tiposMidia = ['Nota','Release','Post para Redes Sociais','Arte Gráfica','Vídeo','Foto','Outros'];
    const tipoCounts: Record<string, number> = {};
    tiposMidia.forEach(t => {
      tipoCounts[t] = allSolics.filter((x: any) => x.tipo_midia === t && x.status === 'pendente').length;
    });

    res.render('solicitacoes/index', {
      title: 'Solicitações',
      solicitacoes,
      kanbanSolics: allSolics,
      counts,
      tiposMidia,
      tipoCounts,
      q: q || '',
      filtroStatus: filtroStatus || '',
      filtroPrioridade: filtroPrioridade || '',
      filtroTipo: filtroTipo || '',
      currentPage: page,
      totalPages: Math.ceil(count / perPage),
      total: count,
    });
  } catch (error) {
    console.error('Error listing solicitacoes:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const createView = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const mid = getActiveMid(req);
    const secWhere: any = { ativo: true };
    const usrWhere: any = { ativo: true };
    if (user.role !== 'super_admin') {
      secWhere.municipio_id = user.municipio_id;
      usrWhere.municipio_id = user.municipio_id;
    }
    const [secretarias, users, municipios] = await Promise.all([
      Secretaria.findAll({ where: secWhere, order: [['nome', 'ASC']] }),
      User.findAll({ where: usrWhere, include: [{ model: Secretaria, as: 'secretaria' }] }),
      user.role === 'super_admin'
        ? Municipio.findAll({ where: { ativo: true }, order: [['nome', 'ASC']] })
        : Promise.resolve([]),
    ]);
    // Permite abrir a solicitação já pré-preenchida a partir de uma ação do planejamento.
    const prefill = {
      titulo: (req.query.titulo as string) || '',
      descricao: (req.query.descricao as string) || '',
      prazo: (req.query.prazo as string) || '',
      secretaria_id: (req.query.secretaria_id as string) || '',
      acao_id: (req.query.acao_id as string) || '',
      plano_id: (req.query.plano_id as string) || '',
    };

    res.render('solicitacoes/create', {
      title: 'Nova Solicitação',
      secretarias,
      users,
      municipios,
      activeMunicipioId: mid,
      prefill,
    });
  } catch (error) {
    console.error('Error creating solicitacao view:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const show = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const sol = await SolicitacaoRepository.findById(Number(req.params.id));
    if (!sol) return res.status(404).redirect('/solicitacoes');
    (sol as any).descricao = normalizeDescricao((sol as any).descricao);

    if (user.role !== 'super_admin' && sol.municipio_id && sol.municipio_id !== user.municipio_id) {
      return res.status(403).redirect('/solicitacoes');
    }
    if (user.role === 'secretaria' && sol.secretaria_id !== user.secretaria_id) {
      return res.status(403).redirect('/solicitacoes');
    }

    const comentarios = await SolicitacaoComentario.findAll({
      where: { solicitacao_id: sol.id },
      include: [{ model: User, as: 'autor' }],
      order: [['createdAt', 'ASC']],
    });

    // Renderiza texto rico (permite imagens locais) dos comentários do usuário
    comentarios.forEach((c: any) => {
      if (c.tipo === 'comentario' || c.tipo === 'anexo') {
        c.textoHtml = normalizeDescricao(c.texto || '');
      }
    });

    res.render('solicitacoes/show', { title: `Solicitação #${sol.id}`, sol, comentarios });
  } catch (error) {
    console.error('Error showing solicitacao:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const updateStatus = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    if (!['admin', 'secom', 'super_admin'].includes(user.role)) return res.status(403).json({ ok: false, error: 'Sem permissão' });

    const { status } = req.body;
    if (!STATUS_PERMITIDOS.includes(status)) return res.status(400).json({ ok: false, error: 'Status inválido' });

    const { sol, negado } = await buscarComAcesso(req);
    if (negado) return recusarJson(res, negado);

    const id = Number(req.params.id);
    await gravarStatus(id, status, user.id);
    await avisarStatus(id, status, user);

    return res.json({ ok: true });
  } catch (error) {
    console.error('Error updating solicitacao status:', error);
    return res.status(500).json({ ok: false, error: 'Erro interno' });
  }
};

export const reordenar = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    if (!['secom', 'super_admin'].includes(user.role)) return res.status(403).json({ ok: false, error: 'Sem permissão' });

    const { status, ids, todos } = req.body as { status?: string; ids?: number[]; todos?: boolean };
    const idsNum = Array.isArray(ids) ? ids.map(Number).filter(Boolean) : [];
    if (idsNum.length === 0) return res.status(400).json({ ok: false, error: 'Dados inválidos' });
    if (!todos && !status) return res.status(400).json({ ok: false, error: 'Dados inválidos' });

    const { Op } = await import('sequelize');
    const mid = getActiveMid(req);
    // Reordenação global (fila priorizada): aceita a lista completa, sem filtrar por status.
    const where = todos
      ? secretariaWhere(user, { id: { [Op.in]: idsNum } }, mid)
      : secretariaWhere(user, { id: { [Op.in]: idsNum }, status }, mid);
    const count = await Solicitacao.count({ where });
    if (count !== idsNum.length) return res.status(400).json({ ok: false, error: 'Solicitações inválidas para reordenar' });

    await SolicitacaoRepository.bulkUpdateOrdem(idsNum);
    return res.json({ ok: true });
  } catch (error) {
    console.error('Error reordering solicitacoes:', error);
    return res.status(500).json({ ok: false, error: 'Erro interno' });
  }
};

export const store = async (req: Request, res: Response) => {
  try {
    const { titulo, prioridade, secretaria_id, criar_evento, data_inicio, data_fim, local, tipo_evento } = req.body;
    const descricao = sanitizeDescricao(req.body.descricao);
    const user = (req as any).session.user;

    let tipos: string[] = Array.isArray(req.body.tipos_midia)
      ? req.body.tipos_midia
      : req.body.tipos_midia ? [req.body.tipos_midia] : [];
    if (tipos.length === 0) tipos = ['Outros'];
    if (!res.locals.config?.permitir_multiplos_tipos_midia) tipos = tipos.slice(0, 1);

    const secId = ['admin', 'secom', 'super_admin'].includes(user.role) ? secretaria_id : user.secretaria_id;

    // O município do chamado segue o da secretaria escolhida, não o do criador —
    // relevante para super_admin, que pode abrir chamados em qualquer município.
    const secRegistro = secId ? await Secretaria.findByPk(Number(secId)) : null;
    const municipioIdChamado = secRegistro?.municipio_id || user.municipio_id;
    // Só super_admin pode abrir chamado em secretaria de outro município.
    if (user.role !== 'super_admin' && secId && secRegistro?.municipio_id !== user.municipio_id) {
      return res.status(403).send('Secretaria inválida para o seu município');
    }

    const { prazo } = req.body;
    const acaoId = req.body.acao_id ? Number(req.body.acao_id) : null;
    const planoId = req.body.plano_id ? Number(req.body.plano_id) : null;
    if (!(await vinculoValido(user, municipioIdChamado, planoId, acaoId))) {
      return res.status(403).send('Plano ou ação inválidos para o seu município');
    }

    // Evita criar solicitação duplicada a partir da mesma ação (reenvio / duplo clique).
    if (acaoId) {
      const acaoAtual: any = await AcaoPlanejamento.findByPk(acaoId).catch(() => null);
      if (acaoAtual && acaoAtual.solicitacao_id) {
        return res.redirect(planoId ? `/planejamento/${planoId}` : `/solicitacoes/${acaoAtual.solicitacao_id}`);
      }
    }

    let primeiraSolId: number | null = null;
    for (const tipo_midia of tipos) {
      const sol = await SolicitacaoRepository.create({
        titulo,
        descricao,
        prioridade,
        tipo_midia,
        prazo: prazo || null,
        secretaria_id: secId,
        criado_por: user.id,
        municipio_id: municipioIdChamado,
        status: 'pendente',
      });
      if (primeiraSolId === null) primeiraSolId = (sol as any).id;

      await SolicitacaoComentario.create({
        solicitacao_id: sol.id,
        autor_id: user.id,
        tipo: 'evento',
        texto: 'Chamado aberto.',
      });

      notificarRole(['admin', 'secom'], {
        titulo: '📋 Nova solicitação',
        corpo: `${titulo} (${tipo_midia})`,
        url: `/solicitacoes/${sol.id}`,
        tipo: 'solicitacao_nova',
      }, municipioIdChamado).catch(() => {});
    }

    if (criar_evento === '1' && data_inicio && data_fim) {
      const inicioDate = new Date(data_inicio);
      const statusEvento = !isNaN(inicioDate.getTime()) && inicioDate < new Date() ? 'realizado' : 'em_planejamento';
      const evento = await Evento.create({
        titulo,
        descricao,
        local: local?.trim() || 'A definir',
        data_inicio,
        data_fim,
        tipo: tipo_evento || 'Outros',
        secretaria_id: secId,
        criado_por: user.id,
        municipio_id: municipioIdChamado,
        status: statusEvento,
        plano_id: planoId,
      } as any);

      const ids = await filtrarResponsaveis(parseIds(req.body['responsaveis[]'] || req.body.responsaveis), municipioIdChamado);
      if (ids.length) {
        await EventoResponsavel.bulkCreate(ids.map((uid: number) => ({ evento_id: (evento as any).id, user_id: uid })));
      }

      const dataFmt = new Date(data_inicio).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
      notificarRole(['admin', 'secom'], {
        titulo: '📅 Novo evento cadastrado',
        corpo: `${titulo} — ${dataFmt}${local ? ' · ' + local : ''}`,
        url: `/eventos`,
        tipo: 'evento_novo',
      }, municipioIdChamado).catch(() => {});
    }

    // Vincula a solicitação criada a uma ação do planejamento (quando aberta a partir dela)
    if (acaoId && primeiraSolId) {
      await AcaoPlanejamento.update({ solicitacao_id: primeiraSolId } as any, { where: { id: acaoId } }).catch(() => {});
    }
    if (planoId) {
      return res.redirect(`/planejamento/${planoId}`);
    }

    res.redirect('/solicitacoes');
  } catch (error) {
    console.error('Error storing solicitacao:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const pendentesCount = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    if (!['admin', 'secom', 'super_admin'].includes(user?.role)) {
      return res.json({ count: 0 });
    }
    const where: any = { status: 'pendente' };
    if (user.role !== 'super_admin') where.municipio_id = user.municipio_id;
    const count = await Solicitacao.count({ where });
    return res.json({ count });
  } catch {
    return res.json({ count: 0 });
  }
};

export const excluirImagem = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    if (!['admin', 'secom', 'super_admin'].includes(user?.role)) {
      return res.status(403).json({ ok: false, error: 'Sem permissão' });
    }
    const id = Number(req.params.id);
    const imagemId = Number(req.params.imagemId);
    const { negado } = await buscarComAcesso(req);
    if (negado) return recusarJson(res, negado);
    const imagem = await SolicitacaoImagem.findByPk(imagemId);
    if (!imagem || (imagem as any).solicitacao_id !== id) {
      return res.status(404).json({ ok: false, error: 'Imagem não encontrada' });
    }
    deleteFile((imagem as any).url);
    await SolicitacaoImagem.destroy({ where: { id: imagemId } });
    await resyncCapa(id);
    return res.json({ ok: true });
  } catch (error) {
    console.error('Error deleting solicitacao imagem:', error);
    return res.status(500).json({ ok: false, error: 'Erro interno' });
  }
};

export const destroy = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    if (!['admin', 'secom', 'super_admin'].includes(user?.role)) {
      return res.status(403).json({ ok: false, error: 'Sem permissão' });
    }
    const id = Number(req.params.id);
    const sol = await SolicitacaoRepository.findById(id);
    if (!sol) return res.status(404).json({ ok: false, error: 'Não encontrado' });
    if (user.role !== 'super_admin' && sol.municipio_id && sol.municipio_id !== user.municipio_id) {
      return res.status(403).json({ ok: false, error: 'Sem permissão' });
    }
    if (sol.status !== 'cancelado') {
      return res.status(400).json({ ok: false, error: 'Só é possível excluir solicitações canceladas' });
    }
    // Remove arquivos anexados (galeria + capa legada)
    const imagens = await SolicitacaoImagem.findAll({ where: { solicitacao_id: id } });
    imagens.forEach((img: any) => deleteFile(img.url));
    deleteFile(sol.arte_final_url ?? null);
    await SolicitacaoImagem.destroy({ where: { solicitacao_id: id } });
    await SolicitacaoComentario.destroy({ where: { solicitacao_id: id } });
    await Solicitacao.destroy({ where: { id } });
    return res.json({ ok: true });
  } catch (error) {
    console.error('Error deleting solicitacao:', error);
    return res.status(500).json({ ok: false, error: 'Erro interno' });
  }
};

export const addComentario = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const id = Number(req.params.id);
    const { texto } = req.body;
    const file = (req as any).file;

    const { sol, negado } = await buscarComAcesso(req);
    if (negado) {
      descartarUploads(req);
      return res.redirect('/solicitacoes');
    }

    const textoRaw = String(texto || '').trim();
    const temImagem = /<img[\s>]/i.test(textoRaw);
    const textoSemTags = textoRaw.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
    const temTexto = textoSemTags.length > 0;

    if (!temTexto && !temImagem && !file) {
      return res.redirect(`/solicitacoes/${id}#feed`);
    }

    await SolicitacaoComentario.create({
      solicitacao_id: id,
      autor_id: user.id,
      tipo: file ? 'anexo' : 'comentario',
      texto: (temTexto || temImagem) ? normalizeDescricao(textoRaw) : null,
      arquivo_url: file ? `/uploads/solicitacoes/${file.filename}` : null,
      arquivo_nome: file ? file.originalname : null,
    });

    sseBroker.broadcast({
      type: 'solicitacao_comentario',
      id,
      autor: user.nome,
      updatedById: user.id,
    });

    const tituloSol = sol?.titulo || `#${id}`;
    const resumoComentario = textoSemTags.substring(0, 60) || (file ? file.originalname : 'imagem');
    const corpoNotif = `${user.nome}: "${resumoComentario}"`;

    if (user.role === 'secretaria') {
      notificarRole(['admin', 'secom'], {
        titulo: '💬 Novo comentário',
        corpo: `${tituloSol} — ${corpoNotif}`,
        url: `/solicitacoes/${id}`,
        tipo: 'solicitacao_comentario',
      }, sol.municipio_id).catch(() => {});
    } else if (sol?.criado_por && sol.criado_por !== user.id) {
      notificar(sol.criado_por, {
        titulo: '💬 Novo comentário',
        corpo: `${tituloSol} — ${corpoNotif}`,
        url: `/solicitacoes/${id}`,
        tipo: 'solicitacao_comentario',
      }).catch(() => {});
    }

    return res.redirect(`/solicitacoes/${id}#feed`);
  } catch (error) {
    console.error('Error adding comentario:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const uploadInlineImagem = async (req: Request, res: Response) => {
  try {
    const file = (req as any).file;
    if (!file) return res.status(400).json({ ok: false, error: 'Nenhuma imagem enviada.' });
    return res.json({ ok: true, url: `/uploads/solicitacoes/${file.filename}` });
  } catch (err) {
    console.error('Erro upload inline imagem:', err);
    return res.status(500).json({ ok: false, error: 'Falha ao enviar a imagem.' });
  }
};

export const getComentariosJson = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { negado } = await buscarComAcesso(req);
    if (negado) return res.status(negado).json([]);
    const comentarios = await SolicitacaoComentario.findAll({
      where: { solicitacao_id: id },
      include: [{ model: User, as: 'autor', attributes: ['id', 'nome', 'avatar'] }],
      order: [['createdAt', 'ASC']],
    });
    res.json(comentarios.map(c => ({
      id: c.id,
      tipo: c.tipo,
      texto: c.texto,
      arquivo_url: c.arquivo_url,
      arquivo_nome: c.arquivo_nome,
      createdAt: c.createdAt,
      autor: c.autor ? { id: (c.autor as any).id, nome: (c.autor as any).nome, avatar: (c.autor as any).avatar } : null,
    })));
  } catch (error) {
    res.status(500).json([]);
  }
};

export const aprovar = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const id = Number(req.params.id);
    const { sol, negado } = await buscarComAcesso(req);
    if (negado) return res.redirect('/solicitacoes');

    await SolicitacaoRepository.update(id, { status: 'finalizado' });
    await SolicitacaoComentario.create({
      solicitacao_id: id,
      autor_id: user.id,
      tipo: 'aprovacao',
      texto: 'Material aprovado. Solicitação encerrada com sucesso.',
    });

    sseBroker.broadcast({
      type: 'solicitacao_status',
      id,
      status: 'finalizado',
      updatedBy: user.nome,
      updatedById: user.id,
    });

    notificarRole(['admin', 'secom'], {
      titulo: '✅ Solicitação aprovada',
      corpo: `"${sol.titulo}" foi aprovada e encerrada.`,
      url: `/solicitacoes/${id}`,
      tipo: 'solicitacao_aprovada',
    }, sol.municipio_id).catch(() => {});

    return res.redirect(`/solicitacoes/${id}`);
  } catch (error) {
    console.error('Error aproving solicitacao:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const pedirRevisao = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const id = Number(req.params.id);
    const { texto } = req.body;
    const { sol, negado } = await buscarComAcesso(req);
    if (negado) return res.redirect('/solicitacoes');

    await SolicitacaoRepository.update(id, { status: 'produção' });
    await SolicitacaoComentario.create({
      solicitacao_id: id,
      autor_id: user.id,
      tipo: 'revisao',
      texto: texto?.trim() || 'Revisão solicitada.',
    });

    sseBroker.broadcast({
      type: 'solicitacao_status',
      id,
      status: 'produção',
      updatedBy: user.nome,
      updatedById: user.id,
    });

    notificarRole(['admin', 'secom'], {
      titulo: '🔄 Revisão solicitada',
      corpo: `"${sol.titulo}" precisa de revisão.`,
      url: `/solicitacoes/${id}`,
      tipo: 'solicitacao_revisao',
    }, sol.municipio_id).catch(() => {});

    return res.redirect(`/solicitacoes/${id}#feed`);
  } catch (error) {
    console.error('Error requesting revisao:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const editView = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const { sol, negado } = await buscarComAcesso(req);
    if (negado) return res.redirect('/solicitacoes');
    const secWhere: any = { ativo: true, municipio_id: user.role === 'super_admin' ? sol.municipio_id : user.municipio_id };
    const secretarias = await Secretaria.findAll({ where: secWhere, order: [['nome', 'ASC']] });
    res.render('solicitacoes/edit', { title: `Editar Solicitação #${sol.id}`, sol, secretarias });
  } catch (error) {
    console.error('Error editing solicitacao:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const updateSolicitacao = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const { negado } = await buscarComAcesso(req);
    if (negado) return res.redirect('/solicitacoes');
    const { titulo, prioridade, tipo_midia, secretaria_id, prazo } = req.body;
    const descricao = sanitizeDescricao(req.body.descricao);
    const updateData: any = { titulo, descricao, prioridade, tipo_midia, prazo: prazo || null };
    if (['admin', 'secom', 'super_admin'].includes(user.role) && secretaria_id) {
      updateData.secretaria_id = secretaria_id;
      // Mantém o município do chamado sincronizado com o da secretaria escolhida.
      const secRegistro = await Secretaria.findByPk(Number(secretaria_id));
      // Só super_admin pode levar o chamado para outro município.
      if (user.role !== 'super_admin' && secRegistro?.municipio_id !== user.municipio_id) {
        return res.status(403).send('Secretaria inválida para o seu município');
      }
      if (secRegistro?.municipio_id) updateData.municipio_id = secRegistro.municipio_id;
    }
    await SolicitacaoRepository.update(Number(req.params.id), updateData);
    res.redirect('/solicitacoes/' + req.params.id);
  } catch (error) {
    console.error('Error updating solicitacao:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const updateMaterial = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    if (!['admin', 'secom', 'super_admin'].includes(user.role)) {
      descartarUploads(req);
      return res.status(403).json({ ok: false, error: 'Sem permissão' });
    }

    const id = Number(req.params.id);
    const { link_publicacao, link_arquivo_matriz } = req.body;
    const files = ((req as any).files || []) as UploadedFile[];

    const { negado } = await buscarComAcesso(req);
    if (negado) {
      descartarUploads(req);
      return recusarJson(res, negado);
    }

    const updates: any = {};
    if (link_publicacao !== undefined) {
      updates.link_publicacao = link_publicacao.trim() || null;
    }
    if (link_arquivo_matriz !== undefined) {
      updates.link_arquivo_matriz = link_arquivo_matriz.trim() || null;
    }

    if (files.length === 0 && Object.keys(updates).length === 0) {
      return res.json({ ok: true });
    }

    if (files.length) await appendImagens(id, files);
    if (Object.keys(updates).length) await SolicitacaoRepository.update(id, updates);
    await SolicitacaoComentario.create({
      solicitacao_id: id,
      autor_id: user.id,
      tipo: 'evento',
      texto: files.length ? `Material atualizado (${files.length} imagem${files.length > 1 ? 's' : ''}).` : 'Material atualizado.',
    });

    sseBroker.broadcast({ type: 'solicitacao_comentario', id, autor: user.nome, updatedById: user.id });

    return res.json({ ok: true });
  } catch (error) {
    console.error('Error updating material:', error);
    return res.status(500).json({ ok: false, error: 'Erro interno' });
  }
};

export const concluir = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    if (!['admin', 'secom', 'super_admin'].includes(user.role)) {
      descartarUploads(req);
      return res.status(403).json({ ok: false, error: 'Sem permissão' });
    }

    const id = Number(req.params.id);
    const { link_publicacao, link_arquivo_matriz } = req.body;
    const files = ((req as any).files || []) as UploadedFile[];

    const { negado } = await buscarComAcesso(req);
    if (negado) {
      descartarUploads(req);
      return recusarJson(res, negado);
    }

    const updates: any = { status: 'concluído' };
    if (link_publicacao?.trim()) {
      updates.link_publicacao = link_publicacao.trim();
    }
    if (link_arquivo_matriz?.trim()) {
      updates.link_arquivo_matriz = link_arquivo_matriz.trim();
    }

    if (files.length) await appendImagens(id, files);
    await SolicitacaoRepository.update(id, updates);
    await SolicitacaoComentario.create({
      solicitacao_id: id,
      autor_id: user.id,
      tipo: 'evento',
      texto: `Status alterado para "concluído"`,
    });

    if (files.length || updates.link_publicacao) {
      await SolicitacaoComentario.create({
        solicitacao_id: id,
        autor_id: user.id,
        tipo: 'conclusao',
        texto: updates.link_publicacao || null,
        arquivo_url: files.length ? `/uploads/solicitacoes/${files[0].filename}` : null,
        arquivo_nome: files.length ? files[0].originalname : null,
      });
    }

    sseBroker.broadcast({
      type: 'solicitacao_status',
      id,
      status: 'concluído',
      updatedBy: user.nome,
      updatedById: user.id,
    });

    const solParaPush = await SolicitacaoRepository.findById(id);
    if (solParaPush?.criado_por) {
      notificar(solParaPush.criado_por, {
        titulo: 'Material disponível para revisão',
        corpo: `"${solParaPush.titulo}" está pronto para revisão.`,
        url: `/solicitacoes/${id}`,
        tipo: 'solicitacao_concluida',
      }).catch(() => {});
    }

    return res.json({ ok: true });
  } catch (error) {
    console.error('Error concluding solicitacao:', error);
    return res.status(500).json({ ok: false, error: 'Erro interno' });
  }
};
