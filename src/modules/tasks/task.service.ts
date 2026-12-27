import { prisma } from '../../config/db';
import { AuthenticatedUser } from '../../middleware/auth.middleware';
import { isClientUser } from '../../middleware/rbac.middleware';
import { generateDocumentNumber } from '../../services/documentSequence.service';
import { getDescendantUserIds, getVisibleUserIds } from '../../services/hierarchy.service';
import {
  AttachmentInput,
  cleanupStoredFiles,
  parseBooleanField,
  prepareAttachmentFiles,
  taskAttachmentMetaSelect,
  uploadPreparedFiles
} from '../../utils/attachment';
import { StorageService } from '../../services/storage.service';
import { notifyUserSafe } from '../projects/project.service';

export const TASK_STATUSES = ['TODO', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'] as const;
export const TASK_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;
export const TASK_SOURCES = ['INTERNAL', 'CLIENT'] as const;
const OVERDUE_EXCLUDED_STATUSES = ['COMPLETED', 'CANCELLED'];

const taskUserSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  parentUserId: true
};

const timelineUserSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  userType: true
};

const taskClientSelect = {
  id: true,
  userId: true,
  companyName: true,
  contactName: true,
  email: true
};

const taskProjectSelect = {
  id: true,
  code: true,
  name: true,
  status: true
};

const taskMilestoneSelect = {
  id: true,
  title: true,
  status: true,
  dueDate: true
};

function buildError(message: string, statusCode: number, field?: string) {
  const err: any = new Error(message);
  err.statusCode = statusCode;
  err.errors = [field ? { field, message } : { message }];
  return err;
}

function normalizeTaskDateToUtcMidnight(value?: string | Date | null): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const day = value.toISOString().slice(0, 10);
    return new Date(`${day}T00:00:00.000Z`);
  }
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
      return new Date(`${trimmed.slice(0, 10)}T00:00:00.000Z`);
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw buildError('Invalid taskDate format. Use YYYY-MM-DD.', 400, 'taskDate');
    }
    return new Date(`${parsed.toISOString().slice(0, 10)}T00:00:00.000Z`);
  }
  const today = new Date().toISOString().slice(0, 10);
  return new Date(`${today}T00:00:00.000Z`);
}

function normalizeOptionalDueDate(value: string | null | undefined): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || (typeof value === 'string' && value.trim() === '')) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw buildError('Invalid dueDate format. Use ISO-8601 date.', 400, 'dueDate');
  }
  return parsed;
}

