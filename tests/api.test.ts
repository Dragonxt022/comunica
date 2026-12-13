// Testes da API /api/v1. Usam um SQLite temporário — nunca o banco configurado no .env.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'comunica-api-'));
// Definidas antes de qualquer import do app: o dotenv não sobrescreve o que já existe.
Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_DIALECT: 'sqlite',
  DB_STORAGE: path.join(pasta, 'teste.sqlite'),
  API_KEY: '',
  API_KEY_MUNICIPIO_ID: '',
  API_LIMITE_FALHAS: '1000',
  API_LIMITE_POR_MINUTO: '1000',
});

const { default: express } = await import('express');
const { default: sequelize } = await import('../src/config/database.ts');
const m = await import('../src/database/models/index.ts');
const { criarIntegracao, prepararEsquemaIntegracoes, PERMISSOES } = await import('../src/lib/integracoes.ts');
const { default: apiRoutes } = await import('../src/modules/api/routes.ts');
const { updateStatus: statusDaTela } = await import('../src/modules/solicitacoes/controller.ts');
const admin = await import('../src/modules/admin/controller.ts');

let base = '';
let server: import('node:http').Server;
let a: any, b: any, secA: any, secB: any, pessoaA: any, pessoaB: any, solB: any;
let tokenA = '', tokenB = '', tokenLeitura = '';
let integracaoA: any;

