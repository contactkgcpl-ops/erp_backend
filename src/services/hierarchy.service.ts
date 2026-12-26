import { prisma } from '../config/db';
import { AuthenticatedUser } from '../middleware/auth.middleware';

export interface CompanyUserNode {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  isActive: boolean;
  parentUserId: string | null;
  roles: Array<{ id: string; name: string; code: string }>;
}

/**
 * Loads all users in a company with their parentUserId and assigned roles.
 */
export async function getCompanyUserNodes(companyId: string): Promise<CompanyUserNode[]> {
  const users = await prisma.user.findMany({
    where: { companyId, userType: 'STAFF' },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      phone: true,
      isActive: true,
      parentUserId: true,
      userRoles: {
        select: {
          role: {
            select: { id: true, name: true, code: true }
          }
        }
      }
    },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
  });

  return users.map((u) => ({
    id: u.id,
    firstName: u.firstName,
    lastName: u.lastName,
    email: u.email,
    phone: u.phone,
    isActive: u.isActive,
    parentUserId: u.parentUserId,
    roles: u.userRoles.map((ur) => ur.role)
  }));
}

/**
 * Returns all direct and nested sub-user IDs under the given parentUserId using BFS with cycle protection.
 */
export async function getDescendantUserIds(companyId: string, parentUserId: string): Promise<string[]> {
  const users = await prisma.user.findMany({
    where: { companyId, userType: 'STAFF' },
    select: { id: true, parentUserId: true }
  });

  const childrenByParent = new Map<string, string[]>();
  for (const user of users) {
    if (!user.parentUserId) continue;
    const list = childrenByParent.get(user.parentUserId) || [];
    list.push(user.id);
    childrenByParent.set(user.parentUserId, list);
  }

  const visited = new Set<string>([parentUserId]);
  const queue: string[] = [parentUserId];
  const descendants: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = childrenByParent.get(current) || [];
    for (const childId of children) {
      if (visited.has(childId)) continue;
      visited.add(childId);
      descendants.push(childId);
      queue.push(childId);
    }
  }

  return descendants;
}

/**
 * Resolves which user IDs the caller can view.
 * Returns null if caller is SUPER_ADMIN (unrestricted company-wide access).
 */
export async function getVisibleUserIds(actor: AuthenticatedUser): Promise<string[] | null> {
  if (actor.roles.includes('SUPER_ADMIN')) {
    return null;
  }
  const descendants = await getDescendantUserIds(actor.companyId, actor.id);
  return [actor.id, ...descendants];
}

/**
 * Validates that setting parentUserId on targetUserId belongs to the same company and does not create a cycle.
 */
export async function validateParentUserAssignment(
  companyId: string,
  targetUserId: string | null,
  parentUserId: string | null | undefined
): Promise<string | null> {
  if (!parentUserId) return null;

  const cleanParentId = parentUserId.trim();
  if (!cleanParentId) return null;

  if (targetUserId && cleanParentId === targetUserId) {
    const err: any = new Error('A user cannot be assigned as their own parent user.');
    err.statusCode = 400;
    throw err;
  }

  const parentUser = await prisma.user.findFirst({
    where: { id: cleanParentId, companyId },
    select: { id: true }
  });
  if (!parentUser) {
    const err: any = new Error('Parent user not found in this company.');
    err.statusCode = 404;
    throw err;
  }

  if (targetUserId) {
    const targetDescendants = await getDescendantUserIds(companyId, targetUserId);
    if (targetDescendants.includes(cleanParentId)) {
      const err: any = new Error('Invalid hierarchy: selected parent user is already a sub-user of this user.');
      err.statusCode = 400;
      throw err;
    }
  }

  return cleanParentId;
}

/**
 * Builds a nested parent -> subUsers tree for the given company.
 */
export async function buildUserHierarchyTree(companyId: string, rootParentId?: string) {
  const nodes = await getCompanyUserNodes(companyId);
  const nodeMap = new Map<string, CompanyUserNode & { subUsers: any[] }>();

  for (const node of nodes) {
    nodeMap.set(node.id, { ...node, subUsers: [] });
  }

  const roots: Array<CompanyUserNode & { subUsers: any[] }> = [];
  for (const node of nodes) {
    const current = nodeMap.get(node.id)!;
    if (node.parentUserId && nodeMap.has(node.parentUserId)) {
      nodeMap.get(node.parentUserId)!.subUsers.push(current);
    } else {
      roots.push(current);
    }
  }

  if (rootParentId) {
    const target = nodeMap.get(rootParentId);
    return target ? [target] : [];
  }

  return roots;
}
