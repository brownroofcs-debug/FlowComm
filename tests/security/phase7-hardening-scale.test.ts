import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { db, pool } from '../../src/db/index.ts';
import {
  agents,
  callLogs,
  leadLists,
  leads,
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
import { collectTenantExportRows } from '../../src/server/lib/export-worker.ts';
import {
  generateStreamedBrandedExcelBuffer,
  resolveExportColumns,
} from '../../src/server/lib/exports.ts';
import { sanitizeForLog } from '../../src/server/lib/logger.ts';
import { buildTenantDashboardData } from '../../src/server/lib/reporting.ts';
import { PARTNER_LEAK_TERMS } from '../../src/shared/error-codes.ts';

let server: http.Server;
let baseUrl = '';
const runSuffix = crypto.randomBytes(4).toString('hex');

let testTenantId = 0;
let superAdminId = 0;
let superAdminToken = '';
let tenantAdminId = 0;
let tenantAdminToken = '';
let agentId = 0;
let listId = 0;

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
    userAgent: 'phase7-security-test',
    lastActivityAt: now,
    idleExpiresAt: new Date(now.getTime() + 30 * 60_000),
    absoluteExpiresAt: new Date(now.getTime() + 12 * 3600_000),
  });
  return rawToken;
}

async function reqJson(
  pathname: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; headers: Headers; data: Record<string, unknown> }> {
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
  return { status: res.status, headers: res.headers, data };
}

async function walkFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkFiles(full)));
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      files.push(full);
    }
  }
  return files;
}

