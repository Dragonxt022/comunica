import { Router, Request, Response, NextFunction } from 'express';
import { apiAuth, exigir, erroApi } from '../../middlewares/api-auth.middleware.ts';
import * as api from './controller.ts';

const router = Router();

router.use(apiAuth);

router.get('/municipios', exigir('secretarias:ler'), api.listMunicipios);
router.get('/secretarias', exigir('secretarias:ler'), api.listSecretarias);
router.get('/eventos', exigir('eventos:ler'), api.listEventos);
router.get('/solicitacoes', exigir('solicitacoes:ler'), api.listSolicitacoes);
router.get('/solicitacoes/:numero', exigir('solicitacoes:ler'), api.showSolicitacao);
router.post('/solicitacoes', exigir('solicitacoes:criar'), api.createSolicitacao);
router.patch('/solicitacoes/:numero/status', exigir('solicitacoes:status'), api.updateStatus);

router.use((_req: Request, res: Response) => { erroApi(res, 404, 'nao_encontrado', 'Endpoint inexistente.'); });

// JSON malformado ou grande demais: responde em JSON e sem repetir o conteúdo recebido.
// Fica fora do router porque o erro nasce no express.json(), antes de chegar nele.
const erroDeLeitura = (err: any, _req: Request, res: Response, _next: NextFunction) => {
  erroApi(res, err?.status || 500, 'requisicao_invalida', 'Não foi possível ler a requisição.');
};

export default [router, erroDeLeitura];