before(async () => {
  await sequelize.sync();
  await prepararEsquemaIntegracoes();
  await prepararEsquemaIntegracoes(); // idempotente, como em um segundo boot

  a = await m.Municipio.create({ nome: 'Alfa', slug: 'alfa', estado: 'RO' });
  b = await m.Municipio.create({ nome: 'Beta', slug: 'beta', estado: 'RO' });
  secA = await m.Secretaria.create({ nome: 'Saúde A', slug: 'saude-a', municipio_id: a.id });
  secB = await m.Secretaria.create({ nome: 'Saúde B', slug: 'saude-b', municipio_id: b.id });
  const pessoa = (nome: string, mid: number) =>
    m.User.create({ nome, email: `${nome}@exemplo.test`, senha_hash: 'x', role: 'secom', ativo: true, municipio_id: mid });
  pessoaA = await pessoa('ana', a.id);
  pessoaB = await pessoa('bia', b.id);
  solB = await m.Solicitacao.create({
    titulo: 'Segredo do Beta', descricao: 'x', tipo_midia: 'Nota', secretaria_id: secB.id, criado_por: pessoaB.id, municipio_id: b.id,
  });
  await m.Evento.create({
    titulo: 'Evento Beta', descricao: 'x', local: 'x', tipo: 'Outros', data_inicio: new Date(), data_fim: new Date(),
    secretaria_id: secB.id, criado_por: pessoaB.id, municipio_id: b.id,
  } as any);

  const todas = [...PERMISSOES];
  ({ token: tokenA, integracao: integracaoA } = await criarIntegracao({ nome: 'Assistente A', municipioId: a.id, permissoes: todas }));
  ({ token: tokenB } = await criarIntegracao({ nome: 'Assistente B', municipioId: b.id, permissoes: todas }));
  ({ token: tokenLeitura } = await criarIntegracao({ nome: 'Só leitura', municipioId: a.id, permissoes: ['solicitacoes:ler'] }));

  const app = express();
  app.use(express.json());
  app.use('/api/v1', apiRoutes);
  await new Promise<void>((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
});

after(async () => {
  server?.close();
  await new Promise((r) => setTimeout(r, 200)); // notificações assíncronas
  await sequelize.close();
  fs.rmSync(pasta, { recursive: true, force: true });
});

async function api(token: string | null, metodo: string, url: string, corpo?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + url, {
    method: metodo,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: corpo === undefined ? undefined : typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
  });
  return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}

const pedido = (extra: Record<string, unknown> = {}) => ({
  titulo: 'Campanha de vacinação', descricao: 'Arte para redes\nsegunda linha', secretaria_id: secA.id, tipo_midia: 'Arte Gráfica', ...extra,
});
const criar = (chave: string, extra: Record<string, unknown> = {}, token = tokenA) =>
  api(token, 'POST', '/solicitacoes', pedido(extra), { 'Idempotency-Key': chave });

// ── Autenticação e permissões ──────────────────────────────────────────────

test('recusa sem credencial, com credencial falsa ou com segredo adulterado', async () => {
  assert.equal((await api(null, 'GET', '/solicitacoes')).status, 401);
  assert.equal((await api('qualquer-coisa', 'GET', '/solicitacoes')).status, 401);
  const adulterado = tokenA.slice(0, -2) + (tokenA.endsWith('AA') ? 'BB' : 'AA');
  assert.equal((await api(adulterado, 'GET', '/solicitacoes')).status, 401);
});

test('o token não é gravado no banco', async () => {
  const dump = JSON.stringify([
    await m.Integracao.findAll({ raw: true }),
    await m.Auditoria.findAll({ raw: true }),
    await m.User.findAll({ raw: true }),
  ]);
  for (const t of [tokenA, tokenB, tokenLeitura]) assert.ok(!dump.includes(t.slice(17)));
});

test('cada ação exige a sua permissão', async () => {
  assert.equal((await api(tokenLeitura, 'GET', '/solicitacoes')).status, 200);
  assert.equal((await api(tokenLeitura, 'GET', '/secretarias')).status, 403);
  assert.equal((await api(tokenLeitura, 'GET', '/eventos')).status, 403);
  assert.equal((await criar('leitura-0001', {}, tokenLeitura)).status, 403);
  assert.equal((await api(tokenLeitura, 'PATCH', `/solicitacoes/${solB.id}/status`, { status: 'aprovado' })).status, 403);
  assert.ok(await m.Auditoria.findOne({ where: { acao: 'api:negado:solicitacoes:criar' } }));
});

test('credencial revogada, expirada ou de município inativo deixa de funcionar', async () => {
  const nova = () => criarIntegracao({ nome: 'temp', municipioId: a.id, permissoes: ['solicitacoes:ler'] });
  const r = await nova();
  assert.equal((await api(r.token, 'GET', '/solicitacoes')).status, 200);
  await r.integracao.update({ revogada_em: new Date() });
  assert.equal((await api(r.token, 'GET', '/solicitacoes')).status, 401);

  const e = await nova();
  await e.integracao.update({ expira_em: new Date(Date.now() - 1000) });
  assert.equal((await api(e.token, 'GET', '/solicitacoes')).status, 401);

  await m.Municipio.update({ ativo: false }, { where: { id: a.id } });
  assert.equal((await api(tokenA, 'GET', '/solicitacoes')).status, 403);
  await m.Municipio.update({ ativo: true }, { where: { id: a.id } });
});

test('rejeita permissões desconhecidas e município inexistente', async () => {
  await assert.rejects(criarIntegracao({ nome: 'x', municipioId: a.id, permissoes: ['tudo'] }), /Permissões inválidas/);
  await assert.rejects(criarIntegracao({ nome: 'x', municipioId: 9999, permissoes: ['eventos:ler'] }), /Município/);
});

// ── Isolamento entre municípios ────────────────────────────────────────────

test('listagens mostram só o município da credencial, ignorando o que o cliente enviar', async () => {
  const mun = await api(tokenA, 'GET', `/municipios?municipio_id=${b.id}`);
  assert.deepEqual(mun.body.data.map((x: any) => x.nome), ['Alfa']);
  const secs = await api(tokenA, 'GET', `/secretarias?municipio_id=${b.id}`);
  assert.deepEqual(secs.body.data.map((x: any) => x.nome), ['Saúde A']);
  for (const q of ['', `?municipio_id=${b.id}`, `?secretaria_id=${secB.id}`, '?q=Segredo']) {
    const r = await api(tokenA, 'GET', `/solicitacoes${q}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.data.every((s: any) => s.titulo !== 'Segredo do Beta'), q);
  }
  assert.equal((await api(tokenA, 'GET', '/eventos')).body.total, 0);
  assert.equal((await api(tokenB, 'GET', '/eventos')).body.total, 1);
});

test('não consulta, altera nem cria em outro município', async () => {
  assert.equal((await api(tokenA, 'GET', `/solicitacoes/${solB.id}`)).status, 404);
  assert.equal((await api(tokenA, 'PATCH', `/solicitacoes/${solB.id}/status`, { status: 'cancelado' })).status, 404);
  const r = await criar('outro-mun-1', { secretaria_id: secB.id, municipio_id: b.id });
  assert.equal(r.status, 404);
  await solB.reload();
  assert.equal(solB.status, 'pendente');
  assert.equal(await m.Solicitacao.count({ where: { municipio_id: b.id } }), 1);
});

test('solicitação com município e secretaria divergentes não aparece para ninguém', async () => {
  const torta = await m.Solicitacao.create({
    titulo: 'Inconsistente', descricao: 'x', tipo_midia: 'Nota', secretaria_id: secB.id, criado_por: pessoaB.id, municipio_id: a.id,
  }) as any;
  assert.equal((await api(tokenA, 'GET', `/solicitacoes/${torta.id}`)).status, 404);
  assert.equal((await api(tokenB, 'GET', `/solicitacoes/${torta.id}`)).status, 404);
  await torta.destroy();
});

// ── Criação, histórico e auditoria ─────────────────────────────────────────

test('cria, atribui à integração e avisa só a equipe do município', async () => {
  const r = await criar('criacao-0001', { criado_por: pessoaB.id, municipio_id: b.id, status: 'finalizado' });
  assert.equal(r.status, 201);
  assert.equal(r.body.resultado, 'criada');
  assert.equal(r.body.status, 'pendente');

  const sol: any = await m.Solicitacao.findByPk(r.body.numero);
  assert.equal(sol.municipio_id, a.id);
  const autor: any = await m.User.findByPk(sol.criado_por);
  assert.equal(autor.id, integracaoA.usuario_id);
  assert.equal(autor.ativo, false);

  const detalhe = await api(tokenA, 'GET', `/solicitacoes/${r.body.numero}`);
  assert.equal(detalhe.body.descricao, 'Arte para redes\nsegunda linha');
  assert.equal(detalhe.body.historico.length, 1);
  assert.deepEqual(detalhe.body.historico[0].autor, { nome: 'Integração: Assistente A', tipo: 'integracao' });

  const audit: any = await m.Auditoria.findOne({ where: { acao: 'api:solicitacao.criar', entidade_id: r.body.numero } });
  assert.equal(audit.integracao_id, integracaoA.id);
  assert.equal(audit.user_id, null);

  await new Promise((ok) => setTimeout(ok, 300));
  const { default: Notificacao } = await import('../src/database/models/Notificacao.ts');
  const avisados = (await Notificacao.findAll() as any[]).map((n) => n.user_id);
  assert.ok(avisados.includes(pessoaA.id));
  assert.ok(!avisados.includes(pessoaB.id));
});

test('valida os campos e sanitiza a descrição', async () => {
  const casos: Record<string, unknown>[] = [
    { titulo: '' }, { titulo: '</script><script>x()' }, { tipo_midia: 'Outdoor' }, { prioridade: 'urgente' },
    { prazo: '2026-02-30' }, { prazo: 'amanhã' }, { secretaria_id: 'abc' }, { titulo: { $ne: 1 } },
  ];
  for (const [i, c] of casos.entries()) assert.equal((await criar(`invalido-${i}-xx`, c)).status, 400, JSON.stringify(c));
  assert.equal((await api(tokenA, 'POST', '/solicitacoes', pedido())).body.codigo, 'idempotency_key_obrigatoria');
  const json = await api(tokenA, 'POST', '/solicitacoes', '{quebrado');
  assert.equal(json.status, 400);
  assert.equal(json.body.resultado, 'erro');

  const r = await criar('sanitiza-0001', { descricao: '<p>oi</p><script>alert(1)</script>' });
  const sol: any = await m.Solicitacao.findByPk(r.body.numero);
  assert.equal(sol.descricao, '<p>oi</p>');
});

// ── Duplicidade ────────────────────────────────────────────────────────────

test('repetir a criação devolve o mesmo número; conteúdo diferente dá conflito', async () => {
  const antes = await m.Solicitacao.count();
  const primeira = await criar('repetida-0001');
  const segunda = await criar('repetida-0001');
  assert.equal(segunda.status, 200);
  assert.equal(segunda.body.resultado, 'repetida');
  assert.equal(segunda.body.numero, primeira.body.numero);
  assert.equal(segunda.headers.get('idempotency-replayed'), 'true');
  assert.equal((await criar('repetida-0001', { titulo: 'Outro' })).status, 409);
  assert.equal(await m.Solicitacao.count(), antes + 1);
});

test('tentativas simultâneas criam uma única solicitação', async () => {
  const antes = await m.Solicitacao.count();
  const rs = await Promise.all(Array.from({ length: 10 }, () => criar('simultanea-0001')));
  assert.equal(new Set(rs.map((r) => r.body.numero)).size, 1);
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
  assert.equal(rs.filter((r) => r.body.resultado === 'repetida').length, 9);
  assert.equal(await m.Solicitacao.count(), antes + 1);
});

test('a mesma chave é independente entre integrações e não recria o que foi excluído', async () => {
  const x = await criar('compartilhada-1');
  const y = await criar('compartilhada-1', { secretaria_id: secB.id }, tokenB);
  assert.equal(y.status, 201);
  assert.notEqual(x.body.numero, y.body.numero);

  await m.Solicitacao.destroy({ where: { id: x.body.numero } });
  const z = await criar('compartilhada-1');
  assert.equal(z.body.resultado, 'repetida');
  assert.equal(z.body.status, 'excluida');
  assert.equal(await m.Solicitacao.findByPk(x.body.numero), null);
});

test('o banco impede chave repetida mesmo fora da fila do processo', async () => {
  const linha = { integracao_id: integracaoA.id, chave: 'unica-no-banco', corpo_hash: 'h', solicitacao_id: 1 };
  await m.IntegracaoRequisicao.create(linha);
  await assert.rejects(m.IntegracaoRequisicao.create(linha), { name: 'SequelizeUniqueConstraintError' });
});

// ── Status ─────────────────────────────────────────────────────────────────

test('muda o status com histórico e auditoria; repetir não duplica', async () => {
  const { body } = await criar('status-000001');
  const url = `/solicitacoes/${body.numero}/status`;
  const r = await api(tokenA, 'PATCH', url, { status: 'produção' });
  assert.deepEqual(
    [r.status, r.body.resultado, r.body.numero, r.body.status_anterior, r.body.status],
    [200, 'atualizada', body.numero, 'pendente', 'produção']
  );
  assert.equal((await api(tokenA, 'PATCH', url, { status: 'produção' })).body.resultado, 'sem_alteracao');
  assert.equal((await api(tokenA, 'PATCH', url, { status: 'arquivado' })).status, 400);

  const detalhe = await api(tokenA, 'GET', `/solicitacoes/${body.numero}`);
  assert.equal(detalhe.body.status, 'produção');
  assert.deepEqual(detalhe.body.historico.map((h: any) => h.texto), [
    'Chamado aberto pela integração "Assistente A".',
    'Status alterado para "produção"',
  ]);
  const audit: any = await m.Auditoria.findOne({ where: { acao: 'api:solicitacao.status:produção', entidade_id: body.numero } });
  assert.equal(audit.integracao_id, integracaoA.id);
  assert.equal(audit.user_id, null);
});

test('a tela continua mudando o status como antes', async () => {
  const resposta: any = {};
  const res: any = { status: (c: number) => (resposta.status = c, res), json: (j: unknown) => (resposta.body = j, res) };
  const req: any = { session: { user: { id: pessoaB.id, nome: 'bia', role: 'secom', municipio_id: b.id } }, params: { id: String(solB.id) }, body: { status: 'aprovado' } };
  await statusDaTela(req, res);
  assert.deepEqual(resposta.body, { ok: true });
  await solB.reload();
  assert.equal(solB.status, 'aprovado');
  const h: any = await m.SolicitacaoComentario.findOne({ where: { solicitacao_id: solB.id } });
  assert.equal(h.autor_id, pessoaB.id);
});

// ── Filtros e paginação ────────────────────────────────────────────────────

test('filtra e pagina', async () => {
  const p1 = await api(tokenA, 'GET', '/solicitacoes?limit=2');
  const p2 = await api(tokenA, 'GET', '/solicitacoes?limit=2&pagina=2');
  assert.equal(p1.body.total, 2);
  assert.ok(p1.body.paginacao.total_registros > 2);
  assert.ok(p1.body.data.every((s: any) => !p2.body.data.some((o: any) => o.id === s.id)));
  const f = await api(tokenA, 'GET', '/solicitacoes?status=produção'.replace('ç', '%C3%A7').replace('ã', '%C3%A3'));
  assert.ok(f.body.data.length >= 1 && f.body.data.every((s: any) => s.status === 'produção'));
  assert.equal((await api(tokenA, 'GET', '/solicitacoes?criado_de=2999-01-01')).body.total, 0);
  assert.equal((await api(tokenA, 'GET', '/solicitacoes?pagina=-1')).status, 400);
  assert.equal((await api(tokenA, 'GET', '/solicitacoes?status=a&status=b')).status, 400);
});

// ── Compatibilidade com a chave antiga ─────────────────────────────────────

test('API_KEY antiga segue o contrato anterior, restrita a um município', async () => {
  const chave = 'chave-antiga-de-teste';
  process.env.API_KEY = chave;
  try {
    // Dois municípios ativos e nenhum configurado: não escolhe por conta própria.
    assert.equal((await api(chave, 'GET', '/solicitacoes')).status, 503);

    process.env.API_KEY_MUNICIPIO_ID = String(a.id);
    const res = await fetch(`${base}/solicitacoes`, { headers: { 'x-api-key': chave } });
    const lista: any = await res.json();
    assert.equal(res.status, 200);
    assert.ok(lista.total === lista.data.length && lista.data.every((s: any) => s.secretaria.nome === 'Saúde A'));

    // Sem Idempotency-Key, prioridade desconhecida vira "media" — como antes.
    const criada = await api(chave, 'POST', '/solicitacoes', pedido({ prioridade: 'urgente', tipo_midia: 'Banner' }));
    assert.equal(criada.status, 201);
    for (const campo of ['id', 'titulo', 'status', 'secretaria', 'criado_em']) assert.ok(campo in criada.body, campo);
    const sol: any = await m.Solicitacao.findByPk(criada.body.id, { include: [{ model: m.User, as: 'autor' }] });
    assert.equal(sol.prioridade, 'media');
    assert.equal(sol.municipio_id, a.id);
    assert.equal(sol.autor.nome, 'Integração: chave legada (API_KEY)');

    assert.equal((await api(chave, 'PATCH', `/solicitacoes/${sol.id}/status`, { status: 'aprovado' })).status, 403);

    // Com um único município ativo, funciona sem configuração nova.
    process.env.API_KEY_MUNICIPIO_ID = '';
    await m.Municipio.update({ ativo: false }, { where: { id: b.id } });
    assert.equal((await api(chave, 'GET', '/eventos')).status, 200);
    await m.Municipio.update({ ativo: true }, { where: { id: b.id } });
  } finally {
    process.env.API_KEY = '';
    process.env.API_KEY_MUNICIPIO_ID = '';
  }
});

// ── Usuários técnicos e limites ────────────────────────────────────────────

test('usuários técnicos não podem ser ativados, editados nem excluídos pela tela', async () => {
  const id = String(integracaoA.usuario_id);
  const res: any = { redirect: () => {}, status: () => res, send: () => {}, render: () => {} };
  const req: any = { params: { id }, body: { nome: 'x', email: 'x@exemplo.test', role: 'admin', ativo: 'on', senha: 'senha123' }, session: { user: { role: 'super_admin' } } };
  await admin.toggleUsuarioAtivo(req, res);
  await admin.updateUsuario(req, res);
  await admin.destroyUsuario(req, res);
  const u: any = await m.User.findByPk(Number(id));
  assert.equal(u.ativo, false);
  assert.equal(u.role, 'secretaria');
});

test('bloqueia excesso de tentativas com chave errada', async () => {
  process.env.API_LIMITE_FALHAS = '1';
  try {
    await api('errada', 'GET', '/solicitacoes');
    assert.equal((await api('errada', 'GET', '/solicitacoes')).status, 429);
  } finally {
    process.env.API_LIMITE_FALHAS = '1000';
  }
});
