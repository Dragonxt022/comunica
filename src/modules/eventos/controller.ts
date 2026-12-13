import { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import EventoRepository from './repository.ts';
import { Secretaria, Evento, User, EventoResponsavel, AcaoPlanejamento, Solicitacao, SolicitacaoComentario } from '../../database/models/index.ts';
import { sseBroker } from '../../lib/sse.ts';
import { notificar, notificarRole } from '../../lib/notificacao.ts';
import { secretariaWhere, getActiveMid, podeAcessar } from '../../lib/municipio-filter.ts';
import { vinculoValido } from '../planejamento/acesso.ts';
import { filtrarResponsaveis } from '../../lib/responsaveis.ts';

function capaUrl(file: Express.Multer.File): string {
  const rel = file.path.replace(/.*public[\\/]/, '').replace(/\\/g, '/');
  return '/' + rel;
}

function deleteCapaFile(urlPath: string | null) {
  if (!urlPath) return;
  try {
    const abs = path.join(process.cwd(), 'public', urlPath);
    if (fs.existsSync(abs)) fs.unlinkSync(abs);
  } catch { /* não crítico */ }
}

function parseIds(raw: any): number[] {
  if (!raw) return [];
  return (Array.isArray(raw) ? raw : [raw]).map(Number).filter(Boolean);
}

// Carrega o evento de req.params.id; `negado` traz o status HTTP da recusa.
async function buscarComAcesso(req: Request) {
  const evento: any = await EventoRepository.findById(Number(req.params.id));
  const negado = !evento ? 404 : podeAcessar((req as any).session.user, evento) ? 0 : 403;
  return { evento, negado };
}

const recusarJson = (res: Response, status: number) =>
  res.status(status).json({ ok: false, error: status === 404 ? 'Não encontrado' : 'Sem permissão' });

// O multer grava antes de o controller rodar: apaga a capa de uma requisição recusada.
function descartarUpload(req: Request) {
  const file = (req as any).file;
  if (!file?.path) return;
  try { fs.unlinkSync(file.path); } catch {}
}

export const list = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const where: any = secretariaWhere(user, {}, getActiveMid(req));
    const eventos = await EventoRepository.findAll(where);
    res.render('eventos/index', { title: 'Calendário Institucional', eventos });
  } catch (error) {
    console.error('Error listing eventos:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const createView = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const secWhere: any = { ativo: true };
    const usrWhere: any = { ativo: true };
    if (user.role !== 'super_admin') {
      secWhere.municipio_id = user.municipio_id;
      usrWhere.municipio_id = user.municipio_id;
    }
    const secretarias = await Secretaria.findAll({ where: secWhere });
    const users = await User.findAll({ where: usrWhere, include: [{ model: Secretaria, as: 'secretaria' }] });
    let prefillDate = (req.query.data as string) || '';
    const prefill = {
      titulo: (req.query.titulo as string) || '',
      descricao: (req.query.descricao as string) || '',
      local: (req.query.local as string) || '',
      secretaria_id: (req.query.secretaria_id as string) || '',
      acao_id: (req.query.acao_id as string) || '',
      plano_id: (req.query.plano_id as string) || '',
      data_inicio: (req.query.data_inicio as string) || '',
    };

    // Criação de evento a partir de uma solicitação existente (reaproveita os dados)
    let origemSolicitacao: { id: number; titulo: string } | null = null;
    const solicitacaoId = Number(req.query.solicitacao_id) || 0;
    if (solicitacaoId) {
      const sol = await Solicitacao.findOne({
        where: secretariaWhere(user, { id: solicitacaoId }, getActiveMid(req)),
      });
      if (sol) {
        if (!prefill.titulo) prefill.titulo = sol.titulo;
        if (!prefill.descricao) prefill.descricao = sol.descricao || '';
        if (!prefill.secretaria_id && sol.secretaria_id) prefill.secretaria_id = String(sol.secretaria_id);
        if (!prefillDate && sol.prazo) prefillDate = String(sol.prazo).slice(0, 10);
        origemSolicitacao = { id: sol.id, titulo: sol.titulo };
      }
    }

    res.render('eventos/create', { title: 'Novo Evento', secretarias, users, prefillDate, prefill, origemSolicitacao });
  } catch (error) {
    console.error('Error creating evento view:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const editView = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const { evento, negado } = await buscarComAcesso(req);
    if (negado) return res.redirect('/eventos');
    const secWhere: any = { ativo: true };
    const usrWhere: any = { ativo: true };
    if (user.role !== 'super_admin') {
      secWhere.municipio_id = user.municipio_id;
      usrWhere.municipio_id = user.municipio_id;
    }
    const secretarias = await Secretaria.findAll({ where: secWhere });
    const users = await User.findAll({ where: usrWhere, include: [{ model: Secretaria, as: 'secretaria' }] });
    res.render('eventos/edit', { title: 'Editar Evento', evento, secretarias, users });
  } catch (error) {
    console.error('Error editing evento view:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const update = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { titulo, descricao, local, data_inicio, data_fim, tipo, secretaria_id } = req.body;
    const file = (req as any).file as Express.Multer.File | undefined;

    const user = (req as any).session.user;
    const { evento: eventoAntes, negado } = await buscarComAcesso(req);
    if (negado) {
      descartarUpload(req);
      return res.redirect('/eventos');
    }

    const updateData: any = { titulo, descricao, local, data_inicio, data_fim, tipo };
    if (['admin', 'secom', 'super_admin'].includes(user.role) && secretaria_id) {
      updateData.secretaria_id = secretaria_id;
      const secRegistro = await Secretaria.findByPk(Number(secretaria_id));
      // Só super_admin pode levar o evento para outro município.
      if (user.role !== 'super_admin' && secRegistro?.municipio_id !== user.municipio_id) {
        descartarUpload(req);
        return res.status(403).send('Secretaria inválida para o seu município');
      }
      if (secRegistro?.municipio_id) updateData.municipio_id = secRegistro.municipio_id;
    }
    if (file) {
      updateData.imagem_capa = capaUrl(file);
      deleteCapaFile(eventoAntes.imagem_capa);
    }

    await EventoRepository.update(id, updateData);

    const ids = await filtrarResponsaveis(parseIds(req.body.responsaveis), updateData.municipio_id ?? eventoAntes.municipio_id);
    await EventoResponsavel.destroy({ where: { evento_id: id } });
    if (ids.length) {
      await EventoResponsavel.bulkCreate(ids.map(uid => ({ evento_id: id, user_id: uid })));
    }

    // Detecta o que mudou para montar corpo útil da notificação
    const mudancas: string[] = [];
    if (eventoAntes) {
      const fmtDt = (d: any) => d ? new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
      if (eventoAntes.titulo !== titulo) mudancas.push(`título alterado`);
      if (eventoAntes.local !== local) mudancas.push(`local: ${local || 'removido'}`);
      const dAntes = fmtDt(eventoAntes.data_inicio);
      const dDepois = fmtDt(data_inicio);
      if (dAntes !== dDepois) mudancas.push(`data: ${dDepois}`);
    }
    const corpo = mudancas.length > 0 ? mudancas.join(' · ') : 'Informações atualizadas.';

    notificarRole(['admin', 'secom'], {
      titulo: '✏️ Evento atualizado',
      corpo: `${titulo} — ${corpo}`,
      url: `/eventos`,
      tipo: 'evento_atualizado',
    }, updateData.municipio_id ?? (eventoAntes as any)?.municipio_id).catch(() => {});

    res.redirect('/eventos');
  } catch (error) {
    console.error('Error updating evento:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const updateStatus = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const id = Number(req.params.id);
    const { status } = req.body;

    if (!status || typeof status !== 'string' || !/^[\w_]+$/.test(status)) {
      return res.status(400).json({ ok: false, error: 'Status inválido' });
    }

    const { evento, negado } = await buscarComAcesso(req);
    if (negado) return recusarJson(res, negado);
    await Evento.update({ status }, { where: { id } });

    sseBroker.broadcast({
      type: 'evento_status',
      id,
      status,
      updatedBy: user?.nome || 'Sistema',
      updatedById: user?.id || 0,
    });

    if (evento) {
      if (status === 'publicado') {
        // Notifica a secretaria responsável pelo evento
        if (evento.criado_por) {
          notificar(evento.criado_por, {
            titulo: '✅ Evento publicado',
            corpo: `"${evento.titulo}" foi publicado na agenda.`,
            url: `/eventos`,
            tipo: 'evento_publicado',
          }).catch(() => {});
        }
      } else if (status === 'cancelado') {
        // Notifica admin + secom e também a secretaria criadora
        notificarRole(['admin', 'secom'], {
          titulo: '❌ Evento cancelado',
          corpo: `"${evento.titulo}" foi cancelado.`,
          url: `/eventos`,
          tipo: 'evento_cancelado',
        }, (evento as any).municipio_id).catch(() => {});
        if (evento.criado_por) {
          notificar(evento.criado_por, {
            titulo: '❌ Evento cancelado',
            corpo: `"${evento.titulo}" foi cancelado.`,
            url: `/eventos`,
            tipo: 'evento_cancelado',
          }).catch(() => {});
        }
      }
    }

    return res.json({ ok: true });
  } catch (error) {
    console.error('Error updating evento status:', error);
    return res.status(500).json({ ok: false, error: 'Erro interno' });
  }
};

export const removeCapa = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { evento, negado } = await buscarComAcesso(req);
    if (negado) return recusarJson(res, negado);
    deleteCapaFile((evento as any).imagem_capa);
    await EventoRepository.update(id, { imagem_capa: null });
    return res.json({ ok: true });
  } catch (error) {
    return res.status(500).json({ ok: false });
  }
};

export const arquivar = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const { negado } = await buscarComAcesso(req);
    if (negado) return recusarJson(res, negado);
    await Evento.update({ arquivado: true } as any, { where: { id } });
    return res.json({ ok: true });
  } catch (error) {
    console.error('Error archiving evento:', error);
    return res.status(500).json({ ok: false, error: 'Erro interno' });
  }
};

