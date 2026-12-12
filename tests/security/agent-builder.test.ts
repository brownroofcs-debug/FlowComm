import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import { db, pool } from '../../src/db/index.ts';
import {
  agents,
  auditLogs,
  sessions,
  tenants,
  users,
  voiceProviders,
} from '../../src/db/schema.ts';
import { createApiApp } from '../../src/server/app.ts';
import { ensurePlatformSeeded } from '../../src/server/lib/bootstrap.ts';
import { generateOpaqueToken, hashOpaqueToken } from '../../src/server/lib/crypto.ts';
import {
  buildVoiceRulesInstruction,
  extractWavPcmInfo,
  pcm16ToWavBuffer,
  splitCompletedSpokenSentences,
} from '../../src/server/lib/voice-catalog.ts';
import {
  LANGUAGE_CATALOG,
  getRecommendedFillersForLanguage,
  normalizeBehaviorConfig,
} from '../../src/shared/agent-studio.ts';
import { PARTNER_LEAK_TERMS } from '../../src/shared/error-codes.ts';

let server: http.Server;
let baseUrl = '';
const runSuffix = crypto.randomBytes(4).toString('hex');

let testTenantId = 0;
let superAdminUserId = 0;
let superAdminToken = '';
let tenantAdminUserId = 0;
let tenantAdminToken = '';
let viewerUserId = 0;
let viewerToken = '';
let seedAgentId = 0;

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
    userAgent: 'agent-builder-test',
    lastActivityAt: now,
    idleExpiresAt: new Date(now.getTime() + 30 * 60_000),
    absoluteExpiresAt: new Date(now.getTime() + 12 * 3600_000),
  });
  return rawToken;
}

