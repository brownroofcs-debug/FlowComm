import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type http from 'node:http';
import { after, before, describe, it } from 'node:test';
import ExcelJS from 'exceljs';
import { eq, inArray, or } from 'drizzle-orm';
import { db, pool } from '../../src/db/index.ts';
import {
  agents,
  auditLogs,
  callLogs,
  campaigns,
  dispositionReclassJobs,
  dispositionRules,
  dncOptOuts,
  exportJobs,
  leadFieldDefinitions,
  leadImportJobs,
  leadLists,
  leads,
  sessions,
  tenantDispositions,
  tenants,
  userPermissions,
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
  normalizePhoneE164,
} from '../../src/server/lib/crypto.ts';
import {
  evaluateCallDispositionPure,
  waitForReclassJob,
  type DispositionRuleRecord,
} from '../../src/server/lib/dispositions.ts';
import { processCampaignBatch } from '../../src/server/lib/campaign-engine.ts';

let server: http.Server;
let baseUrl = '';
const runSuffix = crypto.randomBytes(4).toString('hex');

let tenantAId = 0;
let tenantBId = 0;
let adminAId = 0;
let analystAId = 0;
let adminBId = 0;

let adminAToken = '';
let analystAToken = '';
let adminBToken = '';

let agentAId = 0;
let customFieldLoanId = 0;
let customFieldInternalId = 0;
let importedJobId = 0;
let largeJobId = 0;
let createdListAId = 0;
let leadIdsA: number[] = [];
let manualCallAId = 0;
let autoCallAId = 0;
let dndCallAId = 0;
let createdStatusId = 0;
let createdRuleId = 0;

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
    userAgent: 'phase3-test-suite',
    lastActivityAt: now,
    idleExpiresAt: new Date(now.getTime() + 30 * 60_000),
    absoluteExpiresAt: new Date(now.getTime() + 12 * 3600_000),
  });
  return rawToken;
}

async function reqJson<T = Record<string, any>>(
  pathname: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T; rawText: string; buffer: Buffer }> {
  const headers: Record<string, string> = {};
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathname}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  const arrBuf = await res.arrayBuffer();
  const buffer = Buffer.from(arrBuf);
  const rawText = buffer.toString('utf8');
  let data = {} as T;
  try {
    data = JSON.parse(rawText) as T;
  } catch {
    // Non-JSON response (CSV/XLSX)
  }
  return { status: res.status, data, rawText, buffer };
}