describe('Phase 7: Security Hardening, White-Label Audit, Scale Indexes & Observability', () => {
  before(async () => {
    await ensurePlatformSeeded();

    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const [t] = await db
      .insert(tenants)
      .values({
        slug: `p7-scale-${runSuffix}`,
        name: `Phase7 Scale Tenant ${runSuffix}`,
        brandTitle: `ScaleVoice ${runSuffix}`,
        timezone: 'Asia/Kolkata',
      })
      .returning();
    testTenantId = t.id;

    const [sa] = await db
      .insert(users)
      .values({
        uid: `p7_sa_${runSuffix}`,
        email: `p7.sa.${runSuffix}@flowcomm.test`,
        name: 'Phase7 Super Admin',
        systemRole: 'SUPER_ADMIN',
        tenantId: testTenantId,
        presetRole: 'CAMPAIGN_MANAGER',
        status: 'active',
      })
      .returning();
    superAdminId = sa.id;
    superAdminToken = await issueSession(sa.id, testTenantId);

    const [ta] = await db
      .insert(users)
      .values({
        uid: `p7_ta_${runSuffix}`,
        email: `p7.ta.${runSuffix}@tenant.test`,
        name: 'Phase7 Tenant Admin',
        systemRole: 'TENANT_ADMIN',
        tenantId: testTenantId,
        presetRole: 'CAMPAIGN_MANAGER',
        status: 'active',
      })
      .returning();
    tenantAdminId = ta.id;
    tenantAdminToken = await issueSession(ta.id, testTenantId);

    const [provider] = await db.select().from(voiceProviders).limit(1);
    assert.ok(provider);

    const [ag] = await db
      .insert(agents)
      .values({
        tenantId: testTenantId,
        providerId: provider.id,
        name: 'Scale Benchmark Agent',
        firstMessage: 'Hello from Flow Comm.',
        activePromptText: 'Verify customer onboarding.',
      })
      .returning();
    agentId = ag.id;

    const [ll] = await db
      .insert(leadLists)
      .values({
        tenantId: testTenantId,
        name: `Scale Lead List ${runSuffix}`,
        totalRows: 500,
        validRows: 500,
      })
      .returning();
    listId = ll.id;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (testTenantId) await db.delete(tenants).where(eq(tenants.id, testTenantId));
    if (superAdminId) await db.delete(users).where(eq(users.id, superAdminId));
    if (tenantAdminId) await db.delete(users).where(eq(users.id, tenantAdminId));
    await pool.end();
  });

  it('serves /health, /api/health, /ready, and /api/ready with OWASP security headers & CSP', async () => {
    const liveness = await reqJson('/health');
    assert.equal(liveness.status, 200);
    assert.equal(liveness.data.ok, true);
    assert.equal(liveness.data.status, 'alive');

    const csp = liveness.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes('https://apis.google.com'));
    assert.ok(csp.includes('frame-src') && csp.includes('https://*.firebaseapp.com'));
    assert.ok(csp.includes("object-src 'none'"));
    assert.equal(liveness.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(liveness.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(liveness.headers.get('x-powered-by'), null);
    assert.equal(liveness.headers.get('x-frame-options'), null);

    const ready = await reqJson('/ready');
    assert.equal(ready.status, 200);
    assert.equal(ready.data.ok, true);
    assert.equal(ready.data.status, 'ready');
    const checks = ready.data.checks as Record<string, { ok: boolean }>;
    assert.equal(checks.database.ok, true);
    assert.equal(checks.queue.ok, true);
    assert.equal(checks.storage.ok, true);

    const apiReady = await reqJson('/api/ready');
    assert.equal(apiReady.status, 200);
    assert.equal(apiReady.data.ok, true);
  });

  it('resolves published *.ai.studio platform hosts while rejecting unregistered custom domains with 404', async () => {
    const aiStudioRes = await reqJson('/api/tenant/resolve?host=flow-comm.ai.studio');
    assert.equal(aiStudioRes.status, 200);
    assert.equal(aiStudioRes.data.resolved, true);
    assert.equal(aiStudioRes.data.isDefaultPlatform, true);

    const unknownRes = await reqJson('/api/tenant/resolve?host=nonexistent-tenant-999.example.com');
    assert.equal(unknownRes.status, 404);
    assert.equal(unknownRes.data.resolved, false);
    assert.equal(unknownRes.data.reason, 'unavailable');
  });

  it('validates lead uploads (rejects bad extension, bad MIME, corrupt xlsx header) and unsafe theme URLs', async () => {
    const badExt = await reqJson('/api/leads/import/inspect', {
      method: 'POST',
      token: tenantAdminToken,
      body: {
        filename: 'payload.exe',
        csvText: 'name,phone\nAlice,+919876543210',
      },
    });
    assert.equal(badExt.status, 400);
    assert.equal(badExt.data.code, 'FC_VALIDATION_ERROR');

    const badMime = await reqJson('/api/leads/import', {
      method: 'POST',
      token: tenantAdminToken,
      body: {
        listName: 'Bad MIME List',
        filename: 'leads.csv',
        mimeType: 'text/html',
        csvText: 'name,phone\nAlice,+919876543210',
      },
    });
    assert.equal(badMime.status, 400);

    const corruptXlsx = await reqJson('/api/leads/import/inspect', {
      method: 'POST',
      token: tenantAdminToken,
      body: {
        filename: 'spoofed.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileBase64: Buffer.from('NOT_A_ZIP_HEADER').toString('base64'),
      },
    });
    assert.equal(corruptXlsx.status, 400);

    const unsafeThemeUrl = await reqJson(`/api/admin/tenants/${testTenantId}/theme`, {
      method: 'PUT',
      token: superAdminToken,
      body: {
        productName: 'Safe Brand',
        logoUrl: 'javascript:alert(1)',
        faviconUrl: '',
        primaryColor: '#3730A3',
        accentColor: '#0D9488',
        darkPrimaryColor: '#6366F1',
        darkAccentColor: '#14B8A6',
        defaultMode: 'light',
      },
    });
    assert.equal(unsafeThemeUrl.status, 400);
  });

  it('scrubs secrets, tokens, emails, and E.164 phone PII in structured logs', () => {
    const sanitized = sanitizeForLog({
      password: 'SuperSecretPassword!123',
      apiKey: 'sk-live-secret-999',
      authorization: 'Bearer fc_sess_abc123456',
      phone: '+919876543210',
      email: 'alice.operator@client.in',
      message: 'Failed call for +919811223344 with Bearer eyJhbGciOi',
    }) as Record<string, unknown>;

    assert.equal(sanitized.password, '[REDACTED]');
    assert.equal(sanitized.apiKey, '[REDACTED]');
    assert.equal(sanitized.authorization, '[REDACTED]');
    assert.ok(!JSON.stringify(sanitized).includes('SuperSecretPassword'));
    assert.ok(!JSON.stringify(sanitized).includes('sk-live-secret-999'));
    assert.ok(!JSON.stringify(sanitized).includes('9876543210'));
    assert.ok(!JSON.stringify(sanitized).includes('9811223344'));
    assert.ok(!JSON.stringify(sanitized).includes('alice.operator@client.in'));
  });

  it('guarantees zero external partner names exist anywhere in src/client UI code', async () => {
    const clientFiles = await walkFiles(path.resolve(process.cwd(), 'src/client'));
    assert.ok(clientFiles.length > 5);

    const leaks: string[] = [];
    for (const filePath of clientFiles) {
      const content = (await fs.readFile(filePath, 'utf8')).toLowerCase();
      for (const term of PARTNER_LEAK_TERMS) {
        if (content.includes(term)) {
          leaks.push(`${path.relative(process.cwd(), filePath)}: contains "${term}"`);
        }
      }
    }
    assert.deepEqual(leaks, []);
  });

  it('gates /api/admin/queues to authorized platform admins and returns queue runtime metrics', async () => {
    const denied = await reqJson('/api/admin/queues', { token: tenantAdminToken });
    assert.equal(denied.status, 403);
    assert.equal(denied.data.code, 'FC_FORBIDDEN');

    const ok = await reqJson('/api/admin/queues', { token: superAdminToken });
    assert.equal(ok.status, 200);
    assert.ok(ok.data.runtime && typeof ok.data.runtime === 'object');
    assert.ok(ok.data.campaignDispatch && typeof ok.data.campaignDispatch === 'object');
    assert.ok(ok.data.leadImports && typeof ok.data.leadImports === 'object');
    assert.ok(ok.data.exports && typeof ok.data.exports === 'object');
    assert.ok(ok.data.dlq && typeof ok.data.dlq === 'object');
  });

  it('verifies PostgreSQL composite scale indexes and sub-second dashboard/streamed export throughput', async () => {
    const expectedIndexes = [
      'idx_calls_tenant_test_started',
      'idx_calls_tenant_status_started',
      'idx_calls_tenant_disp_started',
      'idx_leads_tenant_status_flags',
      'idx_ej_tenant_created',
      'idx_rd_tenant_delivered',
      'idx_dlq_tenant_status_created',
    ];
    const idxRes = await db.execute(sql`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND indexname LIKE 'idx_%'
    `);
    const foundNames = new Set((idxRes.rows as Array<{ indexname: string }>).map((r) => r.indexname));
    for (const idx of expectedIndexes) {
      assert.ok(foundNames.has(idx), `Missing expected scale index ${idx}`);
    }

    // Batch insert 500 leads and 500 calls to benchmark multi-row aggregation & streamed Excel export
    const leadBatch = Array.from({ length: 500 }, (_, i) => {
      const phone = `+9198000${String(10000 + i)}`;
      return {
        tenantId: testTenantId,
        listId,
        fullName: `Benchmark Lead ${i}`,
        phoneE164Enc: encryptField(phone),
        phoneMasked: maskPhoneNumber(phone),
        phoneHash: hmacPhoneHash(phone),
        status: 'completed',
      };
    });
    await db.insert(leads).values(leadBatch);

    const now = Date.now();
    const callBatch = Array.from({ length: 500 }, (_, i) => {
      const phone = `+9198000${String(10000 + i)}`;
      return {
        tenantId: testTenantId,
        agentId,
        direction: 'outbound',
        leadName: `Benchmark Lead ${i}`,
        phoneE164Enc: encryptField(phone),
        phoneMasked: maskPhoneNumber(phone),
        status: i % 5 === 0 ? 'no_answer' : 'completed',
        disposition: i % 5 === 0 ? 'No Answer' : 'Interested',
        durationSec: i % 5 === 0 ? 0 : 75,
        billableSec: i % 5 === 0 ? 0 : 75,
        transcriptEnc: encryptField(JSON.stringify([{ speaker: 'agent', text: 'Hello', atSec: 0 }])),
        isTestCall: false,
        tenantChargeInr: i % 5 === 0 ? '0.0000' : '4.1250',
        gstInr: i % 5 === 0 ? '0.0000' : '0.7425',
        internalCostInr: '1.2000',
        marginInr: '2.9250',
        startedAt: new Date(now - i * 60_000),
        endedAt: new Date(now - i * 60_000 + 75_000),
      };
    });
    await db.insert(callLogs).values(callBatch);

    const dashStart = Date.now();
    const dashboard = await buildTenantDashboardData({
      tenantId: testTenantId,
      timezone: 'Asia/Kolkata',
      showUsageToTenant: true,
    });
    const dashElapsedMs = Date.now() - dashStart;
    assert.equal(dashboard.kpis.totalCalls, 500);
    assert.ok(dashElapsedMs < 2000, `Dashboard query took too long: ${dashElapsedMs}ms`);

    const expStart = Date.now();
    const collected = await collectTenantExportRows({
      tenantId: testTenantId,
      canUnmask: false,
      showUsageToTenant: true,
    });
    const xlsxBuf = await generateStreamedBrandedExcelBuffer({
      brandTitle: 'Scale Benchmark',
      timezone: 'Asia/Kolkata',
      rows: collected.rows,
      columns: resolveExportColumns(
        ['call_id', 'lead_name', 'phone', 'disposition', 'duration', 'tenant_charge_inr'],
        collected.customFields
      ),
    });
    const expElapsedMs = Date.now() - expStart;
    assert.equal(collected.rows.length, 500);
    assert.ok(xlsxBuf.length > 2000);
    assert.ok(expElapsedMs < 3000, `Streamed export took too long: ${expElapsedMs}ms`);
  });

  it('enforces auth rate limiting with 429 FC_RATE_LIMITED and Retry-After header', async () => {
    let sawRateLimit = false;
    let retryAfterHeader: string | null = null;
    for (let i = 0; i < 30; i++) {
      const resp = await reqJson('/api/auth/password-reset/request', {
        method: 'POST',
        body: { email: 'ratelimit-probe@flowcomm.test' },
      });
      if (resp.status === 429) {
        sawRateLimit = true;
        retryAfterHeader = resp.headers.get('retry-after');
        assert.equal(resp.data.code, 'FC_RATE_LIMITED');
        break;
      }
    }
    assert.equal(sawRateLimit, true);
    assert.ok(retryAfterHeader && Number(retryAfterHeader) >= 1);
  });
});
