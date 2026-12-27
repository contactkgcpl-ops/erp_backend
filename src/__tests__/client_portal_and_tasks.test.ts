import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { app } from '../app';
import { prisma } from '../config/db';
import { env } from '../config/env';

let companyId = '';
let superAdminId = '';
let staffUserId = '';
let clientAUserId = '';
let clientAId = '';
let clientBUserId = '';
let clientBId = '';

let adminToken = '';
let staffToken = '';
let clientAToken = '';
let clientBToken = '';

let projectA1Id = '';
let projectB1Id = '';
let milestone2Id = '';
let clientTaskId = '';

async function cleanupTestCompanies() {
  const companies = await prisma.company.findMany({
    where: { name: { startsWith: 'Test Client Portal Co ' } },
    select: { id: true }
  });
  for (const c of companies) {
    await prisma.task.deleteMany({ where: { companyId: c.id } }).catch(() => {});
    await prisma.project.deleteMany({ where: { companyId: c.id } }).catch(() => {});
    await prisma.client.deleteMany({ where: { companyId: c.id } }).catch(() => {});
    await prisma.userSessionLog.deleteMany({ where: { companyId: c.id } }).catch(() => {});
    await prisma.notification.deleteMany({ where: { companyId: c.id } }).catch(() => {});
    await prisma.activityLog.deleteMany({ where: { companyId: c.id } }).catch(() => {});
    await prisma.userRole.deleteMany({ where: { user: { companyId: c.id } } }).catch(() => {});
    await prisma.user.deleteMany({ where: { companyId: c.id } }).catch(() => {});
    await prisma.role.deleteMany({ where: { companyId: c.id } }).catch(() => {});
    await prisma.company.delete({ where: { id: c.id } }).catch(() => {});
    await fs.promises
      .rm(path.resolve(process.cwd(), 'uploads', 'project-updates', c.id), {
        recursive: true,
        force: true
      })
      .catch(() => {});
    await fs.promises
      .rm(path.resolve(process.cwd(), 'uploads', 'tasks', c.id), {
        recursive: true,
        force: true
      })
      .catch(() => {});
  }
}

