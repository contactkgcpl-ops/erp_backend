import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middleware/auth.middleware';
import { TaskService } from './task.service';
import { logActivity } from '../../services/audit.service';

export class TaskController {
  static async getAssignees(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const assignees = await TaskService.getAssignees(req.user!);
      return res.json({ success: true, data: assignees });
    } catch (err) {
      next(err);
    }
  }

  static async getTaskClients(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const clients = await TaskService.getTaskClients(req.user!);
      return res.json({ success: true, data: clients });
    } catch (err) {
      next(err);
    }
  }

  static async getTasks(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await TaskService.getTasks(req.user!, req.query as any);
      return res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async getMyTasks(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await TaskService.getTasks(req.user!, { ...(req.query as any), scope: 'my' });
      return res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async getTeamTasks(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await TaskService.getTasks(req.user!, { ...(req.query as any), scope: 'team' });
      return res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }

  static async getSummary(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const summary = await TaskService.getTaskSummary(req.user!);
      return res.json({ success: true, data: summary });
    } catch (err) {
      next(err);
    }
  }

  static async createTask(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const files = req.files as Express.Multer.File[] | undefined;
      const task = await TaskService.createTask(req.user!, req.body, files);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'TASKS',
        action: 'CREATE_TASK',
        entityId: task.id,
        entityType: 'Task',
        details: { taskNumber: task.taskNumber, title: task.title, assignedToId: task.assignedToId }
      });
      return res.status(201).json({
        success: true,
        message: 'Task created successfully',
        data: task
      });
    } catch (err) {
      next(err);
    }
  }

  static async getTaskById(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const task = await TaskService.getTaskById(req.user!, req.params.id);
      return res.json({ success: true, data: task });
    } catch (err) {
      next(err);
    }
  }

  static async updateTask(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const files = req.files as Express.Multer.File[] | undefined;
      const task = await TaskService.updateTask(req.user!, req.params.id, req.body, files);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'TASKS',
        action: 'UPDATE_TASK',
        entityId: req.params.id,
        entityType: 'Task'
      });
      return res.json({
        success: true,
        message: 'Task updated successfully',
        data: task
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateTaskStatus(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const task = await TaskService.updateTaskStatus(
        req.user!,
        req.params.id,
        req.body.status,
        req.body.comment
      );
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'TASKS',
        action: 'UPDATE_TASK_STATUS',
        entityId: req.params.id,
        entityType: 'Task',
        details: { status: task.status }
      });
      return res.json({
        success: true,
        message: 'Task status updated successfully',
        data: task
      });
    } catch (err) {
      next(err);
    }
  }

  static async addComment(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const files = req.files as Express.Multer.File[] | undefined;
      const comment = await TaskService.addComment(
        req.user!,
        req.params.id,
        req.body.comment,
        req.body.isInternal,
        req.body.attachments,
        files
      );
      return res.status(201).json({
        success: true,
        message: 'Comment added successfully',
        data: comment
      });
    } catch (err) {
      next(err);
    }
  }

  static async addAttachments(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const files = req.files as Express.Multer.File[] | undefined;
      const attachments = await TaskService.addAttachments(
        req.user!,
        req.params.id,
        req.body?.attachments,
        files
      );
      return res.status(201).json({
        success: true,
        message: 'Documents uploaded successfully',
        data: attachments
      });
    } catch (err) {
      next(err);
    }
  }

  static async getAttachment(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const download = req.query.download === '1' || req.query.download === 'true';
      if (req.query.raw === '1' || req.query.raw === 'true') {
        const file = await TaskService.getAttachmentBuffer(
          req.user!,
          req.params.id,
          req.params.attachmentId
        );
        const safeName = file.fileName.replace(/["\r\n]/g, '_');
        res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
        res.setHeader(
          'Content-Disposition',
          `${download ? 'attachment' : 'inline'}; filename="${safeName}"`
        );
        return res.send(file.buffer);
      }

      const attachment = await TaskService.getAttachment(
        req.user!,
        req.params.id,
        req.params.attachmentId,
        download
      );
      return res.json({ success: true, data: attachment });
    } catch (err) {
      next(err);
    }
  }

  static async deleteAttachment(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await TaskService.deleteAttachment(
        req.user!,
        req.params.id,
        req.params.attachmentId
      );
      return res.json({
        success: true,
        message: 'Document removed successfully',
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async deleteTask(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await TaskService.deleteTask(req.user!, req.params.id);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'TASKS',
        action: 'DELETE_TASK',
        entityId: req.params.id,
        entityType: 'Task'
      });
      return res.json({
        success: true,
        message: 'Task deleted successfully',
        data: result
      });
    } catch (err) {
      next(err);
    }
  }
}
