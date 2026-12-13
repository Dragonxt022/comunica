// Regra única de mudança de status, usada pela tela e pela API.
import type { Transaction } from 'sequelize';
import { Solicitacao, SolicitacaoComentario } from '../../database/models/index.ts';
import { sseBroker } from '../../lib/sse.ts';
import { notificar } from '../../lib/notificacao.ts';
import { STATUS_SOLICITACAO } from '../../lib/status-solicitacao.ts';

export const STATUS_PERMITIDOS: string[] = STATUS_SOLICITACAO.map((s) => s.key);

const AVISOS: Record<string, { titulo: string; corpo: string; tipo: string }> = {
  'produção':   { titulo: 'Em produção',           corpo: 'sua solicitação entrou em produção.',                tipo: 'solicitacao_producao'  },
  'concluído':  { titulo: 'Pronto para revisão',   corpo: 'o material está pronto — aguardando sua aprovação.', tipo: 'solicitacao_concluida' },
  'finalizado': { titulo: 'Material finalizado',   corpo: 'sua solicitação foi finalizada com sucesso.',        tipo: 'solicitacao_aprovada'  },
  'cancelado':  { titulo: 'Solicitação cancelada', corpo: 'sua solicitação foi cancelada pela SECOM.',          tipo: 'solicitacao_cancelada' },
};

export async function gravarStatus(id: number, status: string, autorId: number, transaction?: Transaction) {
  await Solicitacao.update({ status }, { where: { id }, transaction });
  await SolicitacaoComentario.create(
    { solicitacao_id: id, autor_id: autorId, tipo: 'evento', texto: `Status alterado para "${status}"` },
    { transaction }
  );
}

// Tempo real + aviso ao autor. Chamar somente depois de gravado.
export async function avisarStatus(id: number, status: string, ator: { id: number; nome: string }) {
  sseBroker.broadcast({ type: 'solicitacao_status', id, status, updatedBy: ator.nome, updatedById: ator.id });

  const aviso = AVISOS[status];
  if (!aviso) return;
  const sol = await Solicitacao.findByPk(id);
  if (!sol?.criado_por) return;
  notificar(sol.criado_por, {
    titulo: aviso.titulo,
    corpo: `"${sol.titulo}" — ${aviso.corpo}`,
    url: `/solicitacoes/${id}`,
    tipo: aviso.tipo,
  }).catch(() => {});
}
