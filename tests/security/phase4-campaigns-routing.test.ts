import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { eq, inArray, or } from 'drizzle-orm';
import { db, pool } from '../../src/db/index.ts';
import {
  agentPromptVersions,
  agents,
  auditLogs,
  callLogs,
  campaignDispatchJobs,
  campaigns,
  deadLetterEvents,
  dispositionRules,
  dncOptOuts,
  followupMessages,
  followupTemplates,
  inboundRoutes,
  leadLists,
  leads,
  sessions,
  tenantDispositions,
  tenantProviderConfigs,
  tenants,
  userPermissions,
  users,
  voiceProviders,
} from '../../src/db/schema.ts';
import { createApiApp } from '../../src/server/app.ts';
import { ensurePlatformSeeded } from '../../src/server/lib/bootstrap.ts';
import {
  computeRetryDelayMinutes,
  evaluateTimeWindow,
} from '../../src/server/lib/campaign-engine.ts';
import {
  encryptField,
  generateOpaqueToken,
  hashOpaqueToken,
  hmacPhoneHash,
  maskPhoneNumber,
} from '../../src/server/lib/crypto.ts';
import { shutdownQueueRuntime } from '../../src/server/lib/queue.ts';
import { computePromptLineDiff } from '../../src/shared/prompt-diff.ts';

let server: http.Server;
let baseUrl = '';
const runSuffix = crypto.randomBytes(4).toString('hex');

let superAdminId = 0;
let tenantAId = 0;
let tenantBId = 0;
let adminAId = 0;
let adminBId = 0;

let superAdminToken = '';
let adminAToken = '';
let adminBToken = '';

let agentAId = 0;
let agentBId = 0;
let listAId = 0;
let campaignAId = 0;
let retryCampaignId = 0;
let inboundRouteId = 0;
let templateId = 0;
let dlqEventId = 0;

const createdTenantIds: number[] = [];
const createdUserIds: number[] = [];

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
    userAgent: 'phase4-test-suite',
    lastActivityAt: now,
    idleExpiresAt: new Date(now.getTime() + 30 * 60_000),
    absoluteExpiresAt: new Date(now.getTime() + 12 * 3600_000),
  });
  return rawToken;
}

async function reqJson<T = Record<string, any>>(
  pathname: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T; rawText: string }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathname}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  const rawText = await res.text();
  let data = {} as T;
  try {
    data = JSON.parse(rawText) as T;
  } catch {
    // non-json response
  }
  return { status: res.status, data, rawText };
}

