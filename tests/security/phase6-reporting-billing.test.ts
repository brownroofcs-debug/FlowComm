import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import { eq, inArray, or } from 'drizzle-orm';
import { db, pool } from '../../src/db/index.ts';
import {
  agents,
  auditLogs,
  billingStatements,
  callLogs,
  campaigns,
  exportJobs,
  followupMessages,
  leadFieldDefinitions,
  leadLists,
  leads,
  reportDeliveries,
  savedReports,
  sessions,
  tenants,
  users,
  voiceProviders,
} from '../../src/db/schema.ts';
import { createApiApp } from '../../src/server/app.ts';
import { ensurePlatformSeeded } from '../../src/server/lib/bootstrap.ts';
import {
  encryptField,
  generateOpaqueToken,
  hashOpaqueToken,
  hmacPhoneHash,
  maskPhoneNumber,
} from '../../src/server/lib/crypto.ts';
import { findWhiteLabelLeaks } from '../../src/server/middleware/white-label-sanitizer.ts';
import { calculateBillableSeconds, calculatePulseCallBilling } from '../../src/shared/billing.ts';
import { formatInr, formatInrLakhSummary } from '../../src/shared/formatters.ts';

let server: http.Server;
let baseUrl = '';
const runSuffix = crypto.randomBytes(4).toString('hex');

let tenantAId = 0;
let tenantBId = 0;
let tenantHiddenId = 0;
let superAdminId = 0;
let superAdminToken = '';
let scopedAdminNoBillingId = 0;
let scopedAdminNoBillingToken = '';
let tenantAdminId = 0;
let tenantAdminToken = '';
let colleagueId = 0;
let colleagueToken = '';
let excludedColleagueId = 0;
let excludedColleagueToken = '';
let restrictedAnalystId = 0;
let restrictedAnalystToken = '';
let hiddenTenantUserId = 0;
let hiddenTenantUserToken = '';

let campaignId = 0;
let agentId = 0;
let callId1 = 0;
let callId2 = 0;

const createdTenantIds: number[] = [];
const createdUserIds: number[] = [];
const createdStorageKeys: string[] = [];

async function issueSession(userId: number, tId: number | null): Promise<string> {
  const rawToken = generateOpaqueToken('fc_sess_');
  const now = new Date();
  await db.insert(sessions).values({
    userId,
    tenantId: tId,
    tokenHash: hashOpaqueToken(rawToken),
    authProvider: 'local',
    twoFactorVerified: true,
    ipAddress: '127.0.0.1',
    userAgent: 'phase6-security-test',
    lastActivityAt: now,
    idleExpiresAt: new Date(now.getTime() + 30 * 60_000),
    absoluteExpiresAt: new Date(now.getTime() + 12 * 3600_000),
  });
  return rawToken;
}

async function reqApi(
  pathname: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: Record<string, unknown>; rawText: string; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathname}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  const rawText = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    data = { raw: rawText };
  }
  return { status: res.status, data, rawText, headers: res.headers };
}

