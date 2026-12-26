import { Router } from 'express';
import { authenticateToken } from '../../middleware/auth.middleware';
import { requirePermission, requireSuperAdmin } from '../../middleware/rbac.middleware';
import { optionalUploadAttachments } from '../../middleware/upload.middleware';
import { ProjectController } from './project.controller';

const router = Router();

router.use(authenticateToken);

// Read endpoints: SUPER_ADMIN + CLIENT (CLIENT strictly scoped to own clientId)
router.get('/', requirePermission('PROJECTS', 'VIEW'), ProjectController.getProjects);
router.get('/:id', requirePermission('PROJECTS', 'VIEW'), ProjectController.getProjectById);
router.get('/:id/milestones', requirePermission('PROJECTS', 'VIEW'), ProjectController.getMilestones);
router.get('/:id/updates', requirePermission('PROJECTS', 'VIEW'), ProjectController.getUpdates);
router.get(
  '/:id/updates/:updateId/attachments/:attachmentId',
  requirePermission('PROJECTS', 'VIEW'),
  ProjectController.getUpdateAttachment
);

// Write / manage endpoints: SUPER_ADMIN only
router.post('/', requireSuperAdmin, ProjectController.createProject);
router.put('/:id', requireSuperAdmin, ProjectController.updateProject);
router.patch('/:id/progress', requireSuperAdmin, ProjectController.overrideProjectProgress);
router.delete('/:id', requireSuperAdmin, ProjectController.deleteProject);

router.post('/:id/milestones', requireSuperAdmin, ProjectController.createMilestone);
router.put('/:id/milestones/:milestoneId', requireSuperAdmin, ProjectController.updateMilestone);
router.delete('/:id/milestones/:milestoneId', requireSuperAdmin, ProjectController.deleteMilestone);

router.post('/:id/updates', requireSuperAdmin, optionalUploadAttachments('files'), ProjectController.createUpdate);
router.put(
  '/:id/updates/:updateId',
  requireSuperAdmin,
  optionalUploadAttachments('files'),
  ProjectController.updateProjectUpdate
);

export default router;