describe('User Type (STAFF vs CLIENT), Client Portal, Project Tracking & Tasks Reuse', () => {
  afterAll(async () => {
    await cleanupTestCompanies();
  });

  beforeAll(async () => {
    await cleanupTestCompanies();

    const suffix = Date.now();
    const company = await prisma.company.create({
      data: {
        name: `Test Client Portal Co ${suffix}`,
        code: `TCP${String(suffix).slice(-5)}`,
        email: `portal_${suffix}@example.com`,
        phone: '9999999999',
        address: '101 Test Industrial Estate',
        state: 'Gujarat',
        city: 'Ahmedabad',
        pincode: '380001'
      }
    });
    companyId = company.id;

    const superRole = await prisma.role.create({
      data: {
        companyId,
        name: 'Super Administrator',
        code: 'SUPER_ADMIN',
        isSystem: true
      }
    });

    const staffRole = await prisma.role.create({
      data: {
        companyId,
        name: 'Staff Manager',
        code: 'STAFF_MGR',
        isSystem: false
      }
    });

    const passHash = await bcrypt.hash('TestPass123', 10);

    const superAdmin = await prisma.user.create({
      data: {
        companyId,
        email: `sa_${suffix}@example.com`,
        passwordHash: passHash,
        firstName: 'Super',
        lastName: 'Admin',
        userType: 'STAFF',
        userRoles: { create: [{ roleId: superRole.id }] }
      }
    });
    superAdminId = superAdmin.id;

    const staffUser = await prisma.user.create({
      data: {
        companyId,
        email: `staff_${suffix}@example.com`,
        passwordHash: passHash,
        firstName: 'Internal',
        lastName: 'Staff',
        userType: 'STAFF',
        userRoles: { create: [{ roleId: staffRole.id }] }
      }
    });
    staffUserId = staffUser.id;

    adminToken = jwt.sign({ userId: superAdminId, companyId }, env.JWT_SECRET, { expiresIn: '2h' });
    staffToken = jwt.sign({ userId: staffUserId, companyId }, env.JWT_SECRET, { expiresIn: '2h' });
  });

  afterAll(async () => {
    await cleanupTestCompanies();
  });

  it('creates CLIENT accounts via unified /auth/users with User Type = CLIENT & enforces Super Admin only', async () => {
    const suffix = Date.now();

    // Non-SUPER_ADMIN cannot create a CLIENT user
    const forbiddenRes = await request(app)
      .post('/api/v1/auth/users')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        userType: 'CLIENT',
        firstName: 'Blocked',
        email: `blocked_${suffix}@example.com`,
        clientCompanyName: 'Blocked Co',
        autoGeneratePassword: true
      });
    expect(forbiddenRes.status).toBe(403);

    // SUPER_ADMIN creates Client A + initial project + weighted milestones
    const resA = await request(app)
      .post('/api/v1/auth/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        userType: 'CLIENT',
        firstName: 'Rahul',
        lastName: 'Sharma',
        email: `rahul_${suffix}@abc.com`,
        phone: '9876543210',
        autoGeneratePassword: true,
        mustChangePassword: true,
        clientCompanyName: 'ABC Pvt Ltd',
        clientAddress: 'Ahmedabad, Gujarat',
        clientNotes: 'SECRET INTERNAL NOTE',
        project: {
          name: 'ERP Rollout',
          startDate: '2026-12-25',
          expectedEndDate: '2027-02-28',
          milestones: [
            { title: 'Discovery', sortOrder: 1 },
            { title: 'Build & UAT', sortOrder: 2 }
          ]
        }
      });

    expect(resA.status).toBe(201);
    expect(resA.body.data.userType).toBe('CLIENT');
    expect(resA.body.data.temporaryPassword).toBeTruthy();
    expect(resA.body.data.clientProfile.companyName).toBe('ABC Pvt Ltd');
    expect(resA.body.data.project.code).toMatch(/^PRJ[/-]/);

    clientAUserId = resA.body.data.id;
    clientAId = resA.body.data.clientId;
    projectA1Id = resA.body.data.project.id;

    // Login as Client A using returned temporaryPassword
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: `rahul_${suffix}@abc.com`,
        password: resA.body.data.temporaryPassword
      });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.user.userType).toBe('CLIENT');
    expect(loginRes.body.data.user.clientId).toBe(clientAId);
    expect(loginRes.body.data.user.mustChangePassword).toBe(true);
    clientAToken = loginRes.body.data.accessToken;

    // Create Client B + project via /clients endpoint as well
    const resB = await request(app)
      .post('/api/v1/clients')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        companyName: 'XYZ Industries',
        contactName: 'Meera Patel',
        email: `meera_${suffix}@xyz.com`,
        password: 'ClientPass123',
        project: {
          name: 'XYZ Portal',
          code: `PRJ-XYZ-${String(suffix).slice(-4)}`
        }
      });
    expect(resB.status).toBe(201);
    clientBId = resB.body.data.client.id;
    clientBUserId = resB.body.data.client.userId;
    projectB1Id = resB.body.data.project.id;

    clientBToken = jwt.sign({ userId: clientBUserId, companyId }, env.JWT_SECRET, { expiresIn: '2h' });
  });

  it('strictly blocks CLIENT from internal ERP APIs and isolates cross-client data', async () => {
    const blockedEndpoints = [
      '/api/v1/crm/leads',
      '/api/v1/orders',
      '/api/v1/inventory/items',
      '/api/v1/sessions',
      '/api/v1/auth/users',
      '/api/v1/settings/email'
    ];

    for (const url of blockedEndpoints) {
      const res = await request(app)
        .get(url)
        .set('Authorization', `Bearer ${clientAToken}`);
      expect(res.status).toBe(403);
    }

    // Client A cannot access Client B's project via /client/projects/:id or /projects/:id
    const crossClient1 = await request(app)
      .get(`/api/v1/client/projects/${projectB1Id}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(crossClient1.status).toBe(403);

    const crossClient2 = await request(app)
      .get(`/api/v1/projects/${projectB1Id}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(crossClient2.status).toBe(403);

    // Client A dashboard never exposes Client.notes ('SECRET INTERNAL NOTE')
    const dashRes = await request(app)
      .get('/api/v1/client/dashboard')
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.data.client.notes).toBeUndefined();
    expect(JSON.stringify(dashRes.body)).not.toContain('SECRET INTERNAL NOTE');
    expect(dashRes.body.data.projects).toHaveLength(1);
    expect(dashRes.body.data.projects[0].id).toBe(projectA1Id);
  });

  it('auto-calculates progressPercent across milestones and filters internal updates', async () => {
    // Fetch existing milestones for projectA1 (2 milestones -> 50% per milestone)
    const msRes = await request(app)
      .get(`/api/v1/projects/${projectA1Id}/milestones`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(msRes.status).toBe(200);
    expect(msRes.body.data).toHaveLength(2);
    const ms1 = msRes.body.data[0];
    milestone2Id = msRes.body.data[1].id;

    // Complete milestone 1 (1 of 2 -> progress 50%)
    const upd1 = await request(app)
      .put(`/api/v1/projects/${projectA1Id}/milestones/${ms1.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'COMPLETED' });
    expect(upd1.status).toBe(200);
    expect(upd1.body.data.projectProgressPercent).toBe(50);

    // Post 1 client-visible update & 1 internal-only update
    await request(app)
      .post(`/api/v1/projects/${projectA1Id}/updates`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Discovery Approved', message: 'Phase 1 signed off.', isClientVisible: true });

    await request(app)
      .post(`/api/v1/projects/${projectA1Id}/updates`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Internal Dev Note', message: 'Refactor backend workers', isClientVisible: false });

    // Client sees ONLY the client-visible update
    const clientProj = await request(app)
      .get(`/api/v1/client/projects/${projectA1Id}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(clientProj.status).toBe(200);
    expect(clientProj.body.data.progressPercent).toBe(50);
    expect(clientProj.body.data.updates).toHaveLength(1);
    expect(clientProj.body.data.updates[0].title).toBe('Discovery Approved');

    // Complete milestone 2 -> 100%
    const upd2 = await request(app)
      .put(`/api/v1/projects/${projectA1Id}/milestones/${milestone2Id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'COMPLETED' });
    expect(upd2.status).toBe(200);
    expect(upd2.body.data.projectProgressPercent).toBe(100);
  });

  it('reuses existing /tasks module for Client -> Super Admin assignment and strips internal comments', async () => {
    // Client assignees returns ONLY SUPER_ADMIN
    const assigneesRes = await request(app)
      .get('/api/v1/tasks/assignees')
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(assigneesRes.status).toBe(200);
    expect(assigneesRes.body.data).toHaveLength(1);
    expect(assigneesRes.body.data[0].id).toBe(superAdminId);

    // Client cannot assign task to internal staffUserId
    const badAssignRes = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${clientAToken}`)
      .send({
        title: 'Assign to non-admin should fail',
        assignedToId: staffUserId,
        projectId: projectA1Id
      });
    expect(badAssignRes.status).toBe(403);

    // Client cannot attach another client's projectId
    const badProjRes = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${clientAToken}`)
      .send({
        title: 'Cross project task',
        assignedToId: superAdminId,
        projectId: projectB1Id
      });
    expect(badProjRes.status).toBe(403);

    // Valid Client task assigned to Super Admin
    const createRes = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${clientAToken}`)
      .send({
        title: 'Update GST number on invoice',
        description: 'New GSTIN uploaded',
        priority: 'HIGH',
        projectId: projectA1Id,
        assignedToId: superAdminId
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.source).toBe('CLIENT');
    expect(createRes.body.data.status).toBe('TODO');
    expect(createRes.body.data.isClientVisible).toBe(true);
    expect(createRes.body.data.clientId).toBe(clientAId);
    clientTaskId = createRes.body.data.id;

    // SUPER_ADMIN posts 1 internal note and 1 public reply
    await request(app)
      .post(`/api/v1/tasks/${clientTaskId}/comments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ comment: 'Internal billing team check', isInternal: true });

    await request(app)
      .post(`/api/v1/tasks/${clientTaskId}/comments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ comment: 'We are updating this today.', isInternal: false });

    // Client reads task -> sees public reply, NEVER sees internal note
    const clientTaskRes = await request(app)
      .get(`/api/v1/tasks/${clientTaskId}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(clientTaskRes.status).toBe(200);
    const commentTexts = (clientTaskRes.body.data.comments || []).map((c: any) => c.comment);
    expect(commentTexts).toContain('We are updating this today.');
    expect(commentTexts).not.toContain('Internal billing team check');

    // Client B cannot access Client A's task
    const crossTask = await request(app)
      .get(`/api/v1/tasks/${clientTaskId}`)
      .set('Authorization', `Bearer ${clientBToken}`);
    expect(crossTask.status).toBe(403);

    // Client cannot delete or mark task COMPLETED
    const delRes = await request(app)
      .delete(`/api/v1/tasks/${clientTaskId}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(delRes.status).toBe(403);

    const completeByClient = await request(app)
      .patch(`/api/v1/tasks/${clientTaskId}/status`)
      .set('Authorization', `Bearer ${clientAToken}`)
      .send({ status: 'COMPLETED' });
    expect(completeByClient.status).toBe(403);

    // SUPER_ADMIN moves task to IN_PROGRESS & filters ?source=CLIENT
    const progressRes = await request(app)
      .patch(`/api/v1/tasks/${clientTaskId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'IN_PROGRESS' });
    expect(progressRes.status).toBe(200);
    expect(progressRes.body.data.status).toBe('IN_PROGRESS');

    const adminFilterRes = await request(app)
      .get(`/api/v1/tasks?source=CLIENT&clientId=${clientAId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminFilterRes.status).toBe(200);
    expect(adminFilterRes.body.data.items.some((t: any) => t.id === clientTaskId)).toBe(true);
  });

  it('supports multipart filePath attachments on Tasks, Task Comments, and Project Updates with strict isolation', async () => {
    const samplePdfBuf = Buffer.from('%PDF-1.4 test doc');
    const sampleTxtBuf = Buffer.from('Release notes v1');

    // 1. Client creates task with multipart file upload
    const createWithAtt = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${clientAToken}`)
      .field('title', 'Task with Spec Document')
      .field('projectId', projectA1Id)
      .field('assignedToId', superAdminId)
      .attach('files', samplePdfBuf, { filename: 'spec.pdf', contentType: 'application/pdf' });
    expect(createWithAtt.status).toBe(201);
    const attTaskId = createWithAtt.body.data.id;
    expect(createWithAtt.body.data.attachments).toHaveLength(1);
    const taskAtt = createWithAtt.body.data.attachments[0];
    const taskAttId = taskAtt.id;
    expect(taskAtt.filePath).toContain('tasks/');
    expect(taskAtt.storageProvider).toBe('LOCAL');

    // Client & Admin can inspect metadata and stream raw bytes
    const clientDlMeta = await request(app)
      .get(`/api/v1/tasks/${attTaskId}/attachments/${taskAttId}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(clientDlMeta.status).toBe(200);
    expect(clientDlMeta.body.data.filePath).toBe(taskAtt.filePath);

    const clientDlRaw = await request(app)
      .get(`/api/v1/tasks/${attTaskId}/attachments/${taskAttId}?raw=1`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(clientDlRaw.status).toBe(200);
    expect(Buffer.from(clientDlRaw.body).toString()).toBe('%PDF-1.4 test doc');

    // Cross-client gets 403
    const crossDl = await request(app)
      .get(`/api/v1/tasks/${attTaskId}/attachments/${taskAttId}`)
      .set('Authorization', `Bearer ${clientBToken}`);
    expect(crossDl.status).toBe(403);

    // 2. Admin posts internal comment via multipart ("true" boolean string) -> hidden & 403 for Client
    const internalCommentRes = await request(app)
      .post(`/api/v1/tasks/${attTaskId}/comments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .field('comment', 'Internal QA report')
      .field('isInternal', 'true')
      .attach('files', sampleTxtBuf, { filename: 'internal-qa.txt', contentType: 'text/plain' });
    expect(internalCommentRes.status).toBe(201);
    expect(internalCommentRes.body.data.isInternal).toBe(true);
    const internalAttId = internalCommentRes.body.data.attachments[0].id;

    const clientViewTask = await request(app)
      .get(`/api/v1/tasks/${attTaskId}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(clientViewTask.status).toBe(200);
    expect(clientViewTask.body.data.attachments.some((a: any) => a.id === internalAttId)).toBe(false);

    const clientBlockedInternalAtt = await request(app)
      .get(`/api/v1/tasks/${attTaskId}/attachments/${internalAttId}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(clientBlockedInternalAtt.status).toBe(403);

    // 3. Client posts comment with document -> visible to Admin & Client
    const publicCommentRes = await request(app)
      .post(`/api/v1/tasks/${attTaskId}/comments`)
      .set('Authorization', `Bearer ${clientAToken}`)
      .field('comment', 'Updated requirement sheet attached')
      .attach('files', sampleTxtBuf, { filename: 'client-notes.txt', contentType: 'text/plain' });
    expect(publicCommentRes.status).toBe(201);
    const publicAttId = publicCommentRes.body.data.attachments[0].id;

    const adminDlPublicAtt = await request(app)
      .get(`/api/v1/tasks/${attTaskId}/attachments/${publicAttId}?raw=1`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminDlPublicAtt.status).toBe(200);
    expect(adminDlPublicAtt.text).toBe('Release notes v1');

    // 4. Project updates with multipart document (1 visible="true", 1 internal-only="false")
    const visUpdRes = await request(app)
      .post(`/api/v1/projects/${projectA1Id}/updates`)
      .set('Authorization', `Bearer ${adminToken}`)
      .field('title', 'Sprint 1 Build Notes')
      .field('message', 'Attached build release PDF.')
      .field('isClientVisible', 'true')
      .attach('files', samplePdfBuf, { filename: 'sprint1.pdf', contentType: 'application/pdf' });
    expect(visUpdRes.status).toBe(201);
    const visUpdateId = visUpdRes.body.data.id;
    const visUpdateAttId = visUpdRes.body.data.attachments[0].id;
    expect(visUpdRes.body.data.attachments[0].filePath).toContain('project-updates/');

    const intUpdRes = await request(app)
      .post(`/api/v1/projects/${projectA1Id}/updates`)
      .set('Authorization', `Bearer ${adminToken}`)
      .field('title', 'Internal Ops Checklist')
      .field('message', 'Internal deployment doc')
      .field('isClientVisible', 'false')
      .attach('files', sampleTxtBuf, { filename: 'ops.txt', contentType: 'text/plain' });
    expect(intUpdRes.status).toBe(201);
    expect(intUpdRes.body.data.isClientVisible).toBe(false);
    const intUpdateId = intUpdRes.body.data.id;
    const intUpdateAttId = intUpdRes.body.data.attachments[0].id;

    // Client can download visible update document, blocked (403) on internal update document
    const clientDlVisUpd = await request(app)
      .get(`/api/v1/projects/${projectA1Id}/updates/${visUpdateId}/attachments/${visUpdateAttId}?raw=1`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(clientDlVisUpd.status).toBe(200);
    expect(Buffer.from(clientDlVisUpd.body).toString()).toBe('%PDF-1.4 test doc');

    const clientBlockedIntUpd = await request(app)
      .get(`/api/v1/projects/${projectA1Id}/updates/${intUpdateId}/attachments/${intUpdateAttId}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(clientBlockedIntUpd.status).toBe(403);

    // Client dashboard recentUpdates exposes filePath metadata cleanly
    const dashRes = await request(app)
      .get('/api/v1/client/dashboard')
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(dashRes.status).toBe(200);
    const updInDash = dashRes.body.data.recentUpdates.find((u: any) => u.id === visUpdateId);
    expect(updInDash?.attachments).toHaveLength(1);
    expect(updInDash.attachments[0].filePath).toContain('project-updates/');
  });

  it('exposes /tasks/clients for Staff/Admin to assign Client tasks and restricts Client assignees to Master Admin', async () => {
    const staffClientsRes = await request(app)
      .get('/api/v1/tasks/clients')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(staffClientsRes.status).toBe(200);
    expect(staffClientsRes.body.data.some((c: any) => c.id === clientAId)).toBe(true);

    const clientClientsRes = await request(app)
      .get('/api/v1/tasks/clients')
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(clientClientsRes.status).toBe(200);
    expect(clientClientsRes.body.data).toEqual([]);

    // Admin assigns a task directly for Client A (even without projectId) -> Client A sees it
    const clientTaskByAdmin = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'Upload signed AMC agreement',
        clientId: clientAId,
        isClientVisible: true,
        assignedToId: superAdminId
      });
    expect(clientTaskByAdmin.status).toBe(201);
    expect(clientTaskByAdmin.body.data.clientId).toBe(clientAId);
    expect(clientTaskByAdmin.body.data.isClientVisible).toBe(true);

    const clientFetchDirectTask = await request(app)
      .get(`/api/v1/tasks/${clientTaskByAdmin.body.data.id}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(clientFetchDirectTask.status).toBe(200);

    // Client Dashboard exposes project milestones array, completion %, delivery countdown, and actionRequiredTasks
    const dashWithMilestones = await request(app)
      .get('/api/v1/client/dashboard')
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(dashWithMilestones.status).toBe(200);
    expect(typeof dashWithMilestones.body.data.kpi.milestoneCompletionPercent).toBe('number');
    expect(typeof dashWithMilestones.body.data.kpi.milestonePendingPercent).toBe('number');
    expect(Array.isArray(dashWithMilestones.body.data.actionRequiredTasks)).toBe(true);
    expect(
      dashWithMilestones.body.data.actionRequiredTasks.some(
        (t: any) => t.id === clientTaskByAdmin.body.data.id && t.client?.id === clientAId
      )
    ).toBe(true);
    const dashProject = dashWithMilestones.body.data.projects.find((p: any) => p.id === projectA1Id);
    expect(Array.isArray(dashProject?.milestones)).toBe(true);
    expect(dashProject.milestones.some((m: any) => m.id === milestone2Id)).toBe(true);
    expect(dashProject.totalDays).toBeGreaterThan(0);
    expect(typeof dashProject.remainingDays).toBe('number');

    // Client links a task directly to a project milestone
    const msTaskRes = await request(app)
      .post('/api/v1/tasks')
      .set('Authorization', `Bearer ${clientAToken}`)
      .send({
        title: 'Milestone UAT sign-off task',
        projectId: projectA1Id,
        milestoneId: milestone2Id,
        assignedToId: superAdminId
      });
    expect(msTaskRes.status).toBe(201);
    expect(msTaskRes.body.data.milestoneId).toBe(milestone2Id);
    expect(msTaskRes.body.data.milestone?.id).toBe(milestone2Id);

    const msFilterRes = await request(app)
      .get(`/api/v1/tasks?milestoneId=${milestone2Id}`)
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(msFilterRes.status).toBe(200);
    expect(msFilterRes.body.data.items.some((t: any) => t.id === msTaskRes.body.data.id)).toBe(true);
  });

  it('allows concurrent browser sessions without kicking out previous session and supports /auth/refresh + per-session logout', async () => {
    const staffRow = await prisma.user.findUnique({ where: { id: staffUserId } });
    expect(staffRow?.email).toBeTruthy();

    // Browser A logs in
    const loginA = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: staffRow!.email, password: 'TestPass123' });
    expect(loginA.status).toBe(200);
    const tokenA = loginA.body.data.accessToken;
    const refreshA = loginA.body.data.refreshToken;

    // Browser B logs in with the SAME account
    const loginB = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: staffRow!.email, password: 'TestPass123' });
    expect(loginB.status).toBe(200);
    const tokenB = loginB.body.data.accessToken;

    // Browser A MUST remain valid (no AUTO_NEXT_LOGIN kickout)
    const meA = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(meA.status).toBe(200);

    const meB = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(meB.status).toBe(200);

    // Browser A refreshes its token silently while Browser B is active
    const refreshResA = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: refreshA });
    expect(refreshResA.status).toBe(200);
    expect(refreshResA.body.data.accessToken).toBeTruthy();

    const refreshedMeA = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${refreshResA.body.data.accessToken}`);
    expect(refreshedMeA.status).toBe(200);

    // Browser A logs out -> ends Browser A session only, Browser B stays active
    const logoutA = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(logoutA.status).toBe(200);

    const meAfterLogoutA = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(meAfterLogoutA.status).toBe(401);

    const meAfterLogoutB = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(meAfterLogoutB.status).toBe(200);
  });

  it('links Google Drive folder per Client and exposes Document Locker safely', async () => {
    // Reject non-Google Drive URL
    const badDriveRes = await request(app)
      .put(`/api/v1/clients/${clientAId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ driveLink: 'https://evil.example.com/drive' });
    expect(badDriveRes.status).toBe(400);

    // Valid Google Drive folder link saved via Admin API
    const goodUrl = 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz?usp=sharing';
    const saveRes = await request(app)
      .put(`/api/v1/auth/users/${clientAUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ userType: 'CLIENT', clientDriveLink: goodUrl });
    expect(saveRes.status).toBe(200);
    expect(saveRes.body.data.clientProfile.driveLink).toContain('1AbCdEfGhIjKlMnOpQrStUvWxYz');

    // Client fetches their Document Locker
    const lockerRes = await request(app)
      .get('/api/v1/client/document-locker')
      .set('Authorization', `Bearer ${clientAToken}`);
    expect(lockerRes.status).toBe(200);
    expect(lockerRes.body.data.configured).toBe(true);
    expect(lockerRes.body.data.kind).toBe('FOLDER');
    expect(lockerRes.body.data.rootFolderId).toBe('1AbCdEfGhIjKlMnOpQrStUvWxYz');
    expect(lockerRes.body.data.embedListUrl).toBe(
      'https://drive.google.com/embeddedfolderview?id=1AbCdEfGhIjKlMnOpQrStUvWxYz#list'
    );
    expect(lockerRes.body.data.embedGridUrl).toBe(
      'https://drive.google.com/embeddedfolderview?id=1AbCdEfGhIjKlMnOpQrStUvWxYz#grid'
    );

    // Staff cannot call Client-only Document Locker endpoint
    const staffBlocked = await request(app)
      .get('/api/v1/client/document-locker')
      .set('Authorization', `Bearer ${staffToken}`);
    expect(staffBlocked.status).toBe(403);
  });

  it('syncs Client deactivation & revokes client session immediately', async () => {
    const toggleRes = await request(app)
      .patch(`/api/v1/auth/users/${clientAUserId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(toggleRes.status).toBe(200);
    expect(toggleRes.body.data.isActive).toBe(false);

    const dbClient = await prisma.client.findUnique({ where: { id: clientAId } });
    expect(dbClient?.isActive).toBe(false);

    const blockedCall = await request(app)
      .get('/api/v1/client/dashboard')
      .set('Authorization', `Bearer ${clientAToken}`);
    expect([401, 403]).toContain(blockedCall.status);
  });
});
