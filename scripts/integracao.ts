// Gerencia credenciais da API. Uso: npm run integracao -- <municipios|listar|criar|revogar> [opções]
import { parseArgs } from 'node:util';
import dotenv from 'dotenv';
dotenv.config();

const { default: sequelize } = await import('../src/config/database.ts');
const { Integracao, Municipio } = await import('../src/database/models/index.ts');
const { criarIntegracao, prepararEsquemaIntegracoes, PERMISSOES } = await import('../src/lib/integracoes.ts');

const AJUDA = `Uso:
  npm run integracao -- municipios
  npm run integracao -- listar
  npm run integracao -- criar --nome "Assistente" --municipio 1 --permissoes solicitacoes:ler,solicitacoes:criar [--expira AAAA-MM-DD]
  npm run integracao -- revogar --id 3

Permissões: ${PERMISSOES.join(', ')}`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      nome: { type: 'string' },
      municipio: { type: 'string' },
      permissoes: { type: 'string' },
      expira: { type: 'string' },
      id: { type: 'string' },
    },
  });
  const comando = positionals[0];

  if (comando === 'municipios') {
    for (const m of (await Municipio.findAll({ order: [['id', 'ASC']] })) as any[]) console.log(`${m.id}\t${m.nome}/${m.estado}`);
  } else if (comando === 'listar') {
    await prepararEsquemaIntegracoes();
    for (const i of await Integracao.findAll({ order: [['id', 'ASC']] })) {
      const situacao = i.revogada_em ? 'revogada' : i.expira_em && i.expira_em <= new Date() ? 'expirada' : 'ativa';
      console.log(`${i.id}\t${situacao}\tmunicípio ${i.municipio_id}\t${i.nome}\t${JSON.parse(i.permissoes).join(',')}\túltimo uso: ${i.ultimo_uso_em?.toISOString() ?? 'nunca'}`);
    }
  } else if (comando === 'criar') {
    await prepararEsquemaIntegracoes();
    const { integracao, token } = await criarIntegracao({
      nome: values.nome ?? '',
      municipioId: Number(values.municipio),
      permissoes: (values.permissoes ?? '').split(',').map((p) => p.trim()).filter(Boolean),
      expiraEm: values.expira ? new Date(`${values.expira}T23:59:59`) : null,
    });
    console.log(`Credencial ${integracao.id} criada. Guarde o token agora — ele não será exibido novamente:\n\n${token}\n`);
  } else if (comando === 'revogar') {
    await prepararEsquemaIntegracoes();
    const i = await Integracao.findByPk(Number(values.id) || 0);
    if (!i) throw new Error('Credencial não encontrada.');
    await i.update({ revogada_em: i.revogada_em ?? new Date() });
    console.log(`Credencial ${i.id} (${i.nome}) revogada.`);
  } else {
    console.log(AJUDA);
  }
} catch (error: any) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
