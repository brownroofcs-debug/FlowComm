import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { desc, eq, inArray, or } from 'drizzle-orm';
import { db, pool } from '../../src/db/index.ts';
import {
  agents,
  auditLogs,
  callLogs,
  campaigns,
  impersonationSessions,
  leadLists,
  leads,
  sessions,
  tenants,
  userPermissions,
  users,
  voiceProviders,
} from '../../src/db/schema.ts';
import { createApiApp } from '../../src/server/app.ts';
import { redactMetadata } from '../../src/server/lib/audit.ts';
import { ensurePlatformSeeded } from '../../src/server/lib/bootstrap.ts';
import {
  encryptField,
  generateOpaqueToken,
  hashOpaqueToken,
  hmacPhoneHash,
  maskPhoneNumber,
} from '../../src/server/lib/crypto.ts';

let server: http.Server;
let baseUrl = '';

const runSuffix = crypto.randomBytes(4).toString('hex');

let tenantAId = 0;
let tenantBId = 0;

let superAdminId = 0;
let superAdminToken = '';

let scopedPlatformAdminId = 0;
let scopedPlatformAdminToken = '';

let adminAId = 0;
let adminAToken = '';

let viewerAId = 0;
let viewerAToken = '';

let adminBId = 0;
let adminBToken = '';

let agentAId = 0;
let agentBId = 0;
let listBId = 0;
let campaignBId = 0;
let callBId = 0;

const createdUserIds: number[] = [];
const createdTenantIds: number[] = [];

async function issueSession(userId: number, tenantId: number | null): Promise<string> {
  const rawToken = generateOpaqueToken('fc_sess_');
  const now = new Date();
  await db.insert(sessions).values({
    userId,
    tenantId,
    tokenHash: hashOpaqueToken(rawToken),
    authProvider: 'local',
    twoFactorVerified: true,
    ipAddress: '127.0.0.1',
    userAgent: 'security-test-suite',
    lastActivityAt: now,
    idleExpiresAt: new Date(now.getTime() + 30 * 60_000),
    absoluteExpiresAt: new Date(now.getTime() + 12 * 3600_000),
  });
  return rawToken;
}

async function reqJson(
  pathname: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathname}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data };
}

