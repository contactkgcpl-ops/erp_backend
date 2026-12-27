import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middleware/auth.middleware';
import { ProjectService } from './project.service';

export class ProjectController {
  // ==============================================================
  // CLIENTS ENDPOINTS (SUPER_ADMIN)
  // ==============================================================

  static async createClient(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.createClient(
        req.user!.companyId,
        req.user!.id,
        req.user!.roles,
        req.body
      );
      return res.status(201).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getClients(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.getClients(req.user!.companyId, req.query as any);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getClientById(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.getClientById(req.user!.companyId, req.params.id);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async updateClient(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.updateClient(req.user!.companyId, req.params.id, req.body);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async updateClientStatus(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.updateClientStatus(
        req.user!.companyId,
        req.params.id,
        req.user!.id,
        Boolean(req.body.isActive)
      );
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async resetClientPassword(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.resetClientPassword(
        req.user!.companyId,
        req.params.id,
        req.body || {}
      );
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async deleteClient(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.deleteClient(req.user!.companyId, req.params.id, req.user!.id);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getClientDashboardPreview(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.getClientDashboard(req.user!.companyId, req.params.id);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getClientDocumentLockerPreview(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const folderId = typeof req.query.folderId === 'string' ? req.query.folderId : undefined;
      const data = await ProjectService.getClientDocumentLocker(
        req.user!.companyId,
        req.params.id,
        folderId
      );
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  // ==============================================================
  // PROJECTS, MILESTONES & UPDATES ENDPOINTS
  // ==============================================================

  static async createProject(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.createProject(req.user!, req.body);
      return res.status(201).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getProjects(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.getProjects(req.user!, req.query as any);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getProjectById(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.getProjectById(req.user!, req.params.id);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async updateProject(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.updateProject(req.user!, req.params.id, req.body);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async overrideProjectProgress(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.overrideProjectProgress(req.user!, req.params.id, req.body);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async deleteProject(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.deleteProject(req.user!, req.params.id);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getMilestones(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.getMilestones(req.user!, req.params.id);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async createMilestone(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.createMilestone(req.user!, req.params.id, req.body);
      return res.status(201).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async updateMilestone(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.updateMilestone(
        req.user!,
        req.params.id,
        req.params.milestoneId,
        req.body
      );
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async deleteMilestone(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.deleteMilestone(
        req.user!,
        req.params.id,
        req.params.milestoneId
      );
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async createUpdate(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const files = req.files as Express.Multer.File[] | undefined;
      const data = await ProjectService.createUpdate(req.user!, req.params.id, req.body, files);
      return res.status(201).json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getUpdates(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.getUpdates(req.user!, req.params.id);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async updateProjectUpdate(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const files = req.files as Express.Multer.File[] | undefined;
      const data = await ProjectService.updateProjectUpdate(
        req.user!,
        req.params.id,
        req.params.updateId,
        req.body,
        files
      );
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getUpdateAttachment(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const download = req.query.download === '1' || req.query.download === 'true';
      if (req.query.raw === '1' || req.query.raw === 'true') {
        const file = await ProjectService.getUpdateAttachmentBuffer(
          req.user!,
          req.params.id,
          req.params.updateId,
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

      const data = await ProjectService.getUpdateAttachment(
        req.user!,
        req.params.id,
        req.params.updateId,
        req.params.attachmentId,
        download
      );
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  // ==============================================================
  // CLIENT PORTAL ENDPOINTS (CLIENT JWT STRICT)
  // ==============================================================

  static async getMyDashboard(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.getClientDashboard(req.user!.companyId, req.user!.clientId!);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getMyProjects(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.getProjects(req.user!, req.query as any);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getMyProjectById(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await ProjectService.getProjectById(req.user!, req.params.id);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getMyDocumentLocker(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const folderId = typeof req.query.folderId === 'string' ? req.query.folderId : undefined;
      const data = await ProjectService.getClientDocumentLocker(
        req.user!.companyId,
        req.user!.clientId!,
        folderId
      );
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }
}
