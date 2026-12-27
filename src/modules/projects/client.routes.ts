import { Router } from 'express';
import { authenticateToken } from '../../middleware/auth.middleware';
import { requireSuperAdmin } from '../../middleware/rbac.middleware';
import { ProjectController } from './project.controller';

const router = Router();

router.use(authenticateToken);
router.use(requireSuperAdmin);

router.post('/', ProjectController.createClient);
router.get('/', ProjectController.getClients);
router.get('/:id/dashboard', ProjectController.getClientDashboardPreview);
router.get('/:id/document-locker', ProjectController.getClientDocumentLockerPreview);
router.get('/:id', ProjectController.getClientById);
router.put('/:id', ProjectController.updateClient);
router.patch('/:id/status', ProjectController.updateClientStatus);
router.post('/:id/reset-password', ProjectController.resetClientPassword);
router.delete('/:id', ProjectController.deleteClient);

export default router;
