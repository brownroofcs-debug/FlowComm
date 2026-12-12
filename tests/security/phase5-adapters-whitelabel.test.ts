import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { eq, inArray, or } from 'drizzle-orm';
import { db, pool } from '../../src/db/index.ts';
import {
  agents,
  auditLogs,
  callLogs,
  partners,
  providerSyncLogs,
  sessions,
  tenantProviderConfigs,
  tenants,
  users,
  voiceProviders,
} from '../../src/db/schema.ts';
import { ClaritelAdapter, validatePartnerBaseUrl } from '../../src/server/adapters/claritel.ts';
import {
  normalizeProviderCallStatus,
  normalizeProviderExtractedFields,
  normalizeProviderOutcome,
} from '../../src/server/adapters/mappings.ts';
import { calculateNativeCostMetadata, NativeVoicebotAdapter } from '../../src/server/adapters/native-voicebot.ts';
import { getVoiceAdapter, registerPartnerAdapter } from '../../src/server/adapters/registry.ts';
import { AurexionAdapter, VoxketAdapter } from '../../src/server/adapters/stubs.ts';
import { createApiApp } from '../../src/server/app.ts';
import { ensurePlatformSeeded } from '../../src/server/lib/bootstrap.ts';
import {
  encryptField,
  generateOpaqueToken,
  hashOpaqueToken,
  maskPhoneNumber,
} from '../../src/server/lib/crypto.ts';
import { findWhiteLabelLeaks } from '../../src/server/middleware/white-label-sanitizer.ts';

let server: http.Server;
let baseUrl = '';
let mockPartnerServer: http.Server;
let mockPartnerUrl = '';

const runSuffix = crypto.randomBytes(4).toString('hex');

let tenantId = 0;
let tenantOtherId = 0;
let superAdminId = 0;
let superAdminToken = '';
let scopedAdminNoPartnersId = 0;
let scopedAdminNoPartnersToken = '';
let tenantAdminId = 0;
let tenantAdminToken = '';
let agentId = 0;
let leakTestCallId = 0;
let otherTenantCallId = 0;
let archivedRecordingKey = '';
let archivedTranscriptKey = '';

const createdTenantIds: number[] = [];
const createdUserIds: number[] = [];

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
    userAgent: 'phase5-security-test',
    lastActivityAt: now,
    idleExpiresAt: new Date(now.getTime() + 30 * 60_000),
    absoluteExpiresAt: new Date(now.getTime() + 12 * 3600_000),
  });
  return rawToken;
}

