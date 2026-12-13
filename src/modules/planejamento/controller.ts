import { Request, Response } from 'express';
import * as Repo from './repository.ts';
import { Secretaria, Evento, Solicitacao, ImportacaoPlano, Municipio } from '../../database/models/index.ts';
import AcaoPlanejamento from '../../database/models/AcaoPlanejamento.ts';
import { municipioWhere, getActiveMid, podeAcessar } from '../../lib/municipio-filter.ts';
import { notificar, notificarRole } from '../../lib/notificacao.ts';

// ─── Acesso ───────────────────────────────────────────────────────────────────
// `negado` traz o status HTTP da recusa. Ação e indicador precisam ser do plano da URL.

async function buscarPlano(req: Request) {
  const plano: any = await Repo.findPlanoById(Number(req.params.id));
  const negado = !plano ? 404 : podeAcessar((req as any).session.user, plano) ? 0 : 403;
  return { plano, negado };
}

async function buscarItem(req: Request, buscar: (id: number) => Promise<any>, itemId: string) {
  const { plano, negado } = await buscarPlano(req);
  if (negado) return { plano, item: null, negado };
  const item: any = await buscar(Number(itemId));
  return { plano, item, negado: item && item.plano_id === plano.id ? 0 : 404 };
}

const buscarAcao = (req: Request) => buscarItem(req, Repo.findAcaoById, req.params.aId);
const buscarIndicador = (req: Request) => buscarItem(req, Repo.findIndicadorById, req.params.iId);

const recusarJson = (res: Response, status: number) =>
  res.status(status).json({ ok: false, error: status === 404 ? 'Não encontrado' : 'Sem permissão' });

// Secretaria do plano: só super_admin pode usar a de outro município.
async function secretariaDoPlano(user: any, secId: any) {
  const sec: any = await Secretaria.findByPk(Number(secId));
  const valida = user.role === 'super_admin' || sec?.municipio_id === user.municipio_id;
  return { valida, municipio_id: sec?.municipio_id || user.municipio_id };
}

// ─── Planos ───────────────────────────────────────────────────────────────────

export const list = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const where: any = municipioWhere(user, {}, getActiveMid(req));
    if (user.role === 'secretaria') where.secretaria_id = user.secretaria_id;
    const planos = await Repo.findAllPlanos(where);
    res.render('planejamento/index', { title: 'Planejamento', planos });
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const createView = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const secWhere: any = { ativo: true };
    if (user.role !== 'super_admin') secWhere.municipio_id = user.municipio_id;
    const secretarias = await Secretaria.findAll({ where: secWhere });
    res.render('planejamento/create', { title: 'Novo Plano de Ação', secretarias });
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const store = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const { titulo, descricao, periodo_inicio, periodo_fim, secretaria_id } = req.body;
    const secId = (['admin', 'secom', 'super_admin'].includes(user.role) ? secretaria_id : user.secretaria_id) || user.secretaria_id;
    if (!secId) {
      return res.status(400).send('Selecione uma secretaria para criar o plano.');
    }
    const { valida, municipio_id } = await secretariaDoPlano(user, secId);
    if (!valida) return res.status(403).send('Secretaria inválida para o seu município');
    const plano = await Repo.createPlano({ titulo, descricao, periodo_inicio, periodo_fim, secretaria_id: secId, municipio_id, criado_por: user.id });
    res.redirect(`/planejamento/${(plano as any).id}`);
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const show = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const { plano, negado } = await buscarPlano(req);
    if (negado) return res.redirect('/planejamento');

    // Para cada ação com evento_id, buscar dados do evento
    const acoes = (plano as any).acoes || [];
    const eventoIds = acoes.filter((a: any) => a.evento_id).map((a: any) => a.evento_id);
    const eventosMap: Record<number, any> = {};
    if (eventoIds.length) {
      const evs = await Evento.findAll({ where: { id: eventoIds }, attributes: ['id', 'titulo', 'status', 'data_inicio'] });
      evs.forEach((e: any) => { eventosMap[e.id] = e; });
    }

    // Eventos criados de verdade a partir deste plano (via ação)
    const eventosDoPlano = await Evento.findAll({
      where: { plano_id: Number(req.params.id), arquivado: false },
      order: [['data_inicio', 'ASC']],
    });

    // Solicitações criadas a partir de ações deste plano
    const solIds = acoes.filter((a: any) => a.solicitacao_id).map((a: any) => a.solicitacao_id);
    const solicitacoesMap: Record<number, any> = {};
    if (solIds.length) {
      const sols = await Solicitacao.findAll({ where: { id: solIds }, attributes: ['id', 'titulo', 'status', 'tipo_midia', 'publicado', 'data_publicacao'] });
      sols.forEach((s: any) => { solicitacoesMap[s.id] = s; });
    }

    // Última importação (para permitir desfazer)
    const ultimaImportacao = await ImportacaoPlano.findOne({
      where: { plano_id: Number(req.params.id) },
      order: [['createdAt', 'DESC']],
    });

    res.render('planejamento/show', { title: plano.titulo, plano, eventosMap, eventosDoPlano, solicitacoesMap, ultimaImportacao });
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const editView = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const { plano, negado } = await buscarPlano(req);
    if (negado) return res.redirect('/planejamento');
    const secWhere: any = { ativo: true };
    if (user.role !== 'super_admin') secWhere.municipio_id = user.municipio_id;
    const secretarias = await Secretaria.findAll({ where: secWhere });
    res.render('planejamento/edit', { title: 'Editar Plano', plano, secretarias });
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const update = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { titulo, descricao, periodo_inicio, periodo_fim, secretaria_id, status } = req.body;
    const user = (req as any).session.user;
    if ((await buscarPlano(req)).negado) return res.redirect('/planejamento');
    const updateData: any = { titulo, descricao, periodo_inicio, periodo_fim, status };
    if (['admin', 'secom', 'super_admin'].includes(user.role) && secretaria_id) {
      const { valida, municipio_id } = await secretariaDoPlano(user, secretaria_id);
      if (!valida) return res.status(403).send('Secretaria inválida para o seu município');
      Object.assign(updateData, { secretaria_id, municipio_id });
    }
    await Repo.updatePlano(id, updateData);
    res.redirect(`/planejamento/${id}`);
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const destroy = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    if (!['admin', 'secom', 'super_admin'].includes(user.role)) {
      return res.status(403).json({ ok: false, error: 'Sem permissão' });
    }
    const { negado } = await buscarPlano(req);
    if (negado) return recusarJson(res, negado);
    await Repo.destroyPlano(Number(req.params.id));
    return res.json({ ok: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ ok: false });
  }
};

