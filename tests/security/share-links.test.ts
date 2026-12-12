import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import { WebSocket } from 'ws';
import { db, pool } from '../../src/db/index.ts';
import {
  agentShareLinks,
  agents,
  auditLogs,
  callLogs,
  sessions,
  tenants,
  users,
  voiceProviders,
} from '../../src/db/schema.ts';
import { createApiApp } from '../../src/server/app.ts';
import { ensurePlatformSeeded } from '../../src/server/lib/bootstrap.ts';
import { decryptField, generateOpaqueToken, hashOpaqueToken } from '../../src/server/lib/crypto.ts';
import { normalizeEngineProfile } from '../../src/server/lib/voice-catalog.ts';
import { attachLiveVoiceWebSocket } from '../../src/server/lib/live-voice-ws.ts';
import { finalizePublicShareCallLog } from '../../src/server/lib/share-links.ts';

let server: http.Server;
let baseUrl = '';
let wsBaseUrl = '';
const runSuffix = crypto.randomBytes(4).toString('hex');

let testTenantId = 0;
let adminUserId = 0;
let adminToken = '';
let viewerUserId = 0;
let viewerToken = '';
let testAgentId = 0;

async function issueSession(userId: number, tenantId: number): Promise<string> {
  const rawToken = generateOpaqueToken('fc_sess_');
  const now = new Date();
  await db.insert(sessions).values({
    userId,
    tenantId,
    tokenHash: hashOpaqueToken(rawToken),
    authProvider: 'local',
    twoFactorVerified: true,
    ipAddress: '127.0.0.1',
    userAgent: 'share-links-test',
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

describe('Shareable No-Login Voice Agent Test Links', () => {
  before(async () => {
    await ensurePlatformSeeded();

    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    attachLiveVoiceWebSocket(server);
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

    const [t] = await db
      .insert(tenants)
      .values({
        slug: `share-tenant-${runSuffix}`,
        name: `Share Tenant ${runSuffix}`,
        brandTitle: `WhiteLabelVoice ${runSuffix}`,
        timezone: 'Asia/Kolkata',
      })
      .returning();
    testTenantId = t.id;

    const [adm] = await db
      .insert(users)
      .values({
        uid: `sl_adm_${runSuffix}`,
        email: `sl.adm.${runSuffix}@tenant.test`,
        name: 'Share Admin',
        systemRole: 'TENANT_ADMIN',
        tenantId: testTenantId,
        presetRole: 'CAMPAIGN_MANAGER',
        status: 'active',
      })
      .returning();
    adminUserId = adm.id;
    adminToken = await issueSession(adm.id, testTenantId);

    const [vwr] = await db
      .insert(users)
      .values({
        uid: `sl_vwr_${runSuffix}`,
        email: `sl.vwr.${runSuffix}@tenant.test`,
        name: 'Share Viewer',
        systemRole: 'TENANT_USER',
        tenantId: testTenantId,
        presetRole: 'VIEWER',
        status: 'active',
      })
      .returning();
    viewerUserId = vwr.id;
    viewerToken = await issueSession(vwr.id, testTenantId);

    const [provider] = await db.select().from(voiceProviders).limit(1);
    assert.ok(provider);

    const [ag] = await db
      .insert(agents)
      .values({
        tenantId: testTenantId,
        providerId: provider.id,
        name: `Onboarding Advisor ${runSuffix}`,
        voiceLabel: 'Kore (Warm Neutral)',
        language: 'en-IN / hi-IN',
        firstMessage: 'Hello, welcome to your onboarding voice check.',
        activePromptText: 'TOP_SECRET_SYSTEM_PROMPT_DO_NOT_LEAK_TO_PUBLIC',
      })
      .returning();
    testAgentId = ag.id;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const userIds = [adminUserId, viewerUserId].filter((id) => id > 0);
    if (userIds.length > 0) {
      await db.delete(auditLogs).where(inArray(auditLogs.actorUserId, userIds));
    }
    if (testTenantId) await db.delete(tenants).where(eq(tenants.id, testTenantId));
    if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds));
    await pool.end();
  });

  it('enforces RBAC on share-link creation and hides prompts/passcodeHash on public resolve', async () => {
    const viewerDenied = await reqJson(`/api/agents/${testAgentId}/share-links`, {
      method: 'POST',
      token: viewerToken,
      body: { label: 'Unauthorized Link' },
    });
    assert.equal(viewerDenied.status, 403);

    const created = await reqJson(`/api/agents/${testAgentId}/share-links`, {
      method: 'POST',
      token: adminToken,
      body: {
        label: 'Client UAT Demo',
        expiresInHours: 48,
        maxCalls: 2,
        passcode: 'demo2026',
      },
    });
    assert.equal(created.status, 201);
    const link = created.data.link as Record<string, unknown>;
    assert.ok(typeof link.shareToken === 'string' && link.shareToken.length >= 16);
    assert.equal(link.hasPasscode, true);
    assert.equal(link.maxCalls, 2);
    assert.equal('passcodeHash' in link, false);

    // Public resolve requires zero auth and strictly hides internal system prompt
    const pub = await reqJson(`/api/public/share/${link.shareToken}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.data.status, 'active');
    const serialized = JSON.stringify(pub.data);
    assert.ok(!serialized.includes('TOP_SECRET_SYSTEM_PROMPT_DO_NOT_LEAK_TO_PUBLIC'));
    assert.equal((pub.data.theme as Record<string, unknown>).productName, `WhiteLabelVoice ${runSuffix}`);
    assert.equal((pub.data.link as Record<string, unknown>).requiresPasscode, true);
  });

  it('verifies passcode, enforces maxCalls atomically, logs non-billable call, and handles revocation', async () => {
    const created = await reqJson(`/api/agents/${testAgentId}/share-links`, {
      method: 'POST',
      token: adminToken,
      body: {
        label: 'Quota Cap Link',
        expiresInHours: 24,
        maxCalls: 1,
        passcode: 'pass9999',
      },
    });
    assert.equal(created.status, 201);
    const link = created.data.link as { id: number; shareToken: string };

    // Cannot start call before passcode verification
    const blockedNoPass = await reqJson(`/api/public/share/${link.shareToken}/session`, {
      method: 'POST',
      body: { testerName: 'Aarav' },
    });
    assert.equal(blockedNoPass.status, 401);

    // Wrong passcode rejected
    const badPass = await reqJson(`/api/public/share/${link.shareToken}/verify`, {
      method: 'POST',
      body: { passcode: 'wrong' },
    });
    assert.equal(badPass.status, 401);

    // Correct passcode unlocks token
    const goodPass = await reqJson(`/api/public/share/${link.shareToken}/verify`, {
      method: 'POST',
      body: { passcode: 'pass9999' },
    });
    assert.equal(goodPass.status, 200);
    const unlockToken = goodPass.data.unlockToken as string;
    assert.ok(unlockToken);

    // First session succeeds (maxCalls = 1)
    const firstCall = await reqJson(`/api/public/share/${link.shareToken}/session`, {
      method: 'POST',
      body: { unlockToken, testerName: 'Neha Verma' },
    });
    assert.equal(firstCall.status, 201);
    const callId = Number(firstCall.data.callId);
    const wsTicket = String(firstCall.data.wsTicket);
    assert.ok(callId > 0);
    assert.equal(firstCall.data.remainingCalls, 0);
    assert.equal(firstCall.data.isTestCall, true);
    assert.equal(firstCall.data.excludedFromBilling, true);

    // Second session exceeds maxCalls = 1 -> 403
    const secondCall = await reqJson(`/api/public/share/${link.shareToken}/session`, {
      method: 'POST',
      body: { unlockToken, testerName: 'Neha Verma' },
    });
    assert.equal(secondCall.status, 403);

    // Finalize transcript + WAV recording & submit optional feedback
    const fakeWav = Buffer.concat([Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt '), Buffer.alloc(32, 0)]);
    await finalizePublicShareCallLog({
      callId,
      tenantId: testTenantId,
      durationSec: 45,
      transcript: [
        { speaker: 'agent', text: 'வணக்கம்! நாங்கள் காவேரி Hospital இருந்து call பண்றோம்.', atSec: 1 },
        { speaker: 'customer', text: 'ஆமாம், சொல்லுங்க.', atSec: 12 },
      ],
      recordingAudioBase64: fakeWav.toString('base64'),
      recordingMime: 'audio/wav',
    });

    const fb = await reqJson(`/api/public/share/${link.shareToken}/calls/${callId}/feedback`, {
      method: 'POST',
      body: { testerName: 'Neha Verma', rating: 5, comment: 'Crisp voice and fast replies.' },
    });
    assert.equal(fb.status, 200);

    const [savedCall] = await db.select().from(callLogs).where(eq(callLogs.id, callId)).limit(1);
    assert.ok(savedCall);
    assert.equal(savedCall.isTestCall, true);
    assert.equal(savedCall.billableSec, 0);
    assert.equal(savedCall.tenantChargeInr, '0.0000');
    assert.equal(savedCall.leadName, 'Neha Verma (Shared Web Test)');
    assert.equal((savedCall.extractedVarsJson as Record<string, unknown>).testerRating, 5);
    assert.ok(decryptField(savedCall.transcriptEnc).includes('காவேரி'));

    // Verify Call Records WebRTC channel surfaces the shared link call & audio while billing/telephony exclude it
    const webrtcRes = await reqJson('/api/calls?channel=webrtc', { token: adminToken });
    assert.equal(webrtcRes.status, 200);
    const webrtcCalls = webrtcRes.data.calls as Array<Record<string, unknown>>;
    const surfaced = webrtcCalls.find((c) => Number(c.id) === callId);
    assert.ok(surfaced, 'Share-link call should appear in /api/calls?channel=webrtc');
    assert.equal(surfaced.channel, 'webrtc');
    assert.equal(surfaced.isTestCall, true);
    assert.equal(surfaced.billableSec, 0);
    assert.equal(surfaced.recordingAvailable, true);

    const telephonyRes = await reqJson('/api/calls?channel=telephony', { token: adminToken });
    assert.equal(telephonyRes.status, 200);
    assert.equal((telephonyRes.data.calls as Array<Record<string, unknown>>).some((c) => Number(c.id) === callId), false);

    const defaultCallsRes = await reqJson('/api/calls', { token: adminToken });
    assert.equal(defaultCallsRes.status, 200);
    assert.equal((defaultCallsRes.data.calls as Array<Record<string, unknown>>).some((c) => Number(c.id) === callId), false);

    const billingRes = await reqJson('/api/billing', { token: adminToken });
    assert.equal(billingRes.status, 200);
    assert.equal(Number(billingRes.data.totalCalls || 0), 0);

    const detailRes = await reqJson(`/api/calls/${callId}`, { token: adminToken });
    assert.equal(detailRes.status, 200);
    const detailCall = detailRes.data.call as Record<string, unknown>;
    assert.equal(detailCall.channel, 'webrtc');
    assert.equal(detailCall.recordingAvailable, true);
    assert.ok(Array.isArray(detailCall.transcript));
    assert.ok(Array.isArray(detailCall.history));

    const recUrlRes = await reqJson(`/api/calls/${callId}/recording-url`, { token: adminToken });
    assert.equal(recUrlRes.status, 200);
    assert.ok(String(recUrlRes.data.url).startsWith('/api/media/signed/'));

    // Verify Tamil locale resolution for Native Engine
    const tamilProfile = normalizeEngineProfile({}, 'Tamil');
    assert.equal(tamilProfile.languageCode, 'ta-IN');

    // Reject forged/missing WebSocket ticket on /ws/share-test
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`${wsBaseUrl}/ws/share-test?ticket=forged.token`);
          ws.on('open', () => resolve());
          ws.on('error', (err) => reject(err));
          ws.on('unexpected-response', () => reject(new Error('401 Unauthorized')));
        })
    );
    assert.ok(wsTicket.includes('.'));

    // Create another link and revoke it immediately
    const openLinkRes = await reqJson(`/api/agents/${testAgentId}/share-links`, {
      method: 'POST',
      token: adminToken,
      body: { label: 'Revokable Link' },
    });
    assert.equal(openLinkRes.status, 201);
    const openLink = openLinkRes.data.link as { id: number; shareToken: string };

    const revokedRes = await reqJson(`/api/agents/${testAgentId}/share-links/${openLink.id}`, {
      method: 'DELETE',
      token: adminToken,
    });
    assert.equal(revokedRes.status, 200);
    assert.equal((revokedRes.data.link as Record<string, unknown>).status, 'revoked');

    const [rowAfter] = await db
      .select()
      .from(agentShareLinks)
      .where(eq(agentShareLinks.id, openLink.id))
      .limit(1);
    assert.ok(rowAfter.revokedAt);

    const blockedAfterRevoke = await reqJson(`/api/public/share/${openLink.shareToken}/session`, {
      method: 'POST',
      body: {},
    });
    assert.equal(blockedAfterRevoke.status, 403);
  });
});
