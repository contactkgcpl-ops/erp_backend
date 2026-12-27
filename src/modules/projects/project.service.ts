import { prisma } from '../../config/db';
import { emitUserEvent } from '../../config/socket';
import { AuthenticatedUser } from '../../middleware/auth.middleware';
import { isClientUser } from '../../middleware/rbac.middleware';
import { generateDocumentNumber } from '../../services/documentSequence.service';
import {
  AttachmentInput,
  cleanupStoredFiles,
  parseBooleanField,
  prepareAttachmentFiles,
  projectUpdateAttachmentMetaSelect,
  taskAttachmentMetaSelect,
  uploadPreparedFiles
} from '../../utils/attachment';
import { StorageService } from '../../services/storage.service';
import { GoogleDriveService } from '../../services/googleDrive.service';
import { AuthService } from '../auth/auth.service';

export const PROJECT_STATUSES = ['PLANNING', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'] as const;
export const MILESTONE_STATUSES = ['TODO', 'IN_PROGRESS', 'COMPLETED'] as const;

function buildError(message: string, statusCode: number, field?: string) {
  const err: any = new Error(message);
  err.statusCode = statusCode;
  err.errors = [field ? { field, message } : { message }];
  return err;
}

export async function notifyUserSafe(params: {
  companyId: string;
  userId: string;
  title: string;
  message: string;
  type?: string;
  link?: string | null;
}) {
  try {
    const notification = await prisma.notification.create({
      data: {
        companyId: params.companyId,
        userId: params.userId,
        title: params.title,
        message: params.message,
        type: params.type || 'INFO',
        link: params.link || null
      }
    });
    emitUserEvent(params.userId, 'notification', notification);
  } catch {
    // Non-critical notification failures should not abort primary business actions
  }
}

function normalizeOptionalDate(value: string | null | undefined, field: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || (typeof value === 'string' && value.trim() === '')) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw buildError(`Invalid ${field} format`, 400, field);
  }
  return parsed;
}

export class ProjectService {
  /**
   * Recalculates project.progressPercent from completed milestones inside a transaction.
   */
  static async recalculateProjectProgress(tx: any, projectId: string): Promise<number> {
    const project = await tx.project.findUnique({
      where: { id: projectId },
      select: { id: true, autoCalculateProgress: true, progressPercent: true }
    });
    if (!project) return 0;
    if (!project.autoCalculateProgress) {
      return Number(project.progressPercent);
    }

    const milestones = await tx.projectMilestone.findMany({
      where: { projectId },
      select: { status: true }
    });

    const totalCount = milestones.length;
    const completedCount = milestones.filter((m: any) => m.status === 'COMPLETED').length;

    const progressPercent =
      totalCount > 0 ? Math.round((completedCount / totalCount) * 10000) / 100 : 0;

    await tx.project.update({
      where: { id: projectId },
      data: { progressPercent }
    });

    return progressPercent;
  }

  private static async getAccessibleProjectOrThrow(actor: AuthenticatedUser, projectId: string) {
    const project = await prisma.project.findFirst({
      where: { id: projectId, companyId: actor.companyId, deletedAt: null },
      include: {
        client: {
          select: {
            id: true,
            userId: true,
            companyName: true,
            contactName: true,
            email: true,
            phone: true,
            isActive: true
          }
        }
      }
    });

    if (!project) {
      throw buildError('Project not found', 404, 'projectId');
    }

    if (isClientUser(actor) && project.clientId !== actor.clientId) {
      throw buildError('Forbidden: You do not have access to this project', 403);
    }

    return project;
  }

  // ==============================================================
  // CLIENTS MANAGEMENT (SUPER_ADMIN)
  // ==============================================================

  static async createClient(
    companyId: string,
    actorId: string,
    actorRoles: string[],
    body: {
      companyName: string;
      contactName?: string;
      firstName?: string;
      lastName?: string;
      email: string;
      phone?: string;
      address?: string;
      notes?: string;
      driveLink?: string;
      clientDriveLink?: string;
      password?: string;
      autoGeneratePassword?: boolean;
      mustChangePassword?: boolean;
      project?: any;
    }
  ) {
    const fullContact = (body.contactName || `${body.firstName || ''} ${body.lastName || ''}`).trim();
    if (!fullContact) {
      throw buildError('Contact name is required', 400, 'contactName');
    }
    const parts = fullContact.split(/\s+/);
    const firstName = body.firstName?.trim() || parts[0];
    const lastName = body.lastName?.trim() ?? parts.slice(1).join(' ');

    const created: any = await AuthService.createUser(
      companyId,
      {
        userType: 'CLIENT',
        firstName,
        lastName,
        email: body.email,
        phone: body.phone,
        password: body.password,
        autoGeneratePassword: Boolean(body.autoGeneratePassword),
        mustChangePassword: body.mustChangePassword ?? true,
        clientCompanyName: body.companyName,
        clientAddress: body.address,
        clientNotes: body.notes,
        clientDriveLink: body.driveLink ?? body.clientDriveLink,
        project: body.project
      },
      actorRoles,
      actorId
    );

    return {
      client: {
        ...created.clientProfile,
        mustChangePassword: created.mustChangePassword
      },
      credentials: {
        email: created.email,
        temporaryPassword: created.temporaryPassword,
        role: 'CLIENT'
      },
      ...(created.project
        ? {
            project: {
              id: created.project.id,
              code: created.project.code,
              name: created.project.name,
              status: created.project.status,
              progressPercent: Number(created.project.progressPercent),
              startDate: created.project.startDate,
              expectedEndDate: created.project.expectedEndDate
            }
          }
        : {})
    };
  }