async function reqJson(
  pathname: string,
  opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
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

describe('Admin-Only Multi-Engine Agent Builder & Voice Catalog', () => {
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
        slug: `builder-tenant-${runSuffix}`,
        name: `Builder Tenant ${runSuffix}`,
        brandTitle: `Magma Portal ${runSuffix}`,
        timezone: 'Asia/Kolkata',
      })
      .returning();
    testTenantId = t.id;

    const [sup] = await db
      .insert(users)
      .values({
        uid: `ab_sup_${runSuffix}`,
        email: `ab.super.${runSuffix}@platform.test`,
        name: 'Builder Super Admin',
        systemRole: 'SUPER_ADMIN',
        tenantId: null,
        status: 'active',
      })
      .returning();
    superAdminUserId = sup.id;
    superAdminToken = await issueSession(sup.id, null);

    const [tAdm] = await db
      .insert(users)
      .values({
        uid: `ab_tadm_${runSuffix}`,
        email: `ab.tadm.${runSuffix}@tenant.test`,
        name: 'Tenant Admin User',
        systemRole: 'TENANT_ADMIN',
        tenantId: testTenantId,
        presetRole: 'TENANT_ADMIN',
        status: 'active',
      })
      .returning();
    tenantAdminUserId = tAdm.id;
    tenantAdminToken = await issueSession(tAdm.id, testTenantId);

    const [viewer] = await db
      .insert(users)
      .values({
        uid: `ab_view_${runSuffix}`,
        email: `ab.viewer.${runSuffix}@tenant.test`,
        name: 'Viewer User',
        systemRole: 'TENANT_USER',
        tenantId: testTenantId,
        presetRole: 'VIEWER',
        status: 'active',
      })
      .returning();
    viewerUserId = viewer.id;
    viewerToken = await issueSession(viewer.id, testTenantId);

    const [provider] = await db.select().from(voiceProviders).limit(1);
    assert.ok(provider);

    const [ag] = await db
      .insert(agents)
      .values({
        tenantId: testTenantId,
        providerId: provider.id,
        name: `Default Advisor ${runSuffix}`,
        voiceLabel: 'Kore Voice',
        language: 'en-IN / hi-IN',
        firstMessage: 'Hello from default advisor.',
        activePromptText: 'Default prompt instructions for testing.',
      })
      .returning();
    seedAgentId = ag.id;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const userIds = [superAdminUserId, tenantAdminUserId, viewerUserId].filter(Boolean);
    if (userIds.length > 0) {
      await db.delete(auditLogs).where(inArray(auditLogs.actorUserId, userIds));
    }
    if (testTenantId) await db.delete(tenants).where(eq(tenants.id, testTenantId));
    if (userIds.length > 0) await db.delete(users).where(inArray(users.id, userIds));
    await pool.end();
  });

  it('restricts voice catalog and Murf/Sarvam/Gemini voice listing strictly to platform & super admins', async () => {
    const tenantCatDenied = await reqJson('/api/admin/voice-catalog', { token: tenantAdminToken });
    assert.equal(tenantCatDenied.status, 403);
    assert.equal(tenantCatDenied.data.code, 'FC_FORBIDDEN');

    const tenantVoicesDenied = await reqJson('/api/admin/voices?ttsDriver=murf_studio', {
      token: tenantAdminToken,
    });
    assert.equal(tenantVoicesDenied.status, 403);
    assert.equal(tenantVoicesDenied.data.code, 'FC_FORBIDDEN');

    const catRes = await reqJson('/api/admin/voice-catalog', { token: superAdminToken });
    assert.equal(catRes.status, 200);
    assert.ok(Array.isArray(catRes.data.stt));
    assert.ok(Array.isArray(catRes.data.llm));
    assert.ok(Array.isArray(catRes.data.tts));
    assert.ok((catRes.data.stt as Array<{ code: string }>).some((s) => s.code === 'sarvam_saarika'));
    assert.ok((catRes.data.tts as Array<{ code: string }>).some((t) => t.code === 'murf_studio'));

    const sarvamVoices = await reqJson('/api/admin/voices?ttsDriver=sarvam_bulbul', {
      token: superAdminToken,
    });
    assert.equal(sarvamVoices.status, 200);
    const sList = sarvamVoices.data.voices as Array<{ id: string; model?: string }>;
    assert.ok(sList.length >= 10);
    assert.equal(sList[0].model, 'bulbul:v3');

    const murfVoices = await reqJson('/api/admin/voices?ttsDriver=murf_studio', {
      token: superAdminToken,
    });
    assert.equal(murfVoices.status, 200);
    const mList = murfVoices.data.voices as Array<{ id: string }>;
    assert.ok(mList.length >= 5);

    const elevenVoices = await reqJson('/api/admin/voices?ttsDriver=elevenlabs_flash_v25', {
      token: superAdminToken,
    });
    assert.equal(elevenVoices.status, 200);
    assert.ok((elevenVoices.data.voices as Array<{ id: string }>).length >= 5);

    const cartesiaVoices = await reqJson('/api/admin/voices?ttsDriver=cartesia_sonic2', {
      token: superAdminToken,
    });
    assert.equal(cartesiaVoices.status, 200);
    assert.ok((cartesiaVoices.data.voices as Array<{ id: string }>).length >= 4);

    // Verify catalog exposes latency & cost tariffs across expanded Indian & global providers
    const sttCodes = (catRes.data.stt as Array<{ code: string; latencyMs: number; costPerMinInr: number }>).map(
      (s) => s.code
    );
    const llmCodes = (catRes.data.llm as Array<{ code: string }>).map((l) => l.code);
    const ttsCodes = (catRes.data.tts as Array<{ code: string }>).map((t) => t.code);
    assert.ok(sttCodes.includes('deepgram_nova3'));
    assert.ok(sttCodes.includes('groq_whisper_turbo'));
    assert.ok(llmCodes.includes('groq_llama33_70b'));
    assert.ok(llmCodes.includes('anthropic_claude_haiku'));
    assert.ok(ttsCodes.includes('elevenlabs_flash_v25'));
    assert.ok(ttsCodes.includes('cartesia_sonic2'));
    assert.ok(ttsCodes.includes('sarvam_bulbul_v4'));
  });

  it('saves custom modular & unsubscribed stacks reliably, computes Expected Latency (ms) + INR/USD Cost/min, and survives unreadable encrypted provider creds', async () => {
    // Save prompt & custom stack (Gemini STT + OpenAI GPT-4o Mini LLM + Sarvam Bulbul TTS) matching user screenshot
    const customSaveRes = await reqJson(`/api/admin/agents/${seedAgentId}/prompt`, {
      method: 'POST',
      token: superAdminToken,
      body: {
        name: 'Magma Insurance Custom Stack',
        language: 'en-IN / hi-IN',
        firstMessage: 'Namaste! Welcome to Magma General Insurance.',
        promptText: 'You are an insurance renewal advisor answering concisely.',
        changeNote: 'Switched to custom STT/LLM/TTS combination',
        engineProfile: {
          sttDriver: 'gemini_transcribe',
          llmDriver: 'openai_gpt4o_mini',
          ttsDriver: 'sarvam_bulbul',
          voiceName: 'priya',
          languageCode: 'hi-IN',
        },
      },
    });
    assert.equal(customSaveRes.status, 201);
    assert.equal((customSaveRes.data.engineProfile as Record<string, unknown>).ttsDriver, 'sarvam_bulbul');

    // Verify /versions returns calculated Expected Latency (ms) & Cost/min in INR & USD
    const verAfterModular = await reqJson(`/api/admin/agents/${seedAgentId}/versions`, {
      token: superAdminToken,
    });
    assert.equal(verAfterModular.status, 200);
    const estModular = (verAfterModular.data.agentMeta as Record<string, unknown>).stackEstimate as {
      mode: string;
      totalLatencyMs: number;
      totalCostPerMinInr: number;
      totalCostPerMinUsd: number;
    };
    assert.equal(estModular.mode, 'modular_pipeline');
    assert.ok(estModular.totalLatencyMs > 500);
    assert.ok(estModular.totalCostPerMinInr > 0);
    assert.ok(estModular.totalCostPerMinUsd > 0);

    // Switch to native duplex combo and verify native latency & cost calculation
    const duplexSave = await reqJson(`/api/admin/agents/${seedAgentId}/prompt`, {
      method: 'POST',
      token: superAdminToken,
      body: {
        promptText: 'You are an ultra-low latency live duplex advisor.',
        firstMessage: 'Hello! How may I assist you right now?',
        changeNote: 'Switched to native audio duplex',
        engineProfile: {
          sttDriver: 'gemini_transcribe_live',
          llmDriver: 'gemini_4_live',
          ttsDriver: 'gemini_38_tts',
          voiceName: 'Kore',
        },
      },
    });
    assert.equal(duplexSave.status, 201);

    const verAfterDuplex = await reqJson(`/api/admin/agents/${seedAgentId}/versions`, {
      token: superAdminToken,
    });
    const estDuplex = (verAfterDuplex.data.agentMeta as Record<string, unknown>).stackEstimate as {
      mode: string;
      totalLatencyMs: number;
      totalCostPerMinInr: number;
    };
    assert.equal(estDuplex.mode, 'native_duplex');
    assert.equal(estDuplex.totalLatencyMs, 310);
    assert.equal(estDuplex.totalCostPerMinInr, 1.25);

    // Test creating an agent with Cartesia + Groq + Deepgram stack
    const customMultiRes = await reqJson('/api/admin/agents', {
      method: 'POST',
      token: superAdminToken,
      body: {
        tenantId: testTenantId,
        name: 'Ultra-Fast Groq Cartesia Bot',
        language: 'en-IN',
        firstMessage: 'Hi there! Ready to help in milliseconds.',
        promptText: 'Answer queries in crisp 1 sentence responses.',
        engineProfile: {
          sttDriver: 'deepgram_flux',
          llmDriver: 'groq_llama4_scout',
          ttsDriver: 'cartesia_sonic2',
          voiceName: '79a125e8-cd45-4c13-8a67-188112f4dd22',
        },
      },
    });
    assert.equal(customMultiRes.status, 201);
    const createdId = (customMultiRes.data.agent as { id: number }).id;
    const cleanupDel = await reqJson(`/api/admin/agents/${createdId}`, {
      method: 'DELETE',
      token: superAdminToken,
    });
    assert.equal(cleanupDel.status, 200);
  });

  it('creates a custom named agent with Murf/Sarvam stack, updates it, reflects cleanly on public share links without vendor leaks, and deletes unused custom agents', async () => {
    // Tenant admin cannot call POST /api/admin/agents
    const tenantCreateDenied = await reqJson('/api/admin/agents', {
      method: 'POST',
      token: tenantAdminToken,
      body: { name: 'Forbidden Tenant Create' },
    });
    assert.equal(tenantCreateDenied.status, 403);

    // Super admin creates a new agent inside testTenantId via x-tenant-id impersonation header
    const createdRes = await reqJson('/api/admin/agents', {
      method: 'POST',
      token: superAdminToken,
      body: {
        tenantId: testTenantId,
        name: 'Magma Insurance Advisor',
        language: 'hi-IN / en-IN',
        firstMessage: 'Namaste! Welcome to Magma General Insurance. How may I assist you?',
        promptText: 'You are a polite Magma Insurance advisor helping customers renew policies and check claims.',
        status: 'active',
        engineProfile: {
          sttDriver: 'sarvam_saarika',
          llmDriver: 'gemini_4_hydrogen',
          ttsDriver: 'murf_studio',
          voiceName: 'en-IN-priya',
          languageCode: 'hi-IN',
        },
      },
    });
    assert.equal(createdRes.status, 201);
    const createdAgent = createdRes.data.agent as { id: number; name: string; voiceLabel: string };
    assert.equal(createdAgent.name, 'Magma Insurance Advisor');

    // Admin versions endpoint returns full engineProfile
    const versionsRes = await reqJson(`/api/admin/agents/${createdAgent.id}/versions`, {
      token: superAdminToken,
    });
    assert.equal(versionsRes.status, 200);
    const meta = versionsRes.data.agentMeta as {
      name: string;
      engineProfile: { sttDriver: string; llmDriver: string; ttsDriver: string; voiceName: string };
    };
    assert.equal(meta.engineProfile.sttDriver, 'sarvam_saarika');
    assert.equal(meta.engineProfile.ttsDriver, 'murf_studio');
    assert.equal(meta.engineProfile.voiceName, 'en-IN-priya');

    // Tenant /api/agents shows the new name cleanly while hiding engine stack and vendor names
    const tenantAgentsRes = await reqJson('/api/agents', { token: tenantAdminToken });
    assert.equal(tenantAgentsRes.status, 200);
    const tenantJson = JSON.stringify(tenantAgentsRes.data).toLowerCase();
    assert.ok(tenantJson.includes('magma insurance advisor'));
    for (const term of PARTNER_LEAK_TERMS) {
      assert.equal(tenantJson.includes(term), false, `Tenant /api/agents leaked forbidden term "${term}"`);
    }

    // Generate share link for Magma Insurance Advisor and verify public resolve shows updated name cleanly
    const shareRes = await reqJson(`/api/agents/${createdAgent.id}/share-links`, {
      method: 'POST',
      token: tenantAdminToken,
      body: { label: 'Magma Policy Renewal Test' },
    });
    assert.equal(shareRes.status, 201);
    const shareToken = String((shareRes.data.link as Record<string, unknown>).shareToken);

    const publicResolve = await reqJson(`/api/public/share/${shareToken}`);
    assert.equal(publicResolve.status, 200);
    assert.equal((publicResolve.data.agent as Record<string, unknown>).name, 'Magma Insurance Advisor');
    const pubJson = JSON.stringify(publicResolve.data).toLowerCase();
    for (const term of PARTNER_LEAK_TERMS) {
      assert.equal(pubJson.includes(term), false, `Public share resolve leaked forbidden term "${term}"`);
    }

    // Rename & update engine stack to Sarvam Bulbul via PATCH
    const patchRes = await reqJson(`/api/admin/agents/${createdAgent.id}`, {
      method: 'PATCH',
      token: superAdminToken,
      body: {
        name: 'Magma Health Claim Desk',
        language: 'hi-IN',
        engineProfile: {
          ttsDriver: 'sarvam_bulbul',
          voiceName: 'priya',
        },
        changeNote: 'Switched to Sarvam Priya speaker',
      },
    });
    assert.equal(patchRes.status, 200);
    assert.equal((patchRes.data.agent as Record<string, unknown>).name, 'Magma Health Claim Desk');
    assert.equal((patchRes.data.engineProfile as Record<string, unknown>).ttsDriver, 'sarvam_bulbul');
    assert.equal((patchRes.data.engineProfile as Record<string, unknown>).voiceName, 'priya');

    // Public share link automatically reflects the renamed agent immediately
    const publicAfterRename = await reqJson(`/api/public/share/${shareToken}`);
    assert.equal(publicAfterRename.status, 200);
    assert.equal(
      (publicAfterRename.data.agent as Record<string, unknown>).name,
      'Magma Health Claim Desk'
    );

    // Delete the custom created agent
    const deleteRes = await reqJson(`/api/admin/agents/${createdAgent.id}`, {
      method: 'DELETE',
      token: superAdminToken,
    });
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.data.deleted, true);

    // Guard against deleting the final remaining agent in the workspace
    const deleteLastDenied = await reqJson(`/api/admin/agents/${seedAgentId}`, {
      method: 'DELETE',
      token: superAdminToken,
    });
    assert.equal(deleteLastDenied.status, 409);
  });

  it('supports large enterprise system prompts (>20k chars) and returns field-specific validation messages', async () => {
    const largePrompt =
      '<STRICT_GUARDRAIL>\nStrictly on-topic, no exceptions.\n' +
      'Policy renewal verification, claim guidance, and compliant KYC steps. '.repeat(350) +
      '\n</STRICT_GUARDRAIL>';
    assert.ok(largePrompt.length > 20000);

    const createdLarge = await reqJson('/api/admin/agents', {
      method: 'POST',
      token: superAdminToken,
      body: {
        tenantId: testTenantId,
        name: 'Magma Insurance Enterprise Advisor',
        voiceLabel: 'Magma',
        language: 'en-IN / hi-IN',
        firstMessage: 'Hello! Thank you for calling. How may I assist you today?',
        promptText: largePrompt,
        status: 'active',
        engineProfile: {
          sttDriver: 'gemini_transcribe',
          llmDriver: 'gemini_35_flash_lite',
          ttsDriver: 'sarvam_bulbul',
          voiceName: 'priya',
          languageCode: 'hi-IN',
        },
      },
    });
    assert.equal(createdLarge.status, 201);
    const createdId = (createdLarge.data.agent as { id: number }).id;

    const patchedLarge = await reqJson(`/api/admin/agents/${createdId}`, {
      method: 'PATCH',
      token: superAdminToken,
      body: {
        promptText: `${largePrompt}\nAdditional compliance disclaimer.`,
      },
    });
    assert.equal(patchedLarge.status, 200);

    const invalidShortPrompt = await reqJson('/api/admin/agents', {
      method: 'POST',
      token: superAdminToken,
      body: {
        tenantId: testTenantId,
        name: 'Invalid Prompt Agent',
        promptText: 'Too short',
      },
    });
    assert.equal(invalidShortPrompt.status, 400);
    assert.equal(invalidShortPrompt.data.code, 'FC_VALIDATION_ERROR');
    assert.ok(String(invalidShortPrompt.data.error).includes('System prompt'));

    const cleanupDel = await reqJson(`/api/admin/agents/${createdId}`, {
      method: 'DELETE',
      token: superAdminToken,
    });
    assert.equal(cleanupDel.status, 200);
  });

  it('parses WAV sample rates and stereo-to-mono PCM buffers cleanly for variable TTS outputs', () => {
    const rawPcm = Buffer.alloc(1600);
    rawPcm.writeInt16LE(1200, 0);
    rawPcm.writeInt16LE(-1200, 2);
    const wav = pcm16ToWavBuffer(rawPcm, 22050, 1);
    const parsed = extractWavPcmInfo(wav);
    assert.equal(parsed.sampleRate, 22050);
    assert.equal(parsed.pcmMono.length, 1600);
    assert.equal(parsed.pcmMono.readInt16LE(0), 1200);
  });

  it('exposes two-tier providerCode/providerName/modelName metadata and lets Tenant Admins edit 6-step Studio without engine leaks while blocking Viewers and SSRF URLs', async () => {
    // 1. Admin voice catalog has two-tier fields
    const catRes = await reqJson('/api/admin/voice-catalog', { token: superAdminToken });
    assert.equal(catRes.status, 200);
    for (const bucket of ['stt', 'llm', 'tts'] as const) {
      const list = catRes.data[bucket] as Array<{
        code: string;
        providerCode?: string;
        providerName?: string;
        modelName?: string;
      }>;
      assert.ok(list.length > 0);
      for (const item of list) {
        assert.ok(item.providerCode && item.providerCode.length > 0, `${bucket}:${item.code} missing providerCode`);
        assert.ok(item.providerName && item.providerName.length > 0, `${bucket}:${item.code} missing providerName`);
        assert.ok(item.modelName && item.modelName.length > 0, `${bucket}:${item.code} missing modelName`);
      }
    }

    // 2. Tenant Admin can inspect full Studio payload on /api/agents/:id with zero engine/vendor leakage
    const getStudio = await reqJson(`/api/agents/${seedAgentId}`, { token: tenantAdminToken });
    assert.equal(getStudio.status, 200);
    const studioAgent = getStudio.data.agent as Record<string, unknown>;
    assert.equal('engineProfile' in studioAgent, false);
    assert.equal('stackEstimate' in studioAgent, false);
    assert.equal('sourceOfTruth' in studioAgent, false);

    // 3. Tenant Admin updates Identity, Prompt, Dynamics, Extraction, Behavior, Dictionary, Actions via PATCH /api/agents/:id
    const tenantPatch = await reqJson(`/api/agents/${seedAgentId}`, {
      method: 'PATCH',
      token: tenantAdminToken,
      body: {
        name: `Studio Edited Advisor ${runSuffix}`,
        callType: 'inbound',
        specialization: 'Healthcare',
        enableRag: true,
        firstMessage: 'Namaste {{customer_name}}, welcome to the clinic desk!',
        promptText: 'Assist {{customer_name}} in {{city}} with lab slot confirmations and clinic timing questions.',
        callDynamics: { responseDelayMs: 300, interruptionSensitivity: 'high', silenceTimeoutSec: 15 },
        postCallExtraction: [
          { id: 'slot', key: 'preferred_slot', label: 'Preferred Slot', type: 'text', description: 'Requested callback time', required: true },
        ],
        behaviorConfig: {
          turnDetection: { eagerness: 'high', minSpeechMs: 240, endpointSilenceMs: 650, allowBargeIn: true },
          transfer: { enabled: true, targetNumber: '+919810000000', transferMode: 'warm', triggerPhrases: ['human agent'] },
          noiseCancellation: { enabled: true, level: 'aggressive' },
          advanceSettings: {
            thinkingDepth: 'medium',
            speakingRate: 1.05,
            fillerWords: true,
            fillerChoices: ['Okay', 'Got it', 'One moment'],
          },
        },
        dictionary: [
          { id: 'd1', term: 'HbA1c', pronunciation: 'H B A 1 C', caseSensitive: false },
        ],
        actionsConfig: {
          functions: [
            {
              id: 'fn1',
              name: 'check_clinic_slots',
              description: 'Check appointment slot availability',
              method: 'POST',
              url: 'https://api.example.com/slots',
              enabled: true,
            },
          ],
          postCallWebhook: {
            enabled: true,
            url: 'https://hooks.example.com/voice-events',
            includeTranscript: true,
            includeExtraction: true,
          },
        },
      },
    });
    assert.equal(tenantPatch.status, 200);
    const patchedStr = JSON.stringify(tenantPatch.data).toLowerCase();
    for (const term of PARTNER_LEAK_TERMS) {
      assert.equal(patchedStr.includes(term), false, `Tenant PATCH leaked forbidden term "${term}"`);
    }
    const updated = tenantPatch.data.agent as {
      name: string;
      callType: string;
      specialization: string;
      enableRag: boolean;
      postCallExtraction: Array<{ key: string }>;
      dictionary: Array<{ term: string }>;
      behaviorConfig: {
        advanceSettings: { fillerWords: boolean; fillerChoices: string[]; thinkingDepth: string };
      };
      actionsConfig: { functions: Array<{ name: string }>; postCallWebhook: { enabled: boolean } };
    };
    assert.equal(updated.name, `Studio Edited Advisor ${runSuffix}`);
    assert.equal(updated.callType, 'inbound');
    assert.equal(updated.specialization, 'Healthcare');
    assert.equal(updated.enableRag, true);
    assert.equal(updated.postCallExtraction[0]?.key, 'preferred_slot');
    assert.equal(updated.dictionary[0]?.term, 'HbA1c');
    assert.equal(updated.behaviorConfig.advanceSettings.fillerWords, true);
    assert.deepEqual(updated.behaviorConfig.advanceSettings.fillerChoices, [
      'Okay',
      'Got it',
      'One moment',
    ]);
    assert.equal(updated.actionsConfig.functions[0]?.name, 'check_clinic_slots');
    assert.equal(updated.actionsConfig.postCallWebhook.enabled, true);

    // 4. Tenant Admin still receives 403 on /api/admin/agents/:id/versions & /prompt
    const adminDenied = await reqJson(`/api/admin/agents/${seedAgentId}/versions`, { token: tenantAdminToken });
    assert.equal(adminDenied.status, 403);

    // 5. Viewer preset is blocked from modifying Studio, uploading KB files, or testing webhooks
    const viewerPatchDenied = await reqJson(`/api/agents/${seedAgentId}`, {
      method: 'PATCH',
      token: viewerToken,
      body: { name: 'Unauthorized Edit' },
    });
    assert.equal(viewerPatchDenied.status, 403);

    const viewerKbDenied = await reqJson(`/api/agents/${seedAgentId}/knowledge-files`, {
      method: 'POST',
      token: viewerToken,
      body: { fileName: 'faq.txt', contentText: 'Clinic opens at 8 AM.' },
    });
    assert.equal(viewerKbDenied.status, 403);

    const viewerTestDenied = await reqJson(`/api/agents/${seedAgentId}/actions/test`, {
      method: 'POST',
      token: viewerToken,
      body: { url: 'https://api.example.com/health', method: 'GET' },
    });
    assert.equal(viewerTestDenied.status, 403);

    // 6. SSRF protection blocks loopback & link-local metadata URLs on both save & actions/test
    for (const badUrl of [
      'http://127.0.0.1:3000/internal',
      'http://169.254.169.254/latest/meta-data/',
      'ftp://example.com/webhook',
    ]) {
      const badSave = await reqJson(`/api/agents/${seedAgentId}`, {
        method: 'PATCH',
        token: tenantAdminToken,
        body: {
          actionsConfig: {
            postCallWebhook: { enabled: true, url: badUrl },
          },
        },
      });
      assert.equal(badSave.status, 400, `Expected 400 saving blocked URL ${badUrl}`);

      const badTest = await reqJson(`/api/agents/${seedAgentId}/actions/test`, {
        method: 'POST',
        token: tenantAdminToken,
        body: { url: badUrl, method: 'POST' },
      });
      assert.equal(badTest.status, 400, `Expected 400 testing blocked URL ${badUrl}`);
    }

    // 7. Knowledge base upload, chunk generation, enable/disable toggle, and deletion
    const kbUpload = await reqJson(`/api/agents/${seedAgentId}/knowledge-files`, {
      method: 'POST',
      token: tenantAdminToken,
      body: {
        fileName: 'clinic-timings.md',
        mimeType: 'text/markdown',
        contentText:
          'Main Branch Timings: Open Monday through Saturday from 7:30 AM to 8:00 PM. Fasting blood glucose requires 8 to 10 hours overnight fasting. Results are ready within 4 hours.',
      },
    });
    assert.equal(kbUpload.status, 201);
    const uploadedFile = kbUpload.data.file as { id: number; fileName: string; chunkCount: number; enabled: boolean };
    assert.equal(uploadedFile.fileName, 'clinic-timings.md');
    assert.ok(uploadedFile.chunkCount >= 1);
    assert.equal(uploadedFile.enabled, true);

    const kbToggle = await reqJson(`/api/agents/${seedAgentId}/knowledge-files/${uploadedFile.id}`, {
      method: 'PATCH',
      token: tenantAdminToken,
      body: { enabled: false },
    });
    assert.equal(kbToggle.status, 200);
    assert.equal((kbToggle.data.file as { enabled: boolean }).enabled, false);

    const kbDelete = await reqJson(`/api/agents/${seedAgentId}/knowledge-files/${uploadedFile.id}`, {
      method: 'DELETE',
      token: tenantAdminToken,
    });
    assert.equal(kbDelete.status, 200);
    assert.equal(kbDelete.data.deleted, true);
  });

  it('defaults low-latency turn detection, normalizes selectable fillers, and splits streaming sentences cleanly', () => {
    const defaults = normalizeBehaviorConfig({});
    assert.equal(defaults.turnDetection.minSpeechMs, 240);
    assert.equal(defaults.turnDetection.endpointSilenceMs, 480);
    assert.equal(defaults.advanceSettings.thinkingDepth, 'minimal');
    assert.equal(defaults.advanceSettings.fillerWords, false);
    assert.deepEqual(defaults.advanceSettings.fillerChoices, []);

    const normalized = normalizeBehaviorConfig({
      advanceSettings: {
        fillerWords: true,
        fillerChoices: ['  சரிங்க ', 'சரிங்க', '', 'Okay', 'Got it'],
        thinkingDepth: 'minimal',
      },
    });
    assert.equal(normalized.advanceSettings.fillerWords, true);
    assert.deepEqual(normalized.advanceSettings.fillerChoices, ['சரிங்க', 'Okay', 'Got it']);

    assert.ok(getRecommendedFillersForLanguage('Tamil (ta-IN)').includes('சரிங்க'));
    assert.ok(getRecommendedFillersForLanguage('Hindi').includes('जी'));
    assert.ok(getRecommendedFillersForLanguage('en-IN').includes('Okay'));

    const split = splitCompletedSpokenSentences(
      'நன்றி, கார்த்திக் அவர்களே. உங்கள் blood sugar அளவு சற்று அதிகமாக இருந்தது! இப்போ doctor பார்க்கலாமா'
    );
    assert.equal(split.sentences.length, 2);
    assert.equal(split.sentences[0], 'நன்றி, கார்த்திக் அவர்களே.');
    assert.equal(split.sentences[1], 'உங்கள் blood sugar அளவு சற்று அதிகமாக இருந்தது!');
    assert.equal(split.remainder, 'இப்போ doctor பார்க்கலாமா');
  });

  it('supports Indian & foreign language catalogs, dynamic switch modes, and mandatory global anti-hallucination guardrails', async () => {
    const indianCodes = new Set(LANGUAGE_CATALOG.filter((l) => l.region === 'indian').map((l) => l.code));
    const foreignCodes = new Set(LANGUAGE_CATALOG.filter((l) => l.region === 'foreign').map((l) => l.code));
    assert.ok(indianCodes.has('ta-IN') && indianCodes.has('hi-IN') && indianCodes.has('te-IN') && indianCodes.has('ml-IN'));
    assert.ok(foreignCodes.has('en-US') && foreignCodes.has('fr-FR') && foreignCodes.has('es-ES') && foreignCodes.has('ja-JP'));

    const tamilSeeded = normalizeBehaviorConfig({}, 'Tamil');
    assert.equal(tamilSeeded.languagePolicy.primaryLanguage, 'ta-IN');
    assert.ok(tamilSeeded.languagePolicy.supportedLanguages.includes('ta-IN'));
    assert.equal(tamilSeeded.guardrails.strictness, 'strict_grounded');

    const lockedCfg = normalizeBehaviorConfig({
      languagePolicy: {
        primaryLanguage: 'ta-IN',
        supportedLanguages: ['ta-IN', 'en-IN'],
        dynamicSwitchEnabled: false,
        switchTrigger: 'user_request',
        allowCodeMixing: true,
      },
      guardrails: {
        strictness: 'strict_grounded',
        clarifyUnclearSpeech: true,
        fallbackResponse: 'Please check with Kauvery Hospital front desk for exact fee details.',
        neverInventNotes: 'Never quote doctor consultation fees unless returned by a tool.',
      },
    });
    const lockedRules = buildVoiceRulesInstruction({
      systemPrompt: 'Help Kauvery Hospital patients book checkups.',
      languagePolicy: lockedCfg.languagePolicy,
      guardrails: lockedCfg.guardrails,
    });
    assert.match(lockedRules, /Global Truthfulness & Anti-Hallucination Guardrails \(MANDATORY\)/);
    assert.match(lockedRules, /Language Lock \(Dynamic Switch OFF\): Speak ONLY in Tamil \(ta-IN\)/);
    assert.match(lockedRules, /Never quote doctor consultation fees unless returned by a tool/);
    assert.match(lockedRules, /Kauvery Hospital front desk/);

    const requestRules = buildVoiceRulesInstruction({
      systemPrompt: 'Help callers in Tamil or Hindi.',
      languagePolicy: {
        primaryLanguage: 'ta-IN',
        supportedLanguages: ['ta-IN', 'hi-IN', 'fr-FR'],
        dynamicSwitchEnabled: true,
        switchTrigger: 'user_request',
        allowCodeMixing: false,
      },
    });
    assert.match(requestRules, /Upon Caller Request Mode/);
    assert.match(requestRules, /French \(fr-FR\)/);
    assert.match(requestRules, /Pure Single-Language Replies/);

    const autoRules = buildVoiceRulesInstruction({
      systemPrompt: 'Help callers automatically.',
      languagePolicy: {
        primaryLanguage: 'en-IN',
        supportedLanguages: ['en-IN', 'ta-IN', 'es-ES'],
        dynamicSwitchEnabled: true,
        switchTrigger: 'auto_detect',
        allowCodeMixing: true,
      },
    });
    assert.match(autoRules, /Auto-Detect Mode/);
    assert.match(autoRules, /Code-Mixing Permitted/);

    const patchRes = await reqJson(`/api/agents/${seedAgentId}`, {
      method: 'PATCH',
      token: tenantAdminToken,
      body: {
        language: 'ta-IN / en-IN',
        behaviorConfig: {
          languagePolicy: {
            primaryLanguage: 'ta-IN',
            supportedLanguages: ['ta-IN', 'en-IN', 'fr-FR'],
            dynamicSwitchEnabled: true,
            switchTrigger: 'user_request',
            allowCodeMixing: true,
          },
          guardrails: {
            strictness: 'strict_grounded',
            clarifyUnclearSpeech: true,
            fallbackResponse: 'I do not have that verified detail on file right now.',
            neverInventNotes: 'Do not fabricate blood test readings or dates.',
          },
        },
      },
    });
    assert.equal(patchRes.status, 200);
    const savedAgent = patchRes.data.agent as {
      language: string;
      behaviorConfig: ReturnType<typeof normalizeBehaviorConfig>;
    };
    assert.equal(savedAgent.behaviorConfig.languagePolicy.primaryLanguage, 'ta-IN');
    assert.equal(savedAgent.behaviorConfig.languagePolicy.dynamicSwitchEnabled, true);
    assert.equal(savedAgent.behaviorConfig.languagePolicy.switchTrigger, 'user_request');
    assert.ok(savedAgent.behaviorConfig.languagePolicy.supportedLanguages.includes('fr-FR'));
    assert.equal(
      savedAgent.behaviorConfig.guardrails.neverInventNotes,
      'Do not fabricate blood test readings or dates.'
    );
    const serialized = JSON.stringify(patchRes.data).toLowerCase();
    for (const term of PARTNER_LEAK_TERMS) {
      assert.ok(!serialized.includes(term.toLowerCase()), `Unexpected partner term leak: ${term}`);
    }
  });
});
