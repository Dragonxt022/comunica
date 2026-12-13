/**
 * Helpers para garantir isolamento por município em todas as queries.
 * super_admin respeita o município ativo da sessão quando selecionado.
 */

export function getActiveMid(req: any): number | null {
  const raw = req?.session?.activeMunicipioId;
  return raw ? parseInt(String(raw), 10) : null;
}

// Registro já carregado: super_admin acessa todos; os demais só o próprio município,
// e o perfil secretaria só a própria secretaria.
export function podeAcessar(user: any, registro: any): boolean {
  if (user.role === 'super_admin') return true;
  if (registro.municipio_id && registro.municipio_id !== user.municipio_id) return false;
  return user.role !== 'secretaria' || registro.secretaria_id === user.secretaria_id;
}

export function municipioWhere(user: any, extra: Record<string, any> = {}, activeMid?: number | null): Record<string, any> {
  if (user.role === 'super_admin') {
    if (activeMid) return { municipio_id: activeMid, ...extra };
    return extra;
  }
  return { municipio_id: user.municipio_id, ...extra };
}

export function secretariaWhere(user: any, extra: Record<string, any> = {}, activeMid?: number | null): Record<string, any> {
  if (user.role === 'super_admin') {
    if (activeMid) return { municipio_id: activeMid, ...extra };
    return extra;
  }
  if (user.role === 'secretaria') {
    return { municipio_id: user.municipio_id, secretaria_id: user.secretaria_id, ...extra };
  }
  return { municipio_id: user.municipio_id, ...extra };
}
