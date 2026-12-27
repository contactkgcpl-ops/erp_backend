import { Router } from 'express';
import { authenticateToken } from '../../middleware/auth.middleware';
import { requireClientUser } from '../../middleware/rbac.middleware';
import { ProjectController } from './project.controller';

const router = Router();

router.use(authenticateToken);
router.use(requireClientUser);

router.get('/dashboard', ProjectController.getMyDashboard);
router.get('/projects', ProjectController.getMyProjects);
router.get('/projects/:id', ProjectController.getMyProjectById);
router.get('/document-locker', ProjectController.getMyDocumentLocker);

export default router;
