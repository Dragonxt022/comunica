import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import sequelize from '../config/database.ts';
import { Municipio, User, Auditoria, Integracao, IntegracaoRequisicao } from '../database/models/index.ts';

export const PERMISSOES = [
  'secretarias:ler',
  'solicitacoes:ler',
  'solicitacoes:criar',
  'solicitacoes:status',
  'eventos:ler',
] as const;
export type Permissao = (typeof PERMISSOES)[number];

// A chave antiga (API_KEY) mantém exatamente o que já fazia — nada além.
export const PERMISSOES_LEGADAS: Permissao[] = ['eventos:ler', 'solicitacoes:ler', 'solicitacoes:criar'];

// Domínio reservado (RFC 2606): identifica os usuários técnicos, que nunca fazem login.
export const DOMINIO_INTEGRACAO = '@integracao.invalid';

export const hashToken = (valor: string) => crypto.createHash('sha256').update(valor).digest('hex');

export async function prepararEsquemaIntegracoes(): Promise<void> {
  await Integracao.sync();
  await IntegracaoRequisicao.sync();
  await Auditoria.sync();
  try {
    await sequelize.query('ALTER TABLE `auditoria` ADD COLUMN `integracao_id` INTEGER NULL');
  } catch (e: any) {
    if (!e.message?.toLowerCase().includes('duplicate column name')) throw e;
  }
}

// Usuário técnico: inativo (não loga, não recebe notificações) e sem senha conhecida.
async function criarUsuarioTecnico(nome: string, municipioId: number, prefixo: string) {
  return User.create({
    nome: `Integração: ${nome}`,
    email: `integracao-${prefixo}${DOMINIO_INTEGRACAO}`,
    senha_hash: await bcrypt.hash(crypto.randomBytes(48).toString('hex'), 10),
    role: 'secretaria',
    ativo: false,
    secretaria_id: null,
    municipio_id: municipioId,
  });
}

export async function criarIntegracao(dados: {
  nome: string;
  municipioId: number;
  permissoes: string[];
  expiraEm?: Date | null;
}): Promise<{ integracao: Integracao; token: string }> {
  const nome = dados.nome.trim();
  if (!nome) throw new Error('Informe o nome da integração.');
  const invalidas = dados.permissoes.filter((p) => !(PERMISSOES as readonly string[]).includes(p));
  if (invalidas.length || !dados.permissoes.length) {
    throw new Error(`Permissões inválidas: "${invalidas.join(', ')}". Disponíveis: ${PERMISSOES.join(', ')}`);
  }
  if (!(await Municipio.findByPk(dados.municipioId || 0))) throw new Error('Município não encontrado.');
  if (dados.expiraEm && Number.isNaN(dados.expiraEm.getTime())) throw new Error('Data de expiração inválida.');

  const prefixo = crypto.randomBytes(6).toString('hex');
  const token = `cmk_${prefixo}_${crypto.randomBytes(32).toString('base64url')}`;
  const usuario = await criarUsuarioTecnico(nome, dados.municipioId, prefixo);
  const integracao = await Integracao.create({
    nome,
    municipio_id: dados.municipioId,
    prefixo,
    token_hash: hashToken(token),
    permissoes: JSON.stringify([...new Set(dados.permissoes)]),
    usuario_id: usuario.id,
    expira_em: dados.expiraEm ?? null,
  });
  return { integracao, token };
}

// Registro que representa a chave legada, para que ela também apareça no histórico e na auditoria.
export async function obterIntegracaoLegada(municipioId: number): Promise<Integracao> {
  const prefixo = `legada-${municipioId}`;
  const existente = await Integracao.findOne({ where: { prefixo } });
  if (existente) return existente;
  const usuario =
    (await User.findOne({ where: { email: `integracao-${prefixo}${DOMINIO_INTEGRACAO}` } })) ||
    (await criarUsuarioTecnico('chave legada (API_KEY)', municipioId, prefixo));
  const [integracao] = await Integracao.findOrCreate({
    where: { prefixo },
    defaults: {
      nome: 'chave legada (API_KEY)',
      municipio_id: municipioId,
      token_hash: null,
      permissoes: JSON.stringify(PERMISSOES_LEGADAS),
      usuario_id: usuario.id,
    },
  });
  return integracao;
}
