import { Response, NextFunction } from 'express';
import { AuthRequest } from '../../middleware/auth.middleware';
import { SessionService } from './session.service';
import { logActivity } from '../../services/audit.service';

export class SessionController {
  static async getSessions(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await SessionService.getSessions(req.user!, req.query as any);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getMyHistory(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await SessionService.getSessions(req.user!, {
        ...(req.query as any),
        userId: req.user!.id
      });
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getCalendarReport(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await SessionService.getCalendarReport(req.user!, req.query as any);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async getLiveSessions(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const data = await SessionService.getLiveSessions(req.user!);
      return res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async forceLogout(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const updated = await SessionService.forceLogoutSession(req.user!, req.params.id);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'AUTH',
        action: 'FORCE_LOGOUT_SESSION',
        entityId: req.params.id,
        entityType: 'UserSessionLog'
      });
      return res.json({
        success: true,
        message: 'Session closed successfully',
        data: updated
      });
    } catch (err) {
      next(err);
    }
  }
}