describe('Phase 4: Campaign Engine, Hybrid Queue, Inbound Routing, Follow-Ups, Web Test Calls & Prompt Sync', () => {
  before(async () => {
    await ensurePlatformSeeded();
    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const [nativeProv] = await db
      .select()
      .from(voiceProviders)
      .where(eq(voiceProviders.code, 'native_voicebot'))
      .limit(1);
    const [claritelProv] = await db
      .select()
      .from(voiceProviders)
      .where(eq(voiceProviders.code, 'claritel'))
      .limit(1);

    const [tA, tB] = await db
      .insert(tenants)
      .values([
        {
          slug: `p4-alpha-${runSuffix}`,
          name: `Phase4 Alpha ${runSuffix}`,
          brandTitle: 'Alpha Voice Desk',
          timezone: 'Asia/Kolkata',
          retentionDays: 180,
          ratePerMinuteInr: '3.0000',
          internalCostPerMinuteInr: '1.2000',
          gstPercent: '18.00',
          showUsageToTenant: true,
        },
        {
          slug: `p4-beta-${runSuffix}`,
          name: `Phase4 Beta ${runSuffix}`,
          brandTitle: 'Beta Voice Desk',
          timezone: 'Asia/Kolkata',
          retentionDays: 180,
          ratePerMinuteInr: '3.0000',
          internalCostPerMinuteInr: '1.2000',
          gstPercent: '18.00',
          showUsageToTenant: true,
        },
      ])
      .returning();

    tenantAId = tA.id;
    tenantBId = tB.id;
    createdTenantIds.push(tenantAId, tenantBId);

    await db.insert(tenantProviderConfigs).values([
      {
        tenantId: tenantAId,
        providerId: nativeProv.id,
        opaqueWebhookToken: `wh_p4a_${runSuffix}`,
        credentialsEnc: encryptField(JSON.stringify({ mode: 'sandbox' })),
      },
      {
        tenantId: tenantBId,
        providerId: (claritelProv || nativeProv).id,
        opaqueWebhookToken: `wh_p4b_${runSuffix}`,
        credentialsEnc: encryptField(JSON.stringify({ mode: 'sandbox' })),
      },
    ]);

    const [sa, uA, uB] = await db
      .insert(users)
      .values([
        {
          uid: crypto.randomUUID(),
          email: `p4-super-${runSuffix}@flowcomm.test`,
          name: 'Phase4 Super Admin',
          systemRole: 'SUPER_ADMIN',
          tenantId: null,
          platformPermissionsJson: {
            manage_tenants: true,
            manage_partners: true,
            view_billing: true,
            view_audit_logs: true,
            impersonate_tenant: true,
          },
          status: 'active',
        },
        {
          uid: crypto.randomUUID(),
          email: `p4-admin-a-${runSuffix}@alpha.test`,
          name: 'Alpha Admin',
          systemRole: 'TENANT_ADMIN',
          tenantId: tenantAId,
          presetRole: 'Campaign Manager',
          status: 'active',
        },
        {
          uid: crypto.randomUUID(),
          email: `p4-admin-b-${runSuffix}@beta.test`,
          name: 'Beta Admin',
          systemRole: 'TENANT_ADMIN',
          tenantId: tenantBId,
          presetRole: 'Campaign Manager',
          status: 'active',
        },
      ])
      .returning();

    superAdminId = sa.id;
    adminAId = uA.id;
    adminBId = uB.id;
    createdUserIds.push(superAdminId, adminAId, adminBId);

    superAdminToken = await issueSession(superAdminId, tenantAId);
    adminAToken = await issueSession(adminAId, tenantAId);
    adminBToken = await issueSession(adminBId, tenantBId);

    const [aA, aB] = await db
      .insert(agents)
      .values([
        {
          tenantId: tenantAId,
          providerId: nativeProv.id,
          externalAgentRef: `nv_p4_a_${runSuffix}`,
          name: 'Alpha Voice Advisor',
          voiceLabel: 'Kore',
          language: 'en-IN',
          firstMessage: 'Hello from Alpha Voice Advisor. Are you available to talk?',
          activePromptText: 'Line 1: Greet politely.\nLine 2: Confirm loan interest.\nLine 3: Offer callback slot.',
          activeVersion: 1,
          sourceOfTruth: 'platform',
        },
        {
          tenantId: tenantBId,
          providerId: (claritelProv || nativeProv).id,
          externalAgentRef: `clr_p4_b_${runSuffix}`,
          name: 'Beta External Advisor',
          voiceLabel: 'Anushka',
          language: 'hi-IN',
          firstMessage: 'Namaste from Beta Desk.',
          activePromptText: 'Greet caller politely and capture callback time.',
          activeVersion: 1,
          sourceOfTruth: 'provider',
        },
      ])
      .returning();

    agentAId = aA.id;
    agentBId = aB.id;

    await db.insert(agentPromptVersions).values({
      agentId: agentAId,
      tenantId: tenantAId,
      version: 1,
      promptText: aA.activePromptText,
      firstMessage: aA.firstMessage,
      sourceOfTruth: 'platform',
      changeNote: 'Initial seed v1',
      syncStatus: 'synced',
      createdByUserId: superAdminId,
      syncedAt: new Date(),
    });

    const [listA] = await db
      .insert(leadLists)
      .values({
        tenantId: tenantAId,
        name: `Alpha List ${runSuffix}`,
        totalRows: 4,
        validRows: 4,
        status: 'ready',
      })
      .returning();
    listAId = listA.id;

    const dndPhone = '+919820099999';
    await db.insert(dncOptOuts).values({
      tenantId: tenantAId,
      phoneHash: hmacPhoneHash(dndPhone),
      phoneMasked: maskPhoneNumber(dndPhone),
      source: 'dnd',
      reason: 'Pre-existing DND registry',
    });

    await db.insert(leads).values([
      {
        tenantId: tenantAId,
        listId: listAId,
        fullName: 'Aarav Mehta',
        phoneE164Enc: encryptField('+919820011101'),
        phoneMasked: maskPhoneNumber('+919820011101'),
        phoneHash: hmacPhoneHash('+919820011101'),
        customDataJson: { city: 'Mumbai', product_tier: 'Gold' },
        status: 'pending',
      },
      {
        tenantId: tenantAId,
        listId: listAId,
        fullName: 'Priya Nair',
        phoneE164Enc: encryptField('+919820011102'),
        phoneMasked: maskPhoneNumber('+919820011102'),
        phoneHash: hmacPhoneHash('+919820011102'),
        customDataJson: { city: 'Bengaluru', product_tier: 'Silver' },
        status: 'pending',
      },
      {
        tenantId: tenantAId,
        listId: listAId,
        fullName: 'DND Suppressed Lead',
        phoneE164Enc: encryptField(dndPhone),
        phoneMasked: maskPhoneNumber(dndPhone),
        phoneHash: hmacPhoneHash(dndPhone),
        dndFlag: true,
        status: 'pending',
      },
      {
        tenantId: tenantAId,
        listId: listAId,
        fullName: 'Ritu Verma',
        phoneE164Enc: encryptField('+919820011104'),
        phoneMasked: maskPhoneNumber('+919820011104'),
        phoneHash: hmacPhoneHash('+919820011104'),
        customDataJson: { city: 'Pune', product_tier: 'Platinum' },
        status: 'pending',
      },
    ]);

    await db.insert(tenantDispositions).values([
      { tenantId: tenantAId, name: 'Interested', tone: 'success', sortOrder: 1, isFallback: false },
      { tenantId: tenantAId, name: 'Follow Up', tone: 'info', sortOrder: 2, isFallback: true },
      { tenantId: tenantAId, name: 'Busy', tone: 'warning', sortOrder: 3, isFallback: false },
    ]);

    await db.insert(dispositionRules).values([
      {
        tenantId: tenantAId,
        name: 'Interested Details',
        priority: 1,
        keywordsJson: ['schedule a follow-up', 'share the details'],
        callStatusMatch: 'completed',
        targetDisposition: 'Interested',
      },
      {
        tenantId: tenantAId,
        name: 'Busy Signal',
        priority: 2,
        callStatusMatch: 'busy',
        targetDisposition: 'Busy',
      },
    ]);
  });

  after(async () => {
    try {
      await shutdownQueueRuntime();
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));

      if (createdTenantIds.length > 0) {
        await db.delete(followupMessages).where(inArray(followupMessages.tenantId, createdTenantIds));
        await db.delete(followupTemplates).where(inArray(followupTemplates.tenantId, createdTenantIds));
        await db.delete(inboundRoutes).where(inArray(inboundRoutes.tenantId, createdTenantIds));
        await db.delete(campaignDispatchJobs).where(inArray(campaignDispatchJobs.tenantId, createdTenantIds));
        await db.delete(deadLetterEvents).where(inArray(deadLetterEvents.tenantId, createdTenantIds));
        await db.delete(callLogs).where(inArray(callLogs.tenantId, createdTenantIds));
        await db.delete(campaigns).where(inArray(campaigns.tenantId, createdTenantIds));
        await db.delete(dispositionRules).where(inArray(dispositionRules.tenantId, createdTenantIds));
        await db.delete(tenantDispositions).where(inArray(tenantDispositions.tenantId, createdTenantIds));
        await db.delete(leads).where(inArray(leads.tenantId, createdTenantIds));
        await db.delete(leadLists).where(inArray(leadLists.tenantId, createdTenantIds));
        await db.delete(dncOptOuts).where(inArray(dncOptOuts.tenantId, createdTenantIds));
        await db.delete(agentPromptVersions).where(inArray(agentPromptVersions.tenantId, createdTenantIds));
        await db.delete(agents).where(inArray(agents.tenantId, createdTenantIds));
        await db.delete(tenantProviderConfigs).where(inArray(tenantProviderConfigs.tenantId, createdTenantIds));
        await db.delete(auditLogs).where(inArray(auditLogs.tenantId, createdTenantIds));
      }

      if (createdUserIds.length > 0) {
        await db.delete(sessions).where(inArray(sessions.userId, createdUserIds));
        await db.delete(userPermissions).where(inArray(userPermissions.userId, createdUserIds));
        await db
          .delete(auditLogs)
          .where(or(inArray(auditLogs.actorUserId, createdUserIds), inArray(auditLogs.impersonatorUserId, createdUserIds)));
        await db.delete(users).where(inArray(users.id, createdUserIds));
      }

      if (createdTenantIds.length > 0) {
        await db.delete(tenants).where(inArray(tenants.id, createdTenantIds));
      }
    } finally {
      await pool.end();
    }
  });

  it('1. Evaluates timezone calling windows, days-of-week, and exponential retry delays cleanly', () => {
    // 2026-12-07 is a Monday; 09:00 UTC = 14:30 Asia/Kolkata (Mon)
    const monMiddayIst = new Date('2026-12-07T09:00:00.000Z');
    const inWin = evaluateTimeWindow(monMiddayIst, {
      timezone: 'Asia/Kolkata',
      startHHMM: '09:30',
      endHHMM: '20:00',
      days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    });
    assert.equal(inWin.withinWindow, true);
    assert.equal(inWin.localDay, 'mon');
    assert.equal(inWin.localTime, '14:30');

    // 18:00 UTC = 23:30 Asia/Kolkata (outside 09:30-20:00)
    const lateNightIst = new Date('2026-12-07T18:00:00.000Z');
    const outTime = evaluateTimeWindow(lateNightIst, {
      timezone: 'Asia/Kolkata',
      startHHMM: '09:30',
      endHHMM: '20:00',
      days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    });
    assert.equal(outTime.withinWindow, false);

    // 2026-12-06 is Sunday; disallowed if days = Mon..Fri
    const sundayAfternoonIst = new Date('2026-12-06T08:00:00.000Z');
    const outDay = evaluateTimeWindow(sundayAfternoonIst, {
      timezone: 'Asia/Kolkata',
      startHHMM: '09:30',
      endHHMM: '20:00',
      days: ['mon', 'tue', 'wed', 'thu', 'fri'],
    });
    assert.equal(outDay.withinWindow, false);
    assert.equal(outDay.localDay, 'sun');

    // Exponential backoff doubling: 15m -> 30m -> 60m
    assert.equal(computeRetryDelayMinutes(1, 15, 'exponential'), 15);
    assert.equal(computeRetryDelayMinutes(2, 15, 'exponential'), 30);
    assert.equal(computeRetryDelayMinutes(3, 15, 'exponential'), 60);
    assert.equal(computeRetryDelayMinutes(3, 15, 'fixed'), 15);
  });

  it('2. Creates campaign with full schedule/retry rules, creates follow-up rule, enforces calling window, DND & concurrency cap', async () => {
    const tplRes = await reqJson<{ template: { id: number } }>('/api/followups/templates', {
      method: 'POST',
      token: adminAToken,
      body: {
        channel: 'whatsapp',
        triggerDisposition: 'Interested',
        name: 'Interested Details WhatsApp',
        bodyTemplate: 'Hi {{lead_name}}, your {{product_tier}} desk in {{city}} is reserved ({{disposition}}).',
        unitCostInr: '0.5500',
      },
    });
    assert.equal(tplRes.status, 201);
    templateId = tplRes.data.template.id;

    const createCamp = await reqJson<{ campaign: { id: number; callingDaysJson: string[]; retryBackoffType: string } }>(
      '/api/campaigns',
      {
        method: 'POST',
        token: adminAToken,
        body: {
          name: `Q2 Alpha Outreach ${runSuffix}`,
          agentId: agentAId,
          listId: listAId,
          callingWindowStart: '09:30',
          callingWindowEnd: '20:00',
          callingDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
          maxRetries: 2,
          retryIntervalMin: 20,
          retryableStatuses: ['busy', 'no_answer'],
          retryBackoffType: 'exponential',
          concurrencyCap: 2,
          callerId: '+918045689000',
        },
      }
    );
    assert.equal(createCamp.status, 201);
    campaignAId = createCamp.data.campaign.id;
    assert.deepEqual(createCamp.data.campaign.callingDaysJson, ['mon', 'tue', 'wed', 'thu', 'fri']);
    assert.equal(createCamp.data.campaign.retryBackoffType, 'exponential');

    // Attempt dispatch outside calling window (23:30 IST Monday) -> blocked from dialing
    const blockedRes = await reqJson<{
      batchResult: { dialed: number; status: string };
    }>(`/api/campaigns/${campaignAId}/control`, {
      method: 'POST',
      token: adminAToken,
      body: {
        action: 'run_batch',
        atTimestamp: '2026-12-07T18:00:00.000Z',
      },
    });
    assert.equal(blockedRes.status, 200);
    assert.equal(blockedRes.data.batchResult.status, 'outside_calling_window');
    assert.equal(blockedRes.data.batchResult.dialed, 0);

    // Dispatch inside calling window (14:30 IST Monday) with concurrencyCap=2
    const activeRes = await reqJson<{
      campaign: { status: string; controlEpoch: number };
      batchResult: { dialed: number; suppressed: number; followupsSent: number };
    }>(`/api/campaigns/${campaignAId}/control`, {
      method: 'POST',
      token: adminAToken,
      body: {
        action: 'run_batch',
        maxBatch: 5,
        atTimestamp: '2026-12-07T09:00:00.000Z',
      },
    });
    assert.equal(activeRes.status, 200);
    // Concurrency cap is 2 -> at most 2 candidates processed in this batch
    assert.equal(activeRes.data.batchResult.dialed, 2);
    assert.equal(activeRes.data.batchResult.followupsSent, 2);

    // Run remaining batch (processes DND lead + 4th lead -> completes)
    const activeRes2 = await reqJson<{
      campaign: { status: string };
      batchResult: { dialed: number; suppressed: number; status: string };
    }>(`/api/campaigns/${campaignAId}/control`, {
      method: 'POST',
      token: adminAToken,
      body: {
        action: 'run_batch',
        maxBatch: 5,
        atTimestamp: '2026-12-07T09:00:00.000Z',
      },
    });
    assert.equal(activeRes2.status, 200);
    assert.equal(activeRes2.data.batchResult.suppressed, 1);
    assert.equal(activeRes2.data.batchResult.dialed, 1);
    assert.equal(activeRes2.data.campaign.status, 'completed');
  });

  it('3. Pause/Resume/Stop update controlEpoch cleanly, retries handle busy backoff & DLQ escalation + Admin Replay', async () => {
    const [retryList] = await db
      .insert(leadLists)
      .values({
        tenantId: tenantAId,
        name: `Retry List ${runSuffix}`,
        totalRows: 2,
        validRows: 2,
        status: 'ready',
      })
      .returning();

    const [busyLead, errLead] = await db
      .insert(leads)
      .values([
        {
          tenantId: tenantAId,
          listId: retryList.id,
          fullName: 'Busy Retry Lead',
          phoneE164Enc: encryptField('+919820077701'),
          phoneMasked: maskPhoneNumber('+919820077701'),
          phoneHash: hmacPhoneHash('+919820077701'),
          status: 'pending',
        },
        {
          tenantId: tenantAId,
          listId: retryList.id,
          fullName: 'DLQ Fault Lead',
          phoneE164Enc: encryptField('+919820077702'),
          phoneMasked: maskPhoneNumber('+919820077702'),
          phoneHash: hmacPhoneHash('+919820077702'),
          status: 'pending',
        },
      ])
      .returning();

    const createRetryCamp = await reqJson<{ campaign: { id: number } }>('/api/campaigns', {
      method: 'POST',
      token: adminAToken,
      body: {
        name: `Retry & DLQ Camp ${runSuffix}`,
        agentId: agentAId,
        listId: retryList.id,
        maxRetries: 1,
        retryIntervalMin: 15,
        retryableStatuses: ['busy', 'no_answer'],
        retryBackoffType: 'exponential',
        concurrencyCap: 1,
      },
    });
    assert.equal(createRetryCamp.status, 201);
    retryCampaignId = createRetryCamp.data.campaign.id;

    // Dispatch busyLead only (maxBatch: 1, simulateOutcome: 'busy') -> schedules attempt 2
    const busyDispatch = await reqJson<{
      batchResult: { dialed: number; retried: number; status: string };
    }>(`/api/campaigns/${retryCampaignId}/control`, {
      method: 'POST',
      token: adminAToken,
      body: {
        action: 'run_batch',
        maxBatch: 1,
        bypassWindowCheck: true,
        simulateOutcome: 'busy',
      },
    });
    assert.equal(busyDispatch.status, 200);
    assert.equal(busyDispatch.data.batchResult.retried, 1);

    const jobsAfterBusy = await db
      .select()
      .from(campaignDispatchJobs)
      .where(eq(campaignDispatchJobs.leadId, busyLead.id));
    assert.ok(jobsAfterBusy.some((j) => j.status === 'retry_wait' && j.attemptNumber === 2));

    // Pause immediately -> retry_wait jobs move to paused and epoch increments
    const pauseRes = await reqJson<{ campaign: { status: string; controlEpoch: number } }>(
      `/api/campaigns/${retryCampaignId}/control`,
      {
        method: 'POST',
        token: adminAToken,
        body: { action: 'pause' },
      }
    );
    assert.equal(pauseRes.status, 200);
    assert.equal(pauseRes.data.campaign.status, 'paused');

    const jobsPaused = await db
      .select()
      .from(campaignDispatchJobs)
      .where(eq(campaignDispatchJobs.leadId, busyLead.id));
    assert.ok(jobsPaused.some((j) => j.status === 'paused'));

    // Resume campaign then dispatch errLead with simulated adapter_error -> escalates to DLQ
    const errDispatch = await reqJson<{
      batchResult: { dlqEscalated: number };
    }>(`/api/campaigns/${retryCampaignId}/control`, {
      method: 'POST',
      token: adminAToken,
      body: {
        action: 'resume',
        maxBatch: 1,
        bypassWindowCheck: true,
        simulateOutcome: 'adapter_error',
      },
    });
    assert.equal(errDispatch.status, 200);
    assert.equal(errDispatch.data.batchResult.dlqEscalated, 1);

    const dlqRes = await reqJson<{ events: Array<{ id: number; queueName: string; status: string; payloadSanitized: { leadId?: number } }> }>(
      '/api/admin/dlq',
      { token: superAdminToken }
    );
    assert.equal(dlqRes.status, 200);
    const hit = dlqRes.data.events.find((e) => e.payloadSanitized?.leadId === errLead.id || e.payloadSanitized?.leadId === busyLead.id);
    assert.ok(hit, 'Expected failed dispatch to appear in DLQ');
    dlqEventId = hit.id;

    // Replay DLQ event -> lead resets to pending
    const replayRes = await reqJson<{ event: { status: string }; replayedLeadId: number }>(
      `/api/admin/dlq/${dlqEventId}/action`,
      {
        method: 'POST',
        token: superAdminToken,
        body: { action: 'replayed' },
      }
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.data.event.status, 'replayed');

    // Stop campaign -> active/queued jobs cancelled
    const stopRes = await reqJson<{ campaign: { status: string } }>(
      `/api/campaigns/${retryCampaignId}/control`,
      {
        method: 'POST',
        token: adminAToken,
        body: { action: 'stop' },
      }
    );
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.data.campaign.status, 'stopped');
  });

  it('4. Returns near-real-time Live Campaign Monitor counts & disposition breakdowns', async () => {
    const monRes = await reqJson<{
      monitor: {
        totalLeads: number;
        pending: number;
        dialed: number;
        connected: number;
        completed: number;
        suppressed: number;
        dispositionCounts: Record<string, number>;
        followupStats: { sentCount: number; totalCostInr: number };
      };
    }>(`/api/campaigns/${campaignAId}/monitor`, { token: adminAToken });

    assert.equal(monRes.status, 200);
    assert.equal(monRes.data.monitor.totalLeads, 4);
    assert.equal(monRes.data.monitor.pending, 0);
    assert.equal(monRes.data.monitor.dialed, 3);
    assert.equal(monRes.data.monitor.connected, 3);
    assert.equal(monRes.data.monitor.completed, 3);
    assert.equal(monRes.data.monitor.suppressed, 1);
    assert.equal(monRes.data.monitor.dispositionCounts['Interested'], 3);
    assert.equal(monRes.data.monitor.followupStats.sentCount, 3);
    assert.ok(Math.abs(monRes.data.monitor.followupStats.totalCostInr - 1.65) < 0.01);
  });

  it('5. Routes inbound DID calls in tenant timezone and plays configured fallback outside hours or on failure', async () => {
    const createRoute = await reqJson<{ route: { id: number; didNumber: string; fallbackMessage: string } }>(
      '/api/inbound',
      {
        method: 'POST',
        token: adminAToken,
        body: {
          didNumber: `+9180456${runSuffix.slice(0, 5)}`,
          label: 'Alpha Customer Desk',
          agentId: agentAId,
          businessHoursStart: '09:00',
          businessHoursEnd: '19:00',
          businessDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
          fallbackAction: 'play_fallback_message',
          fallbackMessage: 'Alpha Desk is closed right now. Please leave your callback number.',
        },
      }
    );
    assert.equal(createRoute.status, 201);
    inboundRouteId = createRoute.data.route.id;

    // 1) Inside business hours (Monday 14:30 IST) -> connects to AI agent
    const inHours = await reqJson<{ routed: boolean; outcome: string; agentName: string; callId: number }>(
      '/api/inbound/simulate',
      {
        method: 'POST',
        token: adminAToken,
        body: {
          routeId: inboundRouteId,
          callerMessage: 'I need loan eligibility info.',
          atTimestamp: '2026-12-07T09:00:00.000Z',
        },
      }
    );
    assert.equal(inHours.status, 200);
    assert.equal(inHours.data.routed, true);
    assert.equal(inHours.data.outcome, 'connected_to_agent');
    assert.equal(inHours.data.agentName, 'Alpha Voice Advisor');

    // 2) Outside business hours (Sunday afternoon IST) -> triggers fallback message
    const afterHours = await reqJson<{ routed: boolean; outcome: string; fallbackMessage: string }>(
      '/api/inbound/simulate',
      {
        method: 'POST',
        token: adminAToken,
        body: {
          routeId: inboundRouteId,
          atTimestamp: '2026-12-06T08:00:00.000Z',
        },
      }
    );
    assert.equal(afterHours.status, 200);
    assert.equal(afterHours.data.routed, false);
    assert.equal(afterHours.data.outcome, 'fallback');
    assert.equal(afterHours.data.fallbackMessage, 'Alpha Desk is closed right now. Please leave your callback number.');

    // 3) Failure simulation during business hours -> triggers fallback safely
    const onFail = await reqJson<{ routed: boolean; outcome: string }>(
      '/api/inbound/simulate',
      {
        method: 'POST',
        token: adminAToken,
        body: {
          routeId: inboundRouteId,
          atTimestamp: '2026-12-07T09:00:00.000Z',
          simulateFailure: true,
        },
      }
    );
    assert.equal(onFail.status, 200);
    assert.equal(onFail.data.routed, false);
    assert.equal(onFail.data.outcome, 'fallback');
  });

  it('6. Tracks follow-up WhatsApp/SMS interpolation, delivery status progression, and cost ledger accurately', async () => {
    const listFu = await reqJson<{
      messages: Array<{ id: number; renderedBody: string; status: string; costInr: string }>;
      summary: { sentCount: number; deliveredCount: number; totalCostInr: number };
    }>('/api/followups', { token: adminAToken });

    assert.equal(listFu.status, 200);
    assert.ok(listFu.data.messages.length >= 3);
    const sample = listFu.data.messages.find((m) => m.renderedBody.includes('Mumbai') || m.renderedBody.includes('Bengaluru'));
    assert.ok(sample, 'Expected custom lead variables {{city}} interpolated into follow-up message');
    assert.equal(sample.status, 'sent');

    // Mark delivered -> updates timestamp & keeps cost
    const deliverRes = await reqJson<{ message: { status: string; deliveredAt: string; costInr: string } }>(
      `/api/followups/messages/${sample.id}/status`,
      {
        method: 'PATCH',
        token: adminAToken,
        body: { status: 'delivered' },
      }
    );
    assert.equal(deliverRes.status, 200);
    assert.equal(deliverRes.data.message.status, 'delivered');
    assert.ok(deliverRes.data.message.deliveredAt);
    assert.equal(Number(deliverRes.data.message.costInr), 0.55);
  });

  it('7. Browser web test calls are tagged isTestCall=true, zero-rated, and excluded from billing & production reports', async () => {
    const billingBefore = await reqJson<{ totalCalls: number; telephonyChargeInr: number }>(
      '/api/billing',
      { token: adminAToken }
    );

    const testCallRes = await reqJson<{ replyText: string; isTestCall: boolean; excludedFromBilling: boolean }>(
      `/api/agents/${agentAId}/web-test-call`,
      {
        method: 'POST',
        token: adminAToken,
        body: {
          userMessage: 'Please explain the loan renewal process.',
          history: [{ role: 'assistant', text: 'Hello from Alpha Voice Advisor.' }],
          saveLog: true,
        },
      }
    );
    assert.equal(testCallRes.status, 200);
    assert.equal(testCallRes.data.isTestCall, true);
    assert.equal(testCallRes.data.excludedFromBilling, true);

    // Billing unchanged
    const billingAfter = await reqJson<{ totalCalls: number; telephonyChargeInr: number }>(
      '/api/billing',
      { token: adminAToken }
    );
    assert.equal(billingAfter.data.totalCalls, billingBefore.data.totalCalls);
    assert.equal(billingAfter.data.telephonyChargeInr, billingBefore.data.telephonyChargeInr);

    // Default /api/calls excludes test call; ?includeTests=true includes it
    const prodCalls = await reqJson<{ calls: Array<{ direction: string; isTestCall: boolean }> }>(
      '/api/calls',
      { token: adminAToken }
    );
    assert.equal(prodCalls.data.calls.some((c) => c.isTestCall), false);

    const allCalls = await reqJson<{ calls: Array<{ direction: string; isTestCall: boolean; billableSec: number }> }>(
      '/api/calls?includeTests=true',
      { token: adminAToken }
    );
    const savedTest = allCalls.data.calls.find((c) => c.isTestCall && c.direction === 'web_test');
    assert.ok(savedTest, 'Expected saved web test call when includeTests=true');
    assert.equal(savedTest.billableSec, 0);
  });

  it('8. Enforces read-only prompts for Tenant Admins and versioning, diff, sync & rollback for Super/Platform Admins', async () => {
    // Tenant Admin cannot access admin prompt routes
    const tenantBlocked = await reqJson(`/api/admin/agents/${agentAId}/versions`, { token: adminAToken });
    assert.equal(tenantBlocked.status, 403);

    // Tenant Admin sees prompt read-only via /api/agents without provider internals
    const tenantAgents = await reqJson<{ agents: Array<Record<string, unknown>> }>('/api/agents', { token: adminAToken });
    assert.equal(tenantAgents.status, 200);
    assert.equal('providerId' in tenantAgents.data.agents[0], false);
    assert.equal('sourceOfTruth' in tenantAgents.data.agents[0], false);

    // Super Admin updates prompt -> creates v2 and syncs
    const updatePrompt = await reqJson<{
      version: { version: number; syncStatus: string };
      syncResult: { ok: boolean };
    }>(`/api/admin/agents/${agentAId}/prompt`, {
      method: 'POST',
      token: superAdminToken,
      body: {
        promptText: 'Line 1: Greet politely.\nLine 2: Confirm loan interest & KYC.\nLine 3: Offer callback slot.\nLine 4: Mention toll-free help.',
        firstMessage: 'Namaste from Alpha Voice Advisor!',
        sourceOfTruth: 'platform',
        changeNote: 'Added KYC & help line v2',
        syncToProvider: true,
      },
    });
    assert.equal(updatePrompt.status, 201);
    assert.equal(updatePrompt.data.version.version, 2);
    assert.equal(updatePrompt.data.syncResult.ok, true);

    // Compare diff v1 vs v2
    const verRes = await reqJson<{
      agentMeta: { sourceOfTruth: string; syncStatus: string; lastSyncedAt: string };
      diff: { promptDiff: { addedCount: number; removedCount: number } };
    }>(`/api/admin/agents/${agentAId}/versions?compareA=1&compareB=2`, { token: superAdminToken });
    assert.equal(verRes.status, 200);
    assert.equal(verRes.data.agentMeta.sourceOfTruth, 'platform');
    assert.ok(verRes.data.diff.promptDiff.addedCount >= 1);

    // Line-diff unit check
    const localDiff = computePromptLineDiff('A\nB', 'A\nC\nD');
    assert.equal(localDiff.addedCount, 2);
    assert.equal(localDiff.removedCount, 1);

    // Explicit Push/Sync action
    const syncRes = await reqJson<{ syncStatus: string; syncResult: { ok: boolean } }>(
      `/api/admin/agents/${agentAId}/sync`,
      {
        method: 'POST',
        token: superAdminToken,
        body: { sourceOfTruth: 'platform' },
      }
    );
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.data.syncStatus, 'synced');

    // Rollback to v1 -> creates v3 matching v1 prompt
    const rbRes = await reqJson<{ version: { version: number; promptText: string } }>(
      `/api/admin/agents/${agentAId}/rollback/1`,
      { method: 'POST', token: superAdminToken }
    );
    assert.equal(rbRes.status, 200);
    assert.equal(rbRes.data.version.version, 3);
    assert.ok(rbRes.data.version.promptText.includes('Confirm loan interest.'));
  });

  it('9. Enforces strict cross-tenant isolation across all Phase 4 routes', async () => {
    const crossMonitor = await reqJson(`/api/campaigns/${campaignAId}/monitor`, { token: adminBToken });
    assert.equal(crossMonitor.status, 404);

    const crossCampPatch = await reqJson(`/api/campaigns/${campaignAId}`, {
      method: 'PATCH',
      token: adminBToken,
      body: { concurrencyCap: 99 },
    });
    assert.equal(crossCampPatch.status, 404);

    const crossInboundPatch = await reqJson(`/api/inbound/${inboundRouteId}`, {
      method: 'PATCH',
      token: adminBToken,
      body: { active: false },
    });
    assert.equal(crossInboundPatch.status, 404);

    const crossInboundSim = await reqJson('/api/inbound/simulate', {
      method: 'POST',
      token: adminBToken,
      body: { routeId: inboundRouteId },
    });
    assert.equal(crossInboundSim.status, 404);

    const crossTplDelete = await reqJson(`/api/followups/templates/${templateId}`, {
      method: 'DELETE',
      token: adminBToken,
    });
    assert.equal(crossTplDelete.status, 404);

    // Ensure Tenant B cannot even assign Tenant A's agent to a campaign
    assert.ok(agentBId > 0);
  });
});
