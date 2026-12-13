// TZ vem do .env (configurado pelo setup.sh) — fallback para Brasília
process.env.TZ = process.env.TZ || 'America/Sao_Paulo';

import express from 'express';
import session from 'express-session';
import helmet from 'helmet';
import compression from 'compression';
import path from 'path';
import { fileURLToPath } from 'url';
import expressLayouts from 'express-ejs-layouts';
import dotenv from 'dotenv';
import sequelize from './src/config/database.ts';
import { Op } from 'sequelize';
import { User, Secretaria, Municipio, Auditoria, Configuracao, Evento, Solicitacao, SolicitacaoImagem, Release, FormularioTemplate, Inscricao, PlanoAcao, AcaoPlanejamento, IndicadorMeta, ImportacaoPlano, ChatConversa, ChatMensagem, ChatParticipante, ChatUserKey, ChatCategoria, IaPerfil, OliviaMensagem, ArtePaleta, ArteEstilo, ArteAtivo, ArteTemplate, ArteTemplateVariante, ArteGeracao, ArteGeracaoArquivo } from './src/database/models/index.ts';
import bcrypt from 'bcryptjs';
import authRoutes from './src/modules/auth/routes.ts';
import eventosRoutes from './src/modules/eventos/routes.ts';
import solicitacoesRoutes from './src/modules/solicitacoes/routes.ts';
import releasesRoutes from './src/modules/releases/routes.ts';
import adminRoutes from './src/modules/admin/routes.ts';
import relatoriosRoutes from './src/modules/relatorios/routes.ts';
import pushRoutes from './src/modules/push/routes.ts';
import notificacoesRoutes from './src/modules/notificacoes/routes.ts';
import bibliotecaRoutes from './src/modules/biblioteca/routes.ts';
import apiRoutes from './src/modules/api/routes.ts';
import { prepararEsquemaIntegracoes } from './src/lib/integracoes.ts';
import formulariosRoutes from './src/modules/formularios/routes.ts';
import inscricoesRoutes from './src/modules/inscricoes/routes.ts';
import inscricoesHubRoutes from './src/modules/inscricoes/hub.routes.ts';
import inscricaoPublicaRoutes from './src/modules/inscricao-publica/routes.ts';
import planejamentoRoutes from './src/modules/planejamento/routes.ts';
import publicacaoRoutes from './src/modules/publicacao/routes.ts';
import chatRoutes from './src/modules/chat/routes.ts';
import iaRoutes from './src/modules/ia/routes.ts';
import artesRoutes from './src/modules/artes/routes.ts';
import { seedArtes } from './src/lib/artes/defaults.ts';
import * as ImprensaController from './src/modules/imprensa/controller.ts';
import { isAuthenticated } from './src/middlewares/auth.middleware.ts';
import { sseBroker } from './src/lib/sse.ts';
import { getConfigCache, setConfigCache } from './src/lib/config-cache.ts';
import { sessionStore } from './src/lib/session-store.ts';
import { startWhatsapp } from './src/lib/whatsapp.ts';
import { STATUS_SOLICITACAO, STATUS_SOLICITACAO_MAP } from './src/lib/status-solicitacao.ts';
import { rotuloPerfil } from './src/lib/rotulo-perfil.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT: number = parseInt(process.env.PORT || '3000');

// Trust Proxy (Essential for sessions behind Cloud Run / Iframe proxy)
app.set('trust proxy', 1);

// Middlewares
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: {
    directives: {
      "default-src": ["'self'"],
      "script-src":      ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https://cdn.jsdelivr.net", "https://cdn.tailwindcss.com"],
      "script-src-attr": ["'unsafe-inline'"],
      "style-src": ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net", "https://fonts.googleapis.com", "https://cdn.tailwindcss.com"],
      "font-src": ["'self'", "https://fonts.gstatic.com"],
      "img-src": ["'self'", "data:", "blob:", "https://img.youtube.com", "https://i.ytimg.com"],
      "connect-src": ["'self'", "https://cdn.jsdelivr.net"],
      "frame-src": ["https://www.youtube.com", "https://www.youtube-nocookie.com"],
      "frame-ancestors": ["'self'"],
    },
  },
  xFrameOptions: false,
}));
app.use(compression());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret: process.env.SESSION_SECRET || 'default-secret-comunica',
  store: sessionStore,
  resave: false,
  saveUninitialized: false,
  proxy: true,
  name: 'comunica.sid',
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 1000 * 60 * 60 * 24,
    sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
  },
}));

sessionStore.sync();