describe('Phase 3: Custom Lead Fields, Async 1L+ Imports, DND, Bulk Edits & Disposition Engine', () => {
  before(async () => {
    await ensurePlatformSeeded();

    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const [tA] = await db
      .insert(tenants)
      .values({
        slug: `p3-alpha-${runSuffix}`,
        name: `Phase3 Alpha ${runSuffix}`,
        brandTitle: `Alpha Voice ${runSuffix}`,
        timezone: 'Asia/Kolkata',
        retentionDays: 180,
      })
      .returning();
    const [tB] = await db
      .insert(tenants)
      .values({
        slug: `p3-beta-${runSuffix}`,
        name: `Phase3 Beta ${runSuffix}`,
        brandTitle: `Beta Voice ${runSuffix}`,
        timezone: 'Asia/Kolkata',
        retentionDays: 180,
      })
      .returning();

    tenantAId = tA.id;
    tenantBId = tB.id;
    createdTenantIds.push(tenantAId, tenantBId);

    const [uAdminA] = await db
      .insert(users)
      .values({
        uid: `p3_admin_a_${runSuffix}`,
        tenantId: tenantAId,
        email: `p3-admin-a-${runSuffix}@example.com`,
        name: 'Phase3 Admin A',
        systemRole: 'TENANT_ADMIN',
        presetRole: 'CAMPAIGN_MANAGER',
        status: 'active',
      })
      .returning();

    const [uAnalystA] = await db
      .insert(users)
      .values({
        uid: `p3_analyst_a_${runSuffix}`,
        tenantId: tenantAId,
        email: `p3-analyst-a-${runSuffix}@example.com`,
        name: 'Phase3 Analyst A',
        systemRole: 'TENANT_USER',
        presetRole: 'ANALYST',
        status: 'active',
      })
      .returning();

    const [uAdminB] = await db
      .insert(users)
      .values({
        uid: `p3_admin_b_${runSuffix}`,
        tenantId: tenantBId,
        email: `p3-admin-b-${runSuffix}@example.com`,
        name: 'Phase3 Admin B',
        systemRole: 'TENANT_ADMIN',
        presetRole: 'CAMPAIGN_MANAGER',
        status: 'active',
      })
      .returning();

    adminAId = uAdminA.id;
    analystAId = uAnalystA.id;
    adminBId = uAdminB.id;
    createdUserIds.push(adminAId, analystAId, adminBId);

    // Explicitly restrict Analyst A: can view & download reports, CANNOT upload/edit leads, unmask PII, or control campaigns
    await db.insert(userPermissions).values([
      { userId: analystAId, tenantId: tenantAId, permissionCode: 'view_reports', allowed: true },
      { userId: analystAId, tenantId: tenantAId, permissionCode: 'download_reports', allowed: true },
      { userId: analystAId, tenantId: tenantAId, permissionCode: 'upload_leads', allowed: false },
      { userId: analystAId, tenantId: tenantAId, permissionCode: 'edit_leads', allowed: false },
      { userId: analystAId, tenantId: tenantAId, permissionCode: 'view_unmasked_phone', allowed: false },
      { userId: analystAId, tenantId: tenantAId, permissionCode: 'start_pause_stop_campaigns', allowed: false },
    ]);

    adminAToken = await issueSession(adminAId, tenantAId);
    analystAToken = await issueSession(analystAId, tenantAId);
    adminBToken = await issueSession(adminBId, tenantBId);

    // Seed native agent & test calls for Tenant A
    const [nativeProvider] = await db
      .select()
      .from(voiceProviders)
      .where(eq(voiceProviders.code, 'native_voicebot'))
      .limit(1);
    assert.ok(nativeProvider);

    const [agentA] = await db
      .insert(agents)
      .values({
        tenantId: tenantAId,
        providerId: nativeProvider.id,
        name: `Alpha Agent ${runSuffix}`,
        language: 'en-IN',
        voiceLabel: 'en-IN-Neural',
        activePromptText: 'Hello {{full_name}} regarding {{loan_amount}}',
        firstMessage: 'Hello from Alpha Voice',
        status: 'active',
      })
      .returning();
    agentAId = agentA.id;

    // Seed 3 calls on Tenant A for disposition re-classification & override tests
    const [cManual] = await db
      .insert(callLogs)
      .values({
        tenantId: tenantAId,
        agentId: agentAId,
        direction: 'outbound',
        leadName: 'Manual Locked Lead',
        phoneE164Enc: encryptField('+919820001111'),
        phoneMasked: maskPhoneNumber('+919820001111'),
        status: 'completed',
        disposition: 'Callback Scheduled',
        manualOverride: true,
        durationSec: 40,
        billableSec: 40,
        transcriptEnc: encryptField(JSON.stringify([{ speaker: 'customer', text: 'do not call me', atSec: 5 }])),
        extractedVarsJson: { ai_outcome: 'high_intent', score: 95 },
        isTestCall: false,
      })
      .returning();

    const [cAuto] = await db
      .insert(callLogs)
      .values({
        tenantId: tenantAId,
        agentId: agentAId,
        direction: 'outbound',
        leadName: 'High Score Auto Lead',
        phoneE164Enc: encryptField('+919820002222'),
        phoneMasked: maskPhoneNumber('+919820002222'),
        status: 'completed',
        disposition: 'Follow Up',
        manualOverride: false,
        durationSec: 65,
        billableSec: 65,
        transcriptEnc: encryptField(
          JSON.stringify([{ speaker: 'customer', text: 'yes please proceed with kyc', atSec: 12 }])
        ),
        extractedVarsJson: { ai_outcome: 'kyc_ready', score: 92 },
        isTestCall: false,
      })
      .returning();

    const [cDnd] = await db
      .insert(callLogs)
      .values({
        tenantId: tenantAId,
        agentId: agentAId,
        direction: 'outbound',
        leadName: 'Opt-Out Signal Lead',
        phoneE164Enc: encryptField('+919820003333'),
        phoneMasked: maskPhoneNumber('+919820003333'),
        status: 'completed',
        disposition: 'Follow Up',
        manualOverride: false,
        durationSec: 18,
        billableSec: 18,
        transcriptEnc: encryptField(
          JSON.stringify([{ speaker: 'customer', text: 'please remove my number do not call', atSec: 4 }])
        ),
        extractedVarsJson: { opt_out: true },
        isTestCall: false,
      })
      .returning();

    manualCallAId = cManual.id;
    autoCallAId = cAuto.id;
    dndCallAId = cDnd.id;
  });

  after(async () => {
    try {
      await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
      if (createdTenantIds.length > 0) {
        await db.delete(dispositionReclassJobs).where(inArray(dispositionReclassJobs.tenantId, createdTenantIds));
        await db.delete(tenantDispositions).where(inArray(tenantDispositions.tenantId, createdTenantIds));
        await db.delete(dispositionRules).where(inArray(dispositionRules.tenantId, createdTenantIds));
        await db.delete(callLogs).where(inArray(callLogs.tenantId, createdTenantIds));
        await db.delete(campaigns).where(inArray(campaigns.tenantId, createdTenantIds));
        await db.delete(leads).where(inArray(leads.tenantId, createdTenantIds));
        await db.delete(leadImportJobs).where(inArray(leadImportJobs.tenantId, createdTenantIds));
        await db.delete(leadLists).where(inArray(leadLists.tenantId, createdTenantIds));
        await db.delete(leadFieldDefinitions).where(inArray(leadFieldDefinitions.tenantId, createdTenantIds));
        await db.delete(dncOptOuts).where(inArray(dncOptOuts.tenantId, createdTenantIds));
        await db.delete(exportJobs).where(inArray(exportJobs.tenantId, createdTenantIds));
        await db.delete(agents).where(inArray(agents.tenantId, createdTenantIds));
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

  it('1. Enforces E.164 (+91 default) normalization edge cases', () => {
    assert.equal(normalizePhoneE164('9820445511', '+91'), '+919820445511');
    assert.equal(normalizePhoneE164('09820445511', '+91'), '+919820445511');
    assert.equal(normalizePhoneE164('+91 98204-45511', '+91'), '+919820445511');
    assert.equal(normalizePhoneE164('0014155552671', '+91'), '+14155552671');
    // Invalid Indian 10-digit prefix (must start with 6-9) and short digits rejected
    assert.equal(normalizePhoneE164('1234567890', '+91'), null);
    assert.equal(normalizePhoneE164('12345', '+91'), null);
  });

  it('2. Creates, updates, and enforces typed custom lead fields & pass_to_agent flag', async () => {
    const f1 = await reqJson<{ field: { id: number; fieldKey: string; passToAgent: boolean } }>('/api/leads/fields', {
      method: 'POST',
      token: adminAToken,
      body: {
        fieldKey: 'loan_amount',
        label: 'Loan Amount INR',
        fieldType: 'number',
        required: true,
        passToAgent: true,
        validationRules: { min: 50000, max: 5000000 },
      },
    });
    assert.equal(f1.status, 201);
    assert.equal(f1.data.field.passToAgent, true);
    customFieldLoanId = f1.data.field.id;

    const f2 = await reqJson('/api/leads/fields', {
      method: 'POST',
      token: adminAToken,
      body: {
        fieldKey: 'employment_type',
        label: 'Employment Type',
        fieldType: 'choice',
        required: false,
        passToAgent: true,
        options: ['Salaried', 'Self-Employed'],
      },
    });
    assert.equal(f2.status, 201);

    const f3 = await reqJson('/api/leads/fields', {
      method: 'POST',
      token: adminAToken,
      body: {
        fieldKey: 'joining_date',
        label: 'Joining Date',
        fieldType: 'date',
        required: false,
        passToAgent: true,
        validationRules: { minDate: '2025-01-01' },
      },
    });
    assert.equal(f3.status, 201);

    const f4 = await reqJson('/api/leads/fields', {
      method: 'POST',
      token: adminAToken,
      body: {
        fieldKey: 'consent_ok',
        label: 'Consent Confirmed',
        fieldType: 'boolean',
        required: false,
        passToAgent: true,
      },
    });
    assert.equal(f4.status, 201);

    const f5 = await reqJson<{ field: { id: number } }>('/api/leads/fields', {
      method: 'POST',
      token: adminAToken,
      body: {
        fieldKey: 'internal_notes',
        label: 'Internal CRM Notes',
        fieldType: 'text',
        required: false,
        passToAgent: false,
        validationRules: { maxLength: 100 },
      },
    });
    assert.equal(f5.status, 201);
    customFieldInternalId = f5.data.field.id;

    // Analyst without edit_leads gets 403
    const denied = await reqJson('/api/leads/fields', {
      method: 'POST',
      token: analystAToken,
      body: { fieldKey: 'blocked_field', label: 'Blocked', fieldType: 'text' },
    });
    assert.equal(denied.status, 403);

    // Update label & min rule
    const patched = await reqJson<{ field: { label: string } }>(`/api/leads/fields/${customFieldLoanId}`, {
      method: 'PATCH',
      token: adminAToken,
      body: { label: 'Approved Loan Amount' },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.field.label, 'Approved Loan Amount');
  });

  it('3. Inspects CSV & Excel (.xlsx), auto-maps columns, validates, categorizes errors, and serves formula-safe error CSV', async () => {
    // Pre-register a DND number to test auto-suppression during import
    const preDnd = await reqJson('/api/leads/dnc', {
      method: 'POST',
      token: adminAToken,
      body: { phone: '9820998877', source: 'dnd', reason: 'Pre-existing NDNC' },
    });
    assert.equal(preDnd.status, 201);

    // Build a real Excel (.xlsx) workbook using ExcelJS
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Leads');
    ws.addRow([
      'Mobile Number',
      'Candidate Name',
      'loan_amount',
      'employment_type',
      'joining_date',
      'consent_ok',
      'internal_notes',
      'tags',
    ]);
    ws.addRow(['9820445511', 'Amit Verma', 350000, 'Salaried', '2026-02-15', 'yes', 'secret-note-1', 'vip,mumbai']); // valid
    ws.addRow(['9820445511', 'Amit Duplicate', 350000, 'Salaried', '2026-02-15', 'true', '', '']); // duplicate
    ws.addRow(['9820998877', 'DND Prospect', 400000, 'Salaried', '2026-02-15', 'true', '', '']); // DND suppressed
    ws.addRow(['1234567890', 'Bad Prefix', 350000, 'Salaried', '2026-02-15', 'true', '', '']); // invalid phone
    ws.addRow(['9820445522', 'Missing Loan', '', 'Salaried', '2026-02-15', 'true', '', '']); // missing required loan_amount
    ws.addRow(['9820445533', 'Bad Choice', 25000, 'Freelance', '2024-01-01', 'maybe', '', '']); // invalid type/range/choice
    ws.addRow(['=HYPERLINK("http://evil")', 'Formula Attack', 300000, 'Salaried', '2026-02-15', 'true', '', '']); // formula in phone -> invalid phone + sanitized in error CSV

    const xlsxBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const fileBase64 = xlsxBuf.toString('base64');

    const inspect = await reqJson<{
      headers: string[];
      totalRows: number;
      autoMapping: Record<string, string>;
    }>('/api/leads/import/inspect', {
      method: 'POST',
      token: adminAToken,
      body: { filename: 'prospects.xlsx', fileBase64 },
    });
    assert.equal(inspect.status, 200);
    assert.equal(inspect.data.totalRows, 7);
    assert.equal(inspect.data.autoMapping['Mobile Number'], 'phone');
    assert.equal(inspect.data.autoMapping['Candidate Name'], 'full_name');
    assert.equal(inspect.data.autoMapping['loan_amount'], 'loan_amount');

    const imp = await reqJson<{
      list: { id: number };
      importJob: {
        id: number;
        status: string;
        validRows: number;
        duplicateRows: number;
        dndSuppressedRows: number;
        invalidPhoneRows: number;
        missingRequiredRows: number;
        invalidTypeRows: number;
        errorRows: number;
      };
    }>('/api/leads/import', {
      method: 'POST',
      token: adminAToken,
      body: {
        listName: `XLSX Import ${runSuffix}`,
        filename: 'prospects.xlsx',
        defaultCountryCode: '+91',
        columnMapping: inspect.data.autoMapping,
        fileBase64,
        awaitCompletion: true,
      },
    });
    assert.equal(imp.status, 201);
    createdListAId = imp.data.list.id;
    importedJobId = imp.data.importJob.id;

    assert.equal(imp.data.importJob.status, 'completed');
    assert.equal(imp.data.importJob.validRows, 2); // Amit Verma (pending) + DND Prospect (suppressed)
    assert.equal(imp.data.importJob.duplicateRows, 1);
    assert.equal(imp.data.importJob.dndSuppressedRows, 1);
    assert.equal(imp.data.importJob.invalidPhoneRows, 2); // 1234567890 + =HYPERLINK(...)
    assert.equal(imp.data.importJob.missingRequiredRows, 1);
    assert.equal(imp.data.importJob.invalidTypeRows, 1);
    assert.equal(imp.data.importJob.errorRows, 5);

    // Download error CSV and confirm formula neutralization + headers
    const errCsvRes = await reqJson(`/api/leads/import/${importedJobId}/errors.csv`, {
      token: adminAToken,
    });
    assert.equal(errCsvRes.status, 200);
    assert.ok(errCsvRes.rawText.includes('row_number,raw_phone,category,reason'));
    assert.ok(errCsvRes.rawText.includes("'=HYPERLINK"), 'Formula injection prefix must be neutralized');
    assert.ok(errCsvRes.rawText.includes('missing_required'));
    assert.ok(errCsvRes.rawText.includes('invalid_type'));
  });

  it('4. Processes high-volume multi-thousand row CSV asynchronously via background queue with live progress', async () => {
    const rowCount = 2500;
    const lines = ['full_name,phone,loan_amount'];
    for (let i = 0; i < rowCount; i++) {
      const suffix = String(10000000 + i).slice(-8);
      lines.push(`Bulk Lead ${i},98${suffix},150000`);
    }

    const enqueued = await reqJson<{ importJob: { id: number; status: string } }>('/api/leads/import', {
      method: 'POST',
      token: adminAToken,
      body: {
        listName: `High Volume Queue ${runSuffix}`,
        filename: 'bulk_2500.csv',
        csvText: lines.join('\n'),
        awaitCompletion: false,
      },
    });
    assert.equal(enqueued.status, 201);
    largeJobId = enqueued.data.importJob.id;

    let finalJob: { status: string; progressPct: number; validRows: number; totalRows: number } | null = null;
    for (let attempt = 0; attempt < 60; attempt++) {
      const poll = await reqJson<{
        importJob: { status: string; progressPct: number; validRows: number; totalRows: number };
      }>(`/api/leads/import/${largeJobId}`, { token: adminAToken });
      assert.equal(poll.status, 200);
      finalJob = poll.data.importJob;
      if (finalJob.status === 'completed' || finalJob.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 100));
    }

    assert.ok(finalJob);
    assert.equal(finalJob.status, 'completed');
    assert.equal(finalJob.progressPct, 100);
    assert.equal(finalJob.totalRows, rowCount);
    assert.equal(finalJob.validRows, rowCount);
  });

  it('5. Supports lead search, filtering, bulk edits/tags, DND bulk check, pass_to_agent filtering, and PII-masked exports', async () => {
    // Filter overview by list & tag
    const ov = await reqJson<{
      leads: Array<{ id: number; fullName: string; phoneDisplay: string; tagsJson: string[] }>;
    }>(`/api/leads/overview?listId=${createdListAId}&tag=vip&unmask=true`, { token: adminAToken });
    assert.equal(ov.status, 200);
    assert.equal(ov.data.leads.length, 1);
    assert.equal(ov.data.leads[0].fullName, 'Amit Verma');
    assert.equal(ov.data.leads[0].phoneDisplay, '+919820445511');
    leadIdsA = ov.data.leads.map((l) => l.id);

    // Bulk edit: add tag & keep active first, then export
    const bulkTag = await reqJson<{ updatedCount: number }>('/api/leads/bulk-edit', {
      method: 'POST',
      token: adminAToken,
      body: { leadIds: leadIdsA, addTags: ['q1-priority'], removeTags: ['mumbai'] },
    });
    assert.equal(bulkTag.status, 200);
    assert.equal(bulkTag.data.updatedCount, 1);

    // Export CSV as Analyst A (unmask disallowed -> phone masked) vs Admin A (unmasked)
    const expAnalyst = await reqJson('/api/leads/export', {
      method: 'POST',
      token: analystAToken,
      body: { format: 'csv', listId: createdListAId },
    });
    assert.equal(expAnalyst.status, 200);
    assert.ok(expAnalyst.rawText.includes('Amit Verma'));
    assert.ok(expAnalyst.rawText.includes('+91 ••••••5511'));
    assert.ok(!expAnalyst.rawText.includes('+919820445511'), 'Analyst export must mask phone numbers');
    assert.ok(expAnalyst.rawText.includes('q1-priority'));

    const expAdminXlsx = await reqJson('/api/leads/export', {
      method: 'POST',
      token: adminAToken,
      body: { format: 'xlsx', listId: createdListAId },
    });
    assert.equal(expAdminXlsx.status, 200);
    assert.ok(expAdminXlsx.buffer.length > 500);

    // Verify pass_to_agent filtering inside campaign execution
    const [camp] = await db
      .insert(campaigns)
      .values({
        tenantId: tenantAId,
        agentId: agentAId,
        listId: createdListAId,
        name: `PassToAgent Check ${runSuffix}`,
        status: 'running',
      })
      .returning();
    const batchRes = await processCampaignBatch(camp.id, tenantAId, 1);
    assert.equal(batchRes.dialed, 1);

    const [createdCall] = await db
      .select()
      .from(callLogs)
      .where(eq(callLogs.campaignId, camp.id))
      .limit(1);
    assert.ok(createdCall);
    assert.equal(createdCall.extractedVarsJson.loan_amount, 350000);
    assert.equal(createdCall.extractedVarsJson.internal_notes, undefined, 'Storage-only field must not be sent to agent');

    // Bulk DND check + bulk opt-out
    const bulkDnd = await reqJson<{ summary: { checked: number; suppressed: number; clear: number; invalid: number } }>(
      '/api/leads/dnc/bulk-check',
      {
        method: 'POST',
        token: adminAToken,
        body: { phones: ['9820998877', '9820445511', '12345'] },
      }
    );
    assert.equal(bulkDnd.status, 200);
    assert.deepEqual(bulkDnd.data.summary, { checked: 3, suppressed: 1, clear: 1, invalid: 1 });

    const bulkOptOut = await reqJson<{ updatedCount: number }>('/api/leads/bulk-edit', {
      method: 'POST',
      token: adminAToken,
      body: { leadIds: leadIdsA, optOut: true },
    });
    assert.equal(bulkOptOut.status, 200);
    const rescan = await reqJson<{ scannedLeads: number }>('/api/leads/dnc/rescan', {
      method: 'POST',
      token: adminAToken,
    });
    assert.equal(rescan.status, 200);
    assert.ok(rescan.data.scannedLeads >= 1);
  });

  it('6. Evaluates strict 4-tier disposition priority (Manual > Voice Engine > Ordered Rules > Fallback)', () => {
    const rules: DispositionRuleRecord[] = [
      {
        id: 1,
        name: 'Long Interested Call',
        priority: 1,
        keywordsJson: ['interested'],
        minDurationSec: 30,
        maxDurationSec: 300,
        callStatusMatch: 'completed',
        aiOutcomeMatch: 'high_intent',
        signalMatch: 'none',
        extractedFieldKey: 'score',
        extractedFieldOp: 'gt',
        extractedFieldValue: '80',
        targetDisposition: 'Interested',
        isFallback: false,
        active: true,
      },
      {
        id: 2,
        name: 'Short Busy Rule',
        priority: 2,
        keywordsJson: [],
        minDurationSec: 0,
        maxDurationSec: 15,
        callStatusMatch: 'busy',
        aiOutcomeMatch: '',
        signalMatch: 'busy_no_answer',
        extractedFieldKey: '',
        extractedFieldOp: 'equals',
        extractedFieldValue: '',
        targetDisposition: 'Busy / No Answer',
        isFallback: false,
        active: true,
      },
    ];

    // Tier 1 beats everything
    const t1 = evaluateCallDispositionPure(
      {
        transcriptText: 'interested',
        durationSec: 60,
        callStatus: 'completed',
        extractedVars: { ai_outcome: 'high_intent', score: 95 },
        providerDisposition: 'Not Interested',
        manualOverride: true,
        existingDisposition: 'Callback Scheduled',
      },
      rules,
      'Follow Up'
    );
    assert.equal(t1.source, 'manual_override');
    assert.equal(t1.disposition, 'Callback Scheduled');

    // Tier 2 (Voice Engine Outcome) beats Ordered Rules & Fallback
    const t2 = evaluateCallDispositionPure(
      {
        transcriptText: 'interested',
        durationSec: 60,
        callStatus: 'completed',
        extractedVars: { ai_outcome: 'high_intent', score: 95 },
        providerDisposition: 'KYC Pending',
        manualOverride: false,
      },
      rules,
      'Follow Up'
    );
    assert.equal(t2.source, 'voice_engine_outcome');
    assert.equal(t2.disposition, 'KYC Pending');
    assert.ok(t2.explanation.includes('Voice Engine'));

    // Tier 3 (Ordered Rule #1)
    const t3 = evaluateCallDispositionPure(
      {
        transcriptText: 'yes I am interested',
        durationSec: 45,
        callStatus: 'completed',
        extractedVars: { ai_outcome: 'high_intent', score: 90 },
      },
      rules,
      'Follow Up'
    );
    assert.equal(t3.source, 'ordered_rule');
    assert.equal(t3.disposition, 'Interested');

    // Tier 4 (Fallback)
    const t4 = evaluateCallDispositionPure(
      {
        transcriptText: 'hello maybe later',
        durationSec: 25,
        callStatus: 'completed',
        extractedVars: {},
      },
      rules,
      'Follow Up'
    );
    assert.equal(t4.source, 'fallback');
    assert.equal(t4.disposition, 'Follow Up');
  });

  it('7. Manages tenant statuses, ordered rules, auto-reclassification preserving manual overrides, and manual unlock', async () => {
    // Load initial statuses
    const initial = await reqJson<{
      statuses: Array<{ id: number; name: string; isFallback: boolean }>;
    }>('/api/dispositions', { token: adminAToken });
    assert.equal(initial.status, 200);
    assert.ok(initial.data.statuses.length >= 5);

    const fallbackStatus = initial.data.statuses.find((s) => s.isFallback);
    assert.ok(fallbackStatus);

    // Cannot delete fallback status
    const delFallback = await reqJson(`/api/dispositions/statuses/${fallbackStatus.id}`, {
      method: 'DELETE',
      token: adminAToken,
    });
    assert.equal(delFallback.status, 400);

    // Add custom status "KYC Pending"
    const addStatus = await reqJson<{ status: { id: number; name: string }; reclassJob: { id: number } }>(
      '/api/dispositions/statuses',
      {
        method: 'POST',
        token: adminAToken,
        body: { name: 'KYC Pending', tone: 'info', isFallback: false },
      }
    );
    assert.equal(addStatus.status, 201);
    createdStatusId = addStatus.data.status.id;
    await waitForReclassJob(addStatus.data.reclassJob.id);

    // Rename "KYC Pending" -> "KYC Verified"
    const renamed = await reqJson<{ status: { name: string }; reclassJob: { id: number } }>(
      `/api/dispositions/statuses/${createdStatusId}`,
      {
        method: 'PATCH',
        token: adminAToken,
        body: { name: 'KYC Verified' },
      }
    );
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.status.name, 'KYC Verified');
    await waitForReclassJob(renamed.data.reclassJob.id);

    // Create ordered DND rule (priority 1) and KYC rule (priority 2)
    const dndRule = await reqJson<{ rule: { id: number }; reclassJob: { id: number } }>('/api/dispositions', {
      method: 'POST',
      token: adminAToken,
      body: {
        name: 'Auto DND Signal',
        priority: 1,
        signalMatch: 'dnd_opt_out',
        targetDisposition: 'DND / Opt-Out',
      },
    });
    assert.equal(dndRule.status, 201);
    await waitForReclassJob(dndRule.data.reclassJob.id);

    const kycRule = await reqJson<{ rule: { id: number }; reclassJob: { id: number } }>('/api/dispositions', {
      method: 'POST',
      token: adminAToken,
      body: {
        name: 'High Score KYC Ready',
        priority: 2,
        callStatusMatch: 'completed',
        minDurationSec: 30,
        aiOutcomeMatch: 'kyc_ready',
        extractedFieldKey: 'score',
        extractedFieldOp: 'gt',
        extractedFieldValue: '85',
        keywords: ['kyc'],
        targetDisposition: 'KYC Verified',
      },
    });
    assert.equal(kycRule.status, 201);
    createdRuleId = kycRule.data.rule.id;
    await waitForReclassJob(kycRule.data.reclassJob.id);

    // Poll job & check calls: cAuto -> KYC Verified, cDnd -> DND / Opt-Out, cManual -> PRESERVED at Callback Scheduled!
    const jobRes = await reqJson<{
      reclassJob: { status: string; skippedManualCount: number; updatedCount: number };
    }>(`/api/dispositions/reclassify/${kycRule.data.reclassJob.id}`, { token: adminAToken });
    assert.equal(jobRes.status, 200);
    assert.equal(jobRes.data.reclassJob.status, 'completed');
    assert.ok(jobRes.data.reclassJob.skippedManualCount >= 1);

    const [freshAuto] = await db.select().from(callLogs).where(eq(callLogs.id, autoCallAId));
    const [freshDnd] = await db.select().from(callLogs).where(eq(callLogs.id, dndCallAId));
    const [freshManual] = await db.select().from(callLogs).where(eq(callLogs.id, manualCallAId));

    assert.equal(freshAuto.disposition, 'KYC Verified');
    assert.ok((freshAuto.dispositionReason || '').includes('High Score KYC Ready'));
    assert.equal(freshDnd.disposition, 'DND / Opt-Out');
    assert.equal(freshManual.disposition, 'Callback Scheduled', 'Manual override must NOT be overwritten');

    // Unlock manual override -> evaluates automated rules immediately (to DND / Opt-Out because transcript says "do not call me")
    const unlock = await reqJson<{ disposition: string; manualOverride: boolean }>(
      `/api/calls/${manualCallAId}/disposition`,
      {
        method: 'PATCH',
        token: adminAToken,
        body: { disposition: 'Callback Scheduled', manualOverride: false },
      }
    );
    assert.equal(unlock.status, 200);
    assert.equal(unlock.data.manualOverride, false);
    assert.equal(unlock.data.disposition, 'DND / Opt-Out');

    // Live simulation + batch preview
    const sim = await reqJson<{
      disposition: string;
      batchPreview: { countsByDisposition: Record<string, number> };
    }>('/api/dispositions/preview', {
      method: 'POST',
      token: adminAToken,
      body: {
        transcript: 'proceed with kyc',
        durationSec: 50,
        callStatus: 'completed',
        aiOutcome: 'kyc_ready',
        extractedVars: { score: 90 },
        simulateBatch: true,
      },
    });
    assert.equal(sim.status, 200);
    assert.equal(sim.data.disposition, 'KYC Verified');
    assert.ok((sim.data.batchPreview.countsByDisposition['KYC Verified'] || 0) >= 1);
  });

  it('8. Enforces strict cross-tenant isolation across all Phase 3 endpoints', async () => {
    const checks = await Promise.all([
      reqJson(`/api/leads/fields/${customFieldInternalId}`, { method: 'DELETE', token: adminBToken }),
      reqJson(`/api/leads/import/${importedJobId}`, { token: adminBToken }),
      reqJson(`/api/leads/import/${importedJobId}/errors.csv`, { token: adminBToken }),
      reqJson('/api/leads/bulk-edit', {
        method: 'POST',
        token: adminBToken,
        body: { leadIds: leadIdsA, status: 'suppressed' },
      }),
      reqJson(`/api/dispositions/statuses/${createdStatusId}`, {
        method: 'PATCH',
        token: adminBToken,
        body: { name: 'Hijacked' },
      }),
      reqJson(`/api/dispositions/${createdRuleId}`, {
        method: 'DELETE',
        token: adminBToken,
      }),
    ]);

    for (const res of checks) {
      assert.equal(res.status, 404, `Cross-tenant Phase 3 access must return 404, got ${res.status}`);
    }
  });
});
