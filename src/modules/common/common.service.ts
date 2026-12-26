import { prisma } from '../../config/db';
import { AuthenticatedUser } from '../../middleware/auth.middleware';
import { isClientUser } from '../../middleware/rbac.middleware';
import { getVisibleUserIds } from '../../services/hierarchy.service';

export class CommonService {
  static async globalSearch(companyId: string, q: string, actor?: AuthenticatedUser) {
    if (!q || q.trim().length < 2) return { results: [] };
    const query = q.trim();

    if (actor && isClientUser(actor)) {
      if (!actor.clientId) {
        return { customers: [], suppliers: [], items: [], leads: [], salesOrders: [], purchaseOrders: [], invoices: [], projects: [], tasks: [] };
      }
      const [projects, clientTasks] = await Promise.all([
        prisma.project.findMany({
          where: {
            companyId,
            clientId: actor.clientId,
            deletedAt: null,
            OR: [{ code: { contains: query } }, { name: { contains: query } }]
          },
          take: 5,
          select: { id: true, code: true, name: true, status: true, progressPercent: true }
        }),
        prisma.task.findMany({
          where: {
            companyId,
            clientId: actor.clientId,
            isClientVisible: true,
            OR: [{ taskNumber: { contains: query } }, { title: { contains: query } }, { description: { contains: query } }]
          },
          take: 5,
          select: { id: true, taskNumber: true, title: true, status: true, priority: true }
        })
      ]);

      return {
        customers: [],
        suppliers: [],
        items: [],
        leads: [],
        salesOrders: [],
        purchaseOrders: [],
        invoices: [],
        projects: projects.map((p) => ({
          type: 'Project',
          title: p.name,
          subtitle: `${p.code} • ${p.status} (${Number(p.progressPercent)}%)`,
          id: p.id,
          link: `/client/projects/${p.id}`
        })),
        tasks: clientTasks.map((t) => ({
          type: 'Task',
          title: t.title,
          subtitle: `${t.taskNumber} (${t.status} • ${t.priority})`,
          id: t.id,
          link: `/tasks/${t.id}`
        }))
      };
    }

    const visibleUserIds = actor ? await getVisibleUserIds(actor) : null;
    const leadScopeWhere: any =
      visibleUserIds !== null
        ? { OR: [{ assignedToId: { in: visibleUserIds } }, { assignedById: actor?.id }, { createdById: actor?.id }] }
        : {};
    const orderScopeWhere: any =
      visibleUserIds !== null
        ? {
            OR: [
              { assignedToId: { in: visibleUserIds } },
              { createdById: { in: visibleUserIds } },
              { lead: { assignedToId: { in: visibleUserIds } } },
              { lead: { assignedById: actor?.id } }
            ]
          }
        : {};

    const [customers, suppliers, items, leads, salesOrders, purchaseOrders, invoices, tasks] = await Promise.all([
      prisma.customer.findMany({
        where: {
          companyId,
          OR: [
            { name: { contains: query } },
            { customerCode: { contains: query } },
            { phone: { contains: query } }
          ]
        },
        take: 5,
        select: { id: true, name: true, customerCode: true, phone: true }
      }),
      prisma.supplier.findMany({
        where: {
          companyId,
          OR: [
            { name: { contains: query } },
            { supplierCode: { contains: query } }
          ]
        },
        take: 5,
        select: { id: true, name: true, supplierCode: true }
      }),
      prisma.item.findMany({
        where: {
          companyId,
          OR: [
            { name: { contains: query } },
            { itemCode: { contains: query } },
            { barcode: { contains: query } }
          ]
        },
        take: 5,
        select: { id: true, name: true, itemCode: true, unit: true, sellingPrice: true }
      }),
      prisma.lead.findMany({
        where: {
          AND: [
            { companyId },
            ...(Object.keys(leadScopeWhere).length > 0 ? [leadScopeWhere] : []),
            {
              OR: [
                { leadNumber: { contains: query } },
                { companyName: { contains: query } },
                { contactPerson: { contains: query } },
                { mobile: { contains: query } }
              ]
            }
          ]
        },
        take: 5,
        select: { id: true, leadNumber: true, companyName: true, contactPerson: true, status: true }
      }),
      prisma.salesOrder.findMany({
        where: {
          AND: [
            { companyId },
            ...(Object.keys(orderScopeWhere).length > 0 ? [orderScopeWhere] : []),
            { orderNumber: { contains: query } }
          ]
        },
        take: 5,
        select: { id: true, orderNumber: true, grandTotal: true, status: true }
      }),
      prisma.purchaseOrder.findMany({
        where: {
          companyId,
          poNumber: { contains: query }
        },
        take: 5,
        select: { id: true, poNumber: true, grandTotal: true, status: true }
      }),
      prisma.salesInvoice.findMany({
        where: {
          companyId,
          invoiceNumber: { contains: query }
        },
        take: 5,
        select: { id: true, invoiceNumber: true, grandTotal: true, paymentStatus: true }
      }),
      prisma.task.findMany({
        where: {
          AND: [
            { companyId },
            ...(visibleUserIds !== null
              ? [{ OR: [{ assignedToId: { in: visibleUserIds } }, { createdById: { in: visibleUserIds } }] }]
              : []),
            {
              OR: [
                { taskNumber: { contains: query } },
                { title: { contains: query } },
                { description: { contains: query } }
              ]
            }
          ]
        },
        take: 5,
        select: { id: true, taskNumber: true, title: true, status: true, priority: true }
      })
    ]);

    return {
      customers: customers.map(c => ({ type: 'Customer', title: c.name, subtitle: c.customerCode, id: c.id, link: `/orders` })),
      suppliers: suppliers.map(s => ({ type: 'Supplier', title: s.name, subtitle: s.supplierCode, id: s.id, link: `/purchase` })),
      items: items.map(i => ({ type: 'Item / SKU', title: i.name, subtitle: `${i.itemCode} (${i.unit})`, id: i.id, link: `/inventory` })),
      leads: leads.map(l => ({ type: 'Lead', title: l.companyName || l.leadNumber, subtitle: `${l.contactPerson || l.leadNumber} - ${l.status}`, id: l.id, link: `/leads/${l.id}` })),
      salesOrders: salesOrders.map(so => ({ type: 'Sales Order', title: so.orderNumber, subtitle: `Total: ₹${Number(so.grandTotal).toLocaleString()} (${so.status})`, id: so.id, link: `/orders/${so.id}` })),
      purchaseOrders: purchaseOrders.map(po => ({ type: 'Purchase Order', title: po.poNumber, subtitle: `Total: ₹${Number(po.grandTotal).toLocaleString()} (${po.status})`, id: po.id, link: `/purchase` })),
      invoices: invoices.map(inv => ({ type: 'Invoice', title: inv.invoiceNumber, subtitle: `Total: ₹${Number(inv.grandTotal).toLocaleString()} (${inv.paymentStatus})`, id: inv.id, link: `/orders` })),
      tasks: tasks.map(t => ({ type: 'Task', title: t.title, subtitle: `${t.taskNumber} (${t.status} • ${t.priority})`, id: t.id, link: `/tasks/${t.id}` }))
    };
  }

  static async getNotifications(companyId: string, userId: string) {
    return prisma.notification.findMany({
      where: { companyId, userId },
      orderBy: { createdAt: 'desc' },
      take: 20
    });
  }

  static async markNotificationRead(id: string, companyId: string, userId: string) {
    return prisma.notification.updateMany({
      where: { id, companyId, userId },
      data: { isRead: true }
    });
  }

  static async markAllNotificationsRead(companyId: string, userId: string) {
    return prisma.notification.updateMany({
      where: { companyId, userId, isRead: false },
      data: { isRead: true }
    });
  }
}

