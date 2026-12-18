import { Router } from 'express';
import { authenticateToken } from '../../middleware/auth.middleware';
import { SessionController } from './session.controller';

const router = Router();

router.use(authenticateToken);

router.get('/calendar', SessionController.getCalendarReport);
router.get('/my-history', SessionController.getMyHistory);
router.get('/live', SessionController.getLiveSessions);
router.get('/', SessionController.getSessions);
router.post('/:id/force-logout', SessionController.forceLogout);

export default router;