// ─── Ações ────────────────────────────────────────────────────────────────────

export const createAcaoView = async (req: Request, res: Response) => {
  try {
    const { plano, negado } = await buscarPlano(req);
    if (negado) return res.redirect('/planejamento');
    res.render('planejamento/acao-form', { title: 'Nova Ação', plano });
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const editAcaoView = async (req: Request, res: Response) => {
  try {
    const { plano, item: acao, negado } = await buscarAcao(req);
    if (negado) return res.redirect(plano && negado === 404 ? `/planejamento/${req.params.id}` : '/planejamento');
    res.render('planejamento/acao-form', { title: 'Editar Ação', plano, acao });
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const storeAcao = async (req: Request, res: Response) => {
  try {
    if ((await buscarPlano(req)).negado) return res.redirect('/planejamento');
    const plano_id = Number(req.params.id);
    const { titulo, descricao, objetivo, responsavel_nome, prazo, prioridade, status } = req.body;
    await Repo.createAcao({ titulo, descricao, objetivo, responsavel_nome, prazo: prazo || null, prioridade, status, plano_id });
    res.redirect(`/planejamento/${plano_id}`);
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const updateAcao = async (req: Request, res: Response) => {
  try {
    if ((await buscarAcao(req)).negado) return res.redirect('/planejamento');
    const plano_id = Number(req.params.id);
    const acao_id = Number(req.params.aId);
    const { titulo, descricao, objetivo, responsavel_nome, prazo, prioridade, status } = req.body;
    await Repo.updateAcao(acao_id, { titulo, descricao, objetivo, responsavel_nome, prazo: prazo || null, prioridade, status });
    res.redirect(`/planejamento/${plano_id}`);
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const destroyAcao = async (req: Request, res: Response) => {
  try {
    if ((await buscarAcao(req)).negado) return res.redirect('/planejamento');
    const plano_id = Number(req.params.id);
    await Repo.destroyAcao(Number(req.params.aId));
    return res.redirect(`/planejamento/${plano_id}`);
  } catch (err) {
    console.error(err);
    return res.status(500).send('Erro interno');
  }
};

export const updateStatusAcao = async (req: Request, res: Response) => {
  try {
    const { status } = req.body;
    if (!status || !/^[\w_]+$/.test(status)) {
      return res.status(400).json({ ok: false, error: 'Status inválido' });
    }
    const { item: acao, negado } = await buscarAcao(req);
    if (negado) return recusarJson(res, negado);
    await Repo.updateAcao(Number(req.params.aId), { status });

    if (acao?.plano) {
      const statusLabels: Record<string, string> = {
        nao_iniciado: 'Não iniciado', em_andamento: 'Em andamento', concluido: 'Concluído', cancelado: 'Cancelado',
      };
      const payload = {
        titulo: 'Status de ação atualizado',
        corpo: `"${acao.titulo}" — novo status: "${statusLabels[status] || status}"`,
        url: `/planejamento/${acao.plano.id}`,
        tipo: 'acao_status_alterado',
      };
      notificar(acao.plano.criado_por, payload).catch(() => {});
      notificarRole(['admin', 'secom'], payload, acao.plano.municipio_id).catch(() => {});
    }

    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false });
  }
};

export const desvincularEvento = async (req: Request, res: Response) => {
  try {
    const { negado } = await buscarAcao(req);
    if (negado) return recusarJson(res, negado);
    await Repo.updateAcao(Number(req.params.aId), { evento_id: null });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ ok: false });
  }
};

// ─── Impressão ───────────────────────────────────────────────────────────────

export const imprimir = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const { plano, negado } = await buscarPlano(req);
    if (negado) return res.redirect('/planejamento');
    const acoes = (plano as any).acoes || [];
    const eventoIds = acoes.filter((a: any) => a.evento_id).map((a: any) => a.evento_id);
    const eventosMap: Record<number, any> = {};
    if (eventoIds.length) {
      const { Evento } = await import('../../database/models/index.ts');
      const evs = await Evento.findAll({ where: { id: eventoIds }, attributes: ['id', 'titulo', 'status'] });
      evs.forEach((e: any) => { eventosMap[e.id] = e; });
    }
    const eventosDoPlano = await Evento.findAll({
      where: { plano_id: Number(req.params.id), arquivado: false },
      order: [['data_inicio', 'ASC']],
    });

    // Cabeçalho institucional (logo + nome) do município do plano
    const mid = (plano as any).municipio_id || user.municipio_id;
    const municipio = mid ? await Municipio.findByPk(mid) : null;

    res.render('planejamento/imprimir', { layout: false, title: plano.titulo, plano, eventosMap, eventosDoPlano, municipio });
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

// ─── Indicadores ─────────────────────────────────────────────────────────────

export const createIndicadorView = async (req: Request, res: Response) => {
  try {
    const { plano, negado } = await buscarPlano(req);
    if (negado) return res.redirect('/planejamento');
    res.render('planejamento/indicador-form', { title: 'Nova Meta', plano });
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const editIndicadorView = async (req: Request, res: Response) => {
  try {
    const { plano, item: indicador, negado } = await buscarIndicador(req);
    if (negado) return res.redirect(plano && negado === 404 ? `/planejamento/${req.params.id}` : '/planejamento');
    res.render('planejamento/indicador-form', { title: 'Editar Indicador', plano, indicador });
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const storeIndicador = async (req: Request, res: Response) => {
  try {
    if ((await buscarPlano(req)).negado) return res.redirect('/planejamento');
    const plano_id = Number(req.params.id);
    const { indicador, descricao, valor_meta, valor_atual, unidade } = req.body;
    await Repo.createIndicador({ indicador, descricao, valor_meta: Number(valor_meta), valor_atual: Number(valor_atual || 0), unidade, plano_id });
    res.redirect(`/planejamento/${plano_id}`);
  } catch (err) {
    console.error(err);
    res.status(500).send('Erro interno');
  }
};

export const updateIndicador = async (req: Request, res: Response) => {
  try {
    if ((await buscarIndicador(req)).negado) return res.redirect('/planejamento');
    const plano_id = Number(req.params.id);
    const iId = Number(req.params.iId);
    const { indicador, descricao, valor_meta, valor_atual, unidade } = req.body;
    await Repo.updateIndicador(iId, { indicador, descricao, valor_meta: Number(valor_meta), valor_atual: Number(valor_atual), unidade });
    return res.redirect(`/planejamento/${plano_id}`);
  } catch (err) {
    console.error(err);
    return res.status(500).send('Erro interno');
  }
};

export const updateValorIndicador = async (req: Request, res: Response) => {
  try {
    const { negado } = await buscarIndicador(req);
    if (negado) return recusarJson(res, negado);
    const { valor_atual } = req.body;
    const valor = Number(valor_atual);
    if (!Number.isFinite(valor) || valor < 0) {
      return res.status(400).json({ ok: false, error: 'Valor inválido' });
    }
    await Repo.updateIndicador(Number(req.params.iId), { valor_atual: valor });
    return res.json({ ok: true, valor_atual: valor });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ ok: false });
  }
};

export const destroyIndicador = async (req: Request, res: Response) => {
  try {
    if ((await buscarIndicador(req)).negado) return res.redirect('/planejamento');
    const plano_id = Number(req.params.id);
    await Repo.destroyIndicador(Number(req.params.iId));
    return res.redirect(`/planejamento/${plano_id}`);
  } catch (err) {
    console.error(err);
    return res.status(500).send('Erro interno');
  }
};
