import { Op } from 'sequelize';
import Notificacao from '../database/models/Notificacao.ts';
import { User } from '../database/models/index.ts';
import { sendToUser } from './push.ts';
import { sseBroker } from './sse.ts';
import { sendWhatsapp } from './whatsapp.ts';

export interface NotifPayload {
  titulo: string;
  corpo?: string;
  url?: string;
  tipo?: string;
}

export async function notificar(userId: number, payload: NotifPayload): Promise<void> {
  try {
    await Notificacao.create({ user_id: userId, ...payload, lida: false });
    sseBroker.broadcast({ type: 'notificacao_nova', userId });
    sendToUser(userId, {
      title: payload.titulo,
      body:  payload.corpo || '',
      url:   payload.url,
      tag:   `${payload.tipo || 'notif'}-${userId}-${Date.now()}`,
    }).catch(() => {});
    sendWhatsapp(userId, payload).catch(() => {});
  } catch (err) {
    console.error('Erro ao criar notificação:', err);
  }
}

// Avisa quem tem o perfil no município informado; super_admin recebe de qualquer município.
// Sem município, só super_admin é avisado.
export async function notificarRole(role: string | string[], payload: NotifPayload, municipioId: number | null | undefined): Promise<void> {
  const roles = Array.isArray(role) ? role : [role];
  const alvo: any[] = [];
  if (municipioId) alvo.push({ role: roles, municipio_id: municipioId });
  if (roles.includes('super_admin')) alvo.push({ role: 'super_admin' });
  if (!alvo.length) return;
  const users = await User.findAll({ where: { ativo: true, [Op.or]: alvo }, attributes: ['id'] });
  await Promise.allSettled(users.map((u) => notificar(u.id, payload)));
}
