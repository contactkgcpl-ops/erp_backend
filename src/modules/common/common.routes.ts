import { Router } from 'express';
import { CommonController } from './common.controller';
import { authenticateToken } from '../../middleware/auth.middleware';

const router = Router();

router.get('/search', authenticateToken, CommonController.search);
router.get('/notifications', authenticateToken, CommonController.getNotifications);
router.put('/notifications/read-all', authenticateToken, CommonController.markAllNotificationsRead);
router.put('/notifications/:id/read', authenticateToken, CommonController.markNotificationRead);

export default router;

