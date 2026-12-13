// Isolamento entre municípios nas rotas web de solicitações. SQLite temporário — nunca o banco do .env.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'comunica-iso-'));
// Definidas antes de qualquer import do app: o dotenv não sobrescreve o que já existe.
Object.assign(process.env, { NODE_ENV: 'test', DB_DIALECT: 'sqlite', DB_STORAGE: path.join(pasta, 'teste.sqlite') });

const { default: express } = await import('express');
const { default: sequelize } = await import('../src/config/database.ts');
const m = await import('../src/database/models/index.ts');
const { default: rotas } = await import('../src/modules/solicitacoes/routes.ts');
const { notificarRole } = await import('../src/lib/notificacao.ts');

const uploads = path.join(process.cwd(), 'public', 'uploads', 'solicitacoes');

let base = '';
let server: import('node:http').Server;
let a: any, b: any, secA: any, secA2: any, secB: any;
let adminA: any, secomA: any, adminB: any, secomB: any, donoA: any, outraA: any, superU: any;
let sol: any, imagem: any;

before(async () => {
  await sequelize.sync();
  a = await m.Municipio.create({ nome: 'Alfa', slug: 'alfa', estado: 'RO' });
  b = await m.Municipio.create({ nome: 'Beta', slug: 'beta', estado: 'RO' });
  const sec = (nome: string, mid: number) => m.Secretaria.create({ nome, slug: nome, municipio_id: mid });
  [secA, secA2, secB] = [await sec('saude-a', a.id), await sec('obras-a', a.id), await sec('saude-b', b.id)];
  const pessoa = (nome: string, role: string, mid: number, secretaria_id: number | null = null) =>
    m.User.create({ nome, email: `${nome}@exemplo.test`, senha_hash: 'x', role, ativo: true, municipio_id: mid, secretaria_id } as any);
  adminA = await pessoa('admin-a', 'admin', a.id);
  secomA = await pessoa('secom-a', 'secom', a.id);
  adminB = await pessoa('admin-b', 'admin', b.id);
  secomB = await pessoa('secom-b', 'secom', b.id);
  donoA = await pessoa('dono-a', 'secretaria', a.id, secA.id);
  outraA = await pessoa('outra-a', 'secretaria', a.id, secA2.id);
  superU = await pessoa('super', 'super_admin', a.id);

  const app = express();
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use((req: any, res: any, next) => {
    const u: any = JSON.parse(String(req.headers['x-usuario']));
    req.session = { user: u };
    res.render = (view: string) => res.send(view);
    next();
  });
  app.use('/solicitacoes', rotas);
  await new Promise<void>((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/solicitacoes`;

  sol = await m.Solicitacao.create({
    titulo: 'Pedido do Alfa', descricao: 'x', tipo_midia: 'Nota', secretaria_id: secA.id, criado_por: donoA.id, municipio_id: a.id,
  });
  imagem = await m.SolicitacaoImagem.create({ solicitacao_id: sol.id, url: '/uploads/solicitacoes/nao-existe.png', nome: 'x.png', ordem: 0 } as any);
});

after(async () => {
  server?.close();
  await new Promise((r) => setTimeout(r, 300)); // notificações assíncronas
  await sequelize.close();
  fs.rmSync(pasta, { recursive: true, force: true });
});

function chamar(quem: any, metodo: string, url: string, corpo?: Record<string, string> | FormData) {
  const usuario = { id: quem.id, nome: quem.nome, role: quem.role, municipio_id: quem.municipio_id, secretaria_id: quem.secretaria_id };
  return fetch(base + url, {
    method: metodo,
    redirect: 'manual',
    headers: { 'x-usuario': JSON.stringify(usuario) },
    body: corpo === undefined ? undefined : corpo instanceof FormData ? corpo : new URLSearchParams(corpo),
  });
}

const comArquivo = (campo: string) => {
  const f = new FormData();
  f.append(campo, new Blob(['x']), 'intruso.png');
  f.append('texto', 'intruso');
  f.append('link_publicacao', 'https://intruso.test');
  return f;
};

const retrato = async () => JSON.stringify([
  await m.Solicitacao.findByPk(sol.id, { raw: true }),
  await m.SolicitacaoComentario.findAll({ raw: true }),
  await m.SolicitacaoImagem.findAll({ raw: true }),
]);
const arquivos = () => fs.readdirSync(uploads).sort();

// [método, sufixo, corpo, status esperado na recusa] — 302 = redireciona para a lista.
const rotasProtegidas = (): [string, string, (() => Record<string, string> | FormData) | undefined, number][] => [
  ['GET', '', undefined, 302],
  ['GET', '/comentarios', undefined, 403],
  ['GET', '/editar', undefined, 302],
  ['POST', '/editar', () => ({ titulo: 'invadido', descricao: 'x', tipo_midia: 'Nota' }), 302],
  ['POST', '/status', () => ({ status: 'cancelado' }), 403],
  ['POST', '/material', () => comArquivo('arte_final'), 403],
  ['POST', '/concluir', () => comArquivo('arte_final'), 403],
  ['POST', '/comentarios', () => comArquivo('arquivo'), 302],
  ['POST', '/aprovar', () => ({}), 302],
  ['POST', '/revisao', () => ({ texto: 'intruso' }), 302],
  ['POST', `/imagens/${imagem.id}/excluir`, () => ({}), 403],
  ['POST', '/excluir', () => ({}), 403],
];

async function esperarRecusa(quem: any, pular: string[] = []) {
  const antes = await retrato();
  const arquivosAntes = arquivos();
  for (const [metodo, sufixo, corpo, status] of rotasProtegidas()) {
    if (pular.includes(sufixo)) continue;
    const r = await chamar(quem, metodo, `/${sol.id}${sufixo}`, corpo?.());
    const rotulo = `${quem.nome} ${metodo} ${sufixo}`;
    assert.equal(r.status, status, rotulo);
    if (status === 302) assert.equal(r.headers.get('location'), '/solicitacoes', rotulo);
    else assert.ok(!(await r.text()).includes('Pedido do Alfa'), rotulo);
  }
  assert.equal(await retrato(), antes, `${quem.nome} não deveria ter alterado nada`);
  assert.deepEqual(arquivos(), arquivosAntes, 'uploads recusados devem ser apagados');
}

test('admin e secom de outro município não acessam nenhuma rota', async () => {
  await esperarRecusa(adminB);
  await esperarRecusa(secomB);
});

test('secretaria não acessa chamado de outra secretaria', async () => {
  await esperarRecusa(outraA);
  await esperarRecusa({ ...donoA.toJSON(), municipio_id: b.id });
});

test('solicitação inexistente é recusada', async () => {
  assert.equal((await chamar(adminA, 'POST', '/9999/status', { status: 'aprovado' })).status, 404);
  assert.equal((await chamar(adminA, 'GET', '/9999/comentarios')).status, 404);
});

test('quem é do município continua acessando', async () => {
  for (const quem of [adminA, secomA, donoA, superU]) {
    assert.equal((await chamar(quem, 'GET', `/${sol.id}`)).status, 200, quem.nome);
    assert.equal((await chamar(quem, 'GET', `/${sol.id}/editar`)).status, 200, quem.nome);
    assert.equal((await chamar(quem, 'GET', `/${sol.id}/comentarios`)).status, 200, quem.nome);
  }
  assert.equal((await chamar(secomA, 'POST', `/${sol.id}/status`, { status: 'produção' })).status, 200);
  assert.equal((await chamar(donoA, 'POST', `/${sol.id}/revisao`, { texto: 'ajustar' })).headers.get('location'), `/solicitacoes/${sol.id}#feed`);
  assert.equal((await chamar(superU, 'POST', `/${sol.id}/concluir`, {})).status, 200);
});

test('editar não move o chamado para secretaria de outro município', async () => {
  const corpo = { titulo: 'Pedido do Alfa', descricao: 'x', tipo_midia: 'Nota' };
  for (const secretaria_id of [String(secB.id), '9999']) {
    assert.equal((await chamar(adminA, 'POST', `/${sol.id}/editar`, { ...corpo, secretaria_id })).status, 403);
  }
  await sol.reload();
  assert.deepEqual([sol.secretaria_id, sol.municipio_id], [secA.id, a.id]);

  await chamar(adminA, 'POST', `/${sol.id}/editar`, { ...corpo, secretaria_id: String(secA2.id) });
  await sol.reload();
  assert.equal(sol.secretaria_id, secA2.id);

  await chamar(superU, 'POST', `/${sol.id}/editar`, { ...corpo, secretaria_id: String(secB.id) });
  await sol.reload();
  assert.deepEqual([sol.secretaria_id, sol.municipio_id], [secB.id, b.id]);
});

test('avisos por perfil ficam no município', async () => {
  const { default: Notificacao } = await import('../src/database/models/Notificacao.ts');
  const avisados = async () => (await Notificacao.findAll() as any[]).map((n) => n.user_id).sort((x, y) => x - y);
  const enviar = async (roles: string[], mid: number | null) => {
    await Notificacao.destroy({ where: {} });
    await notificarRole(roles, { titulo: 't' }, mid);
    return avisados();
  };
  await new Promise((r) => setTimeout(r, 300)); // avisos dos testes anteriores
  assert.deepEqual(await enviar(['admin', 'secom'], a.id), [adminA.id, secomA.id]);
  assert.deepEqual(await enviar(['admin', 'secom'], b.id), [adminB.id, secomB.id]);
  assert.deepEqual(await enviar(['admin', 'secom'], null), []);
  assert.deepEqual(await enviar(['super_admin'], b.id), [superU.id]);

  // Pela rota: comentário da secretaria avisa só a equipe do município do chamado.
  await sol.update({ secretaria_id: secA.id, municipio_id: a.id });
  await Notificacao.destroy({ where: {} });
  await chamar(donoA, 'POST', `/${sol.id}/comentarios`, { texto: 'olá' });
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(await avisados(), [adminA.id, secomA.id]);
});