describe('Phase 2: Multi-Tenant Isolation, RBAC, Impersonation & Audit Logging', () => {
  before(async () => {
    await ensurePlatformSeeded();

    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Create two isolated test tenants
    const [tA] = await db
      .insert(tenants)
      .values({
        slug: `iso-a-${runSuffix}`,
        name: `Isolation Alpha ${runSuffix}`,
        brandTitle: `Alpha Voice ${runSuffix}`,
        showUsageToTenant: true,
      })
      .returning();
    const [tB] = await db
      .insert(tenants)
      .values({
        slug: `iso-b-${runSuffix}`,
        name: `Isolation Beta ${runSuffix}`,
        brandTitle: `Beta Voice ${runSuffix}`,
        showUsageToTenant: true,
      })
      .returning();
    tenantAId = tA.id;
    tenantBId = tB.id;
    createdTenantIds.push(tenantAId, tenantBId);

    const [provider] = await db.select().from(voiceProviders).limit(1);
    assert.ok(provider, 'Seeded voice provider must exist');

    const [aA] = await db
      .insert(agents)
      .values({
        tenantId: tenantAId,
        providerId: provider.id,
        name: `Alpha Agent ${runSuffix}`,
        activePromptText: 'Confidential Alpha Prompt Instructions',
        firstMessage: 'Hello from Alpha',
      })
      .returning();
    const [aB] = await db
      .insert(agents)
      .values({
        tenantId: tenantBId,
        providerId: provider.id,
        name: `Beta Agent ${runSuffix}`,
        activePromptText: 'Confidential Beta Prompt Instructions',
        firstMessage: 'Hello from Beta',
      })
      .returning();
    agentAId = aA.id;
    agentBId = aB.id;

    // Users: Super Admin, Scoped Platform Admin (no manage_partners, no impersonate_tenant), Admin A, Viewer A, Admin B
    const [sup] = await db
      .insert(users)
      .values({
        uid: `test_sup_${runSuffix}`,
        email: `test.super.${runSuffix}@flowcomm.test`,
        name: 'Test Super Admin',
        systemRole: 'SUPER_ADMIN',
        tenantId: tenantAId,
        presetRole: 'CAMPAIGN_MANAGER',
        status: 'active',
      })
      .returning();
    superAdminId = sup.id;
    createdUserIds.push(superAdminId);
    superAdminToken = await issueSession(superAdminId, tenantAId);

    const [plat] = await db
      .insert(users)
      .values({
        uid: `test_plat_${runSuffix}`,
        email: `test.plat.${runSuffix}@flowcomm.test`,
        name: 'Scoped Platform Admin',
        systemRole: 'PLATFORM_ADMIN',
        tenantId: tenantAId,
        presetRole: 'VIEWER',
        platformPermissionsJson: {
          manage_tenants: true,
          manage_partners: false,
          view_billing: false,
          view_audit_logs: true,
          impersonate_tenant: false,
        },
        status: 'active',
      })
      .returning();
    scopedPlatformAdminId = plat.id;
    createdUserIds.push(scopedPlatformAdminId);
    scopedPlatformAdminToken = await issueSession(scopedPlatformAdminId, tenantAId);

    const [uAdminA] = await db
      .insert(users)
      .values({
        uid: `test_admin_a_${runSuffix}`,
        email: `admin.a.${runSuffix}@alpha.test`,
        name: 'Alpha Tenant Admin',
        systemRole: 'TENANT_ADMIN',
        tenantId: tenantAId,
        presetRole: 'CAMPAIGN_MANAGER',
        status: 'active',
      })
      .returning();
    adminAId = uAdminA.id;
    createdUserIds.push(adminAId);
    adminAToken = await issueSession(adminAId, tenantAId);

    const [uViewerA] = await db
      .insert(users)
      .values({
        uid: `test_viewer_a_${runSuffix}`,
        email: `viewer.a.${runSuffix}@alpha.test`,
        name: 'Alpha Viewer',
        systemRole: 'TENANT_USER',
        tenantId: tenantAId,
        presetRole: 'VIEWER',
        status: 'active',
      })
      .returning();
    viewerAId = uViewerA.id;
    createdUserIds.push(viewerAId);
    viewerAToken = await issueSession(viewerAId, tenantAId);

    const [uAdminB] = await db
      .insert(users)
      .values({
        uid: `test_admin_b_${runSuffix}`,
        email: `admin.b.${runSuffix}@beta.test`,
        name: 'Beta Tenant Admin',
        systemRole: 'TENANT_ADMIN',
        tenantId: tenantBId,
        presetRole: 'CAMPAIGN_MANAGER',
        status: 'active',
      })
      .returning();
    adminBId = uAdminB.id;
    createdUserIds.push(adminBId);
    adminBToken = await issueSession(adminBId, tenantBId);

    // Seed Tenant B confidential data (LeadList, Lead, Campaign, CallLog)
    const [lB] = await db
      .insert(leadLists)
      .values({
        tenantId: tenantBId,
        name: `Beta Confidential List ${runSuffix}`,
        sourceFilename: 'beta.csv',
        totalRows: 1,
        validRows: 1,
        status: 'ready',
        createdByUserId: adminBId,
      })
      .returning();
    listBId = lB.id;

    const betaPhone = '+919811112222';
    await db.insert(leads).values({
      tenantId: tenantBId,
      listId: listBId,
      fullName: `Beta Secret Lead ${runSuffix}`,
      phoneE164Enc: encryptField(betaPhone),
      phoneMasked: maskPhoneNumber(betaPhone),
      phoneHash: hmacPhoneHash(betaPhone),
      status: 'pending',
    });

    const [cB] = await db
      .insert(campaigns)
      .values({
        tenantId: tenantBId,
        name: `Beta Private Campaign ${runSuffix}`,
        agentId: agentBId,
        listId: listBId,
        status: 'draft',
        createdByUserId: adminBId,
      })
      .returning();
    campaignBId = cB.id;

    const [callB] = await db
      .insert(callLogs)
      .values({
        tenantId: tenantBId,
        campaignId: campaignBId,
        agentId: agentBId,
        direction: 'outbound',
        leadName: `Beta Caller ${runSuffix}`,
        phoneE164Enc: encryptField(betaPhone),
        phoneMasked: maskPhoneNumber(betaPhone),
        status: 'completed',
        disposition: 'Interested',
        durationSec: 42,
        billableSec: 42,
        transcriptEnc: encryptField(JSON.stringify([{ speaker: 'customer', text: 'Beta confidential transcript', atSec: 3 }])),
        isTestCall: false,
      })
      .returning();
    callBId = callB.id;

    // Also add one Tenant A call with phone + transcript so VIEWER PII masking tests run against Tenant A
    const alphaPhone = '+919822223333';
    await db.insert(callLogs).values({
      tenantId: tenantAId,
      agentId: agentAId,
      direction: 'outbound',
      leadName: `Alpha Prospect ${runSuffix}`,
      phoneE164Enc: encryptField(alphaPhone),
      phoneMasked: maskPhoneNumber(alphaPhone),
      status: 'completed',
      disposition: 'Interested',
      durationSec: 30,
      billableSec: 30,
      transcriptEnc: encryptField(JSON.stringify([{ speaker: 'customer', text: 'Alpha call transcript', atSec: 2 }])),
      isTestCall: false,
    });
  });

  after(async () => {
    try {
      const testTenantUsers = createdTenantIds.length
        ? await db.select({ id: users.id }).from(users).where(inArray(users.tenantId, createdTenantIds))
        : [];
      const allUserIds = Array.from(new Set([...createdUserIds, ...testTenantUsers.map((u) => u.id)]));

      if (allUserIds.length > 0 && createdTenantIds.length > 0) {
        await db
          .delete(auditLogs)
          .where(
            or(
              inArray(auditLogs.tenantId, createdTenantIds),
              inArray(auditLogs.actorUserId, allUserIds),
              inArray(auditLogs.impersonatorUserId, allUserIds)
            )
          );
      }
      if (allUserIds.length > 0) {
        await db.delete(impersonationSessions).where(inArray(impersonationSessions.actorUserId, allUserIds));
        await db.delete(sessions).where(inArray(sessions.userId, allUserIds));
        await db.delete(userPermissions).where(inArray(userPermissions.userId, allUserIds));
      }
      if (createdTenantIds.length > 0) {
        await db.delete(callLogs).where(inArray(callLogs.tenantId, createdTenantIds));
        await db.delete(campaigns).where(inArray(campaigns.tenantId, createdTenantIds));
        await db.delete(leads).where(inArray(leads.tenantId, createdTenantIds));
        await db.delete(leadLists).where(inArray(leadLists.tenantId, createdTenantIds));
        await db.delete(agents).where(inArray(agents.tenantId, createdTenantIds));
      }
      if (allUserIds.length > 0) {
        await db.delete(users).where(inArray(users.id, allUserIds));
      }
      if (createdTenantIds.length > 0) {
        await db.delete(tenants).where(inArray(tenants.id, createdTenantIds));
      }
    } finally {
      server?.close();
      await pool.end();
    }
  });

  it('prevents Tenant A from reading Tenant B calls, recordings, leads, campaigns, team, or audit logs', async () => {
    const callsRes = await reqJson('/api/calls', { token: adminAToken });
    assert.equal(callsRes.status, 200);
    const alphaCallIds = (callsRes.data.calls as Array<{ id: number }>).map((c) => c.id);
    assert.equal(alphaCallIds.includes(callBId), false);

    const singleCall = await reqJson(`/api/calls/${callBId}`, { token: adminAToken });
    assert.equal(singleCall.status, 404);

    const rec = await reqJson(`/api/calls/${callBId}/recording`, { token: adminAToken });
    assert.equal(rec.status, 404);

    const leadsRes = await reqJson('/api/leads/overview', { token: adminAToken });
    assert.equal(leadsRes.status, 200);
    const leadNames = (leadsRes.data.leads as Array<{ fullName: string }>).map((l) => l.fullName);
    assert.equal(leadNames.some((n) => n.includes('Beta Secret Lead')), false);

    const campRes = await reqJson('/api/campaigns', { token: adminAToken });
    assert.equal(campRes.status, 200);
    const campIds = (campRes.data.campaigns as Array<{ id: number }>).map((c) => c.id);
    assert.equal(campIds.includes(campaignBId), false);

    const teamRes = await reqJson('/api/team', { token: adminAToken });
    assert.equal(teamRes.status, 200);
    const memberIds = (teamRes.data.users as Array<{ id: number }>).map((u) => u.id);
    assert.equal(memberIds.includes(adminBId), false);

    // Tenant A Admin audit logs never return Tenant B records
    await reqJson('/api/leads/dnc', {
      method: 'POST',
      token: adminBToken,
      body: { phone: '+919877776666', reason: 'Beta opt out test' },
    });
    const auditA = await reqJson('/api/audit-logs', { token: adminAToken });
    assert.equal(auditA.status, 200);
    const logs = auditA.data.logs as Array<{ action: string; resourceId: string }>;
    assert.equal(logs.some((l) => l.action === 'DND_OPT_OUT_ADDED' && l.resourceId.includes('6666')), false);
  });

  it('prevents Tenant A from mutating Tenant B resources or cross-referencing Tenant B entities', async () => {
    const dispMut = await reqJson(`/api/calls/${callBId}/disposition`, {
      method: 'PATCH',
      token: adminAToken,
      body: { disposition: 'Hijacked' },
    });
    assert.equal(dispMut.status, 404);

    const campControl = await reqJson(`/api/campaigns/${campaignBId}/control`, {
      method: 'POST',
      token: adminAToken,
      body: { action: 'stop' },
    });
    assert.equal(campControl.status, 404);

    const crossCampCreate = await reqJson('/api/campaigns', {
      method: 'POST',
      token: adminAToken,
      body: { name: 'Cross Tenant Campaign', agentId: agentAId, listId: listBId },
    });
    assert.equal(crossCampCreate.status, 404);

    const teamMut = await reqJson(`/api/team/${adminBId}/permissions`, {
      method: 'PATCH',
      token: adminAToken,
      body: { status: 'disabled' },
    });
    assert.equal(teamMut.status, 404);

    // Prevent Tenant A Admin from hijacking Tenant B user or Super Admin via email invite upsert
    const hijackRes = await reqJson('/api/team/invite', {
      method: 'POST',
      token: adminAToken,
      body: {
        email: `admin.b.${runSuffix}@beta.test`,
        name: 'Hijacked',
        systemRole: 'TENANT_ADMIN',
        presetRole: 'CAMPAIGN_MANAGER',
      },
    });
    assert.equal(hijackRes.status, 403);
  });

  it('enforces 403 Forbidden and PII masking for unauthorized VIEWER role and granular overrides', async () => {
    // VIEWER cannot import leads, edit fields/DND, control campaigns, manage users, view billing, export, or stream recordings
    const imp = await reqJson('/api/leads/import', {
      method: 'POST',
      token: viewerAToken,
      body: { listName: 'Blocked', rows: [{ fullName: 'X', phone: '9800011122', customData: {} }] },
    });
    assert.equal(imp.status, 403);

    const campCtrl = await reqJson('/api/campaigns', {
      method: 'POST',
      token: viewerAToken,
      body: { name: 'Blocked Camp', agentId: agentAId, listId: 1 },
    });
    assert.equal(campCtrl.status, 403);

    const exp = await reqJson('/api/reports/export', {
      method: 'POST',
      token: viewerAToken,
      body: { format: 'csv' },
    });
    assert.equal(exp.status, 403);

    const bil = await reqJson('/api/billing', { token: viewerAToken });
    assert.equal(bil.status, 403);

    const team = await reqJson('/api/team', { token: viewerAToken });
    assert.equal(team.status, 403);

    const tenantAudit = await reqJson('/api/audit-logs', { token: viewerAToken });
    assert.equal(tenantAudit.status, 403);

    // VIEWER cannot view prompts (activePromptText redacted to null)
    const agentsRes = await reqJson('/api/agents', { token: viewerAToken });
    assert.equal(agentsRes.status, 200);
    const firstAgent = (agentsRes.data.agents as Array<{ activePromptText: string | null }>)[0];
    assert.equal(firstAgent.activePromptText, null);

    // VIEWER requesting ?unmask=true gets 403 Forbidden; masked call list hides transcript & recording
    const unmaskCalls = await reqJson('/api/calls?unmask=true', { token: viewerAToken });
    assert.equal(unmaskCalls.status, 403);

    const maskedCalls = await reqJson('/api/calls', { token: viewerAToken });
    assert.equal(maskedCalls.status, 200);
    const alphaCall = (maskedCalls.data.calls as Array<{ id: number; phoneDisplay: string }>)[0];
    assert.ok(alphaCall);
    assert.equal(alphaCall.phoneDisplay.includes('982222'), false, 'Phone middle digits must remain hidden');
    assert.ok(alphaCall.phoneDisplay.includes('••••••'), 'Phone number must stay masked for VIEWER');

    const callDetail = await reqJson(`/api/calls/${alphaCall.id}`, { token: viewerAToken });
    assert.equal(callDetail.status, 200);
    const detailObj = callDetail.data.call as { transcript: unknown; hasRecordingAccess: boolean };
    assert.equal(detailObj.transcript, null);
    assert.equal(detailObj.hasRecordingAccess, false);

    const rec = await reqJson(`/api/calls/${alphaCall.id}/recording`, { token: viewerAToken });
    assert.equal(rec.status, 403);

    // Grant per-user override view_unmasked_phone + read_transcripts via Tenant Admin and verify immediate enforcement
    const grantRes = await reqJson(`/api/team/${viewerAId}/permissions`, {
      method: 'PATCH',
      token: adminAToken,
      body: { permissionsJson: { view_unmasked_phone: true, read_transcripts: true } },
    });
    assert.equal(grantRes.status, 200);

    const nowUnmasked = await reqJson('/api/calls?unmask=true', { token: viewerAToken });
    assert.equal(nowUnmasked.status, 200);
    const unmaskedRow = (nowUnmasked.data.calls as Array<{ phoneDisplay: string }>)[0];
    assert.equal(unmaskedRow.phoneDisplay, '+919822223333');
  });

  it('blocks TENANT_ADMIN from /api/admin/* and prompt edits while permitting read-only prompt view', async () => {
    const adminTenants = await reqJson('/api/admin/tenants', { token: adminAToken });
    assert.equal(adminTenants.status, 403);

    const adminAudit = await reqJson('/api/admin/audit-logs', { token: adminAToken });
    assert.equal(adminAudit.status, 403);

    const promptEdit = await reqJson(`/api/admin/agents/${agentAId}/prompt`, {
      method: 'POST',
      token: adminAToken,
      body: { promptText: 'Unauthorized tenant edit', firstMessage: 'Hi', changeNote: 'test' },
    });
    assert.equal(promptEdit.status, 403);

    // Tenant Admin can read prompt text (read-only)
    const agentsRes = await reqJson('/api/agents', { token: adminAToken });
    assert.equal(agentsRes.status, 200);
    const firstAgent = (agentsRes.data.agents as Array<{ activePromptText: string | null }>)[0];
    assert.equal(firstAgent.activePromptText, 'Confidential Alpha Prompt Instructions');
  });

  it('enforces scoped PLATFORM_ADMIN capabilities, audited impersonation propagation, and secret redaction', async () => {
    // Scoped Platform Admin has manage_tenants=true, manage_partners=false, impersonate_tenant=false
    const tenantsAllowed = await reqJson('/api/admin/tenants', { token: scopedPlatformAdminToken });
    assert.equal(tenantsAllowed.status, 200);

    const partnersDenied = await reqJson('/api/admin/partners', { token: scopedPlatformAdminToken });
    assert.equal(partnersDenied.status, 403);

    const platformAdminsDenied = await reqJson('/api/admin/platform-admins', { token: scopedPlatformAdminToken });
    assert.equal(platformAdminsDenied.status, 403);

    const impDenied = await reqJson('/api/admin/impersonate/start', {
      method: 'POST',
      token: scopedPlatformAdminToken,
      body: { targetTenantId: tenantBId, reason: 'Unauthorized support probe' },
    });
    assert.equal(impDenied.status, 403);

    // Super Admin starts audited impersonation into Tenant B and creates a DND record
    const impStart = await reqJson('/api/admin/impersonate/start', {
      method: 'POST',
      token: superAdminToken,
      body: { targetTenantId: tenantBId, reason: 'Phase 2 impersonation audit test' },
    });
    assert.equal(impStart.status, 200);

    const meDuring = await reqJson('/api/auth/me', { token: superAdminToken });
    assert.equal(meDuring.status, 200);
    assert.equal((meDuring.data.impersonation as { active: boolean }).active, true);
    assert.equal((meDuring.data.tenant as { id: number }).id, tenantBId);

    const impDnd = await reqJson('/api/leads/dnc', {
      method: 'POST',
      token: superAdminToken,
      body: { phone: '+919899990000', reason: 'Support DND test' },
    });
    assert.equal(impDnd.status, 201);

    await reqJson('/api/admin/impersonate/end', { method: 'POST', token: superAdminToken });

    // Verify audit_logs captured impersonatorUserId, actorRole, beforeSanitized, and afterSanitized
    const [impAudit] = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, tenantBId))
      .orderBy(desc(auditLogs.id))
      .limit(5);

    assert.ok(impAudit);
    const allB = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, tenantBId))
      .orderBy(desc(auditLogs.id))
      .limit(10);
    const dndLog = allB.find((row) => row.action === 'DND_OPT_OUT_ADDED' && row.impersonatorUserId === superAdminId);
    assert.ok(dndLog, 'Impersonated mutation must automatically log impersonatorUserId');
    assert.equal(dndLog.actorRole, 'SUPER_ADMIN');
    assert.ok(dndLog.afterSanitized);

    // Verify recursive secret & PII redaction utility
    const redacted = redactMetadata({
      passwordHash: 'secret123',
      nested: { apiKey: 'sk-live-123', safeLabel: 'visible', phoneE164: '+919800001111' },
      items: [{ accessToken: 'tok_abc', ok: true }],
    });
    assert.equal(redacted.passwordHash, '[REDACTED]');
    assert.equal((redacted.nested as Record<string, unknown>).apiKey, '[REDACTED]');
    assert.equal((redacted.nested as Record<string, unknown>).phoneE164, '[REDACTED]');
    assert.equal((redacted.nested as Record<string, unknown>).safeLabel, 'visible');
    assert.equal(((redacted.items as Array<Record<string, unknown>>)[0]).accessToken, '[REDACTED]');
  });
});