export const historico = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    const whereHist: any = { arquivado: true };
    if (user.role !== 'super_admin') whereHist.municipio_id = user.municipio_id;
    const eventos = await Evento.findAll({
      where: whereHist,
      include: [{ model: Secretaria, as: 'secretaria' }],
      order: [['data_inicio', 'DESC']],
    });
    res.render('eventos/historico', { title: 'Histórico de Eventos', eventos });
  } catch (error) {
    console.error('Error listing historico:', error);
    res.status(500).send('Internal Server Error');
  }
};

export const destroy = async (req: Request, res: Response) => {
  try {
    const user = (req as any).session.user;
    if (!['admin', 'secom', 'super_admin'].includes(user?.role)) {
      return res.status(403).json({ ok: false, error: 'Sem permissão' });
    }
    const id = Number(req.params.id);
    const { evento, negado } = await buscarComAcesso(req);
    if (negado) return recusarJson(res, negado);
    if ((evento as any).status !== 'cancelado') {
      return res.status(400).json({ ok: false, error: 'Só é possível excluir eventos cancelados' });
    }
    deleteCapaFile((evento as any).imagem_capa);
    await EventoResponsavel.destroy({ where: { evento_id: id } });
    await Evento.destroy({ where: { id } });
    return res.json({ ok: true });
  } catch (error) {
    console.error('Error deleting evento:', error);
    return res.status(500).json({ ok: false, error: 'Erro interno' });
  }
};