describe('Phase 6: Dashboards, Custom Reports, Streamed Exports & Per-Tenant Billing', () => {
  before(async () => {
    await ensurePlatformSeeded();

    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Tenant A (standard billing visible)
    const [tA] = await db
      .insert(tenants)
      .values({
        slug: `p6-tenant-a-${runSuffix}`,
        name: `P6 Staffing Alpha ${runSuffix}`,
        brandTitle: `P6 Voice Alpha ${runSuffix}`,
        accentColor: '#0D9488',
        timezone: 'Asia/Kolkata',
        ratePerMinuteInr: '3.3000',
        billingPulseSec: 1,
        gstPercent: '18.00',
        internalCostPerMinuteInr: '1.2000',
        showUsageToTenant: true,
      })
      .returning();
    tenantAId = tA.id;
    createdTenantIds.push(tenantAId);

    // Tenant B (isolation check)
    const [tB] = await db
      .insert(tenants)
      .values({
        slug: `p6-tenant-b-${runSuffix}`,
        name: `P6 Staffing Beta ${runSuffix}`,
        brandTitle: `P6 Voice Beta ${runSuffix}`,
        timezone: 'Asia/Kolkata',
      })
      .returning();
    tenantBId = tB.id;
    createdTenantIds.push(tenantBId);

    // Tenant C (showUsageToTenant = false)
    const [tHidden] = await db
      .insert(tenants)
      .values({
        slug: `p6-tenant-hidden-${runSuffix}`,
        name: `P6 Managed Hidden ${runSuffix}`,
        brandTitle: `P6 Managed Brand ${runSuffix}`,
        timezone: 'Asia/Kolkata',
        showUsageToTenant: false,
      })
      .returning();
    tenantHiddenId = tHidden.id;
    createdTenantIds.push(tenantHiddenId);

    const [prov] = await db
      .select()
      .from(voiceProviders)
      .where(eq(voiceProviders.code, 'native_voicebot'))
      .limit(1);

    // Users
    const [su] = await db
      .insert(users)
      .values({
        uid: `su-p6-${runSuffix}`,
        email: `su-p6-${runSuffix}@flowcomm.in`,
        name: 'P6 Super Admin',
        systemRole: 'SUPER_ADMIN',
        tenantId: tenantAId,
        status: 'active',
        platformPermissionsJson: {
          manage_tenants: true,
          manage_partners: true,
          view_billing: true,
          view_audit_logs: true,
          impersonate_tenant: true,
        },
      })
      .returning();
    superAdminId = su.id;
    createdUserIds.push(superAdminId);
    superAdminToken = await issueSession(superAdminId, null);

    const [pa] = await db
      .insert(users)
      .values({
        uid: `pa-nobill-${runSuffix}`,
        email: `pa-nobill-${runSuffix}@flowcomm.in`,
        name: 'Scoped Ops Admin',
        systemRole: 'PLATFORM_ADMIN',
        tenantId: tenantAId,
        status: 'active',
        platformPermissionsJson: {
          manage_tenants: true,
          manage_partners: false,
          view_billing: false,
          view_audit_logs: true,
          impersonate_tenant: false,
        },
      })
      .returning();
    scopedAdminNoBillingId = pa.id;
    createdUserIds.push(scopedAdminNoBillingId);
    scopedAdminNoBillingToken = await issueSession(scopedAdminNoBillingId, null);

    const [ta] = await db
      .insert(users)
      .values({
        uid: `ta-p6-${runSuffix}`,
        email: `ta-p6-${runSuffix}@example.com`,
        name: 'Tenant Alpha Admin',
        systemRole: 'TENANT_ADMIN',
        tenantId: tenantAId,
        status: 'active',
      })
      .returning();
    tenantAdminId = ta.id;
    createdUserIds.push(tenantAdminId);
    tenantAdminToken = await issueSession(tenantAdminId, tenantAId);

    const [col1] = await db
      .insert(users)
      .values({
        uid: `col-p6-${runSuffix}`,
        email: `col-p6-${runSuffix}@example.com`,
        name: 'Shared Colleague Analyst',
        systemRole: 'TENANT_USER',
        presetRole: 'ANALYST',
        tenantId: tenantAId,
        status: 'active',
        permissionsJson: {
          view_reports: true,
          download_reports: true,
          view_billing: true,
          view_unmasked_phone: true,
        },
      })
      .returning();
    colleagueId = col1.id;
    createdUserIds.push(colleagueId);
    colleagueToken = await issueSession(colleagueId, tenantAId);

    const [col2] = await db
      .insert(users)
      .values({
        uid: `col2-p6-${runSuffix}`,
        email: `col2-p6-${runSuffix}@example.com`,
        name: 'Unshared Colleague',
        systemRole: 'TENANT_USER',
        presetRole: 'VIEWER',
        tenantId: tenantAId,
        status: 'active',
        permissionsJson: {
          view_reports: true,
          download_reports: false,
          view_billing: false,
          view_unmasked_phone: false,
        },
      })
      .returning();
    excludedColleagueId = col2.id;
    createdUserIds.push(excludedColleagueId);
    excludedColleagueToken = await issueSession(excludedColleagueId, tenantAId);

    const [maskedUser] = await db
      .insert(users)
      .values({
        uid: `masked-p6-${runSuffix}`,
        email: `masked-p6-${runSuffix}@example.com`,
        name: 'Masked Viewer',
        systemRole: 'TENANT_USER',
        presetRole: 'VIEWER',
        tenantId: tenantAId,
        status: 'active',
        permissionsJson: { view_reports: true, view_unmasked_phone: false, download_reports: false },
      })
      .returning();
    restrictedAnalystId = maskedUser.id;
    createdUserIds.push(restrictedAnalystId);
    restrictedAnalystToken = await issueSession(restrictedAnalystId, tenantAId);

    const [hidUser] = await db
      .insert(users)
      .values({
        uid: `hid-p6-${runSuffix}`,
        email: `hid-p6-${runSuffix}@example.com`,
        name: 'Hidden Billing Tenant Admin',
        systemRole: 'TENANT_ADMIN',
        tenantId: tenantHiddenId,
        status: 'active',
      })
      .returning();
    hiddenTenantUserId = hidUser.id;
    createdUserIds.push(hiddenTenantUserId);
    hiddenTenantUserToken = await issueSession(hiddenTenantUserId, tenantHiddenId);

    // Custom Lead Field + Lead List + Leads
    await db.insert(leadFieldDefinitions).values({
      tenantId: tenantAId,
      fieldKey: 'preferred_city',
      label: 'Preferred City',
      fieldType: 'text',
      required: false,
      isAgentVar: true,
      sortOrder: 1,
    });

    const [list] = await db
      .insert(leadLists)
      .values({
        tenantId: tenantAId,
        name: `P6 Cohort List ${runSuffix}`,
        totalRows: 2,
        validRows: 2,
        createdByUserId: tenantAdminId,
      })
      .returning();

    const [lead1] = await db
      .insert(leads)
      .values({
        tenantId: tenantAId,
        listId: list.id,
        fullName: 'Aarav Mehta',
        phoneE164Enc: encryptField('+919820111222'),
        phoneHash: hmacPhoneHash('+919820111222'),
        phoneMasked: maskPhoneNumber('+919820111222'),
        customDataJson: { preferred_city: 'Bengaluru' },
        status: 'completed',
      })
      .returning();

    const [lead2] = await db
      .insert(leads)
      .values({
        tenantId: tenantAId,
        listId: list.id,
        fullName: 'Priya Nair',
        phoneE164Enc: encryptField('+919820333444'),
        phoneHash: hmacPhoneHash('+919820333444'),
        phoneMasked: maskPhoneNumber('+919820333444'),
        customDataJson: { preferred_city: 'Pune' },
        status: 'completed',
      })
      .returning();

    const [ag] = await db
      .insert(agents)
      .values({
        tenantId: tenantAId,
        providerId: prov.id,
        name: 'Neha Executive Bot',
        voiceLabel: 'Kore',
        language: 'en-IN',
        firstMessage: 'Hello',
        activePromptText: 'Qualify candidate',
      })
      .returning();
    agentId = ag.id;

    const [camp] = await db
      .insert(campaigns)
      .values({
        tenantId: tenantAId,
        name: `Q4 Hiring Drive ${runSuffix}`,
        agentId,
        listId: list.id,
        status: 'running',
        createdByUserId: tenantAdminId,
      })
      .returning();
    campaignId = camp.id;

    // Seed 2 production calls + 1 non-billable test call
    const b1 = calculatePulseCallBilling({
      talkSeconds: 60,
      ratePerMinuteInr: 3.3,
      billingPulseSec: 1,
      internalCostPerMinuteInr: 1.2,
      gstPercent: 18,
    });
    const b2 = calculatePulseCallBilling({
      talkSeconds: 40,
      ratePerMinuteInr: 3.3,
      billingPulseSec: 1,
      internalCostPerMinuteInr: 1.2,
      gstPercent: 18,
    });

    const [c1] = await db
      .insert(callLogs)
      .values({
        tenantId: tenantAId,
        campaignId,
        agentId,
        providerId: prov.id,
        leadId: lead1.id,
        direction: 'outbound',
        leadName: 'Aarav Mehta',
        phoneE164Enc: encryptField('+919820111222'),
        phoneMasked: maskPhoneNumber('+919820111222'),
        status: 'completed',
        disposition: 'Interested',
        dispositionReason: 'Candidate confirmed slot for Bengaluru.',
        durationSec: 60,
        billableSec: b1.billableSec,
        extractedVarsJson: { intent: 'high', slot: '11 AM' },
        transcriptEnc: encryptField(
          JSON.stringify([
            { speaker: 'agent', text: 'Hello Aarav via Claritel engine', atSec: 0 },
            { speaker: 'customer', text: 'Yes I am interested in Bengaluru.', atSec: 5 },
          ])
        ),
        isTestCall: false,
        tenantChargeInr: b1.telephonyChargeInr.toFixed(4),
        gstInr: b1.gstInr.toFixed(4),
        internalCostInr: b1.internalCostInr.toFixed(4),
        marginInr: b1.marginInr.toFixed(4),
        startedAt: new Date(Date.now() - 300_000),
      })
      .returning();
    callId1 = c1.id;

    const [c2] = await db
      .insert(callLogs)
      .values({
        tenantId: tenantAId,
        campaignId,
        agentId,
        providerId: prov.id,
        leadId: lead2.id,
        direction: 'outbound',
        leadName: 'Priya Nair',
        phoneE164Enc: encryptField('+919820333444'),
        phoneMasked: maskPhoneNumber('+919820333444'),
        status: 'busy',
        disposition: 'Callback Scheduled',
        dispositionReason: 'Line busy, scheduled retry.',
        durationSec: 40,
        billableSec: b2.billableSec,
        extractedVarsJson: { callback_window: 'Evening' },
        transcriptEnc: encryptField(JSON.stringify([{ speaker: 'agent', text: 'Checking availability', atSec: 0 }])),
        isTestCall: false,
        tenantChargeInr: b2.telephonyChargeInr.toFixed(4),
        gstInr: b2.gstInr.toFixed(4),
        internalCostInr: b2.internalCostInr.toFixed(4),
        marginInr: b2.marginInr.toFixed(4),
        startedAt: new Date(Date.now() - 120_000),
      })
      .returning();
    callId2 = c2.id;

    // Non-billable test call (must be excluded from analytics & billing!)
    await db.insert(callLogs).values({
      tenantId: tenantAId,
      agentId,
      providerId: prov.id,
      direction: 'web_test',
      leadName: 'Web Simulator Test',
      phoneE164Enc: encryptField('+910000000000'),
      phoneMasked: '+91 ••••• •••00',
      status: 'completed',
      disposition: 'Test Completed',
      durationSec: 120,
      billableSec: 0,
      isTestCall: true,
      tenantChargeInr: '999.0000',
      gstInr: '180.0000',
    });

    await db.insert(followupMessages).values({
      tenantId: tenantAId,
      callId: callId1,
      channel: 'whatsapp',
      recipientMasked: maskPhoneNumber('+919820111222'),
      renderedBody: 'Hi Aarav, interview details shared.',
      status: 'delivered',
      costInr: '0.2500',
      idempotencyKey: `fm_p6_${runSuffix}`,
    });

    // Seed Hidden Tenant call so billing statement test has data
    const [agHid] = await db
      .insert(agents)
      .values({
        tenantId: tenantHiddenId,
        providerId: prov.id,
        name: 'Hidden Tenant Bot',
        voiceLabel: 'Kore',
        language: 'en-IN',
        firstMessage: 'Hi',
        activePromptText: 'Assist',
      })
      .returning();
    await db.insert(callLogs).values({
      tenantId: tenantHiddenId,
      agentId: agHid.id,
      providerId: prov.id,
      direction: 'outbound',
      leadName: 'Hidden Lead',
      phoneE164Enc: encryptField('+919800000001'),
      phoneMasked: '+91 ••••• •••01',
      status: 'completed',
      disposition: 'Interested',
      durationSec: 60,
      billableSec: 60,
      tenantChargeInr: '3.3000',
      gstInr: '0.5940',
      internalCostInr: '1.2000',
      marginInr: '2.1000',
    });
  });

  after(async () => {
    try {
      for (const key of createdStorageKeys) {
        await fs.rm(path.resolve(process.cwd(), '.storage/media', `${key}.enc`), { force: true }).catch(() => undefined);
      }
      if (createdUserIds.length > 0) {
        await db
          .delete(auditLogs)
          .where(or(inArray(auditLogs.actorUserId, createdUserIds), inArray(auditLogs.impersonatorUserId, createdUserIds)));
      }
      for (const tid of createdTenantIds) {
        await db.delete(reportDeliveries).where(eq(reportDeliveries.tenantId, tid));
        await db.delete(savedReports).where(eq(savedReports.tenantId, tid));
        await db.delete(exportJobs).where(eq(exportJobs.tenantId, tid));
        await db.delete(billingStatements).where(eq(billingStatements.tenantId, tid));
        await db.delete(auditLogs).where(eq(auditLogs.tenantId, tid));
        await db.delete(tenants).where(eq(tenants.id, tid));
      }
      for (const uid of createdUserIds) {
        await db.delete(users).where(eq(users.id, uid));
      }
    } finally {
      if (server) server.close();
      await pool.end();
    }
  });

  it('computes accurate pulse billing, GST separation, margin, and Indian lakh formatting', () => {
    // 1-second pulse: Rs 3.30/min -> Rs 0.055/sec
    const p1 = calculatePulseCallBilling({
      talkSeconds: 60,
      ratePerMinuteInr: 3.3,
      billingPulseSec: 1,
      internalCostPerMinuteInr: 1.2,
      gstPercent: 18,
    });
    assert.equal(p1.billableSec, 60);
    assert.equal(p1.ratePerSecondInr, 0.055);
    assert.equal(p1.telephonyChargeInr, 3.3);
    assert.equal(p1.gstInr, 0.594);
    assert.equal(p1.internalCostInr, 1.2);
    assert.equal(p1.marginInr, 2.1);

    // 30-second pulse rounding
    assert.equal(calculateBillableSeconds(0, 30), 0);
    assert.equal(calculateBillableSeconds(31, 30), 60);
    assert.equal(calculateBillableSeconds(61, 60), 120);

    assert.equal(formatInr(125000), 'Rs 1,25,000');
    assert.equal(formatInrLakhSummary(125000), 'Rs 1.25 L');
    assert.equal(formatInrLakhSummary(15000000), 'Rs 1.50 Cr');
  });

  it('serves filtered tenant dashboard telemetry excluding non-billable test calls', async () => {
    const res = await reqApi('/api/dashboard', { token: tenantAdminToken });
    assert.equal(res.status, 200);
    const kpis = res.data.kpis as Record<string, number>;
    assert.equal(kpis.totalCalls, 2);
    assert.equal(kpis.connectedCalls, 1);
    assert.equal(kpis.connectRatePct, 50);
    assert.equal(kpis.totalBillableSec, 100);
    assert.equal(kpis.totalChargeInr, 5.5);

    assert.ok(Array.isArray(res.data.callsPerDay) && res.data.callsPerDay.length >= 1);
    assert.ok(Array.isArray(res.data.perCampaignMetrics) && res.data.perCampaignMetrics.length === 1);
    assert.ok(Array.isArray(res.data.perAgentMetrics) && res.data.perAgentMetrics.length === 1);
    assert.ok(Array.isArray(res.data.bestCallingHours) && res.data.bestCallingHours.length >= 1);
    assert.ok(Array.isArray(res.data.leadFunnel) && res.data.leadFunnel.length === 5);

    // Disposition filter narrows result cleanly
    const filteredRes = await reqApi('/api/dashboard?disposition=Interested', { token: tenantAdminToken });
    assert.equal(filteredRes.status, 200);
    assert.equal((filteredRes.data.kpis as Record<string, number>).totalCalls, 1);
  });

  it('supports call search, pagination, summary, and PII masking enforcement', async () => {
    const searchRes = await reqApi('/api/calls?q=Aarav&page=1&pageSize=1', { token: tenantAdminToken });
    assert.equal(searchRes.status, 200);
    const list = searchRes.data.calls as Array<Record<string, unknown>>;
    assert.equal(list.length, 1);
    assert.equal(list[0].leadName, 'Aarav Mehta');
    assert.ok(String(list[0].summary).includes('Aarav Mehta'));
    assert.equal(searchRes.data.total, 1);

    // Pagination check across 2 calls
    const page2 = await reqApi('/api/calls?page=2&pageSize=1', { token: tenantAdminToken });
    assert.equal(page2.status, 200);
    assert.equal((page2.data.calls as unknown[]).length, 1);
    assert.equal(page2.data.totalPages, 2);

    // Detail endpoint includes summary & scrubbed transcript
    const detail = await reqApi(`/api/calls/${callId1}`, { token: tenantAdminToken });
    assert.equal(detail.status, 200);
    assert.deepEqual(findWhiteLabelLeaks(detail.data), []);
    assert.ok(String((detail.data.call as Record<string, unknown>).summary).includes('Interested'));

    // Unmasking without permission must fail with 403
    const deniedUnmask = await reqApi('/api/calls?unmask=true', { token: restrictedAnalystToken });
    assert.equal(deniedUnmask.status, 403);
  });

  it('runs custom reports with custom lead fields, saves, shares selectively, and logs recurring deliveries', async () => {
    // 1. Verify schemaColumns includes cf_preferred_city
    const metaRes = await reqApi('/api/reports', { token: tenantAdminToken });
    assert.equal(metaRes.status, 200);
    const schemaCols = metaRes.data.schemaColumns as Array<{ key: string }>;
    assert.ok(schemaCols.some((c) => c.key === 'cf_preferred_city'));

    // 2. Run flat report with custom column + filter
    const runFlat = await reqApi('/api/reports/run', {
      method: 'POST',
      token: tenantAdminToken,
      body: {
        columns: ['call_id', 'lead_name', 'cf_preferred_city', 'disposition'],
        filters: { campaignId },
        groupBy: 'none',
        sortBy: 'started_at',
        sortDir: 'desc',
      },
    });
    assert.equal(runFlat.status, 200);
    const flatRows = runFlat.data.rows as Array<Record<string, unknown>>;
    assert.equal(flatRows.length, 2);
    const aaravRow = flatRows.find((r) => r.lead_name === 'Aarav Mehta');
    assert.equal(aaravRow?.cf_preferred_city, 'Bengaluru');

    // 3. Run grouped report
    const runGrouped = await reqApi('/api/reports/run', {
      method: 'POST',
      token: tenantAdminToken,
      body: { groupBy: 'disposition', sortBy: 'total_calls', sortDir: 'desc' },
    });
    assert.equal(runGrouped.status, 200);
    assert.equal(runGrouped.data.mode, 'grouped');
    assert.equal((runGrouped.data.rows as unknown[]).length, 2);

    // 4. Save report shared ONLY with colleagueId (and attempt passing an out-of-tenant userId which must be ignored)
    const saveRes = await reqApi('/api/reports/save', {
      method: 'POST',
      token: tenantAdminToken,
      body: {
        name: `Executive Hiring Digest ${runSuffix}`,
        scheduleFrequency: 'weekly',
        recipientEmails: ['ops@example.com'],
        sharedUserIds: [colleagueId, hiddenTenantUserId],
        config: {
          columns: ['call_id', 'lead_name', 'cf_preferred_city', 'disposition'],
          filters: { campaignId },
          groupBy: 'none',
        },
      },
    });
    assert.equal(saveRes.status, 201);
    const saved = saveRes.data.report as { id: number; sharedUserIdsJson: number[] };
    assert.deepEqual(saved.sharedUserIdsJson, [colleagueId]);

    // Shared colleague sees report; unshared colleague does not
    const sharedList = await reqApi('/api/reports', { token: colleagueToken });
    assert.ok((sharedList.data.savedReports as Array<{ id: number }>).some((r) => r.id === saved.id));

    const excludedList = await reqApi('/api/reports', { token: excludedColleagueToken });
    assert.equal((excludedList.data.savedReports as Array<{ id: number }>).some((r) => r.id === saved.id), false);

    // 5. Trigger manual delivery & check audit/delivery log
    const delRes = await reqApi(`/api/reports/${saved.id}/deliver-now`, {
      method: 'POST',
      token: tenantAdminToken,
    });
    assert.equal(delRes.status, 200);
    const delivery = delRes.data.delivery as { rowCount: number; status: string };
    assert.equal(delivery.rowCount, 2);
    assert.equal(delivery.status, 'delivered');
  });

  it('streams branded 2-sheet Excel with frozen headers and supports async background exports via signed links', async () => {
    // 1. Sync ExcelJS verification
    const xlsxRes = await fetch(`${baseUrl}/api/reports/export`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantAdminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'xlsx',
        mode: 'sync',
        columns: ['call_id', 'lead_name', 'cf_preferred_city', 'disposition', 'duration_sec'],
      }),
    });
    assert.equal(xlsxRes.status, 200);
    const buf = Buffer.from(await xlsxRes.arrayBuffer());
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
    const summarySheet = wb.getWorksheet('Summary');
    const detailSheet = wb.getWorksheet('Call Details');
    assert.ok(summarySheet, 'Summary worksheet missing');
    assert.ok(detailSheet, 'Call Details worksheet missing');
    assert.equal(detailSheet.views?.[0]?.state, 'frozen');
    assert.equal((detailSheet.views?.[0] as { ySplit?: number })?.ySplit, 1);

    // Header row should contain Preferred City and rows should not contain leaked partner strings
    const headerValues = (detailSheet.getRow(1).values as Array<string | undefined>).filter(Boolean);
    assert.ok(headerValues.includes('Preferred City'));

    // 2. Async background export + polling + signed download verification
    const queueRes = await reqApi('/api/reports/export', {
      method: 'POST',
      token: tenantAdminToken,
      body: {
        format: 'csv',
        mode: 'async',
        columns: ['call_id', 'lead_name', 'cf_preferred_city', 'disposition'],
      },
    });
    assert.equal(queueRes.status, 202);
    const jobId = (queueRes.data.job as { id: number }).id;

    let finalJob: Record<string, unknown> | null = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 80));
      const poll = await reqApi(`/api/reports/exports/${jobId}`, { token: tenantAdminToken });
      assert.equal(poll.status, 200);
      const job = poll.data.job as Record<string, unknown>;
      if (job.status === 'completed' || job.status === 'failed') {
        finalJob = job;
        break;
      }
    }
    assert.ok(finalJob);
    assert.equal(finalJob.status, 'completed');
    assert.equal(finalJob.rowCount, 2);
    if (typeof finalJob.storageKey === 'string') createdStorageKeys.push(finalJob.storageKey);

    const downloadUrl = String(finalJob.downloadUrl || '');
    assert.ok(downloadUrl.startsWith('/api/reports/exports/signed/'));

    const dlRes = await fetch(`${baseUrl}${downloadUrl}`);
    assert.equal(dlRes.status, 200);
    const csvBody = await dlRes.text();
    assert.ok(csvBody.includes('Bengaluru'));
    assert.deepEqual(findWhiteLabelLeaks(csvBody), []);

    // Tampered token rejected with 403
    const badDl = await fetch(`${baseUrl}${downloadUrl}tampered`);
    assert.equal(badDl.status, 403);
  });

  it('enforces tenant showUsageToTenant, strips margin for tenants, and protects Super Admin overview RBAC', async () => {
    // Tenant Admin sees billing & monthly statements, NEVER internalCostInr / marginInr / marginPct
    const billRes = await reqApi('/api/billing', { token: tenantAdminToken });
    assert.equal(billRes.status, 200);
    assert.equal(billRes.data.telephonyChargeInr, 5.5);
    assert.equal(billRes.data.messagingChargeInr, 0.25);
    assert.equal(billRes.data.internalCostInr, undefined);
    assert.equal(billRes.data.marginInr, undefined);
    assert.equal(billRes.rawText.includes('internalCost'), false);
    assert.ok(Array.isArray(billRes.data.monthlyStatements) && billRes.data.monthlyStatements.length >= 1);

    // Tenant with showUsageToTenant=false receives 403
    const hiddenRes = await reqApi('/api/billing', { token: hiddenTenantUserToken });
    assert.equal(hiddenRes.status, 403);

    // Tenant Admin receives 403 on /api/admin/overview
    const taAdminRes = await reqApi('/api/admin/overview', { token: tenantAdminToken });
    assert.equal(taAdminRes.status, 403);

    // Scoped Platform Admin without view_billing gets overview WITHOUT financial figures
    const scopedOv = await reqApi('/api/admin/overview', { token: scopedAdminNoBillingToken });
    assert.equal(scopedOv.status, 200);
    const scopedSum = scopedOv.data.summary as Record<string, unknown>;
    assert.equal(scopedSum.revenueInr, null);
    assert.equal(scopedSum.marginInr, null);

    // Super Admin receives full overview + margin + can finalize & pay monthly statements
    const suOv = await reqApi('/api/admin/overview', { token: superAdminToken });
    assert.equal(suOv.status, 200);
    const suSum = suOv.data.summary as Record<string, unknown>;
    assert.ok(typeof suSum.revenueInr === 'number');
    assert.ok(typeof suSum.marginInr === 'number');
    const stmts = suOv.data.monthlyStatements as Array<{ id: number; tenantId: number }>;
    const targetStmt = stmts.find((s) => s.tenantId === tenantAId);
    assert.ok(targetStmt);

    const markPaid = await reqApi(`/api/admin/billing/statements/${targetStmt.id}/status`, {
      method: 'POST',
      token: superAdminToken,
      body: { status: 'paid' },
    });
    assert.equal(markPaid.status, 200);
    assert.equal((markPaid.data.statement as Record<string, unknown>).status, 'paid');
  });
});
