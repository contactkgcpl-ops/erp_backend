import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { AuthController } from './auth.controller';
import { authenticateToken } from '../../middleware/auth.middleware';
import { requirePermission } from '../../middleware/rbac.middleware';

const router = Router();

const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: {
    success: false,
    message: 'Too many authentication attempts. Please wait 15 minutes and try again.'
  },
  standardHeaders: true,
  legacyHeaders: false
});

// Public Setup & Authentication Routes
router.get('/setup-status', AuthController.getSetupStatus);
router.post('/setup-company', authRateLimiter, AuthController.setupCompany);
router.post('/setup-admin', authRateLimiter, AuthController.setupInitialAdmin);
router.post('/login', authRateLimiter, AuthController.login);
router.post('/refresh', AuthController.refresh);
router.post('/logout', authenticateToken, AuthController.logout);
router.get('/me', authenticateToken, AuthController.me);
router.post('/change-password', authenticateToken, AuthController.changePassword);

// User Management & Parent-User Hierarchy
router.get('/users/sub-users', authenticateToken, AuthController.getSubUsers);
router.get('/users/hierarchy', authenticateToken, AuthController.getUserHierarchy);
router.get('/users', authenticateToken, requirePermission('SETTINGS', 'VIEW'), AuthController.getUsers);
router.post('/users', authenticateToken, requirePermission('SETTINGS', 'CREATE'), AuthController.createUser);
router.put('/users/:id', authenticateToken, requirePermission('SETTINGS', 'EDIT'), AuthController.updateUser);
router.patch('/users/:id/roles', authenticateToken, requirePermission('SETTINGS', 'EDIT'), AuthController.assignUserRoles);
router.patch('/users/:id/parent', authenticateToken, requirePermission('SETTINGS', 'EDIT'), AuthController.assignParentUser);
router.patch('/users/:id/status', authenticateToken, requirePermission('SETTINGS', 'EDIT'), AuthController.toggleUserStatus);
router.post('/users/:id/reset-password', authenticateToken, requirePermission('SETTINGS', 'EDIT'), AuthController.resetUserPassword);
router.delete('/users/:id', authenticateToken, requirePermission('SETTINGS', 'DELETE'), AuthController.deleteUser);

// Roles & Permissions Management
router.get('/roles', authenticateToken, requirePermission('SETTINGS', 'VIEW'), AuthController.getRoles);
router.post('/roles', authenticateToken, requirePermission('SETTINGS', 'CREATE'), AuthController.createRole);
router.put('/roles/:id', authenticateToken, requirePermission('SETTINGS', 'EDIT'), AuthController.updateRole);
router.put('/roles/:id/permissions', authenticateToken, requirePermission('SETTINGS', 'EDIT'), AuthController.updateRolePermissions);
router.delete('/roles/:id', authenticateToken, requirePermission('SETTINGS', 'DELETE'), AuthController.deleteRole);
router.get('/permissions', authenticateToken, requirePermission('SETTINGS', 'VIEW'), AuthController.getAllPermissions);

// Company Profile Configuration
router.get('/company', authenticateToken, requirePermission('SETTINGS', 'VIEW'), AuthController.getCompanyProfile);
router.put('/company', authenticateToken, requirePermission('SETTINGS', 'EDIT'), AuthController.updateCompanyProfile);

export default router;