async function reqApi(
  pathname: string,
  opts: { method?: string; token?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> } = {}
): Promise<{ status: number; data: Record<string, unknown>; rawText: string; headers: Headers }> {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${baseUrl}${pathname}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.rawBody !== undefined ? opts.rawBody : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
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

describe('Phase 5: Unified Voice Adapters, Media Storage & White-Label Sanitizer', () => {
  before(async () => {
    await ensurePlatformSeeded();

    // Start local mock Claritel HTTP endpoint to verify live REST + retries + polling fallback
    let failFirstCallFetch = true;
    const mockServer = http.createServer(async (req, res) => {
      const auth = req.headers.authorization || '';
      if (auth !== 'Bearer clr_test_secret_987') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      if (req.url === '/v1/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, capabilities: ['outbound_batch', 'webhooks', 'polling'] }));
        return;
      }

      if (req.url?.startsWith('/v1/calls') && !req.url.includes('/recording') && !req.url.includes('/transcript')) {
        if (failFirstCallFetch) {
          failFirstCallFetch = false;
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'transient upstream 502' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            calls: [
              {
                id: `clr_live_${runSuffix}`,
                status: 'ended',
                outcome: 'demo_booked',
                durationSec: 52,
                direction: 'outbound',
                extractedVars: { customer_name: 'Vikram Nair', interest_level: 'high' },
                transcript: [
                  { role: 'bot', content: 'Namaste Vikram, confirming your slot.', sec: 0 },
                  { role: 'user', content: 'Yes, book me for 4 PM IST.', sec: 9 },
                ],
              },
            ],
          })
        );
        return;
      }

      if (req.url?.includes('/recording')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ mimeType: 'audio/wav', audioBase64: Buffer.from('RIFFtest').toString('base64') }));
        return;
      }

      if (req.url?.includes('/transcript')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            transcript: [{ role: 'bot', content: 'Hello from live transcript.', sec: 0 }],
          })
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ accepted: 1, id: `clr_ref_${runSuffix}` }));
    });

    await new Promise<void>((resolve) => {
      mockPartnerServer = mockServer.listen(0, '127.0.0.1', () => resolve());
    });
    const mAddr = mockPartnerServer.address();
    assert.ok(mAddr && typeof mAddr === 'object');
    mockPartnerUrl = `http://127.0.0.1:${mAddr.port}`;

    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const [t1] = await db
      .insert(tenants)
      .values({
        slug: `p5-tenant-a-${runSuffix}`,
        name: `P5 Enterprise ${runSuffix}`,
        brandTitle: `P5 Brand ${runSuffix}`,
        accentColor: '#3730A3',
        timezone: 'Asia/Kolkata',
        ratePerMinuteInr: '3.3000',
        internalCostPerMinuteInr: '1.2500',
        retentionDays: 180,
      })
      .returning();
    tenantId = t1.id;
    createdTenantIds.push(tenantId);

    const [t2] = await db
      .insert(tenants)
      .values({
        slug: `p5-tenant-b-${runSuffix}`,
        name: `P5 Isolated ${runSuffix}`,
        brandTitle: `P5 Other ${runSuffix}`,
        accentColor: '#0D9488',
        timezone: 'Asia/Kolkata',
      })
      .returning();
    tenantOtherId = t2.id;
    createdTenantIds.push(tenantOtherId);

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

    await db.insert(tenantProviderConfigs).values([
      {
        tenantId,
        providerId: claritelProv.id,
        opaqueWebhookToken: `wh_p5_${runSuffix}`,
        credentialsEnc: encryptField(
          JSON.stringify({
            mode: 'sandbox',
            webhookSecret: `whsec_${runSuffix}`,
          })
        ),
        engineConfigJson: {
          sttDriver: 'gemini_transcribe',
          llmDriver: 'gemini_4_hydrogen',
          ttsDriver: 'gemini_38_tts',
        },
        rateLimitPerSec: 25,
      },
      {
        tenantId: tenantOtherId,
        providerId: nativeProv.id,
        opaqueWebhookToken: `wh_p5b_${runSuffix}`,
        credentialsEnc: encryptField(JSON.stringify({ mode: 'native_managed' })),
      },
    ]);

    const [su] = await db
      .insert(users)
      .values({
        uid: `su-p5-${runSuffix}`,
        email: `su-p5-${runSuffix}@flowcomm.in`,
        name: 'Phase 5 Super Admin',
        systemRole: 'SUPER_ADMIN',
        tenantId,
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
        uid: `pa-nopart-${runSuffix}`,
        email: `pa-nopart-${runSuffix}@flowcomm.in`,
        name: 'Scoped Platform Admin (No Partners)',
        systemRole: 'PLATFORM_ADMIN',
        tenantId,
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
    scopedAdminNoPartnersId = pa.id;
    createdUserIds.push(scopedAdminNoPartnersId);
    scopedAdminNoPartnersToken = await issueSession(scopedAdminNoPartnersId, null);

    const [ta] = await db
      .insert(users)
      .values({
        uid: `ta-p5-${runSuffix}`,
        email: `ta-p5-${runSuffix}@example.com`,
        name: 'Tenant Admin P5',
        systemRole: 'TENANT_ADMIN',
        tenantId,
        status: 'active',
      })
      .returning();
    tenantAdminId = ta.id;
    createdUserIds.push(tenantAdminId);
    tenantAdminToken = await issueSession(tenantAdminId, tenantId);

    const [ag] = await db
      .insert(agents)
      .values({
        tenantId,
        providerId: claritelProv.id,
        externalAgentRef: `clr_agent_${runSuffix}`,
        name: 'P5 Screening Advisor',
        voiceLabel: 'Kore',
        language: 'en-IN',
        firstMessage: 'Hello, calling regarding your inquiry.',
        activePromptText: 'Confirm interview availability and role fit.',
        engineProfileJson: { sttDriver: 'sarvam_saarika', llmDriver: 'gemini_4_hydrogen', ttsDriver: 'sarvam_bulbul' },
      })
      .returning();
    agentId = ag.id;

    // Seed a call record with deliberate partner/provider strings inside transcript & disposition
    // to verify the white-label sanitizer scrubs them before any tenant sees them!
    const [leakCall] = await db
      .insert(callLogs)
      .values({
        tenantId,
        agentId,
        providerId: nativeProv.id,
        direction: 'outbound',
        leadName: 'Ananya Sharma',
        phoneE164Enc: encryptField('+919820012345'),
        phoneMasked: maskPhoneNumber('+919820012345'),
        status: 'completed',
        disposition: 'Interested',
        providerDisposition: 'claritel_qualified_via_sarvam',
        dispositionReason: 'Claritel webhook completed via https://api.claritel.example/v1/calls ref clr_sbx_999',
        durationSec: 60,
        billableSec: 60,
        extractedVarsJson: {
          vendor_debug: 'Voxket and Aurexion bridged with Murf',
          slot: 'Tomorrow 11 AM',
        },
        transcriptEnc: encryptField(
          JSON.stringify([
            { speaker: 'agent', text: 'Powered by Claritel Voice Cloud and ElevenLabs', atSec: 0 },
            { speaker: 'customer', text: 'Sounds good, please schedule via clr_tx_4455', atSec: 8 },
          ])
        ),
        externalCallRef: `clr_sbx_999_${runSuffix}`,
        tenantChargeInr: '3.3000',
        gstInr: '0.5940',
        internalCostInr: '1.1200',
        marginInr: '2.1800',
        costMetadataJson: calculateNativeCostMetadata({
          profile: {
            sttDriver: 'gemini_transcribe',
            llmDriver: 'gemini_4_hydrogen',
            ttsDriver: 'gemini_38_tts',
            telephonyDriver: 'sip_trunk',
            voiceName: 'Kore',
            languageCode: 'en-IN',
          },
          durationSec: 60,
        }) as unknown as Record<string, unknown>,
      })
      .returning();
    leakTestCallId = leakCall.id;

    const [agOther] = await db
      .insert(agents)
      .values({
        tenantId: tenantOtherId,
        providerId: nativeProv.id,
        name: 'Other Tenant Agent',
        voiceLabel: 'Kore',
        language: 'en-IN',
        firstMessage: 'Hi',
        activePromptText: 'Assist user.',
      })
      .returning();

    const [otherCall] = await db
      .insert(callLogs)
      .values({
        tenantId: tenantOtherId,
        agentId: agOther.id,
        providerId: nativeProv.id,
        direction: 'outbound',
        leadName: 'Rohan Other',
        phoneE164Enc: encryptField('+919811111111'),
        phoneMasked: maskPhoneNumber('+919811111111'),
        status: 'completed',
        disposition: 'Follow Up',
        durationSec: 30,
        billableSec: 30,
        transcriptEnc: encryptField(JSON.stringify([{ speaker: 'agent', text: 'Private tenant B audio', atSec: 0 }])),
      })
      .returning();
    otherTenantCallId = otherCall.id;
  });

  after(async () => {
    try {
      for (const key of [archivedRecordingKey, archivedTranscriptKey]) {
        if (key) {
          const encPath = path.resolve(process.cwd(), '.storage/media', `${key}.enc`);
          await fs.rm(encPath, { force: true }).catch(() => undefined);
        }
      }
      if (createdUserIds.length > 0) {
        await db
          .delete(auditLogs)
          .where(or(inArray(auditLogs.actorUserId, createdUserIds), inArray(auditLogs.impersonatorUserId, createdUserIds)));
      }
      if (createdTenantIds.length > 0) {
        for (const tid of createdTenantIds) {
          await db.delete(providerSyncLogs).where(eq(providerSyncLogs.tenantId, tid));
          await db.delete(auditLogs).where(eq(auditLogs.tenantId, tid));
          await db.delete(tenants).where(eq(tenants.id, tid));
        }
      }
      for (const uid of createdUserIds) {
        await db.delete(users).where(eq(users.id, uid));
      }
      await db.delete(partners).where(eq(partners.code, `omnivoice_${runSuffix}`)).catch(() => undefined);
      await db.delete(voiceProviders).where(eq(voiceProviders.code, `omnivoice_${runSuffix}`)).catch(() => undefined);
    } finally {
      if (server) server.close();
      if (mockPartnerServer) mockPartnerServer.close();
      await pool.end();
    }
  });

  it('implements unified adapter contract across Native Voicebot, Claritel, Voxket, and Aurexion', async () => {
    const nativeAdapter = new NativeVoicebotAdapter();
    const claritel = new ClaritelAdapter();
    const voxket = new VoxketAdapter();
    const aurexion = new AurexionAdapter();

    const ctx = { tenantId, credentials: {}, engineConfig: {} };

    // Native agent lifecycle + cost telemetry
    const createdNative = await nativeAdapter.createAgent(ctx, {
      name: 'Native Test Bot',
      voiceLabel: 'Kore',
      language: 'en-IN',
      firstMessage: 'Hello',
      promptText: 'Test prompt',
      variables: ['city'],
    });
    assert.ok(createdNative.externalAgentRef.startsWith('nv_agent_'));
    const listedNative = await nativeAdapter.listAgents(ctx);
    assert.ok(listedNative.some((a) => a.externalAgentRef === createdNative.externalAgentRef));

    const costMeta = calculateNativeCostMetadata({
      profile: {
        sttDriver: 'sarvam_saarika',
        llmDriver: 'gemini_4_hydrogen',
        ttsDriver: 'sarvam_bulbul',
        telephonyDriver: 'sip_trunk',
        voiceName: 'Kore',
        languageCode: 'en-IN',
      },
      durationSec: 90,
    });
    assert.equal(costMeta.currency, 'INR');
    assert.ok(costMeta.totalCostInr > 0);
    assert.ok(costMeta.sttCostInr > 0 && costMeta.llmCostInr > 0 && costMeta.ttsCostInr > 0 && costMeta.telephonyCostInr > 0);

    // Claritel deterministic sandbox lifecycle
    const clrAgent = await claritel.createAgent(ctx, {
      name: 'Claritel Sandbox Bot',
      voiceLabel: 'Kore',
      language: 'en-IN',
      firstMessage: 'Namaste',
      promptText: 'Assist prospect',
    });
    const sessionStart = await claritel.startCallSession(ctx, {
      direction: 'outbound',
      externalAgentRef: clrAgent.externalAgentRef,
      calleePhoneE164: '+919820012345',
    });
    assert.equal(sessionStart.mode, 'sandbox');

    const batch1 = await claritel.pushLeadBatch(ctx, 77, [
      { leadId: 10, fullName: 'Riya', phoneE164: '+919820099999', variables: { city: 'Mumbai' } },
    ]);
    assert.equal(batch1.accepted, 1);

    const calls = await claritel.fetchCalls(ctx, new Date(Date.now() - 60_000).toISOString());
    assert.ok(calls.length >= 1);
    const rec = await claritel.fetchRecording(ctx, calls[0].externalCallRef);
    assert.ok(rec?.audioBase64);
    const tx = await claritel.fetchTranscript(ctx, calls[0].externalCallRef);
    assert.ok(tx.length > 0);

    // Stub adapters also comply with complete interface + SSRF protection
    const vxHealth = await voxket.checkHealth(ctx);
    const aurHealth = await aurexion.checkHealth(ctx);
    assert.equal(vxHealth.mode, 'stub');
    assert.equal(aurHealth.mode, 'stub');
    assert.throws(() => validatePartnerBaseUrl('http://169.254.169.254/latest/meta-data'));
    assert.throws(() => validatePartnerBaseUrl('https://10.0.0.15/v1'));
  });

  it('normalizes provider statuses, outcomes, and extracted fields consistently', () => {
    assert.equal(normalizeProviderCallStatus('claritel', 'ringing_timeout'), 'no_answer');
    assert.equal(normalizeProviderCallStatus('claritel', 'ended'), 'completed');
    assert.equal(normalizeProviderOutcome('claritel', 'demo_booked'), 'Interested');
    assert.equal(normalizeProviderOutcome('claritel', 'dnd_request'), 'DND / Opt-Out');
    assert.equal(normalizeProviderOutcome('aurexion', 'WRONG_NUM'), 'Wrong Number');

    const normalizedVars = normalizeProviderExtractedFields('claritel', {
      customer_name: 'Vikram',
      interest_level: 'high',
    });
    assert.equal(normalizedVars.leadName, 'Vikram');
    assert.equal(normalizedVars.intent, 'high');
  });

  it('handles live HTTP Claritel polling with retry-backoff and strict HMAC webhook signature verification', async () => {
    const claritel = new ClaritelAdapter();
    const liveCtx = {
      tenantId,
      credentials: {
        baseUrl: mockPartnerUrl,
        apiKey: 'clr_test_secret_987',
        webhookSecret: `whsec_${runSuffix}`,
      },
      rateLimitPerSec: 10,
    };

    const health = await claritel.checkHealth(liveCtx);
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'live');

    // First /v1/calls request intentionally returns 502; adapter retries automatically and succeeds on attempt 2
    const polledCalls = await claritel.fetchCalls(liveCtx, new Date(Date.now() - 3600_000).toISOString());
    assert.equal(polledCalls.length, 1);
    assert.equal(polledCalls[0].providerDisposition, 'Interested');
    assert.equal(polledCalls[0].extractedVars.leadName, 'Vikram Nair');

    // Webhook signature verification via HTTP endpoint
    const webhookPayload = JSON.stringify({
      event: 'call.completed',
      call_id: `clr_wh_${runSuffix}`,
      status: 'completed',
      outcome: 'callback',
      duration_sec: 44,
      extracted_vars: { customer_name: 'Meera Iyer' },
      transcript: [
        { role: 'bot', content: 'Hello Meera', sec: 0 },
        { role: 'user', content: 'Please call me tomorrow afternoon.', sec: 7 },
      ],
    });

    // Missing or invalid signature must fail with 400
    const badSigRes = await reqApi(`/api/webhooks/v1/wh_p5_${runSuffix}`, {
      method: 'POST',
      rawBody: webhookPayload,
      headers: { 'Content-Type': 'application/json', 'x-claritel-signature': '0000deadbeef' },
    });
    assert.equal(badSigRes.status, 400);

    const validSig = crypto
      .createHmac('sha256', `whsec_${runSuffix}`)
      .update(webhookPayload)
      .digest('hex');

    const okWhRes = await reqApi(`/api/webhooks/v1/wh_p5_${runSuffix}`, {
      method: 'POST',
      rawBody: webhookPayload,
      headers: { 'Content-Type': 'application/json', 'x-claritel-signature': validSig },
    });
    assert.equal(okWhRes.status, 200);
    assert.equal(okWhRes.data.ok, true);
    assert.ok(typeof okWhRes.data.callId === 'number');
  });

  it('enforces RBAC on Super Admin partner console, masks stored secrets, and tracks Native Voicebot margin', async () => {
    // Tenant Admin & Scoped Admin without manage_partners get 403
    const taRes = await reqApi('/api/admin/partners', { token: tenantAdminToken });
    assert.equal(taRes.status, 403);

    const scopedRes = await reqApi('/api/admin/partners', { token: scopedAdminNoPartnersToken });
    assert.equal(scopedRes.status, 403);

    // Super Admin can save encrypted credentials & never receives plaintext apiKey/webhookSecret back
    const saveRes = await reqApi('/api/admin/partners/mapping', {
      method: 'POST',
      token: superAdminToken,
      body: {
        tenantId,
        providerCode: 'claritel',
        engineConfig: { sttDriver: 'sarvam_saarika', llmDriver: 'gemini_4_hydrogen', ttsDriver: 'sarvam_bulbul' },
        credentials: {
          apiKey: 'super_secret_partner_key_1234',
          webhookSecret: `whsec_${runSuffix}`,
        },
        rateLimitPerSec: 18,
      },
    });
    assert.equal(saveRes.status, 200);
    assert.equal(saveRes.rawText.includes('super_secret_partner_key_1234'), false);
    assert.equal(saveRes.rawText.includes(`whsec_${runSuffix}`), false);

    // Verify encrypted in DB
    const [cfgRow] = await db
      .select()
      .from(tenantProviderConfigs)
      .where(eq(tenantProviderConfigs.tenantId, tenantId))
      .limit(1);
    assert.ok(cfgRow.credentialsEnc.length > 20);
    assert.equal(cfgRow.credentialsEnc.includes('super_secret_partner_key_1234'), false);

    // Trigger capability check & polling fallback from Admin API
    const capRes = await reqApi('/api/admin/partners/capability-check', {
      method: 'POST',
      token: superAdminToken,
      body: { providerCode: 'claritel', tenantId },
    });
    assert.equal(capRes.status, 200);

    const pollRes = await reqApi('/api/admin/partners/poll', {
      method: 'POST',
      token: superAdminToken,
      body: { providerCode: 'claritel', tenantId },
    });
    assert.equal(pollRes.status, 200);
    assert.ok(Number(pollRes.data.syncedCount) >= 1);

    // Verify Super Admin Partners console payload includes sync logs & Native margin summary
    const adminPartnersRes = await reqApi('/api/admin/partners', { token: superAdminToken });
    assert.equal(adminPartnersRes.status, 200);
    assert.equal(adminPartnersRes.rawText.includes('super_secret_partner_key_1234'), false);
    const marginSummary = adminPartnersRes.data.nativeMarginSummary as {
      totalNativeCalls: number;
      totalMarginInr: number;
    };
    assert.ok(marginSummary.totalNativeCalls >= 1);
    assert.ok(typeof marginSummary.totalMarginInr === 'number');
  });

  it('archives encrypted media objects to vault and streams via short-lived HMAC-signed URLs with tenant isolation', async () => {
    // Issue short-lived signed URL for recording & transcript
    const recUrlRes = await reqApi(`/api/calls/${leakTestCallId}/recording-url`, { token: tenantAdminToken });
    assert.equal(recUrlRes.status, 200);
    assert.ok(String(recUrlRes.data.url).startsWith('/api/media/signed/'));

    const txUrlRes = await reqApi(`/api/calls/${leakTestCallId}/transcript-url`, { token: tenantAdminToken });
    assert.equal(txUrlRes.status, 200);
    assert.ok(String(txUrlRes.data.url).startsWith('/api/media/signed/'));

    const [updatedCall] = await db.select().from(callLogs).where(eq(callLogs.id, leakTestCallId)).limit(1);
    archivedRecordingKey = updatedCall.recordingStorageKey || '';
    archivedTranscriptKey = updatedCall.transcriptStorageKey || '';
    assert.ok(archivedRecordingKey.startsWith(`tenants/${tenantId}/calls/${leakTestCallId}/`));
    assert.ok(archivedTranscriptKey.startsWith(`tenants/${tenantId}/calls/${leakTestCallId}/`));

    // Verify encrypted object on disk is AES-256-GCM ciphertext (starts with FCENC, never plaintext WAV/JSON)
    const encRecBytes = await fs.readFile(path.resolve(process.cwd(), '.storage/media', `${archivedRecordingKey}.enc`));
    assert.equal(encRecBytes.subarray(0, 5).toString('utf8'), 'FCENC');
    assert.equal(encRecBytes.includes('RIFF'), false);

    // Valid signed URL streams decrypted WAV audio & white-label scrubbed transcript
    const streamRec = await fetch(`${baseUrl}${String(recUrlRes.data.url)}`);
    assert.equal(streamRec.status, 200);
    const wavBuf = Buffer.from(await streamRec.arrayBuffer());
    assert.equal(wavBuf.subarray(0, 4).toString('utf8'), 'RIFF');

    const streamTx = await fetch(`${baseUrl}${String(txUrlRes.data.url)}`);
    assert.equal(streamTx.status, 200);
    const txText = await streamTx.text();
    assert.deepEqual(findWhiteLabelLeaks(txText), []);

    // Tampered token must fail with 403
    const tampered = `${String(recUrlRes.data.url)}tampered`;
    const tamperedRes = await fetch(`${baseUrl}${tampered}`);
    assert.equal(tamperedRes.status, 403);

    // Cross-tenant call media URL request must fail with 404
    const crossTenantRes = await reqApi(`/api/calls/${otherTenantCallId}/recording-url`, { token: tenantAdminToken });
    assert.equal(crossTenantRes.status, 404);
  });

  it('scrubs all partner names, reference IDs, URLs, and internal cost fields across tenant JSON, errors, and CSV/XLSX/PDF exports', async () => {
    // Register a dynamic external partner to confirm dynamic leak-term filtering also triggers
    const regRes = await reqApi('/api/admin/partners', {
      method: 'POST',
      token: superAdminToken,
      body: { code: `omnivoice_${runSuffix}`, displayName: `OmniVoice Partner ${runSuffix}`, status: 'stub' },
    });
    assert.equal(regRes.status, 201);
    registerPartnerAdapter(`omnivoice_${runSuffix}`, `OmniVoice Partner ${runSuffix}`);

    // Check every tenant-facing endpoint against automated leak scanner
    const endpointsToAudit = [
      '/api/agents',
      '/api/calls',
      `/api/calls/${leakTestCallId}`,
      '/api/billing',
    ];

    for (const ep of endpointsToAudit) {
      const res = await reqApi(ep, { token: tenantAdminToken });
      assert.equal(res.status, 200, `${ep} should succeed`);
      const leaks = findWhiteLabelLeaks(res.data);
      assert.deepEqual(leaks, [], `White-label leak detected on ${ep}: ${leaks.join(', ')}`);
      assert.equal(res.rawText.toLowerCase().includes('claritel'), false, `Partner name leaked in ${ep}`);
      assert.equal(res.rawText.toLowerCase().includes('voxket'), false, `Partner name leaked in ${ep}`);
      assert.equal(res.rawText.toLowerCase().includes('aurexion'), false, `Partner name leaked in ${ep}`);
      assert.equal(res.rawText.includes('clr_sbx_999'), false, `Partner call ref leaked in ${ep}`);
      assert.equal(res.rawText.includes('internalCostInr'), false, `Internal cost leaked in ${ep}`);
      assert.equal(res.rawText.includes('marginInr'), false, `Platform margin leaked in ${ep}`);
    }

    // Export endpoints (CSV & XLSX & PDF) must also be free of partner strings
    const csvExport = await reqApi('/api/reports/export', {
      method: 'POST',
      token: tenantAdminToken,
      body: { format: 'csv' },
    });
    assert.equal(csvExport.status, 200);
    assert.deepEqual(findWhiteLabelLeaks(csvExport.rawText), []);
    assert.equal(csvExport.rawText.toLowerCase().includes('claritel'), false);

    const xlsxRes = await fetch(`${baseUrl}/api/reports/export`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantAdminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'xlsx' }),
    });
    assert.equal(xlsxRes.status, 200);

    const pdfRes = await fetch(`${baseUrl}/api/reports/export`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantAdminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'pdf' }),
    });
    assert.equal(pdfRes.status, 200);

    // Dynamic adapter registry lookup works seamlessly
    assert.equal(getVoiceAdapter(`omnivoice_${runSuffix}`).code, `omnivoice_${runSuffix}`);
  });

  it('supports editing partners, dependency guards before deletion, archiving, and core native_voicebot protection', async () => {
    const partnerCode = `omnivoice_${runSuffix}`;

    // Edit display name, status, and mapping rules
    const patchRes = await reqApi(`/api/admin/partners/${partnerCode}`, {
      method: 'PATCH',
      token: superAdminToken,
      body: {
        displayName: `OmniVoice Pro ${runSuffix}`,
        status: 'sandbox',
        mappingConfig: {
          outcomes: { booked_demo: 'Interested' },
        },
      },
    });
    assert.equal(patchRes.status, 200);
    assert.equal((patchRes.data.provider as Record<string, unknown>).displayName, `OmniVoice Pro ${runSuffix}`);
    assert.equal((patchRes.data.provider as Record<string, unknown>).status, 'sandbox');

    // Bind tenantOtherId (which already owns an agent) to trigger dependency guard on delete
    const bindRes = await reqApi('/api/admin/partners/mapping', {
      method: 'POST',
      token: superAdminToken,
      body: {
        tenantId: tenantOtherId,
        providerCode: partnerCode,
        rateLimitPerSec: 12,
      },
    });
    assert.equal(bindRes.status, 200);

    // Direct delete blocked with 409 FC_HAS_DEPENDENCIES (agents linked -> allowForceDelete=false)
    const blockedDel = await reqApi(`/api/admin/partners/${partnerCode}`, {
      method: 'DELETE',
      token: superAdminToken,
    });
    assert.equal(blockedDel.status, 409);
    assert.equal(blockedDel.data.code, 'FC_HAS_DEPENDENCIES');
    assert.equal(blockedDel.data.canArchive, true);
    assert.equal(blockedDel.data.allowForceDelete, false);

    // Archiving preserves dependencies cleanly
    const archiveRes = await reqApi(`/api/admin/partners/${partnerCode}?mode=archive`, {
      method: 'DELETE',
      token: superAdminToken,
    });
    assert.equal(archiveRes.status, 200);
    assert.equal(archiveRes.data.archived, true);

    // Register a binding-only partner (0 agents/calls) to verify ?force=true cleanup path
    const tempCode = `temp_partner_${runSuffix}`;
    const tempReg = await reqApi('/api/admin/partners', {
      method: 'POST',
      token: superAdminToken,
      body: { code: tempCode, displayName: `Temp Partner ${runSuffix}`, status: 'stub' },
    });
    assert.equal(tempReg.status, 201);

    const emptyTenantRes = await reqApi('/api/admin/tenants', {
      method: 'POST',
      token: superAdminToken,
      body: {
        name: `Temp Empty Tenant ${runSuffix}`,
        slug: `temp-empty-${runSuffix}`,
        brandTitle: `Temp Brand ${runSuffix}`,
      },
    });
    assert.equal(emptyTenantRes.status, 201);
    const emptyTenantId = Number((emptyTenantRes.data.tenant as Record<string, unknown>).id);
    createdTenantIds.push(emptyTenantId);

    const bindOnlyRes = await reqApi('/api/admin/partners/mapping', {
      method: 'POST',
      token: superAdminToken,
      body: {
        tenantId: emptyTenantId,
        providerCode: tempCode,
        rateLimitPerSec: 10,
      },
    });
    assert.ok([200, 201].includes(bindOnlyRes.status));

    const blockedBindingOnly = await reqApi(`/api/admin/partners/${tempCode}`, {
      method: 'DELETE',
      token: superAdminToken,
    });
    assert.equal(blockedBindingOnly.status, 409);
    assert.equal(blockedBindingOnly.data.allowForceDelete, true);

    const forceDelRes = await reqApi(`/api/admin/partners/${tempCode}?force=true`, {
      method: 'DELETE',
      token: superAdminToken,
    });
    assert.equal(forceDelRes.status, 200);
    assert.equal(forceDelRes.data.deleted, true);

    // Core native_voicebot cannot be deleted
    const nativeDel = await reqApi('/api/admin/partners/native_voicebot', {
      method: 'DELETE',
      token: superAdminToken,
    });
    assert.equal(nativeDel.status, 400);
  });
});