export const store = async (req: Request, res: Response) => {
  try {
    const { titulo, descricao, local, data_inicio, data_fim, tipo, secretaria_id } = req.body;
    const user = (req as any).session.user;
    const file = (req as any).file as Express.Multer.File | undefined;

    const secId = ['admin', 'secom', 'super_admin'].includes(user.role) ? secretaria_id : user.secretaria_id;
    // O município do evento segue o da secretaria escolhida, não o do criador —
    // relevante para super_admin, que pode cadastrar eventos em qualquer município.
    const secRegistro = secId ? await Secretaria.findByPk(Number(secId)) : null;
    const municipioIdEvento = secRegistro?.municipio_id || user.municipio_id;
    const planoId = req.body.plano_id ? Number(req.body.plano_id) : null;
    const acaoId = req.body.acao_id ? Number(req.body.acao_id) : null;
    const solicitacaoId = req.body.solicitacao_id ? Number(req.body.solicitacao_id) : null;

    const recusar = (motivo: string) => {
      descartarUpload(req);
      return res.status(403).send(motivo);
    };
    // Só super_admin pode cadastrar evento em secretaria de outro município.
    if (user.role !== 'super_admin' && secId && secRegistro?.municipio_id !== user.municipio_id) {
      return recusar('Secretaria inválida para o seu município');
    }
    if (!(await vinculoValido(user, municipioIdEvento, planoId, acaoId))) {
      return recusar('Plano ou ação inválidos para o seu município');
    }
    if (solicitacaoId) {
      const sol: any = await Solicitacao.findByPk(solicitacaoId);
      if (!sol || !podeAcessar(user, sol) || (sol.municipio_id && sol.municipio_id !== municipioIdEvento)) {
        return recusar('Solicitação inválida para o seu município');
      }
    }

    // Evento com data no passado é marcado como "Realizado" — não sabemos se
    // foi cancelado, então "Em planejamento" ficaria incorreto.
    const inicioDate = new Date(data_inicio);
    const statusInicial = !isNaN(inicioDate.getTime()) && inicioDate < new Date() ? 'realizado' : 'em_planejamento';

    const evento = await EventoRepository.create({
      titulo,
      descricao,
      local,
      data_inicio,
      data_fim,
      tipo,
      secretaria_id: secId,
      criado_por: user.id,
      municipio_id: municipioIdEvento,
      status: statusInicial,
      plano_id: planoId,
      imagem_capa: file ? capaUrl(file) : null,
    });

    const ids = await filtrarResponsaveis(parseIds(req.body.responsaveis), municipioIdEvento);
    if (ids.length) {
      await EventoResponsavel.bulkCreate(ids.map(uid => ({ evento_id: (evento as any).id, user_id: uid })));
    }

    const dataFmt = new Date(data_inicio).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' });
    notificarRole(['admin', 'secom'], {
      titulo: '📅 Novo evento cadastrado',
      corpo: `${titulo} — ${dataFmt}${local ? ' · ' + local : ''}`,
      url: `/eventos`,
      tipo: 'evento_novo',
    }, municipioIdEvento).catch(() => {});

    // Vincula à solicitação de origem (quando o evento foi criado a partir de uma solicitação)
    if (solicitacaoId) {
      await SolicitacaoComentario.create({
        solicitacao_id: solicitacaoId,
        autor_id: user.id,
        tipo: 'evento',
        texto: `Evento "${titulo}" criado a partir desta solicitação.`,
      }).catch(() => {});
      return res.redirect(`/solicitacoes/${solicitacaoId}`);
    }

    // Vincula ao planejamento se veio de uma ação
    if (acaoId && planoId) {
      await AcaoPlanejamento.update({ evento_id: (evento as any).id }, { where: { id: acaoId } }).catch(() => {});
      return res.redirect(`/planejamento/${planoId}`);
    }

    res.redirect('/eventos');
  } catch (error) {
    console.error('Error storing evento:', error);
    res.status(500).send('Internal Server Error');
  }
};
