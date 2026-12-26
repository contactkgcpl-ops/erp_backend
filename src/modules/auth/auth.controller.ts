import { Request, Response, NextFunction } from 'express';
import { AuthService } from './auth.service';
import { AuthRequest } from '../../middleware/auth.middleware';
import { logActivity } from '../../services/audit.service';

export class AuthController {
  static async getSetupStatus(req: Request, res: Response, next: NextFunction) {
    try {
      const status = await AuthService.getSetupStatus();
      return res.json({
        success: true,
        data: status
      });
    } catch (err) {
      next(err);
    }
  }

  static async setupCompany(req: Request, res: Response, next: NextFunction) {
    try {
      const company = await AuthService.setupCompany(req.body);
      return res.status(201).json({
        success: true,
        message: 'Company profile saved successfully',
        data: company
      });
    } catch (err) {
      next(err);
    }
  }

  static async setupInitialAdmin(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await AuthService.setupInitialAdmin(req.body);
      await logActivity({
        companyId: result.user.company.id,
        userId: result.user.id,
        module: 'AUTH',
        action: 'INITIAL_ADMIN_SETUP',
        ipAddress: req.ip,
        userAgent: req.headers['user-agent']
      });

      return res.status(201).json({
        success: true,
        message: 'Initial Super Admin account configured successfully',
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async login(req: Request, res: Response, next: NextFunction) {
    try {
      const { email, password } = req.body;
      const result = await AuthService.login(email, password, {
        ipAddress: req.ip,
        userAgent: req.headers['user-agent']
      });

      await logActivity({
        companyId: result.user.company.id,
        userId: result.user.id,
        module: 'AUTH',
        action: 'LOGIN',
        ipAddress: req.ip,
        userAgent: req.headers['user-agent']
      });

      return res.json({
        success: true,
        message: 'Login successful',
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async refresh(req: Request, res: Response, next: NextFunction) {
    try {
      const { refreshToken } = req.body;
      const result = await AuthService.refresh(refreshToken);
      return res.json({
        success: true,
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async logout(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      if (req.user) {
        await AuthService.logout(req.user.id, req.user.sessionId);
        await logActivity({
          companyId: req.user.companyId,
          userId: req.user.id,
          module: 'AUTH',
          action: 'LOGOUT',
          ipAddress: req.ip,
          userAgent: req.headers['user-agent']
        });
      }
      return res.json({
        success: true,
        message: 'Logged out successfully'
      });
    } catch (err) {
      next(err);
    }
  }

  static async me(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const user = await AuthService.me(req.user!.id);
      return res.json({
        success: true,
        data: user
      });
    } catch (err) {
      next(err);
    }
  }

  static async changePassword(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const { currentPassword, newPassword } = req.body;
      await AuthService.changePassword(req.user!.id, currentPassword, newPassword);

      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'AUTH',
        action: 'CHANGE_PASSWORD',
        ipAddress: req.ip
      });

      return res.json({
        success: true,
        message: 'Password updated successfully'
      });
    } catch (err) {
      next(err);
    }
  }

  static async getUsers(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const users = await AuthService.getUsers(req.user!.companyId);
      return res.json({
        success: true,
        data: users
      });
    } catch (err) {
      next(err);
    }
  }

  static async createUser(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const newUser = await AuthService.createUser(
        req.user!.companyId,
        req.body,
        req.user!.roles,
        req.user!.id
      );
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'CREATE_USER',
        entityId: newUser.id,
        entityType: 'User',
        details: { email: newUser.email, name: `${newUser.firstName} ${newUser.lastName}` }
      });
      return res.status(201).json({
        success: true,
        message: 'User created successfully',
        data: newUser
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateUser(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const updatedUser = await AuthService.updateUser(
        req.user!.companyId,
        req.params.id,
        req.body,
        req.user!.roles,
        req.user!.id
      );
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'UPDATE_USER',
        entityId: req.params.id,
        entityType: 'User'
      });
      return res.json({
        success: true,
        message: 'User profile and role assignments updated successfully',
        data: updatedUser
      });
    } catch (err) {
      next(err);
    }
  }

  static async assignUserRoles(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await AuthService.assignUserRoles(
        req.user!.companyId,
        req.params.id,
        req.body.roleIds,
        req.user!.roles
      );
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'ASSIGN_USER_ROLES',
        entityId: req.params.id,
        entityType: 'User'
      });
      return res.json({
        success: true,
        message: 'Roles assigned successfully',
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async assignParentUser(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await AuthService.assignParentUser(
        req.user!.companyId,
        req.params.id,
        req.body.parentUserId ?? null
      );
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'ASSIGN_PARENT_USER',
        entityId: req.params.id,
        entityType: 'User'
      });
      return res.json({
        success: true,
        message: 'Parent user assigned successfully',
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async getSubUsers(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const subUsers = await AuthService.getSubUsers(
        req.user!,
        typeof req.query.parentUserId === 'string' ? req.query.parentUserId : undefined
      );
      return res.json({
        success: true,
        data: subUsers
      });
    } catch (err) {
      next(err);
    }
  }

  static async getUserHierarchy(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const tree = await AuthService.getUserHierarchy(req.user!);
      return res.json({
        success: true,
        data: tree
      });
    } catch (err) {
      next(err);
    }
  }

  static async toggleUserStatus(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await AuthService.toggleUserStatus(req.user!.companyId, req.params.id, req.user!.id, req.user!.roles);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: result.isActive ? 'ACTIVATE_USER' : 'DEACTIVATE_USER',
        entityId: req.params.id,
        entityType: 'User'
      });
      return res.json({
        success: true,
        message: `User successfully ${result.isActive ? 'activated' : 'deactivated'}`,
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async resetUserPassword(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await AuthService.resetUserPassword(
        req.user!.companyId,
        req.params.id,
        req.body.newPassword,
        req.user!.roles,
        Boolean(req.body.autoGenerate)
      );
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'RESET_PASSWORD',
        entityId: req.params.id,
        entityType: 'User'
      });
      return res.json({
        success: true,
        message: 'User password reset successfully',
        data: result
      });
    } catch (err) {
      next(err);
    }
  }

  static async deleteUser(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const result = await AuthService.deleteUser(req.user!.companyId, req.params.id, req.user!.id, req.user!.roles);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'DELETE_USER',
        entityId: req.params.id,
        entityType: 'User'
      });
      return res.json({
        success: true,
        ...result
      });
    } catch (err) {
      next(err);
    }
  }

  // ==========================================
  // ROLES & PERMISSIONS
  // ==========================================

  static async getRoles(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const roles = await AuthService.getRoles(req.user!.companyId);
      return res.json({
        success: true,
        data: roles
      });
    } catch (err) {
      next(err);
    }
  }

  static async getAllPermissions(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const permissions = await AuthService.getAllPermissions();
      return res.json({
        success: true,
        data: permissions
      });
    } catch (err) {
      next(err);
    }
  }

  static async createRole(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const role = await AuthService.createRole(req.user!.companyId, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'CREATE_ROLE',
        entityId: role.id,
        entityType: 'Role',
        details: { name: role.name, code: role.code }
      });
      return res.status(201).json({
        success: true,
        message: 'Custom role created successfully',
        data: role
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateRole(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const role = await AuthService.updateRole(req.user!.companyId, req.params.id, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'UPDATE_ROLE',
        entityId: req.params.id,
        entityType: 'Role'
      });
      return res.json({
        success: true,
        message: 'Role updated successfully',
        data: role
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateRolePermissions(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const role = await AuthService.updateRolePermissions(req.user!.companyId, req.params.id, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'UPDATE_ROLE_PERMISSIONS',
        entityId: req.params.id,
        entityType: 'Role'
      });
      return res.json({
        success: true,
        message: 'Role permissions matrix updated successfully',
        data: role
      });
    } catch (err) {
      next(err);
    }
  }

  static async deleteRole(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      await AuthService.deleteRole(req.user!.companyId, req.params.id);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'DELETE_ROLE',
        entityId: req.params.id,
        entityType: 'Role'
      });
      return res.json({
        success: true,
        message: 'Role deleted successfully'
      });
    } catch (err) {
      next(err);
    }
  }

  // ==========================================
  // COMPANY & CONFIGURATIONS
  // ==========================================

  static async getCompanyProfile(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const company = await AuthService.getCompanyProfile(req.user!.companyId);
      return res.json({
        success: true,
        data: company
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateCompanyProfile(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const updated = await AuthService.updateCompanyProfile(req.user!.companyId, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'UPDATE_COMPANY_PROFILE',
        entityId: req.user!.companyId,
        entityType: 'Company'
      });
      return res.json({
        success: true,
        message: 'Company business profile updated successfully',
        data: updated
      });
    } catch (err) {
      next(err);
    }
  }

  static async getBranches(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const branches = await AuthService.getBranches(req.user!.companyId);
      return res.json({
        success: true,
        data: branches
      });
    } catch (err) {
      next(err);
    }
  }

  static async createBranch(req: AuthRequest, res: Response, next: NextFunction) {
    try {
      const branch = await AuthService.createBranch(req.user!.companyId, req.body);
      await logActivity({
        companyId: req.user!.companyId,
        userId: req.user!.id,
        module: 'SETTINGS',
        action: 'CREATE_BRANCH',
        entityId: branch.id,
        entityType: 'Branch'
      });
      return res.status(201).json({
        success: true,
        message: 'Branch / Godown created successfully',
        data: branch
      });
    } catch (err) {
      next(err);
    }
  }
}