function normalizeOptionalText(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function parseDateFilter(query: { date?: string; fromDate?: string; toDate?: string }) {
  if (query.date) {
    const day = query.date.trim().slice(0, 10);
    const start = new Date(`${day}T00:00:00.000Z`);
    const end = new Date(`${day}T23:59:59.999Z`);
    if (!Number.isNaN(start.getTime())) {
      return { gte: start, lte: end };
    }
  }

  const range: { gte?: Date; lte?: Date } = {};
  if (query.fromDate) {
    const d = new Date(`${query.fromDate.trim().slice(0, 10)}T00:00:00.000Z`);
    if (!Number.isNaN(d.getTime())) range.gte = d;
  }
  if (query.toDate) {
    const d = new Date(`${query.toDate.trim().slice(0, 10)}T23:59:59.999Z`);
    if (!Number.isNaN(d.getTime())) range.lte = d;
  }

  return Object.keys(range).length > 0 ? range : undefined;
}

function formatTaskPermissions(
  task: { createdById: string; assignedToId: string | null; status: string },
  actor: AuthenticatedUser,
  subUserIds: string[]
) {
  if (isClientUser(actor)) {
    const canModifyOwnTodo = task.createdById === actor.id && task.status === 'TODO';
    return {
      canEdit: canModifyOwnTodo,
      canChangeStatus: false,
      canCancel: canModifyOwnTodo,
      canDelete: false
    };
  }

  const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');
  const isCreator = task.createdById === actor.id;
  const isAssignee = task.assignedToId === actor.id;
  const isManaged = Boolean(
    (task.assignedToId && subUserIds.includes(task.assignedToId)) ||
      subUserIds.includes(task.createdById)
  );

  const canEdit = isSuperAdmin || isCreator || isAssignee || isManaged;
  return {
    canEdit,
    canChangeStatus: canEdit,
    canCancel: canEdit,
    canDelete: isSuperAdmin || isCreator || isManaged
  };
}

function formatTaskRecord(task: any, actor: AuthenticatedUser, subUserIds: string[]) {
  const flags = formatTaskPermissions(task, actor, subUserIds);
  const clientCaller = isClientUser(actor);

  const formatted: any = {
    ...task,
    taskDate: task.taskDate instanceof Date ? task.taskDate.toISOString() : task.taskDate,
    dueDate: task.dueDate instanceof Date ? task.dueDate.toISOString() : task.dueDate,
    completedAt: task.completedAt instanceof Date ? task.completedAt.toISOString() : task.completedAt,
    ...flags
  };

  if (Array.isArray(task.comments)) {
    const visibleComments = clientCaller
      ? task.comments.filter((c: any) => !c.isInternal)
      : task.comments;
    formatted.comments = visibleComments;
    formatted.activities = visibleComments;
  }

  return formatted;
}

export class TaskService {
  /**
   * Returns active users the logged-in actor is permitted to assign tasks to or filter by.
   */
  static async getAssignees(actor: AuthenticatedUser) {
    if (isClientUser(actor)) {
      const admins = await prisma.user.findMany({
        where: {
          companyId: actor.companyId,
          isActive: true,
          userType: 'STAFF',
          userRoles: {
            some: {
              role: { code: 'SUPER_ADMIN' }
            }
          }
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          isActive: true
        },
        orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
      });

      return admins.map((u) => ({
        ...u,
        roles: ['SUPER_ADMIN']
      }));
    }

    const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');
    let where: any = {
      companyId: actor.companyId,
      isActive: true,
      userType: 'STAFF'
    };

    if (!isSuperAdmin) {
      const subUserIds = await getDescendantUserIds(actor.companyId, actor.id);
      where.id = { in: [actor.id, ...subUserIds] };
    }

    return prisma.user.findMany({
      where,
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        isActive: true
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
    });
  }

  /**
   * Returns active clients in the company so internal staff/admin can assign client tasks.
   */
  static async getTaskClients(actor: AuthenticatedUser) {
    if (isClientUser(actor)) {
      return [];
    }

    return prisma.client.findMany({
      where: {
        companyId: actor.companyId,
        isActive: true,
        deletedAt: null
      },
      select: {
        id: true,
        userId: true,
        companyName: true,
        contactName: true,
        email: true
      },
      orderBy: [{ companyName: 'asc' }]
    });
  }

  private static async buildVisibilityWhere(
    actor: AuthenticatedUser,
    options: { scope?: string; userId?: string; subUserId?: string }
  ) {
    if (isClientUser(actor)) {
      if (options.scope === 'team' || !actor.clientId) {
        return { empty: true, scopeWhere: {} };
      }
      return {
        empty: false,
        scopeWhere: {
          clientId: actor.clientId,
          isClientVisible: true
        }
      };
    }

    const visibleUserIds = await getVisibleUserIds(actor);
    const requestedUser = options.subUserId || options.userId;

    if (requestedUser) {
      if (visibleUserIds !== null && !visibleUserIds.includes(requestedUser)) {
        throw buildError('Forbidden: You can only view tasks for yourself or your sub-users.', 403, 'userId');
      }
      return {
        empty: false,
        scopeWhere: {
          OR: [{ assignedToId: requestedUser }, { createdById: requestedUser }]
        }
      };
    }

    if (options.scope === 'my') {
      return {
        empty: false,
        scopeWhere: {
          OR: [{ assignedToId: actor.id }, { createdById: actor.id }]
        }
      };
    }

    if (options.scope === 'team') {
      const subUserIds = await getDescendantUserIds(actor.companyId, actor.id);
      if (subUserIds.length === 0 && !actor.roles.includes('SUPER_ADMIN')) {
        return { empty: true, scopeWhere: {} };
      }
      if (subUserIds.length > 0) {
        return {
          empty: false,
          scopeWhere: {
            OR: [{ assignedToId: { in: subUserIds } }, { createdById: { in: subUserIds } }]
          }
        };
      }
      return {
        empty: false,
        scopeWhere: {
          OR: [{ assignedToId: { not: actor.id } }, { assignedToId: null }]
        }
      };
    }

    if (visibleUserIds === null) {
      return { empty: false, scopeWhere: {} };
    }

    return {
      empty: false,
      scopeWhere: {
        OR: [{ assignedToId: { in: visibleUserIds } }, { createdById: { in: visibleUserIds } }]
      }
    };
  }

  private static async resolveValidatedAssignee(
    actor: AuthenticatedUser,
    candidateId: string,
    visibleUserIds: string[] | null
  ): Promise<{ userId: string; clientProfileId: string | null; isClientAssignee: boolean }> {
    const assignee = await prisma.user.findFirst({
      where: { id: candidateId, companyId: actor.companyId, isActive: true },
      include: {
        clientProfile: { select: { id: true, isActive: true, deletedAt: true } }
      }
    });

    if (!assignee) {
      throw buildError('Assigned user not found or inactive in this company.', 404, 'assignedToId');
    }

    if (assignee.userType === 'CLIENT') {
      if (!actor.roles.includes('SUPER_ADMIN')) {
        throw buildError(
          'Forbidden: Only Super Admin can assign tasks directly to a client account.',
          403,
          'assignedToId'
        );
      }
      if (!assignee.clientProfile || !assignee.clientProfile.isActive || assignee.clientProfile.deletedAt) {
        throw buildError('Assigned client portal account is inactive or unavailable.', 400, 'assignedToId');
      }
      return {
        userId: assignee.id,
        clientProfileId: assignee.clientProfile.id,
        isClientAssignee: true
      };
    }

    if (visibleUserIds !== null && !visibleUserIds.includes(candidateId)) {
      throw buildError(
        'Forbidden: You can only assign tasks to yourself or your sub-users.',
        403,
        'assignedToId'
      );
    }

    return { userId: assignee.id, clientProfileId: null, isClientAssignee: false };
  }

  private static async resolveValidatedMilestone(
    actor: AuthenticatedUser,
    milestoneIdInput: string | null | undefined,
    expectedProjectId?: string | null
  ) {
    const cleanId = milestoneIdInput?.trim();
    if (!cleanId) return null;

    const milestone = await prisma.projectMilestone.findFirst({
      where: { id: cleanId },
      include: {
        project: {
          select: { id: true, companyId: true, clientId: true, deletedAt: true }
        }
      }
    });

    if (!milestone || milestone.project.companyId !== actor.companyId || milestone.project.deletedAt) {
      throw buildError('Project milestone not found.', 404, 'milestoneId');
    }
    if (isClientUser(actor) && milestone.project.clientId !== actor.clientId) {
      throw buildError('Forbidden: Selected milestone does not belong to your account.', 403, 'milestoneId');
    }
    if (expectedProjectId && milestone.projectId !== expectedProjectId) {
      throw buildError('Selected milestone does not belong to the chosen project.', 400, 'milestoneId');
    }
    return milestone;
  }

  private static async assertTaskAccess(actor: AuthenticatedUser, taskId: string) {
    const clientCaller = isClientUser(actor);
    const task = await prisma.task.findFirst({
      where: { id: taskId, companyId: actor.companyId },
      include: {
        createdBy: { select: taskUserSelect },
        assignedTo: { select: taskUserSelect },
        client: { select: taskClientSelect },
        project: { select: taskProjectSelect },
        milestone: { select: taskMilestoneSelect },
        attachments: {
          ...(clientCaller
            ? { where: { OR: [{ commentId: null }, { comment: { isInternal: false } }] } }
            : {}),
          select: taskAttachmentMetaSelect,
          orderBy: { createdAt: 'asc' }
        },
        comments: {
          include: {
            user: { select: timelineUserSelect },
            attachments: {
              select: taskAttachmentMetaSelect,
              orderBy: { createdAt: 'asc' }
            }
          },
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    if (!task) {
      throw buildError('Task not found.', 404);
    }

    if (isClientUser(actor)) {
      if (!actor.clientId || task.clientId !== actor.clientId || !task.isClientVisible) {
        throw buildError('Forbidden: You do not have permission to access this task.', 403);
      }
      return task;
    }

    const visibleUserIds = await getVisibleUserIds(actor);
    const creatorAllowed = visibleUserIds === null || visibleUserIds.includes(task.createdById);
    const assigneeAllowed =
      visibleUserIds === null || Boolean(task.assignedToId && visibleUserIds.includes(task.assignedToId));

    if (!creatorAllowed && !assigneeAllowed) {
      throw buildError('Forbidden: You do not have permission to access this task.', 403);
    }

    return task;
  }

  /**
   * Lists tasks scoped to the logged-in user and all reporting sub-users (or client portal user's own client tasks).
   */
  static async getTasks(
    actor: AuthenticatedUser,
    query: {
      scope?: string;
      userId?: string;
      subUserId?: string;
      clientId?: string;
      projectId?: string;
      milestoneId?: string;
      source?: string;
      status?: string;
      priority?: string;
      overdue?: string | boolean;
      date?: string;
      fromDate?: string;
      toDate?: string;
      search?: string;
      page?: string;
      limit?: string;
    }
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(500, Math.max(1, Number(query.limit) || 50));
    const skip = (page - 1) * limit;

    const { empty, scopeWhere } = await this.buildVisibilityWhere(actor, query);
    if (empty) {
      return {
        items: [],
        pagination: { page, limit, total: 0, totalPages: 0 }
      };
    }

    const andClauses: any[] = [{ companyId: actor.companyId }];
    if (Object.keys(scopeWhere).length > 0) andClauses.push(scopeWhere);
    if (query.status) andClauses.push({ status: query.status.toUpperCase() });
    if (query.priority) andClauses.push({ priority: query.priority.toUpperCase() });
    if (query.projectId?.trim()) andClauses.push({ projectId: query.projectId.trim() });
    if (query.milestoneId?.trim()) andClauses.push({ milestoneId: query.milestoneId.trim() });

    if (!isClientUser(actor)) {
      if (query.clientId?.trim()) andClauses.push({ clientId: query.clientId.trim() });
      if (query.source && TASK_SOURCES.includes(query.source.toUpperCase() as any)) {
        andClauses.push({ source: query.source.toUpperCase() });
      }
    }

    const isOverdueFilter = query.overdue === 'true' || query.overdue === true;
    if (isOverdueFilter) {
      andClauses.push({
        dueDate: { lt: new Date() },
        status: { notIn: OVERDUE_EXCLUDED_STATUSES }
      });
    }

    const dateRange = parseDateFilter(query);
    if (dateRange) {
      andClauses.push({ taskDate: dateRange });
    }

    if (query.search?.trim()) {
      const q = query.search.trim();
      andClauses.push({
        OR: [
          { taskNumber: { contains: q } },
          { title: { contains: q } },
          { description: { contains: q } }
        ]
      });
    }

    const where = { AND: andClauses };

    const clientCaller = isClientUser(actor);
    const [total, rawItems, subUserIds] = await Promise.all([
      prisma.task.count({ where }),
      prisma.task.findMany({
        where,
        include: {
          createdBy: { select: taskUserSelect },
          assignedTo: { select: taskUserSelect },
          client: { select: taskClientSelect },
          project: { select: taskProjectSelect },
        milestone: { select: taskMilestoneSelect },
          _count: {
            select: {
              comments: clientCaller ? { where: { isInternal: false } } : true,
              attachments: clientCaller
                ? { where: { OR: [{ commentId: null }, { comment: { isInternal: false } }] } }
                : true
            }
          }
        },
        orderBy: [{ taskDate: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit
      }),
      clientCaller ? Promise.resolve([]) : getDescendantUserIds(actor.companyId, actor.id)
    ]);

    return {
      items: rawItems.map((item) => formatTaskRecord(item, actor, subUserIds)),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  /**
   * Returns summary metrics aligned 1:1 with getTasks visibility and overdue rules.
   */
  static async getTaskSummary(actor: AuthenticatedUser) {
    if (isClientUser(actor)) {
      const where: any = {
        companyId: actor.companyId,
        clientId: actor.clientId || '__none__',
        isClientVisible: true
      };
      const tasks = await prisma.task.findMany({
        where,
        select: { id: true, status: true, dueDate: true }
      });

      const now = new Date();
      const byStatus: Record<string, number> = {
        TODO: 0,
        IN_PROGRESS: 0,
        ON_HOLD: 0,
        COMPLETED: 0,
        CANCELLED: 0
      };
      let overdue = 0;

      for (const t of tasks) {
        byStatus[t.status] = (byStatus[t.status] || 0) + 1;
        if (t.dueDate && t.dueDate < now && !OVERDUE_EXCLUDED_STATUSES.includes(t.status)) {
          overdue += 1;
        }
      }

      return {
        totalVisible: tasks.length,
        myTasks: tasks.length,
        subUserTasks: 0,
        subUsersCount: 0,
        overdue,
        byStatus
      };
    }

    const visibleUserIds = await getVisibleUserIds(actor);
    const subUserIds = await getDescendantUserIds(actor.companyId, actor.id);
    const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');

    const where: any = { companyId: actor.companyId };
    if (visibleUserIds !== null) {
      where.OR = [
        { assignedToId: { in: visibleUserIds } },
        { createdById: { in: visibleUserIds } }
      ];
    }

    const tasks = await prisma.task.findMany({
      where,
      select: {
        id: true,
        status: true,
        priority: true,
        dueDate: true,
        assignedToId: true,
        createdById: true
      }
    });

    const now = new Date();
    const byStatus: Record<string, number> = {
      TODO: 0,
      IN_PROGRESS: 0,
      ON_HOLD: 0,
      COMPLETED: 0,
      CANCELLED: 0
    };
    let myTasks = 0;
    let subUserTasks = 0;
    let overdue = 0;

    for (const t of tasks) {
      byStatus[t.status] = (byStatus[t.status] || 0) + 1;
      if (t.assignedToId === actor.id || t.createdById === actor.id) myTasks += 1;

      const isTeamTask =
        subUserIds.length > 0
          ? Boolean(
              (t.assignedToId && subUserIds.includes(t.assignedToId)) ||
                subUserIds.includes(t.createdById)
            )
          : isSuperAdmin && (t.assignedToId !== actor.id || t.assignedToId === null);

      if (isTeamTask) {
        subUserTasks += 1;
      }

      if (t.dueDate && t.dueDate < now && !OVERDUE_EXCLUDED_STATUSES.includes(t.status)) {
        overdue += 1;
      }
    }

    return {
      totalVisible: tasks.length,
      myTasks,
      subUserTasks,
      subUsersCount: subUserIds.length,
      overdue,
      byStatus
    };
  }

  /**
   * Creates a new task for the logged-in user or an allowed assignee.
   */
  static async createTask(
    actor: AuthenticatedUser,
    data: {
      title: string;
      description?: string | null;
      priority?: string;
      status?: string;
      taskDate?: string;
      dueDate?: string | null;
      assignedToId?: string | null;
      clientId?: string | null;
      projectId?: string | null;
      milestoneId?: string | null;
      isClientVisible?: boolean | string;
      remarks?: string | null;
      attachments?: AttachmentInput[];
    },
    files?: Express.Multer.File[]
  ) {
    const title = data.title?.trim();
    if (!title) {
      throw buildError('Task title is required.', 400, 'title');
    }

    const priority = (data.priority || 'MEDIUM').toUpperCase();
    if (!TASK_PRIORITIES.includes(priority as any)) {
      throw buildError(`Invalid priority. Allowed values: ${TASK_PRIORITIES.join(', ')}`, 400, 'priority');
    }

    const preparedFiles = prepareAttachmentFiles(files, data.attachments);

    if (isClientUser(actor)) {
      if (!actor.clientId) {
        throw buildError('Forbidden: Client profile not found.', 403);
      }

      let superAdminAssigneeId = data.assignedToId?.trim() || '';
      if (!superAdminAssigneeId) {
        const firstAdmin = await prisma.user.findFirst({
          where: {
            companyId: actor.companyId,
            isActive: true,
            userType: 'STAFF',
            userRoles: { some: { role: { code: 'SUPER_ADMIN' } } }
          },
          select: { id: true }
        });
        if (!firstAdmin) {
          throw buildError('No active Super Admin found to assign this task.', 400, 'assignedToId');
        }
        superAdminAssigneeId = firstAdmin.id;
      } else {
        const adminAssignee = await prisma.user.findFirst({
          where: {
            id: superAdminAssigneeId,
            companyId: actor.companyId,
            isActive: true,
            userType: 'STAFF',
            userRoles: { some: { role: { code: 'SUPER_ADMIN' } } }
          },
          select: { id: true }
        });
        if (!adminAssignee) {
          throw buildError(
            'Forbidden: Clients can only assign tasks to an active Super Admin.',
            403,
            'assignedToId'
          );
        }
      }

      let validatedProjectId: string | null = null;
      if (data.projectId?.trim()) {
        const project = await prisma.project.findFirst({
          where: { id: data.projectId.trim(), companyId: actor.companyId, deletedAt: null },
          select: { id: true, clientId: true }
        });
        if (!project || project.clientId !== actor.clientId) {
          throw buildError('Forbidden: Selected project does not belong to your account.', 403, 'projectId');
        }
        validatedProjectId = project.id;
      }

      let validatedMilestoneId: string | null = null;
      if (data.milestoneId?.trim()) {
        const milestone = await this.resolveValidatedMilestone(
          actor,
          data.milestoneId,
          validatedProjectId
        );
        if (milestone) {
          validatedMilestoneId = milestone.id;
          validatedProjectId = milestone.projectId;
        }
      }

      const taskNumber = await generateDocumentNumber(actor.companyId, 'TASK', 'TSK');
      const taskDate = normalizeTaskDateToUtcMidnight(data.taskDate);
      const dueDate = normalizeOptionalDueDate(data.dueDate) ?? null;
      const uploadedFiles = await uploadPreparedFiles(
        `tasks/${actor.companyId}/${taskNumber}`,
        preparedFiles
      );

      let created;
      try {
        created = await prisma.task.create({
          data: {
            companyId: actor.companyId,
            taskNumber,
            title,
            description: normalizeOptionalText(data.description) ?? null,
            status: 'TODO',
            priority,
            taskDate,
            dueDate,
            createdById: actor.id,
            assignedToId: superAdminAssigneeId,
            clientId: actor.clientId,
            projectId: validatedProjectId,
            milestoneId: validatedMilestoneId,
            source: 'CLIENT',
            isClientVisible: true,
            remarks: normalizeOptionalText(data.remarks) ?? null,
            ...(uploadedFiles.length > 0
              ? {
                  attachments: {
                    create: uploadedFiles.map((a) => ({
                      fileName: a.fileName,
                      mimeType: a.mimeType,
                      fileSize: a.fileSize,
                      filePath: a.filePath,
                      storageProvider: a.storageProvider,
                      uploadedById: actor.id
                    }))
                  }
                }
              : {}),
            comments: {
              create: {
                userId: actor.id,
                action: 'CREATED',
                newStatus: 'TODO',
                isInternal: false,
                comment: 'Client submitted task request to Super Admin.'
              }
            }
          },
          include: {
            createdBy: { select: taskUserSelect },
            assignedTo: { select: taskUserSelect },
            client: { select: taskClientSelect },
            project: { select: taskProjectSelect },
            milestone: { select: taskMilestoneSelect },
            attachments: {
              select: taskAttachmentMetaSelect,
              orderBy: { createdAt: 'asc' }
            },
            comments: {
              include: {
                user: { select: timelineUserSelect },
                attachments: { select: taskAttachmentMetaSelect, orderBy: { createdAt: 'asc' } }
              },
              orderBy: { createdAt: 'desc' }
            }
          }
        });
      } catch (err) {
        await cleanupStoredFiles(uploadedFiles);
        throw err;
      }

      await notifyUserSafe({
        companyId: actor.companyId,
        userId: superAdminAssigneeId,
        title: `New Client Task: ${created.taskNumber}`,
        message: `${created.client?.companyName || 'Client'} created "${created.title}" (${created.priority}).`,
        type: 'CLIENT_TASK',
        link: `/tasks/${created.id}`
      });

      return formatTaskRecord(created, actor, []);
    }

    // Internal STAFF / SUPER_ADMIN task creation
    const status = (data.status || 'TODO').toUpperCase();
    if (!TASK_STATUSES.includes(status as any)) {
      throw buildError(`Invalid status. Allowed values: ${TASK_STATUSES.join(', ')}`, 400, 'status');
    }

    const visibleUserIds = await getVisibleUserIds(actor);
    const subUserIds = await getDescendantUserIds(actor.companyId, actor.id);

    let targetUserId: string | null = actor.id;
    if (data.assignedToId === null || data.assignedToId === '') {
      if (!actor.roles.includes('SUPER_ADMIN') && subUserIds.length === 0) {
        targetUserId = actor.id;
      } else {
        targetUserId = null;
      }
    } else if (data.assignedToId?.trim()) {
      targetUserId = data.assignedToId.trim();
    }

    let assigneeClientProfileId: string | null = null;
    if (targetUserId !== null) {
      const resolvedAssignee = await this.resolveValidatedAssignee(
        actor,
        targetUserId,
        visibleUserIds
      );
      targetUserId = resolvedAssignee.userId;
      assigneeClientProfileId = resolvedAssignee.clientProfileId;
    }

    let resolvedProjectId: string | null = null;
    let resolvedClientId: string | null = data.clientId?.trim() || null;
    let resolvedMilestoneId: string | null = null;

    if (data.projectId?.trim()) {
      const project = await prisma.project.findFirst({
        where: { id: data.projectId.trim(), companyId: actor.companyId, deletedAt: null },
        select: { id: true, clientId: true }
      });
      if (!project) {
        throw buildError('Project not found in this company.', 404, 'projectId');
      }
      resolvedProjectId = project.id;
      resolvedClientId = project.clientId;
    } else if (resolvedClientId) {
      const client = await prisma.client.findFirst({
        where: { id: resolvedClientId, companyId: actor.companyId, deletedAt: null },
        select: { id: true }
      });
      if (!client) {
        throw buildError('Client not found in this company.', 404, 'clientId');
      }
    }

    if (assigneeClientProfileId) {
      if (resolvedClientId && resolvedClientId !== assigneeClientProfileId) {
        throw buildError(
          'Selected project or client does not match the assigned client user.',
          400,
          'assignedToId'
        );
      }
      resolvedClientId = assigneeClientProfileId;
    }

    if (data.milestoneId?.trim()) {
      const milestone = await this.resolveValidatedMilestone(
        actor,
        data.milestoneId,
        resolvedProjectId
      );
      if (milestone) {
        if (assigneeClientProfileId && milestone.project.clientId !== assigneeClientProfileId) {
          throw buildError(
            'Selected milestone does not belong to the assigned client user.',
            400,
            'milestoneId'
          );
        }
        resolvedMilestoneId = milestone.id;
        resolvedProjectId = milestone.projectId;
        resolvedClientId = milestone.project.clientId;
      }
    }

    const isClientVisible = Boolean(
      assigneeClientProfileId || (parseBooleanField(data.isClientVisible, false) && resolvedClientId)
    );

    const taskNumber = await generateDocumentNumber(actor.companyId, 'TASK', 'TSK');
    const taskDate = normalizeTaskDateToUtcMidnight(data.taskDate);
    const dueDate = normalizeOptionalDueDate(data.dueDate) ?? null;
    const uploadedFiles = await uploadPreparedFiles(
      `tasks/${actor.companyId}/${taskNumber}`,
      preparedFiles
    );

    let created;
    try {
      created = await prisma.task.create({
        data: {
          companyId: actor.companyId,
          taskNumber,
          title,
          description: normalizeOptionalText(data.description) ?? null,
          status,
          priority,
          taskDate,
          dueDate,
          completedAt: status === 'COMPLETED' ? new Date() : null,
          createdById: actor.id,
          assignedToId: targetUserId,
          clientId: resolvedClientId,
          projectId: resolvedProjectId,
          milestoneId: resolvedMilestoneId,
          source: 'INTERNAL',
          isClientVisible,
          remarks: normalizeOptionalText(data.remarks) ?? null,
          ...(uploadedFiles.length > 0
            ? {
                attachments: {
                  create: uploadedFiles.map((a) => ({
                    fileName: a.fileName,
                    mimeType: a.mimeType,
                    fileSize: a.fileSize,
                    filePath: a.filePath,
                    storageProvider: a.storageProvider,
                    uploadedById: actor.id
                  }))
                }
              }
            : {}),
          comments: {
            create: {
              userId: actor.id,
              action: 'CREATED',
              newStatus: status,
              isInternal: !isClientVisible,
              comment: `Task created${targetUserId && targetUserId !== actor.id ? ' and assigned' : ''}.`
            }
          }
        },
        include: {
          createdBy: { select: taskUserSelect },
          assignedTo: { select: taskUserSelect },
          client: { select: taskClientSelect },
          project: { select: taskProjectSelect },
        milestone: { select: taskMilestoneSelect },
          attachments: {
            select: taskAttachmentMetaSelect,
            orderBy: { createdAt: 'asc' }
          },
          comments: {
            include: {
              user: { select: timelineUserSelect },
              attachments: { select: taskAttachmentMetaSelect, orderBy: { createdAt: 'asc' } }
            },
            orderBy: { createdAt: 'desc' }
          }
        }
      });
    } catch (err) {
      await cleanupStoredFiles(uploadedFiles);
      throw err;
    }

    if (isClientVisible && created.client?.userId) {
      await notifyUserSafe({
        companyId: actor.companyId,
        userId: created.client.userId,
        title: `Project Task Added: ${created.taskNumber}`,
        message: `${created.title}`,
        type: 'PROJECT_TASK',
        link: `/tasks/${created.id}`
      });
    }

    return formatTaskRecord(created, actor, subUserIds);
  }

  static async getTaskById(actor: AuthenticatedUser, taskId: string) {
    const [task, subUserIds] = await Promise.all([
      this.assertTaskAccess(actor, taskId),
      isClientUser(actor) ? Promise.resolve([]) : getDescendantUserIds(actor.companyId, actor.id)
    ]);
    return formatTaskRecord(task, actor, subUserIds);
  }

  /**
   * Updates task details, clearable fields, assignment, and logs timeline activity.
   */
  static async updateTask(
    actor: AuthenticatedUser,
    taskId: string,
    data: {
      title?: string;
      description?: string | null;
      priority?: string;
      status?: string;
      taskDate?: string;
      dueDate?: string | null;
      assignedToId?: string | null;
      clientId?: string | null;
      projectId?: string | null;
      milestoneId?: string | null;
      isClientVisible?: boolean | string;
      remarks?: string | null;
      attachments?: AttachmentInput[];
    },
    files?: Express.Multer.File[]
  ) {
    const preparedFiles = prepareAttachmentFiles(files, data.attachments);

    if (isClientUser(actor)) {
      const existing = await this.assertTaskAccess(actor, taskId);
      if (existing.createdById !== actor.id || existing.status !== 'TODO') {
        throw buildError(
          'Forbidden: Clients can only edit or cancel their own TODO tasks before processing starts.',
          403
        );
      }

      const nextStatus = data.status ? data.status.toUpperCase() : existing.status;
      if (nextStatus !== 'TODO' && nextStatus !== 'CANCELLED') {
        throw buildError(
          'Forbidden: Only Super Admin can move tasks to IN_PROGRESS, ON_HOLD, or COMPLETED.',
          403,
          'status'
        );
      }

      const nextPriority = data.priority ? data.priority.toUpperCase() : existing.priority;
      if (!TASK_PRIORITIES.includes(nextPriority as any)) {
        throw buildError(`Invalid priority. Allowed values: ${TASK_PRIORITIES.join(', ')}`, 400, 'priority');
      }

      const nextTitle = data.title !== undefined ? data.title.trim() : existing.title;
      if (!nextTitle) throw buildError('Task title cannot be empty.', 400, 'title');

      if (data.assignedToId && data.assignedToId.trim() !== existing.assignedToId) {
        const adminAssignee = await prisma.user.findFirst({
          where: {
            id: data.assignedToId.trim(),
            companyId: actor.companyId,
            isActive: true,
            userType: 'STAFF',
            userRoles: { some: { role: { code: 'SUPER_ADMIN' } } }
          },
          select: { id: true }
        });
        if (!adminAssignee) {
          throw buildError('Forbidden: Clients can only assign tasks to a Super Admin.', 403, 'assignedToId');
        }
      }

      const nextDescription = normalizeOptionalText(data.description);
      const nextDueDate = normalizeOptionalDueDate(data.dueDate);
      let nextMilestoneId = existing.milestoneId;
      if (data.milestoneId !== undefined) {
        if (!data.milestoneId) {
          nextMilestoneId = null;
        } else {
          const ms = await this.resolveValidatedMilestone(actor, data.milestoneId, existing.projectId);
          if (ms) nextMilestoneId = ms.id;
        }
      }
      const statusChanged = nextStatus !== existing.status;
      const uploadedFiles = await uploadPreparedFiles(
        `tasks/${actor.companyId}/${existing.taskNumber}`,
        preparedFiles
      );

      let updated;
      try {
        updated = await prisma.task.update({
          where: { id: taskId },
          data: {
            title: nextTitle,
            description: nextDescription !== undefined ? nextDescription : existing.description,
            priority: nextPriority,
            status: nextStatus,
            dueDate: nextDueDate !== undefined ? nextDueDate : existing.dueDate,
            assignedToId: data.assignedToId?.trim() || existing.assignedToId,
            milestoneId: nextMilestoneId,
            ...(uploadedFiles.length > 0
              ? {
                  attachments: {
                    create: uploadedFiles.map((a) => ({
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
            createdBy: { select: taskUserSelect },
            assignedTo: { select: taskUserSelect },
            client: { select: taskClientSelect },
            project: { select: taskProjectSelect },
            milestone: { select: taskMilestoneSelect },
            attachments: {
              where: { OR: [{ commentId: null }, { comment: { isInternal: false } }] },
              select: taskAttachmentMetaSelect,
              orderBy: { createdAt: 'asc' }
            }
          }
        });
      } catch (err) {
        await cleanupStoredFiles(uploadedFiles);
        throw err;
      }

      await prisma.taskComment.create({
        data: {
          taskId,
          userId: actor.id,
          action: statusChanged ? 'STATUS_CHANGED' : 'UPDATED',
          oldStatus: statusChanged ? existing.status : null,
          newStatus: statusChanged ? nextStatus : null,
          isInternal: false,
          comment: statusChanged ? `Client updated status to ${nextStatus}.` : 'Client updated task details.'
        }
      });

      return formatTaskRecord(updated, actor, []);
    }

    const [existing, subUserIds, visibleUserIds] = await Promise.all([
      this.assertTaskAccess(actor, taskId),
      getDescendantUserIds(actor.companyId, actor.id),
      getVisibleUserIds(actor)
    ]);

    let nextAssigneeId: string | null = existing.assignedToId;
    let nextAssigneeClientProfileId: string | null = null;
    if (data.assignedToId !== undefined) {
      if (data.assignedToId === null || (typeof data.assignedToId === 'string' && data.assignedToId.trim() === '')) {
        const canUnassign =
          actor.roles.includes('SUPER_ADMIN') ||
          existing.createdById === actor.id ||
          subUserIds.length > 0;
        if (!canUnassign) {
          throw buildError('Forbidden: You do not have permission to unassign this task.', 403, 'assignedToId');
        }
        nextAssigneeId = null;
      } else {
        const candidateId = data.assignedToId.trim();
        const resolvedAssignee = await this.resolveValidatedAssignee(
          actor,
          candidateId,
          visibleUserIds
        );
        nextAssigneeId = resolvedAssignee.userId;
        nextAssigneeClientProfileId = resolvedAssignee.clientProfileId;
      }
    }

    const nextStatus = data.status ? data.status.toUpperCase() : existing.status;
    if (!TASK_STATUSES.includes(nextStatus as any)) {
      throw buildError(`Invalid status. Allowed values: ${TASK_STATUSES.join(', ')}`, 400, 'status');
    }

    const nextPriority = data.priority ? data.priority.toUpperCase() : existing.priority;
    if (!TASK_PRIORITIES.includes(nextPriority as any)) {
      throw buildError(`Invalid priority. Allowed values: ${TASK_PRIORITIES.join(', ')}`, 400, 'priority');
    }

    const nextTitle = data.title !== undefined ? data.title.trim() : existing.title;
    if (!nextTitle) {
      throw buildError('Task title cannot be empty.', 400, 'title');
    }

    let nextProjectId = existing.projectId;
    let nextClientId = existing.clientId;
    let nextMilestoneId = existing.milestoneId;
    if (data.projectId !== undefined) {
      if (!data.projectId) {
        nextProjectId = null;
        nextMilestoneId = null;
      } else {
        const proj = await prisma.project.findFirst({
          where: { id: data.projectId, companyId: actor.companyId, deletedAt: null },
          select: { id: true, clientId: true }
        });
        if (!proj) throw buildError('Project not found in this company.', 404, 'projectId');
        if (proj.id !== existing.projectId) {
          nextMilestoneId = null;
        }
        nextProjectId = proj.id;
        nextClientId = proj.clientId;
      }
    } else if (data.clientId !== undefined) {
      nextClientId = data.clientId || null;
      if (!nextClientId) {
        nextProjectId = null;
        nextMilestoneId = null;
      }
    }

    if (data.milestoneId !== undefined) {
      if (!data.milestoneId) {
        nextMilestoneId = null;
      } else {
        const ms = await this.resolveValidatedMilestone(actor, data.milestoneId, nextProjectId);
        if (ms) {
          nextMilestoneId = ms.id;
          nextProjectId = ms.projectId;
          nextClientId = ms.project.clientId;
        }
      }
    }

    if (nextAssigneeClientProfileId) {
      if (nextClientId && nextClientId !== nextAssigneeClientProfileId) {
        throw buildError(
          'Selected project or client does not match the assigned client user.',
          400,
          'assignedToId'
        );
      }
      nextClientId = nextAssigneeClientProfileId;
    }

    const nextIsClientVisible =
      existing.source === 'CLIENT' || Boolean(nextAssigneeClientProfileId)
        ? true
        : data.isClientVisible !== undefined
          ? Boolean(parseBooleanField(data.isClientVisible, existing.isClientVisible) && nextClientId)
          : existing.isClientVisible;

    const nextDescription = normalizeOptionalText(data.description);
    const nextRemarks = normalizeOptionalText(data.remarks);
    const nextDueDate = normalizeOptionalDueDate(data.dueDate);
    const nextTaskDate = data.taskDate !== undefined ? normalizeTaskDateToUtcMidnight(data.taskDate) : existing.taskDate;
    const clientCaller = isClientUser(actor);

    const statusChanged = nextStatus !== existing.status;
    const assigneeChanged = nextAssigneeId !== existing.assignedToId;

    const uploadedFiles = await uploadPreparedFiles(
      `tasks/${actor.companyId}/${existing.taskNumber}`,
      preparedFiles
    );

    let updated;
    try {
      updated = await prisma.task.update({
        where: { id: taskId },
        data: {
          title: nextTitle,
          description: nextDescription !== undefined ? nextDescription : existing.description,
          priority: nextPriority,
          status: nextStatus,
          taskDate: nextTaskDate,
          dueDate: nextDueDate !== undefined ? nextDueDate : existing.dueDate,
          completedAt:
            nextStatus === 'COMPLETED' && existing.status !== 'COMPLETED'
              ? new Date()
              : nextStatus !== 'COMPLETED'
              ? null
              : existing.completedAt,
          assignedToId: nextAssigneeId,
          clientId: nextClientId,
          projectId: nextProjectId,
          milestoneId: nextMilestoneId,
          isClientVisible: nextIsClientVisible,
          remarks: nextRemarks !== undefined ? nextRemarks : existing.remarks,
          ...(uploadedFiles.length > 0
            ? {
                attachments: {
                  create: uploadedFiles.map((a) => ({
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
          createdBy: { select: taskUserSelect },
          assignedTo: { select: taskUserSelect },
          client: { select: taskClientSelect },
          project: { select: taskProjectSelect },
        milestone: { select: taskMilestoneSelect },
          attachments: {
            ...(clientCaller
              ? { where: { OR: [{ commentId: null }, { comment: { isInternal: false } }] } }
              : {}),
            select: taskAttachmentMetaSelect,
            orderBy: { createdAt: 'asc' }
          }
        }
      });
    } catch (err) {
      await cleanupStoredFiles(uploadedFiles);
      throw err;
    }

    const action = statusChanged ? 'STATUS_CHANGED' : assigneeChanged ? 'REASSIGNED' : 'UPDATED';
    const activityMessage = statusChanged
      ? `Status changed from ${existing.status} to ${nextStatus}.`
      : assigneeChanged
      ? nextAssigneeId === null
        ? 'Task unassigned.'
        : 'Task reassigned.'
      : 'Task details updated.';

    await prisma.taskComment.create({
      data: {
        taskId,
        userId: actor.id,
        action,
        oldStatus: statusChanged ? existing.status : null,
        newStatus: statusChanged ? nextStatus : null,
        isInternal: !nextIsClientVisible,
        comment: activityMessage
      }
    });

    if (statusChanged && nextIsClientVisible && updated.client?.userId) {
      await notifyUserSafe({
        companyId: actor.companyId,
        userId: updated.client.userId,
        title: `Task ${updated.taskNumber} Updated: ${nextStatus}`,
        message: `${updated.title}`,
        type: 'TASK_STATUS',
        link: `/tasks/${updated.id}`
      });
    }

    return formatTaskRecord(updated, actor, subUserIds);
  }

  static async updateTaskStatus(
    actor: AuthenticatedUser,
    taskId: string,
    statusInput: string,
    comment?: string
  ) {
    const [existing, subUserIds] = await Promise.all([
      this.assertTaskAccess(actor, taskId),
      isClientUser(actor) ? Promise.resolve([]) : getDescendantUserIds(actor.companyId, actor.id)
    ]);

    const nextStatus = statusInput?.toUpperCase();
    if (!nextStatus || !TASK_STATUSES.includes(nextStatus as any)) {
      throw buildError(`Invalid status. Allowed values: ${TASK_STATUSES.join(', ')}`, 400, 'status');
    }

    if (isClientUser(actor)) {
      if (existing.createdById !== actor.id || existing.status !== 'TODO' || nextStatus !== 'CANCELLED') {
        throw buildError(
          'Forbidden: Clients can only cancel their own TODO tasks. Only Super Admin can update work progress.',
          403,
          'status'
        );
      }
    }

    const updated = await prisma.task.update({
      where: { id: taskId },
      data: {
        status: nextStatus,
        completedAt: nextStatus === 'COMPLETED' ? (existing.completedAt ?? new Date()) : null
      },
      include: {
        createdBy: { select: taskUserSelect },
        assignedTo: { select: taskUserSelect },
        client: { select: taskClientSelect },
        project: { select: taskProjectSelect }
      }
    });

    await prisma.taskComment.create({
      data: {
        taskId,
        userId: actor.id,
        action: 'STATUS_CHANGED',
        oldStatus: existing.status,
        newStatus: nextStatus,
        isInternal: false,
        comment: comment?.trim() || `Status changed from ${existing.status} to ${nextStatus}`
      }
    });

    if (isClientUser(actor) && updated.assignedToId) {
      await notifyUserSafe({
        companyId: actor.companyId,
        userId: updated.assignedToId,
        title: `Client Cancelled Task: ${updated.taskNumber}`,
        message: `${updated.client?.companyName || 'Client'} cancelled "${updated.title}".`,
        type: 'TASK_STATUS',
        link: `/tasks/${updated.id}`
      });
    } else if (!isClientUser(actor) && updated.isClientVisible && updated.client?.userId) {
      await notifyUserSafe({
        companyId: actor.companyId,
        userId: updated.client.userId,
        title: `Task ${updated.taskNumber}: ${nextStatus}`,
        message: `${updated.title}`,
        type: 'TASK_STATUS',
        link: `/tasks/${updated.id}`
      });
    }

    return formatTaskRecord(updated, actor, subUserIds);
  }

  static async addComment(
    actor: AuthenticatedUser,
    taskId: string,
    commentText?: string,
    isInternalInput?: boolean | string,
    attachmentsInput?: AttachmentInput[],
    files?: Express.Multer.File[]
  ) {
    const existing = await this.assertTaskAccess(actor, taskId);
    const prepared = prepareAttachmentFiles(files, attachmentsInput);
    const clean = commentText?.trim() || '';
    if (!clean && prepared.length === 0) {
      throw buildError('Comment text or attachment is required.', 400, 'comment');
    }

    const clientCaller = isClientUser(actor);
    const isInternal = clientCaller ? false : parseBooleanField(isInternalInput, false);
    const finalComment =
      clean || `Attached ${prepared.length} document${prepared.length > 1 ? 's' : ''}.`;

    const uploaded = await uploadPreparedFiles(
      `tasks/${actor.companyId}/${existing.taskNumber}`,
      prepared
    );

    let created;
    try {
      created = await prisma.taskComment.create({
        data: {
          taskId,
          userId: actor.id,
          action: 'COMMENT',
          comment: finalComment,
          isInternal,
          ...(uploaded.length > 0
            ? {
                attachments: {
                  create: uploaded.map((a) => ({
                    taskId,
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
          user: { select: timelineUserSelect },
          attachments: {
            select: taskAttachmentMetaSelect,
            orderBy: { createdAt: 'asc' }
          }
        }
      });
    } catch (err) {
      await cleanupStoredFiles(uploaded);
      throw err;
    }

    if (clientCaller && existing.assignedToId) {
      await notifyUserSafe({
        companyId: actor.companyId,
        userId: existing.assignedToId,
        title: `Client Comment on ${existing.taskNumber}`,
        message: `${existing.client?.companyName || 'Client'}: ${finalComment.slice(0, 120)}`,
        type: 'TASK_COMMENT',
        link: `/tasks/${existing.id}`
      });
    } else if (!clientCaller && !isInternal && existing.isClientVisible && existing.client?.userId) {
      await notifyUserSafe({
        companyId: actor.companyId,
        userId: existing.client.userId,
        title: `New Comment on ${existing.taskNumber}`,
        message: finalComment.slice(0, 120),
        type: 'TASK_COMMENT',
        link: `/tasks/${existing.id}`
      });
    }

    return created;
  }

  static async addAttachments(
    actor: AuthenticatedUser,
    taskId: string,
    attachmentsInput?: AttachmentInput[],
    files?: Express.Multer.File[]
  ) {
    const [existing, subUserIds] = await Promise.all([
      this.assertTaskAccess(actor, taskId),
      isClientUser(actor) ? Promise.resolve([]) : getDescendantUserIds(actor.companyId, actor.id)
    ]);
    const permissions = formatTaskPermissions(existing, actor, subUserIds);
    if (!permissions.canEdit) {
      throw buildError('Forbidden: You do not have permission to attach documents to this task.', 403);
    }

    const prepared = prepareAttachmentFiles(files, attachmentsInput);
    if (prepared.length === 0) {
      throw buildError('Please select at least one document to upload.', 400, 'attachments');
    }

    const uploaded = await uploadPreparedFiles(
      `tasks/${actor.companyId}/${existing.taskNumber}`,
      prepared
    );

    try {
      const created = await prisma.$transaction(
        uploaded.map((a) =>
          prisma.taskAttachment.create({
            data: {
              taskId,
              fileName: a.fileName,
              mimeType: a.mimeType,
              fileSize: a.fileSize,
              filePath: a.filePath,
              storageProvider: a.storageProvider,
              uploadedById: actor.id
            },
            select: taskAttachmentMetaSelect
          })
        )
      );
      return created;
    } catch (err) {
      await cleanupStoredFiles(uploaded);
      throw err;
    }
  }

  private static async findAuthorizedTaskAttachment(
    actor: AuthenticatedUser,
    taskId: string,
    attachmentId: string
  ) {
    await this.assertTaskAccess(actor, taskId);
    const attachment = await prisma.taskAttachment.findFirst({
      where: { id: attachmentId, taskId },
      include: {
        comment: { select: { id: true, isInternal: true } }
      }
    });
    if (!attachment) {
      throw buildError('Attachment not found.', 404);
    }
    if (isClientUser(actor) && attachment.comment?.isInternal) {
      throw buildError('Forbidden: Internal attachments cannot be accessed by client.', 403);
    }
    return attachment;
  }

  static async getAttachment(
    actor: AuthenticatedUser,
    taskId: string,
    attachmentId: string,
    download = false
  ) {
    const attachment = await this.findAuthorizedTaskAttachment(actor, taskId, attachmentId);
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
      commentId: attachment.commentId,
      uploadedById: attachment.uploadedById,
      createdAt: attachment.createdAt
    };
  }

  static async getAttachmentBuffer(
    actor: AuthenticatedUser,
    taskId: string,
    attachmentId: string
  ) {
    const attachment = await this.findAuthorizedTaskAttachment(actor, taskId, attachmentId);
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

  static async deleteAttachment(actor: AuthenticatedUser, taskId: string, attachmentId: string) {
    const [existing, subUserIds] = await Promise.all([
      this.assertTaskAccess(actor, taskId),
      isClientUser(actor) ? Promise.resolve([]) : getDescendantUserIds(actor.companyId, actor.id)
    ]);
    const permissions = formatTaskPermissions(existing, actor, subUserIds);
    if (!permissions.canEdit) {
      throw buildError('Forbidden: You do not have permission to delete attachments from this task.', 403);
    }

    const attachment = await prisma.taskAttachment.findFirst({
      where: { id: attachmentId, taskId }
    });
    if (!attachment) {
      throw buildError('Attachment not found.', 404);
    }
    if (isClientUser(actor) && attachment.uploadedById !== actor.id) {
      throw buildError('Forbidden: Clients can only delete documents they uploaded.', 403);
    }

    await prisma.taskAttachment.delete({ where: { id: attachmentId } });
    await StorageService.deleteFile(attachment.filePath, attachment.storageProvider);
    return { deleted: true, id: attachmentId };
  }

  static async deleteTask(actor: AuthenticatedUser, taskId: string) {
    if (isClientUser(actor)) {
      throw buildError('Forbidden: Clients cannot delete tasks. Please cancel a TODO task instead.', 403);
    }

    const [existing, subUserIds] = await Promise.all([
      this.assertTaskAccess(actor, taskId),
      getDescendantUserIds(actor.companyId, actor.id)
    ]);

    const permissions = formatTaskPermissions(existing, actor, subUserIds);
    if (!permissions.canDelete) {
      throw buildError('Forbidden: Only the task creator, a parent user, or Super Admin can delete this task.', 403);
    }

    const filesToCleanup = (existing.attachments || []).map((a: any) => ({
      filePath: a.filePath,
      storageProvider: a.storageProvider
    }));
    await prisma.task.delete({ where: { id: taskId } });
    await cleanupStoredFiles(filesToCleanup);
    return { deleted: true, id: taskId };
  }
}