// Template Engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'src/views'));
app.use(expressLayouts);
app.set('layout', 'layouts/main');

export const DEFAULT_STATUS_EVENTOS = [
  { key: 'em_planejamento', label: 'Em planejamento', cor: '#6366f1' },
  { key: 'em_producao',     label: 'Em produção',     cor: '#f59e0b' },
  { key: 'em_analise',      label: 'Em análise',      cor: '#3b82f6' },
  { key: 'concluido',       label: 'Concluído',        cor: '#10b981' },
  { key: 'publicado',       label: 'Publicado',        cor: '#059669' },
  { key: 'realizado',       label: 'Realizado',        cor: '#059669' },
  { key: 'cancelado',       label: 'Cancelado',        cor: '#ef4444' },
];

// Global Variables Middleware
app.use(async (req, res, next) => {
  res.locals.user = (req as any).session.user || null;
  res.locals.path = req.path;
  res.locals.rotuloPerfil = rotuloPerfil;
  res.locals.statusSolicitacao = STATUS_SOLICITACAO;
  res.locals.statusSolicitacaoMap = STATUS_SOLICITACAO_MAP;

  // Seletor de município para super_admin
  const sessionUser = (req as any).session.user;
  const rawMid = (req as any).session.activeMunicipioId;
  res.locals.activeMunicipioId = rawMid ? parseInt(String(rawMid), 10) : null;
  if (sessionUser && sessionUser.role === 'super_admin') {
    try {
      res.locals.municipiosNav = await Municipio.findAll({
        where: { ativo: true },
        order: [['nome', 'ASC']],
        attributes: ['id', 'nome'],
      });
    } catch {
      res.locals.municipiosNav = [];
    }
  } else {
    res.locals.municipiosNav = [];
  }

  const cached = getConfigCache();
  if (cached) {
    res.locals.config = cached.cfg;
    res.locals.statusEventos = cached.statusEventos;
    res.locals.metas = cached.metas;
  } else {
    try {
      const cfg = await Configuracao.findOne({ where: { id: 1 } });
      const statusEventos = cfg?.status_eventos
        ? JSON.parse(cfg.status_eventos as string)
        : DEFAULT_STATUS_EVENTOS;
      const metas = cfg?.metas_midia ? JSON.parse(cfg.metas_midia as string) : [];
      setConfigCache(cfg, statusEventos, metas);
      res.locals.config = cfg;
      res.locals.statusEventos = statusEventos;
      res.locals.metas = metas;
    } catch {
      res.locals.config = null;
      res.locals.statusEventos = DEFAULT_STATUS_EVENTOS;
      res.locals.metas = [];
    }
  }
  next();
});

