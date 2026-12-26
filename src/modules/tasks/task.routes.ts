import { Router } from 'express';
import { authenticateToken } from '../../middleware/auth.middleware';
import { optionalUploadAttachments } from '../../middleware/upload.middleware';
import { TaskController } from './task.controller';

const router = Router();

// All authenticated users can add and manage tasks within their hierarchy scope
router.use(authenticateToken);

router.get('/assignees', TaskController.getAssignees);
router.get('/clients', TaskController.getTaskClients);
router.get('/my-tasks', TaskController.getMyTasks);
router.get('/team-tasks', TaskController.getTeamTasks);
router.get('/summary', TaskController.getSummary);

router.get('/', TaskController.getTasks);
router.post('/', optionalUploadAttachments('files'), TaskController.createTask);
router.get('/:id', TaskController.getTaskById);
router.put('/:id', optionalUploadAttachments('files'), TaskController.updateTask);
router.patch('/:id/status', TaskController.updateTaskStatus);
router.post('/:id/comments', optionalUploadAttachments('files'), TaskController.addComment);
router.post('/:id/attachments', optionalUploadAttachments('files'), TaskController.addAttachments);
router.get('/:id/attachments/:attachmentId', TaskController.getAttachment);
router.delete('/:id/attachments/:attachmentId', TaskController.deleteAttachment);
router.delete('/:id', TaskController.deleteTask);

export default router;
