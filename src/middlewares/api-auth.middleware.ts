import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { Auditoria, Integracao, Municipio, User } from '../database/models/index.ts';
import { hashToken, obterIntegracaoLegada, type Permissao } from '../lib/integracoes.ts';

export interface ContextoIntegracao {
  id: number;
  nome: string;
  municipioId: number;
  usuarioId: number;
  usuarioNome: string;
  permissoes: string[];
  legada: boolean;
}

// `error` (texto) é o formato que a API já usava; `resultado` e `codigo` são adicionais.
export const erroApi = (res: Response, status: number, codigo: string, mensagem: string) =>
  res.status(status).json({ resultado: 'erro', codigo, error: mensagem });

export async function auditar(req: Request, acao: string, entidade: string, entidadeId?: number | null, transaction?: any) {
  const ctx = (req as any).integracao as ContextoIntegracao | undefined;
  await Auditoria.create(
    {
      user_id: null, // a ação é da integração, não de uma pessoa
      integracao_id: ctx?.id ?? null,
      acao: `api:${acao}`,
      entidade,
      entidade_id: entidadeId ?? null,
      ip: req.ip,
      user_agent: String(req.get('user-agent') || '').slice(0, 500),
    },
    { transaction }
  );
}

// Limite simples por janela de 1 minuto (o app roda em processo único).
const janelas = new Map<string, { inicio: number; total: number }>();
const janela = (chave: string) => {
  const j = janelas.get(chave);
  return j && Date.now() - j.inicio < 60_000 ? j : undefined;
};
function contar(chave: string): number {
  if (janelas.size > 10_000) janelas.clear();
  let j = janela(chave);
  if (!j) janelas.set(chave, (j = { inicio: Date.now(), total: 0 }));
  return ++j.total;
}
const limite = (nome: string, padrao: number) => Number(process.env[nome]) || padrao;

const iguais = (a: string, b: string) =>
  crypto.timingSafeEqual(Buffer.from(hashToken(a)), Buffer.from(hashToken(b)));

// Município da chave legada: o configurado, ou o único ativo. Nunca "todos".
async function municipioLegado(): Promise<number | null> {
  const configurado = Number(process.env.API_KEY_MUNICIPIO_ID);
  if (configurado) return configurado;
  const ativos = await Municipio.findAll({ where: { ativo: true }, attributes: ['id'], limit: 2 });
  return ativos.length === 1 ? ativos[0].id : null;
}

export const apiAuth = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.set('Cache-Control', 'no-store');

    const chaveFalha = `falha:${req.ip}`;
    if ((janela(chaveFalha)?.total ?? 0) >= limite('API_LIMITE_FALHAS', 20)) {
      return erroApi(res, 429, 'muitas_tentativas', 'Muitas tentativas. Aguarde um minuto.');
    }
    const recusar = () => {
      contar(chaveFalha);
      return erroApi(res, 401, 'nao_autenticado', 'Chave de API inválida ou ausente');
    };

    const header = req.headers['x-api-key'] || req.headers['authorization'];
    const token = typeof header === 'string' ? header.replace(/^Bearer\s+/i, '').trim() : '';
    if (!token) return recusar();

    let integracao: Integracao | null = null;
    let legada = false;
    const chaveLegada = process.env.API_KEY;

    if (chaveLegada && iguais(token, chaveLegada)) {
      const mid = await municipioLegado();
      if (!mid) {
        return erroApi(res, 503, 'api_nao_configurada', 'API não configurada: defina API_KEY_MUNICIPIO_ID.');
      }
      integracao = await obterIntegracaoLegada(mid);
      legada = true;
    } else {
      const m = /^cmk_([0-9a-f]{12})_[A-Za-z0-9_-]{40,}$/.exec(token);
      if (m) {
        const candidata = await Integracao.findOne({ where: { prefixo: m[1] } });
        if (candidata?.token_hash && iguais(candidata.token_hash, hashToken(token))) integracao = candidata;
      }
    }

    if (!integracao || integracao.revogada_em) return recusar();
    if (integracao.expira_em && integracao.expira_em.getTime() <= Date.now()) return recusar();

    const [municipio, usuario] = await Promise.all([
      Municipio.findByPk(integracao.municipio_id),
      User.findByPk(integracao.usuario_id),
    ]);
    if (!municipio?.ativo || !usuario) {
      return erroApi(res, 403, 'acesso_indisponivel', 'Município ou credencial indisponível.');
    }

    if (contar(`int:${integracao.id}`) > limite('API_LIMITE_POR_MINUTO', 120)) {
      return erroApi(res, 429, 'limite_excedido', 'Limite de requisições por minuto excedido.');
    }

    (req as any).integracao = {
      id: integracao.id,
      nome: integracao.nome,
      municipioId: integracao.municipio_id,
      usuarioId: usuario.id,
      usuarioNome: usuario.nome,
      permissoes: JSON.parse(integracao.permissoes),
      legada,
    } satisfies ContextoIntegracao;

    if (!integracao.ultimo_uso_em || Date.now() - integracao.ultimo_uso_em.getTime() > 60_000) {
      await Integracao.update({ ultimo_uso_em: new Date() }, { where: { id: integracao.id } });
    }
    next();
  } catch (error: any) {
    console.error('API auth error:', error?.name);
    return erroApi(res, 500, 'erro_interno', 'Erro interno');
  }
};

export const exigir = (permissao: Permissao) => async (req: Request, res: Response, next: NextFunction) => {
  const ctx = (req as any).integracao as ContextoIntegracao;
  if (ctx.permissoes.includes(permissao)) return next();
  await auditar(req, `negado:${permissao}`, 'integracao', ctx.id).catch(() => {});
  return erroApi(res, 403, 'sem_permissao', `A credencial não tem a permissão "${permissao}".`);
};
