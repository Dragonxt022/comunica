// Isolamento entre municípios nas rotas de eventos, planejamento e no store de solicitações.
// SQLite temporário — nunca o banco do .env.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'comunica-iso-rotas-'));
// Definidas antes de qualquer import do app: o dotenv não sobrescreve o que já existe.
Object.assign(process.env, { NODE_ENV: 'test', DB_DIALECT: 'sqlite', DB_STORAGE: path.join(pasta, 'teste.sqlite') });

const { default: express } = await import('express');
const { default: sequelize } = await import('../src/config/database.ts');
const m = await import('../src/database/models/index.ts');
const { default: IndicadorMeta } = await import('../src/database/models/IndicadorMeta.ts');
const { default: solicitacoes } = await import('../src/modules/solicitacoes/routes.ts');
const { default: eventos } = await import('../src/modules/eventos/routes.ts');
const { default: planejamento } = await import('../src/modules/planejamento/routes.ts');

let base = '';
let server: import('node:http').Server;
let a: any, b: any, secA: any, secA2: any, secB: any;
let adminA: any, adminB: any, donoA: any, outraA: any, superU: any;
let plano: any, planoB: any, acao: any, indicador: any, evento: any, sol: any;

before(async () => {
  await sequelize.sync();
  a = await m.Municipio.create({ nome: 'Alfa', slug: 'alfa', estado: 'RO' });
  b = await m.Municipio.create({ nome: 'Beta', slug: 'beta', estado: 'RO' });
  const sec = (nome: string, mid: number) => m.Secretaria.create({ nome, slug: nome, municipio_id: mid });
  [secA, secA2, secB] = [await sec('saude-a', a.id), await sec('obras-a', a.id), await sec('saude-b', b.id)];
  const pessoa = (nome: string, role: string, mid: number, secretaria_id: number | null = null) =>
    m.User.create({ nome, email: `${nome}@exemplo.test`, senha_hash: 'x', role, ativo: true, municipio_id: mid, secretaria_id } as any);
  adminA = await pessoa('admin-a', 'admin', a.id);
  adminB = await pessoa('admin-b', 'admin', b.id);
  donoA = await pessoa('dono-a', 'secretaria', a.id, secA.id);
  outraA = await pessoa('outra-a', 'secretaria', a.id, secA2.id);
  superU = await pessoa('super', 'super_admin', a.id);

  const novoPlano = (secretaria: any, quem: any) => m.PlanoAcao.create({
    titulo: `Plano ${secretaria.nome}`, periodo_inicio: '2026-01-01', periodo_fim: '2026-12-31',
    secretaria_id: secretaria.id, municipio_id: secretaria.municipio_id, criado_por: quem.id,
  });
  plano = await novoPlano(secA, adminA);
  planoB = await novoPlano(secB, adminB);
  acao = await m.AcaoPlanejamento.create({ titulo: 'Ação do Alfa', plano_id: plano.id });
  indicador = await IndicadorMeta.create({ indicador: 'Meta', valor_meta: 10, valor_atual: 1, plano_id: plano.id });
  evento = await m.Evento.create({
    titulo: 'Evento do Alfa', descricao: 'x', local: 'x', tipo: 'Outros', status: 'cancelado',
    data_inicio: '2027-01-10T10:00', data_fim: '2027-01-10T11:00',
    secretaria_id: secA.id, criado_por: donoA.id, municipio_id: a.id,
  } as any);
  sol = await m.Solicitacao.create({
    titulo: 'Pedido do Alfa', descricao: 'x', tipo_midia: 'Nota', secretaria_id: secA.id, criado_por: donoA.id, municipio_id: a.id,
  });

  const app = express();
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use((req: any, res: any, next) => {
    req.session = { user: JSON.parse(String(req.headers['x-usuario'])) };
    res.render = (view: string) => res.send(view);
    res.locals.config = {};
    next();
  });
  app.use('/solicitacoes', solicitacoes);
  app.use('/eventos', eventos);
  app.use('/planejamento', planejamento);
  await new Promise<void>((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  await new Promise((r) => setTimeout(r, 300)); // notificações assíncronas
  await sequelize.close();
  fs.rmSync(pasta, { recursive: true, force: true });
});

type Corpo = Record<string, string> | FormData;
function chamar(quem: any, metodo: string, url: string, corpo?: Corpo) {
  const usuario = { id: quem.id, nome: quem.nome, role: quem.role, municipio_id: quem.municipio_id, secretaria_id: quem.secretaria_id };
  return fetch(base + url, {
    method: metodo,
    redirect: 'manual',
    headers: { 'x-usuario': JSON.stringify(usuario) },
    body: corpo === undefined ? undefined : corpo instanceof FormData ? corpo : new URLSearchParams(corpo),
  });
}

const retrato = async () => JSON.stringify(await Promise.all(
  [m.PlanoAcao, m.AcaoPlanejamento, IndicadorMeta, m.Evento, m.EventoResponsavel, m.Solicitacao, m.SolicitacaoComentario]
    .map((modelo: any) => modelo.findAll({ raw: true })),
));

const uploads = () => fs.readdirSync(path.join(process.cwd(), 'public', 'uploads'), { recursive: true })
  .map(String).filter((f) => path.basename(f).startsWith('capa-')).sort();

const comCapa = (campos: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(campos)) f.append(k, v);
  f.append('capa', new Blob(['x'], { type: 'image/png' }), 'intruso.png');
  return f;
};

const dadosEvento = (extra: Record<string, string> = {}) => ({
  titulo: 'Novo', descricao: 'x', local: 'x', tipo: 'Outros',
  data_inicio: '2027-02-01T10:00', data_fim: '2027-02-01T11:00', ...extra,
});

// [método, url, corpo, recusa] — número = status JSON; texto = destino do redirecionamento.
type Rota = [string, string, (() => Corpo) | undefined, number | string];

const rotasEvento = (): Rota[] => [
  ['GET', `/eventos/${evento.id}/editar`, undefined, '/eventos'],
  ['POST', `/eventos/${evento.id}`, () => comCapa(dadosEvento({ titulo: 'invadido' })), '/eventos'],
  ['POST', `/eventos/${evento.id}/status`, () => ({ status: 'publicado' }), 403],
  ['POST', `/eventos/${evento.id}/arquivar`, () => ({}), 403],
  ['POST', `/eventos/${evento.id}/remover-capa`, () => ({}), 403],
  ['POST', `/eventos/${evento.id}/excluir`, () => ({}), 403],
];

const rotasPlano = (): Rota[] => {
  const p = `/planejamento/${plano.id}`;
  const ac = `${p}/acoes/${acao.id}`;
  const ind = `${p}/indicadores/${indicador.id}`;
  const texto = () => ({ titulo: 'invadido', indicador: 'invadido', valor_meta: '1', valor_atual: '9', status: 'cancelado' });
  return [
    ['GET', p, undefined, '/planejamento'],
    ['GET', `${p}/imprimir`, undefined, '/planejamento'],
    ['GET', `${p}/editar`, undefined, '/planejamento'],
    ['POST', `${p}/editar`, texto, '/planejamento'],
    ['POST', `${p}/excluir`, texto, 403],
    ['GET', `${p}/acoes/nova`, undefined, '/planejamento'],
    ['GET', `${ac}/editar`, undefined, '/planejamento'],
    ['POST', `${p}/acoes`, texto, '/planejamento'],
    ['POST', `${ac}/editar`, texto, '/planejamento'],
    ['POST', `${ac}/excluir`, texto, '/planejamento'],
    ['POST', `${ac}/status`, texto, 403],
    ['POST', `${ac}/desvincular-evento`, texto, 403],
    ['GET', `${p}/indicadores/novo`, undefined, '/planejamento'],
    ['GET', `${ind}/editar`, undefined, '/planejamento'],
    ['POST', `${p}/indicadores`, texto, '/planejamento'],
    ['POST', `${ind}/editar`, texto, '/planejamento'],
    ['POST', `${ind}/valor`, texto, 403],
    ['POST', `${ind}/excluir`, texto, '/planejamento'],
  ];
};

async function esperarRecusa(quem: any, rotas: Rota[]) {
  const antes = await retrato();
  const capas = uploads();
  for (const [metodo, url, corpo, recusa] of rotas) {
    const r = await chamar(quem, metodo, url, corpo?.());
    const rotulo = `${quem.nome} ${metodo} ${url}`;
    if (typeof recusa === 'number') assert.equal(r.status, recusa, rotulo);
    else assert.deepEqual([r.status, r.headers.get('location')], [302, recusa], rotulo);
  }
  assert.equal(await retrato(), antes, `${quem.nome} não deveria ter alterado nada`);
  assert.deepEqual(uploads(), capas, 'uploads recusados devem ser apagados');
}

test('outro município e outra secretaria não acessam eventos nem planos', async () => {
  for (const quem of [adminB, outraA]) await esperarRecusa(quem, [...rotasEvento(), ...rotasPlano()]);
});

test('ação e indicador de outro plano não passam pela URL do próprio plano', async () => {
  const p = `/planejamento/${planoB.id}`;
  const corpo = () => ({ titulo: 'invadido', indicador: 'invadido', valor_meta: '1', valor_atual: '9', status: 'cancelado' });
  await esperarRecusa(adminB, [
    ['GET', `${p}/acoes/${acao.id}/editar`, undefined, p],
    ['POST', `${p}/acoes/${acao.id}/editar`, corpo, '/planejamento'],
    ['POST', `${p}/acoes/${acao.id}/excluir`, corpo, '/planejamento'],
    ['POST', `${p}/acoes/${acao.id}/status`, corpo, 404],
    ['POST', `${p}/acoes/${acao.id}/desvincular-evento`, corpo, 404],
    ['GET', `${p}/indicadores/${indicador.id}/editar`, undefined, p],
    ['POST', `${p}/indicadores/${indicador.id}/editar`, corpo, '/planejamento'],
    ['POST', `${p}/indicadores/${indicador.id}/valor`, corpo, 404],
    ['POST', `${p}/indicadores/${indicador.id}/excluir`, corpo, '/planejamento'],
  ]);
});

test('não cria nem move registros para secretaria, plano, ação ou solicitação de outro município', async () => {
  const antes = await retrato();
  const capas = uploads();
  const solic = (extra: Record<string, string>) => ({ titulo: 't', descricao: 'x', tipos_midia: 'Nota', secretaria_id: String(secB.id), ...extra });
  const tentativas: [string, Corpo][] = [
    ['/solicitacoes', solic({ secretaria_id: String(secA.id) })],
    ['/solicitacoes', solic({ secretaria_id: '9999' })],
    ['/solicitacoes', solic({ acao_id: String(acao.id) })],
    ['/solicitacoes', solic({ plano_id: String(plano.id) })],
    ['/solicitacoes', solic({ plano_id: String(planoB.id), acao_id: String(acao.id) })],
    ['/eventos', comCapa(dadosEvento({ secretaria_id: String(secA.id) }))],
    ['/eventos', comCapa(dadosEvento({ secretaria_id: String(secB.id), plano_id: String(plano.id) }))],
    ['/eventos', comCapa(dadosEvento({ secretaria_id: String(secB.id), plano_id: String(planoB.id), acao_id: String(acao.id) }))],
    ['/eventos', comCapa(dadosEvento({ secretaria_id: String(secB.id), solicitacao_id: String(sol.id) }))],
    ['/planejamento', { titulo: 't', periodo_inicio: '2026-01-01', periodo_fim: '2026-12-31', secretaria_id: String(secA.id) }],
    [`/planejamento/${planoB.id}/editar`, { titulo: 't', secretaria_id: String(secA.id) }],
  ];
  for (const [url, corpo] of tentativas) {
    assert.equal((await chamar(adminB, 'POST', url, corpo)).status, 403, `${url} ${JSON.stringify([...new URLSearchParams(corpo as any)])}`);
  }
  assert.equal(await retrato(), antes);
  assert.deepEqual(uploads(), capas);

  // A edição do evento também não aceita secretaria de outro município.
  const r = await chamar(adminA, 'POST', `/eventos/${evento.id}`, dadosEvento({ secretaria_id: String(secB.id) }));
  assert.equal(r.status, 403);
  assert.equal(await retrato(), antes);
});

test('responsáveis de outro município são descartados', async () => {
  await chamar(adminA, 'POST', `/eventos/${evento.id}`, {
    ...dadosEvento({ titulo: 'Evento do Alfa' }), 'responsaveis[0]': String(donoA.id), 'responsaveis[1]': String(adminB.id),
  });
  const ids = (await m.EventoResponsavel.findAll({ where: { evento_id: evento.id }, raw: true }) as any[]).map((r) => r.user_id);
  assert.deepEqual(ids, [donoA.id]);
});

test('quem é do município continua usando os vínculos e as rotas', async () => {
  const p = `/planejamento/${plano.id}`;
  for (const quem of [adminA, donoA, superU]) {
    for (const url of [p, `${p}/acoes/${acao.id}/editar`, `${p}/indicadores/${indicador.id}/editar`, `/eventos/${evento.id}/editar`]) {
      assert.equal((await chamar(quem, 'GET', url)).status, 200, `${quem.nome} ${url}`);
    }
  }
  assert.equal((await chamar(donoA, 'POST', `${p}/acoes/${acao.id}/status`, { status: 'em_andamento' })).status, 200);
  assert.equal((await chamar(adminA, 'POST', `${p}/indicadores/${indicador.id}/valor`, { valor_atual: '5' })).status, 200);

  let r = await chamar(donoA, 'POST', '/solicitacoes', { titulo: 'da ação', descricao: 'x', tipos_midia: 'Nota', acao_id: String(acao.id), plano_id: String(plano.id) });
  assert.equal(r.headers.get('location'), p);
  await acao.reload();
  assert.ok(acao.solicitacao_id);

  r = await chamar(adminA, 'POST', '/eventos', dadosEvento({ secretaria_id: String(secA.id), acao_id: String(acao.id), plano_id: String(plano.id) }));
  assert.equal(r.headers.get('location'), p);
  await acao.reload();
  assert.ok(acao.evento_id);

  r = await chamar(adminA, 'POST', '/eventos', dadosEvento({ secretaria_id: String(secA.id), solicitacao_id: String(sol.id) }));
  assert.equal(r.headers.get('location'), `/solicitacoes/${sol.id}`);
  assert.equal((await chamar(adminA, 'POST', `/eventos/${evento.id}/status`, { status: 'cancelado' })).status, 200);
  assert.equal((await chamar(adminA, 'POST', `/eventos/${evento.id}/excluir`, {})).status, 200);
});

test('super_admin cria e move plano levando o município da secretaria', async () => {
  const r = await chamar(superU, 'POST', '/planejamento', { titulo: 't', periodo_inicio: '2026-01-01', periodo_fim: '2026-12-31', secretaria_id: String(secB.id) });
  const id = Number(r.headers.get('location')!.split('/').pop());
  const novo: any = await m.PlanoAcao.findByPk(id);
  assert.equal(novo.municipio_id, b.id);
  await chamar(superU, 'POST', `/planejamento/${id}/editar`, { titulo: 't', periodo_inicio: '2026-01-01', periodo_fim: '2026-12-31', secretaria_id: String(secA.id) });
  await novo.reload();
  assert.equal(novo.municipio_id, a.id);
});
