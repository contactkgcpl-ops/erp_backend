import { prisma } from '../../config/db';
import { AuthenticatedUser } from '../../middleware/auth.middleware';
import { generateDocumentNumber } from '../../services/documentSequence.service';
import { getDescendantUserIds, getVisibleUserIds } from '../../services/hierarchy.service';

export const TASK_STATUSES = ['TODO', 'IN_PROGRESS', 'ON_HOLD', 'COMPLETED', 'CANCELLED'] as const;
export const TASK_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] as const;

const taskUserSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  parentUserId: true
};

function parseDateFilter(query: { date?: string; fromDate?: string; toDate?: string }) {
  if (query.date) {
    const start = new Date(`${query.date}T00:00:00.000`);
    const end = new Date(`${query.date}T23:59:59.999`);
    if (!Number.isNaN(start.getTime())) {
      return { gte: start, lte: end };
    }
  }

  const range: { gte?: Date; lte?: Date } = {};
  if (query.fromDate) {
    const d = new Date(`${query.fromDate}T00:00:00.000`);
    if (!Number.isNaN(d.getTime())) range.gte = d;
  }
  if (query.toDate) {
    const d = new Date(`${query.toDate}T23:59:59.999`);
    if (!Number.isNaN(d.getTime())) range.lte = d;
  }

  return Object.keys(range).length > 0 ? range : undefined;
}

