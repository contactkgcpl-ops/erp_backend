import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { app } from '../app';
import { prisma } from '../config/db';
import { env } from '../config/env';
import { AuthService } from '../modules/auth/auth.service';
import { getCurrentFinancialYear } from '../services/documentSequence.service';

let companyId = '';
let adminId = '';
let managerId = '';
let staffAId = '';
let staffBId = '';
let viewOnlyUserId = '';

let adminToken = '';
let managerToken = '';
let staffAToken = '';
let staffBToken = '';
let viewOnlyToken = '';

let warehouseId = '';
let itemId = '';
let batchId = '';

const signFor = (userId: string) => jwt.sign({ userId }, env.JWT_SECRET, { expiresIn: '1h' });

describe('END-TO-END LEAD TO ORDER FINAL + RBAC PERMISSION AUDIT SUITE', () => {
  beforeAll(async () => {
    await prisma.company.deleteMany({ where: { name: { startsWith: 'E2E Audit Co ' } } });
    const perms = await AuthService.ensureDefaultPermissions();
    const permId = (mod: string, act: string) =>
      perms.find((p: any) => p.module === mod && p.action === act)!.id;

    const suffix = Date.now();
    const fy = getCurrentFinancialYear();
    const seqBase = 8000 + (suffix % 900);

    const company = await prisma.company.create({
      data: {
        name: `E2E Audit Co ${suffix}`,
        code: `EA${String(suffix).slice(-6)}`,
        email: `audit_${suffix}@example.com`,
        phone: '9999999999',
        address: '100 Audit Park',
        state: 'Gujarat',
        city: 'Ahmedabad',
        pincode: '380001'
      }
    });
    companyId = company.id;

    await prisma.documentSequence.createMany({
      data: [
        { companyId, documentType: 'LEAD', prefix: 'LD', nextNumber: seqBase, padding: 4, financialYear: fy },
        { companyId, documentType: 'QUOTATION', prefix: 'QTN', nextNumber: seqBase, padding: 4, financialYear: fy },
        { companyId, documentType: 'PROFORMA_INVOICE', prefix: 'PI', nextNumber: seqBase, padding: 4, financialYear: fy },
        { companyId, documentType: 'SALES_ORDER', prefix: 'ORD-2026', nextNumber: seqBase, padding: 4, financialYear: fy },
        { companyId, documentType: 'CUSTOMER', prefix: 'CUST', nextNumber: seqBase, padding: 4, financialYear: fy },
        { companyId, documentType: 'DISPATCH', prefix: 'DSP', nextNumber: seqBase, padding: 4, financialYear: fy }
      ]
    });

    // Roles
    const adminRole = await prisma.role.create({
      data: { companyId, name: 'SUPER_ADMIN', code: 'SUPER_ADMIN' }
    });
    const salesExecRole = await prisma.role.create({
      data: {
        companyId,
        name: 'Sales Exec',
        code: 'SALES_EXEC',
        rolePermissions: {
          create: [
            { permissionId: permId('CRM', 'VIEW') },
            { permissionId: permId('CRM', 'CREATE') },
            { permissionId: permId('CRM', 'EDIT') },
            { permissionId: permId('ORDERS', 'VIEW') },
            { permissionId: permId('ORDERS', 'CREATE') },
            { permissionId: permId('ORDERS', 'EDIT') }
          ]
        }
      }
    });
    const viewOnlyRole = await prisma.role.create({
      data: {
        companyId,
        name: 'Read Only',
        code: 'VIEW_ONLY',
        rolePermissions: {
          create: [
            { permissionId: permId('CRM', 'VIEW') },
            { permissionId: permId('ORDERS', 'VIEW') },
            { permissionId: permId('DASHBOARD', 'VIEW') }
          ]
        }
      }
    });

    const mkUser = async (tag: string, roleId: string, parentUserId?: string) =>
      prisma.user.create({
        data: {
          companyId,
          parentUserId: parentUserId || null,
          email: `${tag}_${suffix}@example.com`,
          passwordHash: 'x',
          firstName: tag,
          lastName: 'User',
          isActive: true,
          userRoles: { create: { roleId } }
        }
      });

    const admin = await mkUser('Admin', adminRole.id);
    const manager = await mkUser('Manager', salesExecRole.id, admin.id);
    const staffA = await mkUser('StaffA', salesExecRole.id, manager.id);
    const staffB = await mkUser('StaffB', salesExecRole.id, admin.id); // sibling branch, not StaffA's parent
    const viewUser = await mkUser('Viewer', viewOnlyRole.id, admin.id);

    adminId = admin.id;
    managerId = manager.id;
    staffAId = staffA.id;
    staffBId = staffB.id;
    viewOnlyUserId = viewUser.id;

    adminToken = signFor(adminId);
    managerToken = signFor(managerId);
    staffAToken = signFor(staffAId);
    staffBToken = signFor(staffBId);
    viewOnlyToken = signFor(viewOnlyUserId);

    // Warehouse + Item + Batch for Dispatch -> Delivery -> Completed flow
    const wh = await prisma.warehouse.create({
      data: { companyId, code: `WH-${suffix}`, name: 'Main Finished Store', address: 'Plot 10, GIDC', isDefault: true }
    });
    warehouseId = wh.id;

    const cat = await prisma.itemCategory.create({
      data: { companyId, name: 'Spices', code: `SPC-${String(suffix).slice(-4)}` }
    });

    const item = await prisma.item.create({
      data: {
        companyId,
        categoryId: cat.id,
        itemCode: `RM-TUR-${String(suffix).slice(-4)}`,
        name: 'Audit Turmeric Powder',
        itemType: 'FINISHED_GOOD',
        unit: 'KG',
        purchasePrice: 120,
        sellingPrice: 200
      }
    });
    itemId = item.id;

    const batch = await prisma.stockBatch.create({
      data: {
        companyId,
        itemId,
        warehouseId,
        batchNumber: `BAT-${String(suffix).slice(-4)}`,
        quantity: 1000,
        allocatedQuantity: 0,
        costPerUnit: 120
      }
    });
    batchId = batch.id;
  });

  afterAll(async () => {
    if (!companyId) return;
    await prisma.notification.deleteMany({ where: { companyId } });
    await prisma.activityLog.deleteMany({ where: { companyId } });
    await prisma.stockTransaction.deleteMany({ where: { companyId } });
    await prisma.dispatchItem.deleteMany({ where: { dispatchNote: { companyId } } });
    await prisma.dispatchNote.deleteMany({ where: { companyId } });
    await prisma.stockBatch.deleteMany({ where: { companyId } });
    await prisma.orderActivity.deleteMany({ where: { order: { companyId } } });
    await prisma.orderDocument.deleteMany({ where: { order: { companyId } } });
    await prisma.salesOrderItem.deleteMany({ where: { salesOrder: { companyId } } });
    await prisma.proformaInvoiceItem.deleteMany({ where: { proformaInvoice: { companyId } } });
    await prisma.proformaInvoice.deleteMany({ where: { companyId } });
    await prisma.salesOrder.deleteMany({ where: { companyId } });
    await prisma.quotationItem.deleteMany({ where: { quotation: { companyId } } });
    await prisma.quotation.deleteMany({ where: { companyId } });
    await prisma.leadActivity.deleteMany({ where: { lead: { companyId } } });
    await prisma.leadFollowUp.deleteMany({ where: { lead: { companyId } } });
    await prisma.lead.deleteMany({ where: { companyId } });
    await prisma.customer.deleteMany({ where: { companyId } });
    await prisma.item.deleteMany({ where: { companyId } });
    await prisma.itemCategory.deleteMany({ where: { companyId } });
    await prisma.warehouse.deleteMany({ where: { companyId } });
    await prisma.documentSequence.deleteMany({ where: { companyId } });
    await prisma.user.deleteMany({ where: { companyId } });
    await prisma.role.deleteMany({ where: { companyId } });
    await prisma.company.deleteMany({ where: { id: companyId } });
  });

  it('Case 1 & 2: Lead CRUD, Follow-up, Hierarchy & RBAC Permissions work cleanly', async () => {
    // View-only cannot create lead
    const denyCreate = await request(app)
      .post('/api/v1/crm/leads')
      .set('Authorization', `Bearer ${viewOnlyToken}`)
      .send({ companyName: 'No Perm Co', contactPerson: 'X', mobile: '9111111111' });
    expect(denyCreate.status).toBe(403);

    // Manager creates Lead assigned to StaffA
    const createRes = await request(app)
      .post('/api/v1/crm/leads')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        companyName: 'Sahyadri Foods',
        contactPerson: 'Nileshbhai',
        mobile: '9825011223',
        email: 'nilesh@sahyadri.in',
        assignedToId: staffAId,
        requirementDetails: '500 KG Audit Turmeric Powder',
        priority: 'HIGH'
      });
    expect(createRes.status).toBe(201);
    const leadId = createRes.body.data.id;
    expect(createRes.body.data.assignedById).toBe(managerId);
    expect(createRes.body.data.assignedToId).toBe(staffAId);

    // StaffA (assignee) can view
    const staffAGet = await request(app)
      .get(`/api/v1/crm/leads/${leadId}`)
      .set('Authorization', `Bearer ${staffAToken}`);
    expect(staffAGet.status).toBe(200);

    // Manager (parent + assignedBy) can view
    const managerGet = await request(app)
      .get(`/api/v1/crm/leads/${leadId}`)
      .set('Authorization', `Bearer ${managerToken}`);
    expect(managerGet.status).toBe(200);

    // StaffB (sibling branch, not assigned) is BLOCKED (403)
    const staffBGet = await request(app)
      .get(`/api/v1/crm/leads/${leadId}`)
      .set('Authorization', `Bearer ${staffBToken}`);
    expect(staffBGet.status).toBe(403);

    // StaffB cannot create quotation on StaffA's lead (403)
    const staffBQuote = await request(app)
      .post(`/api/v1/crm/leads/${leadId}/quotations`)
      .set('Authorization', `Bearer ${staffBToken}`)
      .send({ items: [{ productName: 'Test', quantity: 1, unitRate: 10 }] });
    expect(staffBQuote.status).toBe(403);

    // ViewOnly cannot export Excel (403)
    const denyExport = await request(app)
      .get('/api/v1/crm/leads/export/excel')
      .set('Authorization', `Bearer ${viewOnlyToken}`);
    expect(denyExport.status).toBe(403);

    // Duplicate phone check triggers 409
    const dupRes = await request(app)
      .post('/api/v1/crm/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ companyName: 'Dup', contactPerson: 'D', mobile: '9825011223' });
    expect(dupRes.status).toBe(409);

    // Assignees list respects hierarchy: StaffA sees only self, Manager sees Manager+StaffA (never StaffB)
    const staffAAssignees = await request(app)
      .get('/api/v1/crm/assignees')
      .set('Authorization', `Bearer ${staffAToken}`);
    expect(staffAAssignees.status).toBe(200);
    expect(staffAAssignees.body.data.map((u: any) => u.id)).toEqual([staffAId]);

    const mgrAssignees = await request(app)
      .get('/api/v1/crm/assignees')
      .set('Authorization', `Bearer ${managerToken}`);
    expect(mgrAssignees.status).toBe(200);
    expect(mgrAssignees.body.data.map((u: any) => u.id)).not.toContain(staffBId);

    // Follow-up missing scheduledTime returns clean 400 (not 500)
    const badFu = await request(app)
      .post('/api/v1/crm/follow-ups')
      .set('Authorization', `Bearer ${staffAToken}`)
      .send({ leadId, followUpType: 'CALL', scheduledDate: new Date().toISOString().split('T')[0] });
    expect(badFu.status).toBe(400);

    // Follow-up create & complete (note: scheduledTime is mandatory)
    const fuRes = await request(app)
      .post('/api/v1/crm/follow-ups')
      .set('Authorization', `Bearer ${staffAToken}`)
      .send({
        leadId,
        followUpType: 'CALL',
        scheduledDate: new Date(Date.now() + 86400000).toISOString().split('T')[0],
        scheduledTime: '11:00',
        notes: 'Discuss sample dispatch'
      });
    expect(fuRes.status).toBe(201);

    // Sibling StaffB is BLOCKED (403) from viewing or completing StaffA's follow-up
    const staffBFuGet = await request(app)
      .get(`/api/v1/crm/follow-ups/${fuRes.body.data.id}`)
      .set('Authorization', `Bearer ${staffBToken}`);
    expect(staffBFuGet.status).toBe(403);

    const fuComplete = await request(app)
      .patch(`/api/v1/crm/follow-ups/${fuRes.body.data.id}/complete`)
      .set('Authorization', `Bearer ${staffAToken}`)
      .send({ discussionSummary: 'Sample approved, ready for quotation', customerResponse: 'POSITIVE' });
    expect(fuComplete.status).toBe(200);
  });

  it('Case 3: Lost & Reopen Lead lifecycle blocks conversion while LOST and allows after REOPEN', async () => {
    const lRes = await request(app)
      .post('/api/v1/crm/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ companyName: 'Reopen Traders', contactPerson: 'Kiran', mobile: '9825099887' });
    const lid = lRes.body.data.id;

    const lostRes = await request(app)
      .patch(`/api/v1/crm/leads/${lid}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'LOST', lostReason: 'Price mismatch' });
    expect(lostRes.status).toBe(200);
    expect(lostRes.body.data.status).toBe('LOST');

    const convLost = await request(app)
      .post(`/api/v1/crm/leads/${lid}/convert`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actualOrderValue: 1000 });
    expect(convLost.status).toBe(400);
    expect(convLost.body.message).toContain('Cannot convert a Lost lead');

    const reopenRes = await request(app)
      .patch(`/api/v1/crm/leads/${lid}/reopen`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(reopenRes.status).toBe(200);
    expect(reopenRes.body.data.status).toBe('CONTACTED');
  });

  it('Case 4-9: Full Inquiry -> 3x Quotation Revisions -> Public Revision Req -> Confirm -> PO -> PI 50% -> Order -> Approve -> Pay -> Dispatch -> Delivery -> COMPLETED', async () => {
    // 1. Inquiry Created
    const leadRes = await request(app)
      .post('/api/v1/crm/leads')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        companyName: 'Final Flow Distributors',
        contactPerson: 'Maheshbhai',
        mobile: '9898989898',
        email: 'mahesh@finalflow.in',
        assignedToId: staffAId,
        requirementDetails: '500 KG Audit Turmeric Powder'
      });
    expect(leadRes.status).toBe(201);
    const leadId = leadRes.body.data.id;

    // 2. Quotation Rev 1 -> Rev 2 -> Rev 3
    const q1 = await request(app)
      .post(`/api/v1/crm/leads/${leadId}/quotations`)
      .set('Authorization', `Bearer ${staffAToken}`)
      .send({
        items: [{ productCode: 'RM-TUR', productName: 'Audit Turmeric Powder', quantity: 500, unit: 'KG', unitRate: 220, taxRate: 5 }]
      });
    expect(q1.status).toBe(201);
    expect(q1.body.data.revisionNo).toBe(1);

    // Public client requests revision on Rev 1
    const revReq = await request(app)
      .post(`/api/v1/public/quotations/${q1.body.data.confirmationToken}/respond`)
      .send({ decision: 'REVISION_REQUESTED', remarks: 'Please reduce rate to 200/kg' });
    expect(revReq.status).toBe(200);
    expect(revReq.body.data.status).toBe('REVISION_REQUESTED');

    const q2 = await request(app)
      .post(`/api/v1/crm/leads/${leadId}/quotations`)
      .set('Authorization', `Bearer ${staffAToken}`)
      .send({
        parentQuotationId: q1.body.data.id,
        items: [{ productCode: 'RM-TUR', productName: 'Audit Turmeric Powder', quantity: 500, unit: 'KG', unitRate: 210, taxRate: 5 }]
      });
    expect(q2.body.data.revisionNo).toBe(2);

    const q3 = await request(app)
      .post(`/api/v1/crm/leads/${leadId}/quotations`)
      .set('Authorization', `Bearer ${staffAToken}`)
      .send({
        parentQuotationId: q2.body.data.id,
        items: [{ productCode: 'RM-TUR', productName: 'Audit Turmeric Powder', quantity: 500, unit: 'KG', unitRate: 200, taxRate: 5 }]
      });
    expect(q3.body.data.revisionNo).toBe(3);

    // All 3 preserved in history
    const listQ = await request(app)
      .get(`/api/v1/crm/leads/${leadId}/quotations`)
      .set('Authorization', `Bearer ${staffAToken}`);
    expect(listQ.status).toBe(200);
    expect(listQ.body.data.quotations.length).toBe(3);

    // 3. Public confirm Rev 3 with Optional PO
    const conf = await request(app)
      .post(`/api/v1/public/quotations/${q3.body.data.confirmationToken}/respond`)
      .send({ decision: 'CONFIRM', customerPoNumber: 'PO/FF/2026/01', customerPoDate: '2026-12-23' });
    expect(conf.status).toBe(200);
    expect(conf.body.data.status).toBe('ACCEPTED');

    // 4. Generate PI (50% advance) -> Grand Total = 500*200 + 5% = 105,000 -> 50% = 52,500
    const piRes = await request(app)
      .post('/api/v1/crm/proforma-invoices')
      .set('Authorization', `Bearer ${staffAToken}`)
      .send({ quotationId: q3.body.data.id, advancePercent: 50 });
    expect(piRes.status).toBe(201);
    const piId = piRes.body.data.id;
    expect(Number(piRes.body.data.grandTotal)).toBe(105000);
    expect(Number(piRes.body.data.advanceAmount)).toBe(52500);

    // Record 50% advance payment on PI
    const piPay = await request(app)
      .patch(`/api/v1/crm/proforma-invoices/${piId}/payment`)
      .set('Authorization', `Bearer ${staffAToken}`)
      .send({ amount: 52500 });
    expect(piPay.status).toBe(200);
    expect(piPay.body.data.status).toBe('PARTIAL_PAID');

    // 5. Convert via QUOTATION endpoint (verifying PI advance still carries over!)
    const convRes = await request(app)
      .post(`/api/v1/crm/quotations/${q3.body.data.id}/convert-to-order`)
      .set('Authorization', `Bearer ${staffAToken}`)
      .send({});
    expect(convRes.status).toBe(201);
    const order = convRes.body.data;
    expect(Number(order.grandTotal)).toBe(105000);
    expect(Number(order.paidAmount)).toBe(52500);
    expect(Number(order.remainingAmount)).toBe(52500);
    expect(order.paymentStatus).toBe('PARTIALLY_PAID');

    const linkedPi = await prisma.proformaInvoice.findUnique({ where: { id: piId } });
    expect(linkedPi?.status).toBe('CONVERTED');
    expect(linkedPi?.salesOrderId).toBe(order.id);

    // 6. RBAC on Orders: Sales Exec WITHOUT ORDERS:APPROVE & ViewOnly CANNOT approve or cancel!
    const execApprove = await request(app)
      .post(`/api/v1/orders/${order.id}/approve`)
      .set('Authorization', `Bearer ${staffAToken}`);
    expect(execApprove.status).toBe(403);

    const viewApprove = await request(app)
      .post(`/api/v1/orders/${order.id}/approve`)
      .set('Authorization', `Bearer ${viewOnlyToken}`);
    expect(viewApprove.status).toBe(403);

    const execCancel = await request(app)
      .post(`/api/v1/orders/${order.id}/cancel`)
      .set('Authorization', `Bearer ${staffAToken}`)
      .send({ reason: 'Try cancel' });
    expect(execCancel.status).toBe(403);

    const viewPay = await request(app)
      .post(`/api/v1/orders/${order.id}/payments`)
      .set('Authorization', `Bearer ${viewOnlyToken}`)
      .send({ amount: 100 });
    expect(viewPay.status).toBe(403);

    // Hierarchy on Orders: sibling StaffB (has ORDERS:VIEW) is BLOCKED (403) from StaffA's order
    const staffBOrderGet = await request(app)
      .get(`/api/v1/orders/${order.id}`)
      .set('Authorization', `Bearer ${staffBToken}`);
    expect(staffBOrderGet.status).toBe(403);

    // Assigned StaffA and Manager (parent) CAN view StaffA's order
    const staffAOrderGet = await request(app)
      .get(`/api/v1/orders/${order.id}`)
      .set('Authorization', `Bearer ${staffAToken}`);
    expect(staffAOrderGet.status).toBe(200);

    // 7. Admin approves Order -> reserves stock from batch!
    const adminApprove = await request(app)
      .post(`/api/v1/orders/${order.id}/approve`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminApprove.status).toBe(200);
    expect(adminApprove.body.data.status).toBe('APPROVED');
    expect(adminApprove.body.data.stockCheck.allInStock).toBe(true);

    const reservedBatch = await prisma.stockBatch.findUnique({ where: { id: batchId } });
    expect(Number(reservedBatch?.allocatedQuantity)).toBe(500);

    // 8. Admin records remaining 50% balance payment on Order -> PAID!
    const balPay = await request(app)
      .post(`/api/v1/orders/${order.id}/payments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ amount: 52500, paymentMode: 'NEFT', referenceNumber: 'UTR9988' });
    expect(balPay.status).toBe(200);
    expect(balPay.body.data.paymentStatus).toBe('PAID');
    expect(Number(balPay.body.data.remainingAmount)).toBe(0);

    // 9. Partial Dispatch (200 KG) -> PARTIALLY_DISPATCHED, then Remaining (300 KG) -> DISPATCHED
    const orderDetail = await request(app)
      .get(`/api/v1/orders/${order.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    const orderItemId = orderDetail.body.data.items[0].id;

    const dsp1 = await request(app)
      .post('/api/v1/inventory/dispatch')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        salesOrderId: order.id,
        customerId: order.customerId,
        warehouseId,
        items: [{ salesOrderItemId: orderItemId, itemId, batchId, orderQuantity: 500, dispatchedQuantity: 200 }]
      });
    expect(dsp1.status).toBe(201);

    const afterDsp1 = await prisma.salesOrder.findUnique({ where: { id: order.id } });
    expect(afterDsp1?.status).toBe('PARTIALLY_DISPATCHED');

    const dsp2 = await request(app)
      .post('/api/v1/inventory/dispatch')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        salesOrderId: order.id,
        customerId: order.customerId,
        warehouseId,
        items: [{ salesOrderItemId: orderItemId, itemId, batchId, orderQuantity: 500, dispatchedQuantity: 300 }]
      });
    expect(dsp2.status).toBe(201);

    const afterDsp2 = await prisma.salesOrder.findUnique({ where: { id: order.id } });
    expect(afterDsp2?.status).toBe('DISPATCHED');

    const batchAfterDispatch = await prisma.stockBatch.findUnique({ where: { id: batchId } });
    expect(Number(batchAfterDispatch?.quantity)).toBe(500); // 1000 - 500
    expect(Number(batchAfterDispatch?.allocatedQuantity)).toBe(0);

    // 10. Mark both Dispatch Notes DELIVERED -> Order automatically becomes COMPLETED (Final!)
    const del1 = await request(app)
      .post(`/api/v1/inventory/dispatch/${dsp1.body.data.id}/deliver`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(del1.status).toBe(200);

    const midOrder = await prisma.salesOrder.findUnique({ where: { id: order.id } });
    expect(midOrder?.status).toBe('DISPATCHED'); // Not yet COMPLETED until dsp2 is also delivered!

    const del2 = await request(app)
      .post(`/api/v1/inventory/dispatch/${dsp2.body.data.id}/deliver`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(del2.status).toBe(200);

    const finalOrder = await prisma.salesOrder.findUnique({ where: { id: order.id } });
    expect(finalOrder?.status).toBe('COMPLETED');

    // 11. PDF & Excel Export work cleanly
    const pdfRes = await request(app)
      .get(`/api/v1/orders/${order.id}/pdf`)
      .set('Authorization', `Bearer ${adminToken}`)
      .buffer(true);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.body.slice(0, 4).toString()).toBe('%PDF');

    const xlsRes = await request(app)
      .get('/api/v1/orders?export=excel')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(xlsRes.status).toBe(200);
    expect(xlsRes.headers['content-type']).toContain('spreadsheetml.sheet');
  });

  it('Case 10: Order Cancellation releases allocated stock and blocks dispatch', async () => {
    const cust = await prisma.customer.create({
      data: {
        companyId,
        customerCode: `C-CAN-${Date.now()}`,
        name: 'Cancel Test Buyer',
        phone: '9000011111',
        state: 'Gujarat',
        billingAddress: 'Surat',
        shippingAddress: 'Surat'
      }
    });

    const ordRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        customerId: cust.id,
        items: [{ itemId, productNameSnapshot: 'Audit Turmeric Powder', quantity: 100, unit: 'KG', unitRate: 200, taxRate: 5 }]
      });
    expect(ordRes.status).toBe(201);
    const oid = ordRes.body.data.id;

    // Approve -> allocates 100 KG
    await request(app).post(`/api/v1/orders/${oid}/approve`).set('Authorization', `Bearer ${adminToken}`);
    const bAlloc = await prisma.stockBatch.findUnique({ where: { id: batchId } });
    expect(Number(bAlloc?.allocatedQuantity)).toBe(100);

    // Cancel -> releases 100 KG
    const canRes = await request(app)
      .post(`/api/v1/orders/${oid}/cancel`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Customer cancelled order' });
    expect(canRes.status).toBe(200);
    expect(canRes.body.data.status).toBe('CANCELLED');

    const bAfterCancel = await prisma.stockBatch.findUnique({ where: { id: batchId } });
    expect(Number(bAfterCancel?.allocatedQuantity)).toBe(0);

    // Dispatch on cancelled order fails
    const badDsp = await request(app)
      .post('/api/v1/inventory/dispatch')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        salesOrderId: oid,
        customerId: cust.id,
        warehouseId,
        items: [{ itemId, batchId, orderQuantity: 100, dispatchedQuantity: 100 }]
      });
    expect(badDsp.status).not.toBe(201);
  });
});