// Seed Function
async function seed() {
  await sequelize.sync({ force: false });

  // Adiciona colunas novas sem recriar tabelas (SQLite não suporta ALTER bem via sync)
  const addCol = async (table: string, column: string, definition: string) => {
    try {
      await sequelize.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
    } catch (e: any) {
      if (!e.message?.toLowerCase().includes('duplicate column name')) throw e;
      // coluna já existe — sem ação necessária
    }
  };

  // ─── Multi-município: criar tabela e colunas ──────────────────────────────
  await Municipio.sync({ force: false });
  await addCol('municipios',          'ultimo_resumo_fila_em', 'DATETIME NULL');
  await addCol('municipios',          'logo', 'VARCHAR(500) NULL');
  await addCol('municipios',          'cabecalho', 'VARCHAR(255) NULL');
  await addCol('municipios',          'rodape', 'VARCHAR(255) NULL');
  await addCol('secretarias',         'municipio_id', 'INTEGER NULL');
  await addCol('users',               'municipio_id', 'INTEGER NULL');
  await addCol('eventos',             'municipio_id', 'INTEGER NULL');
  await addCol('solicitacoes',        'municipio_id', 'INTEGER NULL');
  await addCol('releases',            'municipio_id', 'INTEGER NULL');
  await addCol('planos_acao',         'municipio_id', 'INTEGER NULL');
  await addCol('formulario_templates','municipio_id', 'INTEGER NULL');
  await addCol('inscricoes',          'municipio_id', 'INTEGER NULL');

  // ─── Seed Cujubim e marcação de todos os dados existentes ────────────────
  let cujubim = await Municipio.findOne({ where: { slug: 'cujubim' } });
  if (!cujubim) {
    cujubim = await Municipio.create({ nome: 'Cujubim', slug: 'cujubim', estado: 'RO', ativo: true });
    console.log('Seed: Município Cujubim criado.');
  }
  const mid = cujubim.id;
  await sequelize.query(`UPDATE secretarias SET municipio_id = ${mid} WHERE municipio_id IS NULL`);
  await sequelize.query(`UPDATE users SET municipio_id = ${mid} WHERE municipio_id IS NULL`);
  await sequelize.query(`UPDATE eventos SET municipio_id = ${mid} WHERE municipio_id IS NULL`);
  await sequelize.query(`UPDATE solicitacoes SET municipio_id = ${mid} WHERE municipio_id IS NULL`);
  await sequelize.query(`UPDATE releases SET municipio_id = ${mid} WHERE municipio_id IS NULL`);
  await sequelize.query(`UPDATE planos_acao SET municipio_id = ${mid} WHERE municipio_id IS NULL`);
  await sequelize.query(`UPDATE formulario_templates SET municipio_id = ${mid} WHERE municipio_id IS NULL`);
  await sequelize.query(`UPDATE inscricoes SET municipio_id = ${mid} WHERE municipio_id IS NULL`);

  await addCol('releases', 'imagem_capa', 'VARCHAR(255) NULL');
  await addCol('releases', 'agendado_para', 'DATETIME NULL');
  await addCol('releases', 'secretaria_id', 'INTEGER NULL');
  await addCol('releases', 'link_publicacao', 'VARCHAR(500) NULL');
  await addCol('releases', 'print_publicacao_url', 'VARCHAR(500) NULL');
  await addCol('releases', 'print_publicacao_nome', 'VARCHAR(255) NULL');
  await addCol('configuracoes', 'status_eventos', 'TEXT NULL');
  await addCol('configuracoes', 'metas_midia', 'TEXT NULL');
  // PushSubscription e Notificacao são criados pelo sequelize.sync acima
  await addCol('configuracoes', 'facebook', 'VARCHAR(255) NULL');
  await addCol('configuracoes', 'youtube', 'VARCHAR(255) NULL');
  await addCol('configuracoes', 'twitter', 'VARCHAR(255) NULL');
  await addCol('configuracoes', 'whatsapp', 'VARCHAR(50) NULL');
  await addCol('configuracoes', 'permitir_multiplos_tipos_midia', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('configuracoes', 'whatsapp_conectado', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('configuracoes', 'whatsapp_numero_conectado', 'VARCHAR(20) NULL');
  await addCol('users', 'avatar', 'VARCHAR(255) NULL');
  await addCol('users', 'celular', 'VARCHAR(50) NULL');
  await addCol('users', 'whatsapp_numero', 'VARCHAR(20) NULL');
  await addCol('users', 'whatsapp_numero_pendente', 'VARCHAR(20) NULL');
  await addCol('users', 'whatsapp_codigo_verificacao', 'VARCHAR(6) NULL');
  await addCol('users', 'whatsapp_codigo_enviado_em', 'DATETIME NULL');
  await addCol('users', 'whatsapp_codigo_expira_em', 'DATETIME NULL');
  await addCol('users', 'whatsapp_notificacoes_ativo', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('users', 'whatsapp_prompt_snooze_until', 'DATETIME NULL');
  await addCol('users', 'push_permission_asked', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('users', 'tutorial_concluido', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('eventos', 'arquivado', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('solicitacoes', 'arte_final_url', 'VARCHAR(500) NULL');
  await addCol('solicitacoes', 'arte_final_nome', 'VARCHAR(255) NULL');
  await addCol('solicitacoes', 'prazo', 'DATE NULL');
  await addCol('solicitacoes', 'link_publicacao', 'VARCHAR(500) NULL');
  await addCol('solicitacoes', 'link_arquivo_matriz', 'VARCHAR(500) NULL');
  await addCol('solicitacoes', 'ordem', 'INTEGER NOT NULL DEFAULT 0');
  await addCol('solicitacoes', 'publicado', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('solicitacoes', 'data_publicacao', 'DATETIME NULL');

  // Galeria de imagens da arte final (múltiplas imagens por solicitação)
  await SolicitacaoImagem.sync({ force: false });
  await sequelize.query(`
    INSERT INTO solicitacao_imagens (solicitacao_id, url, nome, ordem, created_at, updated_at)
    SELECT id, arte_final_url, arte_final_nome, 0, NOW(), NOW()
    FROM solicitacoes
    WHERE arte_final_url IS NOT NULL
      AND id NOT IN (SELECT DISTINCT solicitacao_id FROM solicitacao_imagens)
  `).catch((e: any) => {
    // SQLite não tem NOW(); usa CURRENT_TIMESTAMP como fallback
    if (/no such function.*now/i.test(e.message || '')) {
      return sequelize.query(`
        INSERT INTO solicitacao_imagens (solicitacao_id, url, nome, ordem, created_at, updated_at)
        SELECT id, arte_final_url, arte_final_nome, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        FROM solicitacoes
        WHERE arte_final_url IS NOT NULL
          AND id NOT IN (SELECT DISTINCT solicitacao_id FROM solicitacao_imagens)
      `);
    }
    throw e;
  });
  // Inscrições em eventos — novos campos na tabela existente
  await addCol('eventos', 'aceita_inscricoes', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('eventos', 'formulario_template_id', 'INTEGER NULL');
  await addCol('eventos', 'max_inscricoes', 'INTEGER NULL');
  await addCol('eventos', 'inscricoes_abertas', 'BOOLEAN NOT NULL DEFAULT 1');
  await addCol('eventos', 'token_inscricao', 'VARCHAR(64) NULL');
  await addCol('eventos', 'pdf_regulamento', 'VARCHAR(500) NULL');
  await addCol('eventos', 'imagem_capa', 'VARCHAR(255) NULL');
  await addCol('eventos', 'plano_id', 'INTEGER NULL');
  await addCol('eventos', 'notificado_1dia', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('eventos', 'notificado_1h', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('configuracoes', 'notif_resumo_diario', 'BOOLEAN NOT NULL DEFAULT 1');
  await addCol('configuracoes', 'notif_evento_1dia', 'BOOLEAN NOT NULL DEFAULT 1');
  await addCol('configuracoes', 'notif_evento_1h', 'BOOLEAN NOT NULL DEFAULT 1');
  // Garante criação das novas tabelas mesmo se sync() não as pegou
  await FormularioTemplate.sync({ force: false });
  await Inscricao.sync({ force: false });
  await PlanoAcao.sync({ force: false });
  await AcaoPlanejamento.sync({ force: false });
  await IndicadorMeta.sync({ force: false });
  await ImportacaoPlano.sync({ force: false });
  await addCol('acoes_planejamento', 'notificado_prazo', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('acoes_planejamento', 'solicitacao_id', 'INTEGER NULL');
  await addCol('acoes_planejamento', 'evento_local', 'VARCHAR(255) NULL');
  await addCol('acoes_planejamento', 'importacao_id', 'INTEGER NULL');
  await addCol('indicadores_meta', 'importacao_id', 'INTEGER NULL');

  // Garante que o status "Realizado" (usado em eventos com data passada) exista
  // na configuração já salva, sem remover personalizações do usuário.
  try {
    const cfgStatus = await Configuracao.findOne({ where: { id: 1 } });
    if (cfgStatus?.status_eventos) {
      const stored: any[] = JSON.parse(cfgStatus.status_eventos as string);
      if (Array.isArray(stored)) {
        const faltando = DEFAULT_STATUS_EVENTOS.filter((d) => !stored.some((s) => s && s.key === d.key));
        if (faltando.length > 0) {
          await Configuracao.update({ status_eventos: JSON.stringify([...stored, ...faltando]) } as any, { where: { id: 1 } });
          console.log('Seed: status de eventos ausentes adicionados:', faltando.map((f) => f.key).join(', '));
        }
      }
    }
  } catch (e) {
    console.error('Seed: falha ao sincronizar status de eventos:', e);
  }

  // Chat module tables
  await ChatConversa.sync({ force: false });
  await ChatMensagem.sync({ force: false });
  await ChatParticipante.sync({ force: false });
  await ChatUserKey.sync({ force: false });
  await ChatCategoria.sync({ force: false });
  await IaPerfil.sync({ force: false });
  await addCol('ia_perfis', 'modelo', "VARCHAR(255) NOT NULL DEFAULT 'gemma3:1b'");
  await addCol('chat_participantes', 'pinned', 'BOOLEAN NOT NULL DEFAULT 0');
  await addCol('chat_participantes', 'categoria_id', 'INT NULL');
  await addCol('chat_conversas', 'avatar', 'VARCHAR(255) NULL');
  await addCol('chat_user_keys', 'private_key_jwk', 'TEXT NULL');

  // Gerador de artes institucionais
  await ArtePaleta.sync({ force: false });
  await ArteEstilo.sync({ force: false });
  await ArteAtivo.sync({ force: false });
  await ArteTemplate.sync({ force: false });
  await ArteTemplateVariante.sync({ force: false });
  await ArteGeracao.sync({ force: false });
  await ArteGeracaoArquivo.sync({ force: false });
  await addCol('arte_templates', 'carrossel', 'BOOLEAN NOT NULL DEFAULT 0');


  // Migrate old event statuses to new values (idempotent)
  await sequelize.query(`UPDATE eventos SET status = 'em_planejamento' WHERE status = 'pendente'`);
  await sequelize.query(`UPDATE eventos SET status = 'publicado' WHERE status = 'aprovado'`);
  
  const secretariaCount = await Secretaria.count();
  if (secretariaCount === 0) {
    // Garantir que temos o município Cujubim (já criado acima, mas referência local pode ser nova)
    const mun = await Municipio.findOne({ where: { slug: 'cujubim' } }) || cujubim;
    const secAdmin = await Secretaria.create({
      nome: 'Comunicação (SECOM)',
      slug: 'secom',
      cor: '#ef4444',
      ativo: true,
      municipio_id: mun.id,
    });

    const hash = await bcrypt.hash('admin123', 12);
    await User.create({
      nome: 'Administrador Master',
      email: 'admin@comunica.gov.br',
      senha_hash: hash,
      role: 'super_admin',
      ativo: true,
      secretaria_id: secAdmin.id,
      municipio_id: mun.id,
    });

    console.log('Seed: Initial data created (SuperAdmin: admin@comunica.gov.br / admin123)');
  }

  // Credenciais de integração da API e coluna de auditoria
  await prepararEsquemaIntegracoes();

  // Gerador de artes: paleta, estilos e modelo inicial por município
  await seedArtes();
}

// Configuração de notificações automáticas (globais). Ausência do valor = ligado.
async function getNotifConfig(): Promise<{ resumo: boolean; evento1dia: boolean; evento1h: boolean }> {
  try {
    const cached = getConfigCache();
    const cfg: any = cached?.cfg || await Configuracao.findOne({ where: { id: 1 } });
    const on = (v: any) => (v === null || v === undefined ? true : !!v);
    return {
      resumo: on(cfg?.notif_resumo_diario),
      evento1dia: on(cfg?.notif_evento_1dia),
      evento1h: on(cfg?.notif_evento_1h),
    };
  } catch {
    return { resumo: true, evento1dia: true, evento1h: true };
  }
}

// Start Server
async function startServer() {
  try {
    await sequelize.authenticate();
    console.log('Database connected.');
    await seed();

    // WhatsApp — reconecta sozinho se já houver sessão pareada; nunca deve impedir o boot HTTP.
    startWhatsapp().catch((err) => console.error('WhatsApp init error:', err));

    // Public Routes
    app.use('/', authRoutes);
    app.get('/imprensa/agenda', ImprensaController.agendaPublica);
    app.get('/imprensa/releases/:id', ImprensaController.detalheRelease);
    app.get('/ajuda', ImprensaController.ajudaPublica);
    
    // Health Check
    app.get('/health', (req, res) => res.send('OK'));
    
    // Protected Routes
    app.get('/', isAuthenticated, async (req, res) => {
      try {
        const sessionUser = (req as any).session.user;
        const now = new Date();
        const weekEnd = new Date(now);
        weekEnd.setDate(weekEnd.getDate() + 7);
        weekEnd.setHours(23, 59, 59, 999);
        const today = new Date(now);
        today.setHours(0, 0, 0, 0);
        const calStart = new Date(now.getFullYear(), now.getMonth(), 1);
        const calEnd   = new Date(now.getFullYear(), now.getMonth() + 5, 1);

        const activeMid = (req as any).session.activeMunicipioId ? parseInt(String((req as any).session.activeMunicipioId), 10) : null;
        const whereRole: any = {};
        if (sessionUser.role !== 'super_admin') whereRole.municipio_id = sessionUser.municipio_id;
        else if (activeMid) whereRole.municipio_id = activeMid;
        if (sessionUser.role === 'secretaria') whereRole.secretaria_id = sessionUser.secretaria_id;
        // Filtro só por município (sem secretaria_id) para contagens gerais
        const whereMun: any = {};
        if (sessionUser.role !== 'super_admin') whereMun.municipio_id = sessionUser.municipio_id;
        else if (activeMid) whereMun.municipio_id = activeMid;

        const startOf8Weeks = new Date(now);
        startOf8Weeks.setDate(startOf8Weeks.getDate() - 56);
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

        const [
          solicitacoesPendentes,
          eventosNaSemana,
          releasesPublicados,
          totalUsuativos,
          proximosEventos,
          solicitacoesRecentes,
          solicitacoesEmProducao,
          finalizadasMes,
          solsOitoSemanas,
          solsParaRanking,
          acoesVencidasCount,
        ] = await Promise.all([
          Solicitacao.count({ where: { status: 'pendente', ...whereRole } }),
          Evento.count({ where: { data_inicio: { [Op.between]: [today, weekEnd] }, ...whereMun } }),
          Release.count({ where: { publicado: true, ...whereMun } }),
          User.count({ where: { ativo: true, ...whereMun } }),
          Evento.findAll({
            where: { data_inicio: { [Op.between]: [calStart, calEnd] }, arquivado: false, ...whereRole },
            include: [{ model: Secretaria, as: 'secretaria' }],
            order: [['data_inicio', 'ASC']],
          }),
          Solicitacao.findAll({
            where: whereRole,
            include: [{ model: Secretaria, as: 'secretaria' }],
            order: [['created_at', 'DESC']],
            limit: 5,
          }),
          Solicitacao.count({ where: { status: 'produção', ...whereRole } }),
          Solicitacao.count({
            where: {
              status: { [Op.in]: ['finalizado', 'concluído'] },
              updatedAt: { [Op.gte]: startOfMonth },
              ...whereRole,
            },
          }),
          Solicitacao.findAll({
            where: { createdAt: { [Op.gte]: startOf8Weeks }, ...whereRole },
            attributes: ['createdAt'],
          }),
          sessionUser.role !== 'secretaria'
            ? Solicitacao.findAll({
                where: { status: { [Op.notIn]: ['cancelado'] }, ...whereMun },
                attributes: ['secretaria_id', 'status'],
                include: [{ model: Secretaria, as: 'secretaria', attributes: ['id', 'nome', 'cor'] }],
              })
            : Promise.resolve([]),
          AcaoPlanejamento.count({
            where: {
              prazo: { [Op.lt]: today },
              status: { [Op.notIn]: ['concluido', 'cancelado'] },
            } as any,
            include: [{
              model: PlanoAcao, as: 'plano', required: true,
              where: sessionUser.role === 'secretaria'
                ? { secretaria_id: sessionUser.secretaria_id }
                : whereMun.municipio_id ? { municipio_id: whereMun.municipio_id } : {},
            }],
          }).catch(() => 0),
        ]);

        // Agrega volume semanal (8 semanas, mais antiga → mais recente)
        const dayOfWeek = now.getDay();
        const daysToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
        const weeklyBuckets: Array<{ label: string; count: number; start: Date; end: Date }> = [];
        for (let i = 7; i >= 0; i--) {
          const monday = new Date(now);
          monday.setDate(monday.getDate() + daysToMon - i * 7);
          monday.setHours(0, 0, 0, 0);
          const sunday = new Date(monday);
          sunday.setDate(sunday.getDate() + 6);
          sunday.setHours(23, 59, 59, 999);
          weeklyBuckets.push({
            label: monday.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
            count: 0,
            start: monday,
            end: sunday,
          });
        }
        for (const s of solsOitoSemanas as any[]) {
          const dt = new Date(s.createdAt);
          for (const b of weeklyBuckets) {
            if (dt >= b.start && dt <= b.end) { b.count++; break; }
          }
        }
        const volumeSemanal = weeklyBuckets.map(b => b.count);
        const semanaLabels  = weeklyBuckets.map(b => b.label);

        // Top secretarias por demanda
        const secMap: Record<string, { nome: string; cor: string; total: number; pendentes: number }> = {};
        for (const s of solsParaRanking as any[]) {
          const sec = s.secretaria;
          if (!sec) continue;
          const k = String(sec.id);
          if (!secMap[k]) secMap[k] = { nome: sec.nome, cor: sec.cor, total: 0, pendentes: 0 };
          secMap[k].total++;
          if (s.status === 'pendente') secMap[k].pendentes++;
        }
        const topSecretarias = Object.values(secMap)
          .sort((a, b) => b.total - a.total)
          .slice(0, 5);

        // Progresso de metas do mês (apenas admin/secom)
        const metasProgresso: Record<string, number> = {};
        const metas: any[] = (res.locals.metas || []);
        if ((sessionUser.role === 'admin' || sessionUser.role === 'secom') && metas.length > 0) {
          const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
          const solsMes = await Solicitacao.findAll({
            where: { createdAt: { [Op.gte]: startOfMonth }, ...whereMun },
            attributes: ['tipo_midia'],
          });
          for (const s of solsMes) {
            metasProgresso[(s as any).tipo_midia] = (metasProgresso[(s as any).tipo_midia] || 0) + 1;
          }
        }

        res.render('index', {
          title: 'Dashboard',
          solicitacoesPendentes,
          eventosNaSemana,
          releasesPublicados,
          totalUsuativos,
          proximosEventos,
          solicitacoesRecentes,
          metas,
          metasProgresso,
          solicitacoesEmProducao,
          finalizadasMes,
          volumeSemanal,
          semanaLabels,
          topSecretarias,
          acoesVencidasCount,
        });
      } catch (error) {
        console.error('Dashboard error:', error);
        res.status(500).send('Internal Server Error');
      }
    });

    // SSE — real-time events stream (per-user targeting for chat)
    app.get('/sse', isAuthenticated, (req, res) => {
      const userId = (req as any).session?.user?.id;
      sseBroker.connect(res, userId);
    });

    // Modules
    app.use('/solicitacoes', isAuthenticated, solicitacoesRoutes);
    app.use('/eventos', isAuthenticated, eventosRoutes);
    app.use('/releases', isAuthenticated, releasesRoutes);
    app.use('/admin', isAuthenticated, adminRoutes);
    app.use('/relatorios', isAuthenticated, relatoriosRoutes);
    app.use('/push', pushRoutes);
    app.use('/notificacoes', notificacoesRoutes);
    app.use('/biblioteca', isAuthenticated, bibliotecaRoutes);
    app.use('/api/v1', apiRoutes);
    app.use('/formularios', isAuthenticated, formulariosRoutes);
    app.use('/inscricoes', isAuthenticated, inscricoesHubRoutes);
    app.use('/eventos/:eventoId/inscricoes', isAuthenticated, inscricoesRoutes);
    app.use('/inscricao', inscricaoPublicaRoutes);
    app.use('/planejamento', isAuthenticated, planejamentoRoutes);
    app.use('/publicacao', isAuthenticated, publicacaoRoutes);
    app.use('/chat', chatRoutes);
    app.use('/ia', isAuthenticated, iaRoutes);
    app.use('/artes', isAuthenticated, artesRoutes);

    // Lembretes de eventos: 1 dia antes e/ou 1 hora antes (configurável).
    const verificarLembretesEventos = async () => {
      try {
        const notif = await getNotifConfig();
        if (!notif.evento1dia && !notif.evento1h) return;
        const agora = new Date();
        const { notificarRole } = await import('./src/lib/notificacao.ts');
        const horaDe = (d: any) => new Date(d).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

        if (notif.evento1dia) {
          const ini = new Date(agora.getTime() + 23 * 60 * 60 * 1000);
          const fim = new Date(agora.getTime() + 25 * 60 * 60 * 1000);
          const eventos = await Evento.findAll({
            where: { data_inicio: { [Op.between]: [ini, fim] }, arquivado: false, notificado_1dia: false } as any,
          });
          for (const ev of eventos as any[]) {
            await notificarRole(['admin', 'secom'], {
              titulo: '📅 Evento amanhã',
              corpo: `${ev.titulo} às ${horaDe(ev.data_inicio)}`,
              url: '/eventos',
              tipo: 'evento_lembrete',
            }, ev.municipio_id);
            await Evento.update({ notificado_1dia: true } as any, { where: { id: ev.id } });
          }
        }

        if (notif.evento1h) {
          const ini = new Date(agora.getTime() + 45 * 60 * 1000);
          const fim = new Date(agora.getTime() + 75 * 60 * 1000);
          const eventos = await Evento.findAll({
            where: { data_inicio: { [Op.between]: [ini, fim] }, arquivado: false, notificado_1h: false } as any,
          });
          for (const ev of eventos as any[]) {
            await notificarRole(['admin', 'secom'], {
              titulo: '⏰ Evento em 1 hora',
              corpo: `${ev.titulo} às ${horaDe(ev.data_inicio)}`,
              url: '/eventos',
              tipo: 'evento_lembrete',
            }, ev.municipio_id);
            await Evento.update({ notificado_1h: true } as any, { where: { id: ev.id } });
          }
        }
      } catch (e) { /* silencioso */ }
    };
    // Roda logo no boot e depois a cada 15 minutos (garante os avisos de 1 hora).
    verificarLembretesEventos();
    setInterval(verificarLembretesEventos, 15 * 60 * 1000);

    // Notificações de ações com prazo vencido (verificação diária)
    const verificarPrazosVencidos = async () => {
      try {
        const hoje = new Date(); hoje.setHours(0, 0, 0, 0);
        const acoes = await AcaoPlanejamento.findAll({
          where: {
            prazo: { [Op.lt]: hoje },
            status: { [Op.notIn]: ['concluido', 'cancelado'] },
            notificado_prazo: false,
          } as any,
          include: [{ model: PlanoAcao, as: 'plano' }],
        });
        for (const acao of acoes as any[]) {
          const plano = acao.plano;
          if (!plano) continue;
          const prazoFmt = new Date(acao.prazo + 'T00:00:00').toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
          const payload = {
            titulo: '⚠️ Ação com prazo vencido',
            corpo: `"${acao.titulo}" — prazo era ${prazoFmt}`,
            url: `/planejamento/${plano.id}`,
            tipo: 'acao_prazo_vencido',
          };
          // Notifica criador do plano
          await import('./src/lib/notificacao.ts').then(({ notificar, notificarRole }) => {
            notificar(plano.criado_por, payload).catch(() => {});
            notificarRole(['admin', 'secom'], payload, plano.municipio_id).catch(() => {});
          });
          await AcaoPlanejamento.update({ notificado_prazo: true } as any, { where: { id: acao.id } });
        }
      } catch (e) { /* silencioso */ }
    };
    // Roda imediatamente e depois a cada 24h
    verificarPrazosVencidos();
    setInterval(verificarPrazosVencidos, 24 * 60 * 60 * 1000);

    // Resumo diário da fila de pendentes, por IA — iniciativa própria da IA, mas só
    // para avisar (nunca reordena/decide sozinha; quem prioriza continua sendo a pessoa).
    const enviarResumoDiarioFila = async () => {
      try {
        if (!(await getNotifConfig()).resumo) return;
        const municipios = await Municipio.findAll({ where: { ativo: true } });
        const agora = new Date();
        const { gerarResumoDigestFila } = await import('./src/modules/ia/controller.ts');
        const { notificar, notificarRole } = await import('./src/lib/notificacao.ts');

        for (const mun of municipios as any[]) {
          // Evita reenviar se já mandou nas últimas ~20h (tolera restarts do processo).
          if (mun.ultimo_resumo_fila_em && (agora.getTime() - new Date(mun.ultimo_resumo_fila_em).getTime()) < 20 * 60 * 60 * 1000) {
            continue;
          }

          const resumo = await gerarResumoDigestFila(mun.id);
          await Municipio.update({ ultimo_resumo_fila_em: agora } as any, { where: { id: mun.id } });
          if (!resumo) continue; // nada pendente — nada a avisar

          const payload = {
            titulo: `${resumo.atrasadas > 0 ? '⚠️' : '📋'} Resumo da fila — ${resumo.total} pendente(s)${resumo.atrasadas > 0 ? `, ${resumo.atrasadas} atrasada(s)` : ''}`,
            corpo: resumo.texto,
            url: '/solicitacoes',
            tipo: 'resumo_fila_diario',
          };

          const secomUsers = await User.findAll({ where: { role: 'secom', municipio_id: mun.id, ativo: true } });
          for (const u of secomUsers) notificar(u.id, payload).catch(() => {});
          await notificarRole(['super_admin'], payload, mun.id).catch(() => {});
        }
      } catch (e) { /* silencioso */ }
    };
    enviarResumoDiarioFila();
    setInterval(enviarResumoDiarioFila, 24 * 60 * 60 * 1000);

    // Limpeza de histórico antigo da Olivia (higiene de armazenamento — não é o
    // mesmo mecanismo da janela de 72h que controla o contexto da conversa).
    const limparHistoricoOlivia = async () => {
      try {
        const limite = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        await OliviaMensagem.destroy({ where: { createdAt: { [Op.lt]: limite } } });
      } catch (e) { /* silencioso */ }
    };
    limparHistoricoOlivia();
    setInterval(limparHistoricoOlivia, 24 * 60 * 60 * 1000);

    // Audit helper available in req
    app.use((req, res, next) => {
      (req as any).audit = async (acao: string, entidade: string, entidade_id?: number) => {
        const user = (req as any).session.user;
        await Auditoria.create({
          user_id: user ? user.id : null,
          acao,
          entidade,
          entidade_id,
          ip: req.ip,
          user_agent: req.get('user-agent'),
        });
      };
      next();
    });

    // 404 — catch-all (must be last)
    app.use((req: any, res: any) => {
      res.status(404).render('errors/404', { layout: false });
    });

    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Server running at http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error('Unable to start server:', error);
  }
}

startServer();