function buildError(message: string, statusCode: number) {
  const err: any = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export class TaskService {
  private static async buildVisibilityWhere(
    actor: AuthenticatedUser,
    options: { scope?: string; userId?: string; subUserId?: string }
  ) {
    const visibleUserIds = await getVisibleUserIds(actor);
    const requestedUser = options.subUserId || options.userId;

    if (requestedUser) {
      if (visibleUserIds !== null && !visibleUserIds.includes(requestedUser)) {
        throw buildError('Forbidden: You can only view tasks for yourself or your sub-users.', 403);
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
      // SUPER_ADMIN with no sub-users assigned specifically sees non-self tasks
      return {
        empty: false,
        scopeWhere: {
          assignedToId: { not: actor.id }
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

  private static async assertTaskAccess(actor: AuthenticatedUser, taskId: string) {
    const task = await prisma.task.findFirst({
      where: { id: taskId, companyId: actor.companyId },
      include: {
        createdBy: { select: taskUserSelect },
        assignedTo: { select: taskUserSelect },
        comments: {
          include: { user: { select: taskUserSelect } },
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    if (!task) {
      throw buildError('Task not found.', 404);
    }

    const visibleUserIds = await getVisibleUserIds(actor);
    if (
      visibleUserIds !== null &&
      !visibleUserIds.includes(task.createdById) &&
      !visibleUserIds.includes(task.assignedToId)
    ) {
      throw buildError('Forbidden: You do not have permission to access this task.', 403);
    }

    return task;
  }

  /**
   * Lists tasks scoped to the logged-in user and all reporting sub-users.
   */
  static async getTasks(
    actor: AuthenticatedUser,
    query: {
      scope?: string;
      userId?: string;
      subUserId?: string;
      status?: string;
      priority?: string;
      date?: string;
      fromDate?: string;
      toDate?: string;
      search?: string;
      page?: string;
      limit?: string;
    }
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(query.limit) || 50));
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

    const [total, items] = await Promise.all([
      prisma.task.count({ where }),
      prisma.task.findMany({
        where,
        include: {
          createdBy: { select: taskUserSelect },
          assignedTo: { select: taskUserSelect },
          _count: { select: { comments: true } }
        },
        orderBy: [{ taskDate: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit
      })
    ]);

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  /**
   * Returns summary metrics split across own tasks and sub-users' tasks.
   */
  static async getTaskSummary(actor: AuthenticatedUser) {
    const visibleUserIds = await getVisibleUserIds(actor);
    const subUserIds = await getDescendantUserIds(actor.companyId, actor.id);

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
      if (subUserIds.includes(t.assignedToId) || subUserIds.includes(t.createdById)) {
        subUserTasks += 1;
      }
      if (
        t.dueDate &&
        t.dueDate < now &&
        t.status !== 'COMPLETED' &&
        t.status !== 'CANCELLED'
      ) {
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
   * Creates a new task for the logged-in user or one of their sub-users.
   */
  static async createTask(
    actor: AuthenticatedUser,
    data: {
      title: string;
      description?: string;
      priority?: string;
      status?: string;
      taskDate?: string;
      dueDate?: string;
      assignedToId?: string;
      remarks?: string;
    }
  ) {
    const title = data.title?.trim();
    if (!title) {
      throw buildError('Task title is required.', 400);
    }

    const status = (data.status || 'TODO').toUpperCase();
    if (!TASK_STATUSES.includes(status as any)) {
      throw buildError(`Invalid status. Allowed values: ${TASK_STATUSES.join(', ')}`, 400);
    }

    const priority = (data.priority || 'MEDIUM').toUpperCase();
    if (!TASK_PRIORITIES.includes(priority as any)) {
      throw buildError(`Invalid priority. Allowed values: ${TASK_PRIORITIES.join(', ')}`, 400);
    }

    const targetUserId = data.assignedToId?.trim() || actor.id;
    const visibleUserIds = await getVisibleUserIds(actor);

    if (visibleUserIds !== null && !visibleUserIds.includes(targetUserId)) {
      throw buildError('Forbidden: You can only assign tasks to yourself or your sub-users.', 403);
    }

    const assignee = await prisma.user.findFirst({
      where: { id: targetUserId, companyId: actor.companyId, isActive: true },
      select: { id: true }
    });
    if (!assignee) {
      throw buildError('Assigned user not found or inactive in this company.', 404);
    }

    const taskNumber = await generateDocumentNumber(actor.companyId, 'TASK', 'TSK');
    const taskDate = data.taskDate ? new Date(data.taskDate) : new Date();
    const dueDate = data.dueDate ? new Date(data.dueDate) : null;

    const created = await prisma.task.create({
      data: {
        companyId: actor.companyId,
        taskNumber,
        title,
        description: data.description?.trim() || null,
        status,
        priority,
        taskDate: Number.isNaN(taskDate.getTime()) ? new Date() : taskDate,
        dueDate: dueDate && !Number.isNaN(dueDate.getTime()) ? dueDate : null,
        completedAt: status === 'COMPLETED' ? new Date() : null,
        createdById: actor.id,
        assignedToId: targetUserId,
        remarks: data.remarks?.trim() || null,
        comments: {
          create: {
            userId: actor.id,
            action: 'CREATED',
            newStatus: status,
            comment: `Task created${targetUserId !== actor.id ? ' and assigned' : ''}.`
          }
        }
      },
      include: {
        createdBy: { select: taskUserSelect },
        assignedTo: { select: taskUserSelect },
        comments: {
          include: { user: { select: taskUserSelect } },
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    return created;
  }

  static async getTaskById(actor: AuthenticatedUser, taskId: string) {
    return this.assertTaskAccess(actor, taskId);
  }

  /**
   * Updates task details and logs assignment or status transitions.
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
      assignedToId?: string;
      remarks?: string | null;
    }
  ) {
    const existing = await this.assertTaskAccess(actor, taskId);

    let nextAssigneeId = existing.assignedToId;
    if (data.assignedToId && data.assignedToId !== existing.assignedToId) {
      const visibleUserIds = await getVisibleUserIds(actor);
      if (visibleUserIds !== null && !visibleUserIds.includes(data.assignedToId)) {
        throw buildError('Forbidden: You can only reassign tasks to yourself or your sub-users.', 403);
      }
      const assignee = await prisma.user.findFirst({
        where: { id: data.assignedToId, companyId: actor.companyId, isActive: true },
        select: { id: true }
      });
      if (!assignee) {
        throw buildError('Assigned user not found or inactive in this company.', 404);
      }
      nextAssigneeId = data.assignedToId;
    }

    const nextStatus = data.status ? data.status.toUpperCase() : existing.status;
    if (!TASK_STATUSES.includes(nextStatus as any)) {
      throw buildError(`Invalid status. Allowed values: ${TASK_STATUSES.join(', ')}`, 400);
    }

    const nextPriority = data.priority ? data.priority.toUpperCase() : existing.priority;
    if (!TASK_PRIORITIES.includes(nextPriority as any)) {
      throw buildError(`Invalid priority. Allowed values: ${TASK_PRIORITIES.join(', ')}`, 400);
    }

    const updated = await prisma.task.update({
      where: { id: taskId },
      data: {
        title: data.title?.trim() || existing.title,
        description: data.description !== undefined ? data.description : existing.description,
        priority: nextPriority,
        status: nextStatus,
        taskDate: data.taskDate ? new Date(data.taskDate) : existing.taskDate,
        dueDate: data.dueDate === null ? null : data.dueDate ? new Date(data.dueDate) : existing.dueDate,
        completedAt:
          nextStatus === 'COMPLETED' && existing.status !== 'COMPLETED'
            ? new Date()
            : nextStatus !== 'COMPLETED'
            ? null
            : existing.completedAt,
        assignedToId: nextAssigneeId,
        remarks: data.remarks !== undefined ? data.remarks : existing.remarks
      },
      include: {
        createdBy: { select: taskUserSelect },
        assignedTo: { select: taskUserSelect }
      }
    });

    await prisma.taskComment.create({
      data: {
        taskId,
        userId: actor.id,
        action: nextStatus !== existing.status ? 'STATUS_CHANGED' : 'UPDATED',
        oldStatus: nextStatus !== existing.status ? existing.status : null,
        newStatus: nextStatus !== existing.status ? nextStatus : null,
        comment:
          nextAssigneeId !== existing.assignedToId
            ? 'Task updated and reassigned.'
            : 'Task details updated.'
      }
    });

    return updated;
  }

  static async updateTaskStatus(
    actor: AuthenticatedUser,
    taskId: string,
    statusInput: string,
    comment?: string
  ) {
    const existing = await this.assertTaskAccess(actor, taskId);
    const nextStatus = statusInput?.toUpperCase();
    if (!nextStatus || !TASK_STATUSES.includes(nextStatus as any)) {
      throw buildError(`Invalid status. Allowed values: ${TASK_STATUSES.join(', ')}`, 400);
    }

    const updated = await prisma.task.update({
      where: { id: taskId },
      data: {
        status: nextStatus,
        completedAt: nextStatus === 'COMPLETED' ? new Date() : null
      },
      include: {
        createdBy: { select: taskUserSelect },
        assignedTo: { select: taskUserSelect }
      }
    });

    await prisma.taskComment.create({
      data: {
        taskId,
        userId: actor.id,
        action: 'STATUS_CHANGED',
        oldStatus: existing.status,
        newStatus: nextStatus,
        comment: comment?.trim() || `Status changed from ${existing.status} to ${nextStatus}`
      }
    });

    return updated;
  }

  static async addComment(actor: AuthenticatedUser, taskId: string, commentText: string) {
    await this.assertTaskAccess(actor, taskId);
    const clean = commentText?.trim();
    if (!clean) {
      throw buildError('Comment text is required.', 400);
    }

    return prisma.taskComment.create({
      data: {
        taskId,
        userId: actor.id,
        action: 'COMMENT',
        comment: clean
      },
      include: {
        user: { select: taskUserSelect }
      }
    });
  }

  static async deleteTask(actor: AuthenticatedUser, taskId: string) {
    const existing = await this.assertTaskAccess(actor, taskId);
    const isSuperAdmin = actor.roles.includes('SUPER_ADMIN');
    const subUserIds = await getDescendantUserIds(actor.companyId, actor.id);

    const canDelete =
      isSuperAdmin ||
      existing.createdById === actor.id ||
      subUserIds.includes(existing.assignedToId) ||
      subUserIds.includes(existing.createdById);

    if (!canDelete) {
      throw buildError('Forbidden: Only the task creator, a parent user, or Super Admin can delete this task.', 403);
    }

    await prisma.task.delete({ where: { id: taskId } });
    return { deleted: true, id: taskId };
  }
}
