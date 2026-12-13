import { Op } from 'sequelize';
import User from '../database/models/User.ts';

// Só aceita como responsável quem é do município do evento (ou super_admin).
export async function filtrarResponsaveis(ids: number[], municipioId: number | null | undefined): Promise<number[]> {
  if (!ids.length || !municipioId) return ids;
  const validos = await User.findAll({
    where: { id: ids, [Op.or]: [{ municipio_id: municipioId }, { role: 'super_admin' }] },
    attributes: ['id'],
  });
  return validos.map((u: any) => u.id);
}
