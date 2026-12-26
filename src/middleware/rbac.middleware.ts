import { Response, NextFunction } from 'express';
import { AuthRequest } from './auth.middleware';

const CLIENT_ALLOWED_MODULES = new Set(['CLIENT_PORTAL', 'PROJECTS', 'TASKS']);

export function isClientUser(user?: { userType?: string; roles?: string[] } | null): boolean {
  return Boolean(user && (user.userType === 'CLIENT' || user.roles?.includes('CLIENT')));
}

export function requireStaffUser(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized: No active session'
    });
  }
  if (isClientUser(req.user)) {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: Client portal accounts cannot access internal ERP modules'
    });
  }
  return next();
}

export function requireClientUser(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized: No active session'
    });
  }
  if (!isClientUser(req.user) || !req.user.clientId) {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: Client portal account required'
    });
  }
  return next();
}

export function requireSuperAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized: No active session'
    });
  }
  if (!req.user.roles.includes('SUPER_ADMIN')) {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: Super Admin access required'
    });
  }
  return next();
}

export function requirePermission(module: string, action: string) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Unauthorized: No active session'
      });
    }

    // Hard boundary: CLIENT users can never access internal ERP permission modules
    if (isClientUser(req.user) && !CLIENT_ALLOWED_MODULES.has(module.toUpperCase())) {
      return res.status(403).json({
        success: false,
        message: `Forbidden: Client accounts cannot access [${module.toUpperCase()}]`
      });
    }

    // Super Admin bypass
    if (req.user.roles.includes('SUPER_ADMIN') || req.user.permissions.includes('*')) {
      return next();
    }

    const requiredKey = `${module.toUpperCase()}:${action.toUpperCase()}`;
    const moduleWildcard = `${module.toUpperCase()}:*`;
    const dotKey = `${module.toLowerCase()}.${action.toLowerCase()}`;

    const hasPermission = req.user.permissions.some((p: string) => {
      const pUpper = p.toUpperCase();
      return (
        pUpper === requiredKey ||
        pUpper === moduleWildcard ||
        p.toLowerCase() === dotKey ||
        p === '*'
      );
    });

    if (hasPermission) {
      return next();
    }

    return res.status(403).json({
      success: false,
      message: `Forbidden: Missing required permission [${requiredKey}]`
    });
  };
}