  static async getClients(
    companyId: string,
    query: { search?: string; isActive?: string; page?: any; limit?: any }
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const where: any = { companyId, deletedAt: null };
    if (query.isActive === 'true') where.isActive = true;
    else if (query.isActive === 'false') where.isActive = false;

    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { companyName: { contains: q } },
        { contactName: { contains: q } },
        { email: { contains: q } },
        { phone: { contains: q } }
      ];
    }

    const [clients, total] = await Promise.all([
      prisma.client.findMany({
        where,
        include: {
          user: {
            select: { id: true, lastLoginAt: true, mustChangePassword: true, isActive: true }
          },
          projects: {
            where: { deletedAt: null },
            select: { id: true, progressPercent: true, status: true }
          },
          tasks: {
            where: { status: { notIn: ['COMPLETED', 'CANCELLED'] } },
            select: { id: true }
          }
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit
      }),
      prisma.client.count({ where })
    ]);

    const items = clients.map((c) => {
      const projectsCount = c.projects.length;
      const avgProgressPercent =
        projectsCount > 0
          ? Math.round(
              (c.projects.reduce((sum, p) => sum + Number(p.progressPercent || 0), 0) / projectsCount) * 100
            ) / 100
          : 0;

      return {
        id: c.id,
        userId: c.userId,
        companyName: c.companyName,
        contactName: c.contactName,
        email: c.email,
        phone: c.phone,
        address: c.address,
        driveLink: c.driveLink,
        isActive: c.isActive,
        mustChangePassword: Boolean(c.user?.mustChangePassword),
        lastLoginAt: c.user?.lastLoginAt || null,
        projectsCount,
        avgProgressPercent,
        openTasksCount: c.tasks.length,
        createdAt: c.createdAt
      };
    });

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    };
  }

  static async getClientById(companyId: string, clientId: string) {
    const client = await prisma.client.findFirst({
      where: { id: clientId, companyId, deletedAt: null },
      include: {
        user: { select: { id: true, email: true, isActive: true, lastLoginAt: true, mustChangePassword: true } },
        projects: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
          include: {
            _count: { select: { milestones: true, tasks: true } }
          }
        }
      }
    });
    if (!client) throw buildError('Client not found', 404);

    const openTasksCount = await prisma.task.count({
      where: {
        companyId,
        clientId: client.id,
        status: { notIn: ['COMPLETED', 'CANCELLED'] }
      }
    });

    return {
      ...client,
      projects: client.projects.map((p) => ({
        ...p,
        progressPercent: Number(p.progressPercent)
      })),
      openTasksCount
    };
  }

  static async updateClient(
    companyId: string,
    clientId: string,
    body: {
      companyName?: string;
      contactName?: string;
      email?: string;
      phone?: string | null;
      address?: string | null;
      notes?: string | null;
      driveLink?: string | null;
      clientDriveLink?: string | null;
    }
  ) {
    const client = await prisma.client.findFirst({
      where: { id: clientId, companyId, deletedAt: null }
    });
    if (!client) throw buildError('Client not found', 404);

    const contactName = body.contactName !== undefined ? body.contactName.trim() : client.contactName;
    const [firstName, ...rest] = contactName.split(/\s+/);
    const lastName = rest.join(' ');

    return AuthService.updateUser(
      companyId,
      client.userId,
      {
        firstName: firstName || undefined,
        lastName,
        email: body.email,
        phone: body.phone ?? undefined,
        clientCompanyName: body.companyName,
        clientAddress: body.address ?? undefined,
        clientNotes: body.notes ?? undefined,
        clientDriveLink:
          body.driveLink !== undefined
            ? body.driveLink
            : body.clientDriveLink !== undefined
              ? body.clientDriveLink
              : undefined
      },
      ['SUPER_ADMIN']
    );
  }

  static async updateClientStatus(companyId: string, clientId: string, currentUserId: string, isActive: boolean) {
    const client = await prisma.client.findFirst({
      where: { id: clientId, companyId, deletedAt: null }
    });
    if (!client) throw buildError('Client not found', 404);

    const user = await prisma.user.findUnique({ where: { id: client.userId }, select: { isActive: true } });
    if (user && user.isActive !== Boolean(isActive)) {
      return AuthService.toggleUserStatus(companyId, client.userId, currentUserId, ['SUPER_ADMIN']);
    }

    await prisma.client.update({
      where: { id: client.id },
      data: { isActive: Boolean(isActive) }
    });
    return { id: client.userId, isActive: Boolean(isActive) };
  }

  static async resetClientPassword(
    companyId: string,
    clientId: string,
    body: { newPassword?: string; autoGenerate?: boolean }
  ) {
    const client = await prisma.client.findFirst({
      where: { id: clientId, companyId, deletedAt: null }
    });
    if (!client) throw buildError('Client not found', 404);

    return AuthService.resetUserPassword(
      companyId,
      client.userId,
      body.newPassword,
      ['SUPER_ADMIN'],
      Boolean(body.autoGenerate)
    );
  }

  static async deleteClient(companyId: string, clientId: string, currentUserId: string) {
    const client = await prisma.client.findFirst({
      where: { id: clientId, companyId, deletedAt: null }
    });
    if (!client) throw buildError('Client not found', 404);
    return AuthService.deleteUser(companyId, client.userId, currentUserId, ['SUPER_ADMIN']);
  }

  // ==============================================================
  // PROJECTS CRUD
  // ==============================================================

  static async createProject(
    actor: AuthenticatedUser,
    body: {
      clientId: string;
      code?: string;
      name: string;
      description?: string;
      status?: string;
      autoCalculateProgress?: boolean;
      progressPercent?: number;
      startDate?: string;
      expectedEndDate?: string;
      milestones?: Array<{
        title: string;
        description?: string;
        status?: string;
        sortOrder?: number;
        dueDate?: string;
      }>;
    }
  ) {
    if (!body.clientId?.trim()) throw buildError('clientId is required', 400, 'clientId');
    if (!body.name?.trim()) throw buildError('Project name is required', 400, 'name');

    const status = body.status ? String(body.status).toUpperCase() : 'PLANNING';
    if (!PROJECT_STATUSES.includes(status as any)) {
      throw buildError(`Invalid project status. Allowed: ${PROJECT_STATUSES.join(', ')}`, 400, 'status');
    }

    const client = await prisma.client.findFirst({
      where: { id: body.clientId.trim(), companyId: actor.companyId, deletedAt: null }
    });
    if (!client) throw buildError('Client not found in this company', 404, 'clientId');

    const autoCalc = body.autoCalculateProgress !== undefined ? Boolean(body.autoCalculateProgress) : true;
    const rawMilestones = Array.isArray(body.milestones)
      ? body.milestones.filter((m) => m?.title?.trim())
      : [];

    const project = await prisma.$transaction(async (tx) => {
      const projectCode = body.code?.trim()
        ? body.code.trim().toUpperCase()
        : await generateDocumentNumber(actor.companyId, 'PROJECT', 'PRJ', tx);

      const duplicate = await tx.project.findFirst({
        where: { companyId: actor.companyId, code: projectCode, deletedAt: null }
      });
      if (duplicate) {
        throw buildError(`Project code "${projectCode}" already exists`, 409, 'code');
      }

      const created = await tx.project.create({
        data: {
          companyId: actor.companyId,
          clientId: client.id,
          code: projectCode,
          name: body.name.trim(),
          description: body.description?.trim() || null,
          status,
          autoCalculateProgress: autoCalc,
          progressPercent: autoCalc ? 0 : Math.min(100, Math.max(0, Number(body.progressPercent) || 0)),
          startDate: normalizeOptionalDate(body.startDate, 'startDate') ?? null,
          expectedEndDate: normalizeOptionalDate(body.expectedEndDate, 'expectedEndDate') ?? null,
          completedAt: status === 'COMPLETED' ? new Date() : null,
          createdById: actor.id,
          milestones:
            rawMilestones.length > 0
              ? {
                  create: rawMilestones.map((m, idx) => {
                    const msStatus = m.status && MILESTONE_STATUSES.includes(m.status.toUpperCase() as any)
                      ? m.status.toUpperCase()
                      : 'TODO';
                    return {
                      title: m.title.trim(),
                      description: m.description?.trim() || null,
                      status: msStatus,
                      sortOrder: m.sortOrder !== undefined ? Number(m.sortOrder) : idx + 1,
                      dueDate: normalizeOptionalDate(m.dueDate, 'dueDate') ?? null,
                      completedAt: msStatus === 'COMPLETED' ? new Date() : null
                    };
                  })
                }
              : undefined
        }
      });

      await this.recalculateProjectProgress(tx, created.id);

      return tx.project.findUnique({
        where: { id: created.id },
        include: {
          client: { select: { id: true, companyName: true, contactName: true, email: true } },
          milestones: { orderBy: { sortOrder: 'asc' } }
        }
      });
    });

    await notifyUserSafe({
      companyId: actor.companyId,
      userId: client.userId,
      title: `New Project Added: ${project!.name}`,
      message: `Project ${project!.code} (${project!.name}) is now live in your Client Portal.`,
      type: 'PROJECT_CREATED',
      link: `/client/projects/${project!.id}`
    });

    return {
      ...project!,
      progressPercent: Number(project!.progressPercent)
    };
  }

  static async getProjects(
    actor: AuthenticatedUser,
    query: { clientId?: string; status?: string; search?: string; page?: any; limit?: any }
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;

    const where: any = { companyId: actor.companyId, deletedAt: null };
    if (isClientUser(actor)) {
      if (!actor.clientId) return { items: [], pagination: { page, limit, total: 0, totalPages: 1 } };
      where.clientId = actor.clientId;
    } else if (query.clientId?.trim()) {
      where.clientId = query.clientId.trim();
    }

    if (query.status && query.status !== 'ALL') {
      where.status = String(query.status).toUpperCase();
    }

    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { code: { contains: q } },
        { name: { contains: q } },
        { description: { contains: q } },
        { client: { companyName: { contains: q } } }
      ];
    }

    const [projects, total] = await Promise.all([
      prisma.project.findMany({
        where,
        include: {
          client: { select: { id: true, companyName: true, contactName: true, email: true } },
          milestones: { orderBy: { sortOrder: 'asc' }, select: { id: true, title: true, status: true, dueDate: true } },
          tasks: {
            where: isClientUser(actor) ? { isClientVisible: true } : undefined,
            select: { status: true }
          },
          _count: {
            select: {
              updates: isClientUser(actor) ? { where: { isClientVisible: true } } : true
            }
          }
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit
      }),
      prisma.project.count({ where })
    ]);

    return {
      items: projects.map((p) => {
        const nextMilestone = p.milestones.find((m) => m.status !== 'COMPLETED') || null;
        const totalTasks = p.tasks.length;
        const completedTasksCount = p.tasks.filter((t) => t.status === 'COMPLETED').length;
        const pendingTasksCount = p.tasks.filter((t) => !['COMPLETED', 'CANCELLED'].includes(t.status)).length;
        return {
          id: p.id,
          clientId: p.clientId,
          client: p.client,
          code: p.code,
          name: p.name,
          description: p.description,
          status: p.status,
          progressPercent: Number(p.progressPercent),
          autoCalculateProgress: p.autoCalculateProgress,
          startDate: p.startDate,
          expectedEndDate: p.expectedEndDate,
          completedAt: p.completedAt,
          milestonesCount: p.milestones.length,
          completedMilestonesCount: p.milestones.filter((m) => m.status === 'COMPLETED').length,
          nextMilestone,
          updatesCount: p._count.updates,
          tasksCount: totalTasks,
          pendingTasksCount,
          completedTasksCount,
          createdAt: p.createdAt
        };
      }),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    };
  }

  static async getProjectById(actor: AuthenticatedUser, projectId: string) {
    const base = await this.getAccessibleProjectOrThrow(actor, projectId);
    const clientCaller = isClientUser(actor);

    const [milestones, updates, tasks] = await Promise.all([
      prisma.projectMilestone.findMany({
        where: { projectId: base.id },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }]
      }),
      prisma.projectUpdate.findMany({
        where: {
          projectId: base.id,
          ...(clientCaller ? { isClientVisible: true } : {})
        },
        include: {
          createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
          attachments: {
            select: projectUpdateAttachmentMetaSelect,
            orderBy: { createdAt: 'asc' }
          }
        },
        orderBy: { createdAt: 'desc' }
      }),
      prisma.task.findMany({
        where: {
          companyId: actor.companyId,
          projectId: base.id,
          ...(clientCaller ? { isClientVisible: true } : {})
        },
        include: {
          createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
          assignedTo: { select: { id: true, firstName: true, lastName: true, email: true } },
          milestone: { select: { id: true, title: true, status: true, dueDate: true } },
          attachments: {
            ...(clientCaller
              ? { where: { OR: [{ commentId: null }, { comment: { isInternal: false } }] } }
              : {}),
            select: taskAttachmentMetaSelect,
            orderBy: { createdAt: 'asc' }
          },
          _count: {
            select: {
              comments: clientCaller ? { where: { isInternal: false } } : true,
              attachments: clientCaller
                ? { where: { OR: [{ commentId: null }, { comment: { isInternal: false } }] } }
                : true
            }
          }
        },
        orderBy: [{ createdAt: 'desc' }]
      })
    ]);

    const tasksSummary = {
      total: tasks.length,
      pending: tasks.filter((t) => !['COMPLETED', 'CANCELLED'].includes(t.status)).length,
      todo: tasks.filter((t) => t.status === 'TODO').length,
      inProgress: tasks.filter((t) => t.status === 'IN_PROGRESS' || t.status === 'ON_HOLD').length,
      completed: tasks.filter((t) => t.status === 'COMPLETED').length
    };

    return {
      id: base.id,
      clientId: base.clientId,
      client: base.client,
      code: base.code,
      name: base.name,
      description: base.description,
      status: base.status,
      progressPercent: Number(base.progressPercent),
      autoCalculateProgress: base.autoCalculateProgress,
      startDate: base.startDate,
      expectedEndDate: base.expectedEndDate,
      completedAt: base.completedAt,
      createdAt: base.createdAt,
      milestones,
      updates,
      tasks,
      tasksSummary
    };
  }

  static async updateProject(
    actor: AuthenticatedUser,
    projectId: string,
    body: {
      name?: string;
      description?: string | null;
      status?: string;
      startDate?: string | null;
      expectedEndDate?: string | null;
      autoCalculateProgress?: boolean;
    }
  ) {
    const project = await this.getAccessibleProjectOrThrow(actor, projectId);

    if (body.status !== undefined) {
      const nextStatus = String(body.status).toUpperCase();
      if (!PROJECT_STATUSES.includes(nextStatus as any)) {
        throw buildError(`Invalid project status. Allowed: ${PROJECT_STATUSES.join(', ')}`, 400, 'status');
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const nextStatus = body.status ? String(body.status).toUpperCase() : project.status;
      const saved = await tx.project.update({
        where: { id: projectId },
        data: {
          name: body.name !== undefined ? body.name.trim() : project.name,
          description: body.description !== undefined ? (body.description?.trim() || null) : project.description,
          status: nextStatus,
          startDate: normalizeOptionalDate(body.startDate, 'startDate'),
          expectedEndDate: normalizeOptionalDate(body.expectedEndDate, 'expectedEndDate'),
          autoCalculateProgress:
            body.autoCalculateProgress !== undefined
              ? Boolean(body.autoCalculateProgress)
              : project.autoCalculateProgress,
          completedAt:
            nextStatus === 'COMPLETED'
              ? project.completedAt || new Date()
              : body.status !== undefined
                ? null
                : project.completedAt
        }
      });

      if (saved.autoCalculateProgress) {
        await this.recalculateProjectProgress(tx, saved.id);
      }

      return tx.project.findUnique({ where: { id: saved.id } });
    });

    return {
      ...updated!,
      progressPercent: Number(updated!.progressPercent)
    };
  }

  static async overrideProjectProgress(
    actor: AuthenticatedUser,
    projectId: string,
    body: { progressPercent: number; status?: string; autoCalculateProgress?: boolean }
  ) {
    const project = await this.getAccessibleProjectOrThrow(actor, projectId);
    const pct = Number(body.progressPercent);
    if (Number.isNaN(pct) || pct < 0 || pct > 100) {
      throw buildError('progressPercent must be between 0 and 100', 400, 'progressPercent');
    }

    let nextStatus = project.status;
    if (body.status !== undefined) {
      nextStatus = String(body.status).toUpperCase();
      if (!PROJECT_STATUSES.includes(nextStatus as any)) {
        throw buildError(`Invalid project status. Allowed: ${PROJECT_STATUSES.join(', ')}`, 400, 'status');
      }
    }

    const updated = await prisma.project.update({
      where: { id: projectId },
      data: {
        progressPercent: Math.round(pct * 100) / 100,
        autoCalculateProgress:
          body.autoCalculateProgress !== undefined ? Boolean(body.autoCalculateProgress) : false,
        status: nextStatus,
        completedAt:
          nextStatus === 'COMPLETED'
            ? project.completedAt || new Date()
            : body.status !== undefined
              ? null
              : project.completedAt
      }
    });

    return {
      ...updated,
      progressPercent: Number(updated.progressPercent)
    };
  }

  static async deleteProject(actor: AuthenticatedUser, projectId: string) {
    await this.getAccessibleProjectOrThrow(actor, projectId);
    await prisma.project.update({
      where: { id: projectId },
      data: { deletedAt: new Date() }
    });
    return { deleted: true };
  }

  // ==============================================================
  // MILESTONES CRUD + AUTO PROGRESS
  // ==============================================================

  static async getMilestones(actor: AuthenticatedUser, projectId: string) {
    await this.getAccessibleProjectOrThrow(actor, projectId);
    return prisma.projectMilestone.findMany({
      where: { projectId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }]
    });
  }

  static async createMilestone(
    actor: AuthenticatedUser,
    projectId: string,
    body: {
      title: string;
      description?: string;
      status?: string;
      sortOrder?: number;
      dueDate?: string;
    }
  ) {
    const project = await this.getAccessibleProjectOrThrow(actor, projectId);
    if (!body.title?.trim()) throw buildError('Milestone title is required', 400, 'title');

    const status = body.status ? String(body.status).toUpperCase() : 'TODO';
    if (!MILESTONE_STATUSES.includes(status as any)) {
      throw buildError(`Invalid milestone status. Allowed: ${MILESTONE_STATUSES.join(', ')}`, 400, 'status');
    }

    const result = await prisma.$transaction(async (tx) => {
      const milestone = await tx.projectMilestone.create({
        data: {
          projectId,
          title: body.title.trim(),
          description: body.description?.trim() || null,
          status,
          sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) : 0,
          dueDate: normalizeOptionalDate(body.dueDate, 'dueDate') ?? null,
          completedAt: status === 'COMPLETED' ? new Date() : null
        }
      });

      const projectProgressPercent = await this.recalculateProjectProgress(tx, projectId);
      return { milestone, projectProgressPercent };
    });

    await notifyUserSafe({
      companyId: actor.companyId,
      userId: project.client.userId,
      title: `Milestone Added: ${result.milestone.title}`,
      message: `${project.name} (${project.code}) progress is now ${result.projectProgressPercent}%.`,
      type: 'PROJECT_MILESTONE',
      link: `/client/projects/${projectId}`
    });

    return result;
  }

  static async updateMilestone(
    actor: AuthenticatedUser,
    projectId: string,
    milestoneId: string,
    body: {
      title?: string;
      description?: string | null;
      status?: string;
      sortOrder?: number;
      dueDate?: string | null;
    }
  ) {
    const project = await this.getAccessibleProjectOrThrow(actor, projectId);
    const existing = await prisma.projectMilestone.findFirst({
      where: { id: milestoneId, projectId }
    });
    if (!existing) throw buildError('Milestone not found', 404, 'milestoneId');

    let nextStatus = existing.status;
    if (body.status !== undefined) {
      nextStatus = String(body.status).toUpperCase();
      if (!MILESTONE_STATUSES.includes(nextStatus as any)) {
        throw buildError(`Invalid milestone status. Allowed: ${MILESTONE_STATUSES.join(', ')}`, 400, 'status');
      }
    }

    const result = await prisma.$transaction(async (tx) => {
      const milestone = await tx.projectMilestone.update({
        where: { id: milestoneId },
        data: {
          title: body.title !== undefined ? body.title.trim() : existing.title,
          description: body.description !== undefined ? (body.description?.trim() || null) : existing.description,
          status: nextStatus,
          sortOrder: body.sortOrder !== undefined ? Number(body.sortOrder) : existing.sortOrder,
          dueDate: normalizeOptionalDate(body.dueDate, 'dueDate'),
          completedAt:
            nextStatus === 'COMPLETED'
              ? existing.completedAt || new Date()
              : body.status !== undefined
                ? null
                : existing.completedAt
        }
      });

      const projectProgressPercent = await this.recalculateProjectProgress(tx, projectId);
      return { milestone, projectProgressPercent };
    });

    if (body.status && body.status.toUpperCase() !== existing.status) {
      await notifyUserSafe({
        companyId: actor.companyId,
        userId: project.client.userId,
        title: `Milestone ${result.milestone.status}: ${result.milestone.title}`,
        message: `${project.name} (${project.code}) is now ${result.projectProgressPercent}% complete.`,
        type: 'PROJECT_MILESTONE',
        link: `/client/projects/${projectId}`
      });
    }

    return result;
  }

  static async deleteMilestone(actor: AuthenticatedUser, projectId: string, milestoneId: string) {
    await this.getAccessibleProjectOrThrow(actor, projectId);
    const existing = await prisma.projectMilestone.findFirst({
      where: { id: milestoneId, projectId }
    });
    if (!existing) throw buildError('Milestone not found', 404, 'milestoneId');

    return prisma.$transaction(async (tx) => {
      await tx.projectMilestone.delete({ where: { id: milestoneId } });
      const projectProgressPercent = await this.recalculateProjectProgress(tx, projectId);
      return { deleted: true, projectProgressPercent };
    });
  }

  // ==============================================================
  // PROJECT PROGRESS UPDATES TIMELINE
  // ==============================================================

  static async createUpdate(
    actor: AuthenticatedUser,
    projectId: string,
    body: {
      title: string;
      message: string;
      isClientVisible?: boolean | string;
      attachments?: AttachmentInput[];
    },
    files?: Express.Multer.File[]
  ) {
    const project = await this.getAccessibleProjectOrThrow(actor, projectId);
    if (!body.title?.trim()) throw buildError('Update title is required', 400, 'title');
    if (!body.message?.trim()) throw buildError('Update message is required', 400, 'message');

    const prepared = prepareAttachmentFiles(files, body.attachments);
    const uploaded = await uploadPreparedFiles(
      `project-updates/${actor.companyId}/${projectId}`,
      prepared
    );
    const isClientVisible = parseBooleanField(body.isClientVisible, true);

    let update;
    try {
      update = await prisma.projectUpdate.create({
        data: {
          projectId,
          title: body.title.trim(),
          message: body.message.trim(),
          isClientVisible,
          createdById: actor.id,
          ...(uploaded.length > 0
            ? {
                attachments: {
                  create: uploaded.map((a) => ({
                    fileName: a.fileName,
                    mimeType: a.mimeType,
                    fileSize: a.fileSize,
                    filePath: a.filePath,
                    storageProvider: a.storageProvider,
                    uploadedById: actor.id
                  }))
                }
              }
            : {})
        },
        include: {
          createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
          attachments: {
            select: projectUpdateAttachmentMetaSelect,
            orderBy: { createdAt: 'asc' }
          }
        }
      });
    } catch (err) {
      await cleanupStoredFiles(uploaded);
      throw err;
    }

    if (isClientVisible) {
      await notifyUserSafe({
        companyId: actor.companyId,
        userId: project.client.userId,
        title: `Project Update: ${update.title}`,
        message: `${project.name}: ${update.message.slice(0, 120)}`,
        type: 'PROJECT_UPDATE',
        link: `/client/projects/${projectId}`
      });
    }

    return update;
  }

  static async updateProjectUpdate(
    actor: AuthenticatedUser,
    projectId: string,
    updateId: string,
    body: {
      title?: string;
      message?: string;
      isClientVisible?: boolean | string;
      attachments?: AttachmentInput[];
    },
    files?: Express.Multer.File[]
  ) {
    await this.getAccessibleProjectOrThrow(actor, projectId);
    const existing = await prisma.projectUpdate.findFirst({
      where: { id: updateId, projectId }
    });
    if (!existing) throw buildError('Project update not found', 404);

    const nextTitle = body.title !== undefined ? body.title.trim() : existing.title;
    const nextMessage = body.message !== undefined ? body.message.trim() : existing.message;
    if (!nextTitle) throw buildError('Update title is required', 400, 'title');
    if (!nextMessage) throw buildError('Update message is required', 400, 'message');

    const prepared = prepareAttachmentFiles(files, body.attachments);
    const uploaded = await uploadPreparedFiles(
      `project-updates/${actor.companyId}/${projectId}`,
      prepared
    );

    try {
      return await prisma.projectUpdate.update({
        where: { id: updateId },
        data: {
          title: nextTitle,
          message: nextMessage,
          isClientVisible:
            body.isClientVisible !== undefined
              ? parseBooleanField(body.isClientVisible, existing.isClientVisible)
              : existing.isClientVisible,
          ...(uploaded.length > 0
            ? {
                attachments: {
                  create: uploaded.map((a) => ({
                    fileName: a.fileName,
                    mimeType: a.mimeType,
                    fileSize: a.fileSize,
                    filePath: a.filePath,
                    storageProvider: a.storageProvider,
                    uploadedById: actor.id
                  }))
                }
              }
            : {})
        },
        include: {
          createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
          attachments: {
            select: projectUpdateAttachmentMetaSelect,
            orderBy: { createdAt: 'asc' }
          }
        }
      });
    } catch (err) {
      await cleanupStoredFiles(uploaded);
      throw err;
    }
  }

  static async getUpdates(actor: AuthenticatedUser, projectId: string) {
    await this.getAccessibleProjectOrThrow(actor, projectId);
    return prisma.projectUpdate.findMany({
      where: {
        projectId,
        ...(isClientUser(actor) ? { isClientVisible: true } : {})
      },
      include: {
        createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
        attachments: {
          select: projectUpdateAttachmentMetaSelect,
          orderBy: { createdAt: 'asc' }
        }
      },
      orderBy: { createdAt: 'desc' }
    });
  }

  private static async findAuthorizedUpdateAttachment(
    actor: AuthenticatedUser,
    projectId: string,
    updateId: string,
    attachmentId: string
  ) {
    await this.getAccessibleProjectOrThrow(actor, projectId);
    const attachment = await prisma.projectUpdateAttachment.findFirst({
      where: {
        id: attachmentId,
        updateId,
        update: { projectId }
      },
      include: {
        update: { select: { id: true, isClientVisible: true } }
      }
    });
    if (!attachment) {
      throw buildError('Attachment not found', 404);
    }
    if (isClientUser(actor) && !attachment.update.isClientVisible) {
      throw buildError('Forbidden: You do not have permission to access this attachment.', 403);
    }
    return attachment;
  }

  static async getUpdateAttachment(
    actor: AuthenticatedUser,
    projectId: string,
    updateId: string,
    attachmentId: string,
    download = false
  ) {
    const attachment = await this.findAuthorizedUpdateAttachment(
      actor,
      projectId,
      updateId,
      attachmentId
    );
    const downloadUrl = await StorageService.getSignedUrl({
      filePath: attachment.filePath,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      storageProvider: attachment.storageProvider,
      download
    });

    return {
      id: attachment.id,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      fileSize: attachment.fileSize,
      filePath: attachment.filePath,
      storageProvider: attachment.storageProvider,
      downloadUrl,
      uploadedById: attachment.uploadedById,
      createdAt: attachment.createdAt
    };
  }

  static async getUpdateAttachmentBuffer(
    actor: AuthenticatedUser,
    projectId: string,
    updateId: string,
    attachmentId: string
  ) {
    const attachment = await this.findAuthorizedUpdateAttachment(
      actor,
      projectId,
      updateId,
      attachmentId
    );
    const buffer = await StorageService.getFileBuffer(
      attachment.filePath,
      attachment.storageProvider
    );
    return {
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      buffer
    };
  }

  // ==============================================================
  // CLIENT PORTAL DASHBOARD APIs (STRICT clientId SCOPE)
  // ==============================================================

  static async getClientDashboard(companyId: string, clientId: string) {
    const client = await prisma.client.findFirst({
      where: { id: clientId, companyId, deletedAt: null },
      select: {
        id: true,
        companyName: true,
        contactName: true,
        email: true,
        phone: true,
        address: true,
        driveLink: true
      }
    });
    if (!client) throw buildError('Client profile not found', 404);

    const projects = await prisma.project.findMany({
      where: { companyId, clientId: client.id, deletedAt: null },
      include: {
        milestones: {
          orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }]
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    const projectIds = projects.map((p) => p.id);

    const [recentUpdates, clientTasks] = await Promise.all([
      projectIds.length > 0
        ? prisma.projectUpdate.findMany({
            where: { projectId: { in: projectIds }, isClientVisible: true },
            include: {
              project: { select: { id: true, name: true, code: true } },
              createdBy: { select: { id: true, firstName: true, lastName: true } },
              attachments: {
                select: projectUpdateAttachmentMetaSelect,
                orderBy: { createdAt: 'asc' }
              }
            },
            orderBy: { createdAt: 'desc' },
            take: 10
          })
        : Promise.resolve([]),
      prisma.task.findMany({
        where: { companyId, clientId: client.id, isClientVisible: true },
        include: {
          project: { select: { id: true, code: true, name: true } },
          milestone: { select: { id: true, title: true, status: true, dueDate: true } },
          client: { select: { id: true, companyName: true, contactName: true, email: true } },
          createdBy: { select: { id: true, firstName: true, lastName: true, email: true } },
          assignedTo: { select: { id: true, firstName: true, lastName: true, email: true } },
          _count: {
            select: {
              comments: { where: { isInternal: false } },
              attachments: { where: { OR: [{ commentId: null }, { comment: { isInternal: false } }] } }
            }
          }
        },
        orderBy: { createdAt: 'desc' }
      })
    ]);

    const msPerDay = 86_400_000;
    const nowDate = new Date();
    const todayUtc = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate());

    const computeTimeline = (
      startDate?: Date | null,
      expectedEndDate?: Date | null,
      status?: string
    ) => {
      if (!expectedEndDate) {
        return {
          totalDays: null as number | null,
          elapsedDays: null as number | null,
          remainingDays: null as number | null,
          timeElapsedPercent: 0,
          deliveryState: status === 'COMPLETED' ? 'COMPLETED' : 'NO_SCHEDULE'
        };
      }
      const endUtc = Date.UTC(
        expectedEndDate.getUTCFullYear(),
        expectedEndDate.getUTCMonth(),
        expectedEndDate.getUTCDate()
      );
      const remainingDays = Math.round((endUtc - todayUtc) / msPerDay);
      const startUtc = startDate
        ? Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate())
        : null;
      const totalDays =
        startUtc !== null ? Math.max(1, Math.round((endUtc - startUtc) / msPerDay)) : null;
      const elapsedDays =
        totalDays !== null ? Math.max(0, Math.min(totalDays, totalDays - remainingDays)) : null;
      const timeElapsedPercent =
        totalDays !== null
          ? Math.max(0, Math.min(100, Math.round(((totalDays - remainingDays) / totalDays) * 100)))
          : 0;

      let deliveryState: 'COMPLETED' | 'OVERDUE' | 'DUE_SOON' | 'ON_TRACK' = 'ON_TRACK';
      if (status === 'COMPLETED') deliveryState = 'COMPLETED';
      else if (remainingDays < 0) deliveryState = 'OVERDUE';
      else if (remainingDays <= 7) deliveryState = 'DUE_SOON';

      return { totalDays, elapsedDays, remainingDays, timeElapsedPercent, deliveryState };
    };

    const allMilestones = projects.flatMap((p) =>
      p.milestones.map((m) => ({ ...m, projectId: p.id, projectCode: p.code, projectName: p.name }))
    );
    const totalMilestones = allMilestones.length;
    const completedMilestones = allMilestones.filter((m) => m.status === 'COMPLETED').length;
    const inProgressMilestones = allMilestones.filter((m) => m.status === 'IN_PROGRESS').length;
    const todoMilestones = allMilestones.filter((m) => m.status === 'TODO').length;
    const pendingMilestones = totalMilestones - completedMilestones;
    const milestoneCompletionPercent =
      totalMilestones > 0 ? Math.round((completedMilestones / totalMilestones) * 1000) / 10 : 0;
    const milestonePendingPercent =
      totalMilestones > 0 ? Math.round((100 - milestoneCompletionPercent) * 10) / 10 : 0;

    const overallProgressPercent =
      projects.length > 0
        ? Math.round(
            (projects.reduce((sum, p) => sum + Number(p.progressPercent || 0), 0) / projects.length) * 100
          ) / 100
        : 0;

    const enrichedProjects = projects.map((p) => {
      const nextMilestone = p.milestones.find((m) => m.status !== 'COMPLETED') || null;
      const projTasks = clientTasks.filter((t) => t.projectId === p.id);
      const msTotal = p.milestones.length;
      const msCompleted = p.milestones.filter((m) => m.status === 'COMPLETED').length;
      const msInProgress = p.milestones.filter((m) => m.status === 'IN_PROGRESS').length;
      const msTodo = p.milestones.filter((m) => m.status === 'TODO').length;
      const msPending = msTotal - msCompleted;
      const milestoneProgressPercent =
        msTotal > 0 ? Math.round((msCompleted / msTotal) * 1000) / 10 : 0;
      const timeline = computeTimeline(p.startDate, p.expectedEndDate, p.status);

      return {
        id: p.id,
        code: p.code,
        name: p.name,
        description: p.description,
        status: p.status,
        progressPercent: Number(p.progressPercent),
        milestoneProgressPercent,
        startDate: p.startDate,
        expectedEndDate: p.expectedEndDate,
        ...timeline,
        milestonesCount: msTotal,
        completedMilestonesCount: msCompleted,
        inProgressMilestonesCount: msInProgress,
        todoMilestonesCount: msTodo,
        pendingMilestonesCount: msPending,
        tasksCount: projTasks.length,
        pendingTasksCount: projTasks.filter((t) => !['COMPLETED', 'CANCELLED'].includes(t.status)).length,
        completedTasksCount: projTasks.filter((t) => t.status === 'COMPLETED').length,
        milestones: p.milestones.map((m) => ({
          id: m.id,
          title: m.title,
          description: m.description,
          status: m.status,
          dueDate: m.dueDate,
          sortOrder: m.sortOrder,
          completedAt: m.completedAt
        })),
        nextMilestone: nextMilestone
          ? {
              id: nextMilestone.id,
              title: nextMilestone.title,
              dueDate: nextMilestone.dueDate,
              status: nextMilestone.status
            }
          : null
      };
    });

    const upcomingMilestones = allMilestones
      .filter((m) => m.status !== 'COMPLETED')
      .map((m) => {
        const dueUtc = m.dueDate
          ? Date.UTC(m.dueDate.getUTCFullYear(), m.dueDate.getUTCMonth(), m.dueDate.getUTCDate())
          : null;
        return {
          id: m.id,
          projectId: m.projectId,
          projectCode: m.projectCode,
          projectName: m.projectName,
          title: m.title,
          status: m.status,
          dueDate: m.dueDate,
          daysRemaining: dueUtc !== null ? Math.round((dueUtc - todayUtc) / msPerDay) : null
        };
      })
      .sort((a, b) => {
        if (a.dueDate && b.dueDate) return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
        if (a.dueDate) return -1;
        if (b.dueDate) return 1;
        return 0;
      })
      .slice(0, 6);

    const actionRequiredTasks = clientTasks
      .filter((t) => t.source === 'INTERNAL' && !['COMPLETED', 'CANCELLED'].includes(t.status))
      .slice(0, 8);

    const activeDeliveryProjects = enrichedProjects
      .filter((p) => p.status !== 'COMPLETED' && p.remainingDays !== null)
      .sort((a, b) => (a.remainingDays ?? 99999) - (b.remainingDays ?? 99999));
    const nearestDelivery = activeDeliveryProjects[0] || null;

    return {
      client,
      kpi: {
        totalProjects: projects.length,
        activeProjects: projects.filter((p) => ['PLANNING', 'IN_PROGRESS'].includes(p.status)).length,
        completedProjects: projects.filter((p) => p.status === 'COMPLETED').length,
        overallProgressPercent,
        totalMilestones,
        completedMilestones,
        inProgressMilestones,
        todoMilestones,
        pendingMilestones,
        milestoneCompletionPercent,
        milestonePendingPercent,
        totalTasksCount: clientTasks.length,
        openTasksCount: clientTasks.filter((t) => !['COMPLETED', 'CANCELLED'].includes(t.status)).length,
        completedTasksCount: clientTasks.filter((t) => t.status === 'COMPLETED').length,
        actionRequiredCount: actionRequiredTasks.length,
        nearestDelivery: nearestDelivery
          ? {
              projectId: nearestDelivery.id,
              projectCode: nearestDelivery.code,
              projectName: nearestDelivery.name,
              expectedEndDate: nearestDelivery.expectedEndDate,
              totalDays: nearestDelivery.totalDays,
              remainingDays: nearestDelivery.remainingDays,
              deliveryState: nearestDelivery.deliveryState
            }
          : null
      },
      projects: enrichedProjects,
      upcomingMilestones,
      actionRequiredTasks,
      recentUpdates: recentUpdates.map((u) => ({
        id: u.id,
        projectId: u.projectId,
        projectCode: u.project.code,
        projectName: u.project.name,
        title: u.title,
        message: u.message,
        attachments: u.attachments,
        createdBy: u.createdBy,
        createdAt: u.createdAt
      })),
      recentTasks: clientTasks.slice(0, 10)
    };
  }

  static async getClientDocumentLocker(
    companyId: string,
    clientId: string,
    folderId?: string
  ) {
    const client = await prisma.client.findFirst({
      where: { id: clientId, companyId, deletedAt: null },
      select: { id: true, companyName: true, driveLink: true }
    });
    if (!client) throw buildError('Client profile not found', 404);

    const locker = await GoogleDriveService.getDocumentLockerData(client.driveLink, folderId);
    return {
      client: {
        id: client.id,
        companyName: client.companyName
      },
      ...locker
    };
  }
}
