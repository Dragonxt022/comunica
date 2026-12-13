import * as Repo from './repository.ts';
import { podeAcessar } from '../../lib/municipio-filter.ts';

// Plano/ação vindos do formulário de solicitação ou evento: precisam ser acessíveis ao
// usuário, do mesmo município do registro que será criado e coerentes entre si.
export async function vinculoValido(user: any, municipioId: number, planoId: number | null, acaoId: number | null): Promise<boolean> {
  const serve = (plano: any) =>
    !!plano && podeAcessar(user, plano) && (!plano.municipio_id || plano.municipio_id === municipioId);
  if (planoId !== null && !serve(await Repo.findPlanoById(planoId))) return false;
  if (acaoId === null) return true;
  const acao: any = await Repo.findAcaoById(acaoId);
  return !!acao && (planoId === null || acao.plano_id === planoId) && serve(acao.plano);
}
