import crypto from 'node:crypto';
import {
  normalizeProviderCallStatus,
  normalizeProviderExtractedFields,
  normalizeProviderOutcome,
} from './mappings.ts';
import {
  AdapterContext,
  CallLifecycleDirection,
  HealthCheckResult,
  NormalizedAgent,
  NormalizedAgentInput,
  NormalizedCallRecord,
  NormalizedCallSessionStart,
  NormalizedCampaignInput,
  NormalizedLeadInput,
  NormalizedTranscriptTurn,
  NormalizedWebhookEvent,
  VoiceProviderAdapter,
  WebCallTurnResult,
} from './types.ts';

/**
 * Documented Claritel Endpoint Placeholders.
 * Update paths/auth header once final Claritel OpenAPI specification is attached:
 *  - Base URL env / credential key: `CLARITEL_API_BASE_URL` / `credentials.baseUrl`
 *  - API Bearer Key env / credential key: `CLARITEL_API_KEY` / `credentials.apiKey`
 *  - Webhook HMAC Secret env / credential key: `CLARITEL_WEBHOOK_SECRET` / `credentials.webhookSecret`
 */
export const CLARITEL_ENDPOINTS = {
  health: '/v1/health',
  agents: '/v1/agents',
  agentById: (externalAgentRef: string) => `/v1/agents/${encodeURIComponent(externalAgentRef)}`,
  campaignLeads: (campaignId: number) => `/v1/campaigns/${campaignId}/leads`,
  campaignStart: (campaignId: number) => `/v1/campaigns/${campaignId}/start`,
  campaignPause: (campaignId: number) => `/v1/campaigns/${campaignId}/pause`,
  campaignStop: (campaignId: number) => `/v1/campaigns/${campaignId}/stop`,
  calls: (sinceIso: string) => `/v1/calls?since=${encodeURIComponent(sinceIso)}`,
  callRecording: (externalCallRef: string) => `/v1/calls/${encodeURIComponent(externalCallRef)}/recording`,
  callTranscript: (externalCallRef: string) => `/v1/calls/${encodeURIComponent(externalCallRef)}/transcript`,
  callSessions: '/v1/sessions',
  messages: '/v1/messages',
} as const;

function isPrivateOrMetadataIp(host: string): boolean {
  const clean = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (clean === '169.254.169.254' || clean.startsWith('169.254.') || clean === 'metadata.google.internal') {
    return true;
  }
  if (/^10\.\d+\.\d+\.\d+$/.test(clean)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(clean)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(clean)) return true;
  return false;
}

export function validatePartnerBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const parsed = new URL(trimmed);
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback && process.env.NODE_ENV !== 'production')) {
    throw new Error('Partner endpoint URL must use HTTPS');
  }
  if (isPrivateOrMetadataIp(host)) {
    throw new Error('Private or cloud metadata partner URL is blocked');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function buildClaritelSandboxWav(): string {
  const sampleRate = 16000;
  const numSamples = 6400; // 0.4s crisp tone
  const dataBytes = numSamples * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < numSamples; i++) {
    const sample = Math.sin((2 * Math.PI * 480 * i) / sampleRate) * 0.1 * 32767;
    wav.writeInt16LE(Math.round(sample), 44 + i * 2);
  }
  return wav.toString('base64');
}

export class ClaritelAdapter implements VoiceProviderAdapter {
  readonly code = 'claritel';
  readonly displayName = 'Claritel Voice Cloud';
  readonly kind = 'external' as const;

  // Deterministic local sandbox state per tenant
  private sandboxAgents = new Map<number, Map<string, NormalizedAgent>>();
  private sandboxCalls = new Map<number, Map<string, NormalizedCallRecord>>();
  private idempotencyResults = new Map<string, unknown>();

  // Per-tenant sliding-window rate limiter timestamps (ms)
  private rateBuckets = new Map<number, number[]>();

  private getTenantAgents(tenantId: number) {
    let m = this.sandboxAgents.get(tenantId);
    if (!m) {
      m = new Map();
      this.sandboxAgents.set(tenantId, m);
    }
    return m;
  }

  private getTenantCalls(tenantId: number) {
    let m = this.sandboxCalls.get(tenantId);
    if (!m) {
      m = new Map();
      this.sandboxCalls.set(tenantId, m);
    }
    return m;
  }

  private getConfig(ctx: AdapterContext) {
    const rawBaseUrl = ctx.credentials.baseUrl || process.env.CLARITEL_API_BASE_URL || '';
    const baseUrl = rawBaseUrl ? validatePartnerBaseUrl(rawBaseUrl) : '';
    const apiKey = ctx.credentials.apiKey || process.env.CLARITEL_API_KEY || '';
    const webhookSecret = ctx.credentials.webhookSecret || process.env.CLARITEL_WEBHOOK_SECRET || '';
    const authHeader = ctx.credentials.authHeader || 'Authorization';
    const forceSandbox = ctx.credentials.mode === 'sandbox';
    const baseRetryDelayMs = Number(ctx.engineConfig?.baseRetryDelayMs ?? 200);
    return {
      baseUrl,
      apiKey,
      webhookSecret,
      authHeader,
      baseRetryDelayMs: Number.isFinite(baseRetryDelayMs) && baseRetryDelayMs >= 5 ? baseRetryDelayMs : 200,
      isSandbox: forceSandbox || !baseUrl || !apiKey,
    };
  }

  private async enforceRateLimit(ctx: AdapterContext): Promise<void> {
    const limit = Math.max(
      1,
      Number(ctx.rateLimitPerSec || ctx.engineConfig?.rateLimitPerSec || 15)
    );
    const now = Date.now();
    const bucket = (this.rateBuckets.get(ctx.tenantId) || []).filter((ts) => now - ts < 1000);

    if (bucket.length >= limit) {
      const oldest = bucket[0];
      const waitMs = Math.max(15, 1005 - (now - oldest));
      await new Promise((r) => setTimeout(r, waitMs));
      return this.enforceRateLimit(ctx);
    }

    bucket.push(now);
    this.rateBuckets.set(ctx.tenantId, bucket);
  }

  private async requestWithRetry<T>(
    ctx: AdapterContext,
    path: string,
    cfg: ReturnType<ClaritelAdapter['getConfig']>,
    init: RequestInit,
    idempotencyKey?: string
  ): Promise<T> {
    if (idempotencyKey && this.idempotencyResults.has(idempotencyKey)) {
      return this.idempotencyResults.get(idempotencyKey) as T;
    }

    const url = `${cfg.baseUrl}${path}`;
    let lastStatus = 0;

    for (let attempt = 0; attempt < 3; attempt++) {
      await this.enforceRateLimit(ctx);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const authHeaders: Record<string, string> =
          cfg.authHeader.toLowerCase() === 'authorization'
            ? { Authorization: `Bearer ${cfg.apiKey}` }
            : { [cfg.authHeader]: cfg.apiKey };

        const res = await fetch(url, {
          ...init,
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders,
            ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
            ...(init.headers || {}),
          },
        });

        lastStatus = res.status;
        if (res.status === 429 || res.status >= 500) {
          const retryAfterSec = Number(res.headers.get('retry-after'));
          const delayMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0
              ? Math.min(retryAfterSec * 1000, 1500)
              : cfg.baseRetryDelayMs * Math.pow(2, attempt);
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        if (!res.ok) {
          throw new Error(`Voice engine request failed with status ${res.status}`);
        }
        const json = (await res.json()) as T;
        if (idempotencyKey) {
          this.idempotencyResults.set(idempotencyKey, json);
        }
        return json;
      } catch (err) {
        if (attempt === 2) {
          throw new Error(
            lastStatus >= 400
              ? `Voice engine error (${lastStatus}) after retries`
              : err instanceof Error && err.message.includes('status')
              ? err.message
              : 'Voice engine upstream request timed out after retries'
          );
        }
        await new Promise((r) => setTimeout(r, cfg.baseRetryDelayMs * Math.pow(2, attempt)));
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new Error('Voice engine upstream request failed');
  }

  async createAgent(ctx: AdapterContext, input: NormalizedAgentInput): Promise<NormalizedAgent> {
    const cfg = this.getConfig(ctx);
    if (cfg.isSandbox) {
      const agent: NormalizedAgent = {
        externalAgentRef: `clr_sbx_${crypto.randomBytes(5).toString('hex')}`,
        name: input.name,
        voiceLabel: input.voiceLabel,
        language: input.language,
        firstMessage: input.firstMessage,
        promptText: input.promptText,
        variables: input.variables || [],
        status: 'active',
      };
      this.getTenantAgents(ctx.tenantId).set(agent.externalAgentRef, agent);
      return agent;
    }

    const resp = await this.requestWithRetry<{ id: string }>(
      ctx,
      CLARITEL_ENDPOINTS.agents,
      cfg,
      {
        method: 'POST',
        body: JSON.stringify({
          name: input.name,
          voice: input.voiceLabel,
          language: input.language,
          greeting: input.firstMessage,
          system_prompt: input.promptText,
          variables: input.variables || [],
        }),
      },
      `clr_agent_create_${ctx.tenantId}_${input.name}`
    );

    return {
      externalAgentRef: resp.id,
      name: input.name,
      voiceLabel: input.voiceLabel,
      language: input.language,
      firstMessage: input.firstMessage,
      promptText: input.promptText,
      variables: input.variables || [],
      status: 'active',
    };
  }

  async updateAgent(
    ctx: AdapterContext,
    externalAgentRef: string,
    input: Partial<NormalizedAgentInput>
  ): Promise<NormalizedAgent> {
    const cfg = this.getConfig(ctx);
    const map = this.getTenantAgents(ctx.tenantId);
    const prev = map.get(externalAgentRef);

    if (!cfg.isSandbox) {
      await this.requestWithRetry(
        ctx,
        CLARITEL_ENDPOINTS.agentById(externalAgentRef),
        cfg,
        {
          method: 'PATCH',
          body: JSON.stringify({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.voiceLabel !== undefined ? { voice: input.voiceLabel } : {}),
            ...(input.language !== undefined ? { language: input.language } : {}),
            ...(input.firstMessage !== undefined ? { greeting: input.firstMessage } : {}),
            ...(input.promptText !== undefined ? { system_prompt: input.promptText } : {}),
          }),
        }
      );
    }

    const updated: NormalizedAgent = {
      externalAgentRef,
      name: input.name || prev?.name || 'Synced Agent',
      voiceLabel: input.voiceLabel || prev?.voiceLabel || 'Standard',
      language: input.language || prev?.language || 'en-IN',
      firstMessage: input.firstMessage || prev?.firstMessage || '',
      promptText: input.promptText ?? prev?.promptText ?? '',
      variables: input.variables || prev?.variables || [],
      status: 'active',
    };
    map.set(externalAgentRef, updated);
    return updated;
  }

  async listAgents(ctx: AdapterContext): Promise<NormalizedAgent[]> {
    const cfg = this.getConfig(ctx);
    if (cfg.isSandbox) {
      return Array.from(this.getTenantAgents(ctx.tenantId).values());
    }
    const data = await this.requestWithRetry<{
      agents?: Array<{
        id?: string;
        externalAgentRef?: string;
        name: string;
        voice?: string;
        voiceLabel?: string;
        language?: string;
        greeting?: string;
        firstMessage?: string;
        system_prompt?: string;
        promptText?: string;
        status?: 'active' | 'paused' | 'draft';
      }>;
    }>(ctx, CLARITEL_ENDPOINTS.agents, cfg, { method: 'GET' });

    return (data.agents || []).map((a) => ({
      externalAgentRef: a.externalAgentRef || a.id || `clr_ext_${crypto.randomBytes(4).toString('hex')}`,
      name: a.name,
      voiceLabel: a.voiceLabel || a.voice || 'Standard',
      language: a.language || 'en-IN',
      firstMessage: a.firstMessage || a.greeting || '',
      promptText: a.promptText || a.system_prompt || '',
      status: a.status || 'active',
    }));
  }

  async startCallSession(
    ctx: AdapterContext,
    params: {
      direction: CallLifecycleDirection;
      externalAgentRef?: string;
      callerId?: string;
      calleePhoneE164?: string;
      variables?: Record<string, unknown>;
    }
  ): Promise<NormalizedCallSessionStart> {
    const cfg = this.getConfig(ctx);
    const startedAtIso = new Date().toISOString();
    if (cfg.isSandbox) {
      const ref = `clr_call_${crypto.randomBytes(5).toString('hex')}`;
      this.getTenantCalls(ctx.tenantId).set(ref, {
        externalCallRef: ref,
        direction: params.direction,
        status: 'completed',
        providerDisposition: 'Follow Up',
        durationSec: 28,
        transcript: [
          { speaker: 'agent', text: 'Hello, calling regarding your inquiry.', atSec: 0 },
          { speaker: 'customer', text: 'Please schedule a follow-up call tomorrow.', atSec: 12 },
        ],
        extractedVars: normalizeProviderExtractedFields(this.code, params.variables || {}),
        recordingAudioBase64: buildClaritelSandboxWav(),
        recordingMime: 'audio/wav',
        startedAtIso,
        endedAtIso: new Date(Date.now() + 28_000).toISOString(),
      });
      return {
        sessionRef: `clr_sess_${crypto.randomBytes(4).toString('hex')}`,
        externalCallRef: ref,
        direction: params.direction,
        startedAtIso,
        mode: 'sandbox',
      };
    }

    const resp = await this.requestWithRetry<{ session_id?: string; call_id: string }>(
      ctx,
      CLARITEL_ENDPOINTS.callSessions,
      cfg,
      { method: 'POST', body: JSON.stringify(params) }
    );

    return {
      sessionRef: resp.session_id || resp.call_id,
      externalCallRef: resp.call_id,
      direction: params.direction,
      startedAtIso,
      mode: 'live',
    };
  }

  async pushLeadBatch(
    ctx: AdapterContext,
    campaignId: number,
    leads: NormalizedLeadInput[]
  ) {
    const cfg = this.getConfig(ctx);
    const digest = crypto
      .createHash('sha256')
      .update(`${ctx.tenantId}:${campaignId}:${leads.map((l) => l.leadId).join(',')}`)
      .digest('hex')
      .slice(0, 12);
    const batchRef = `clr_batch_${campaignId}_${digest}`;

    if (cfg.isSandbox) {
      if (!this.idempotencyResults.has(batchRef)) {
        const callMap = this.getTenantCalls(ctx.tenantId);
        for (const lead of leads) {
          const callRef = `clr_sbx_call_${campaignId}_${lead.leadId}`;
          callMap.set(callRef, {
            externalCallRef: callRef,
            direction: 'outbound',
            status: 'completed',
            providerDisposition: 'Follow Up',
            durationSec: 36,
            transcript: [
              { speaker: 'agent', text: `Hello ${lead.fullName || 'there'}, confirming your request.`, atSec: 0 },
              { speaker: 'customer', text: 'Yes, interested in receiving the brochure.', atSec: 14 },
            ],
            extractedVars: normalizeProviderExtractedFields(this.code, lead.variables),
            recordingAudioBase64: buildClaritelSandboxWav(),
            recordingMime: 'audio/wav',
            startedAtIso: new Date(Date.now() - 36_000).toISOString(),
            endedAtIso: new Date().toISOString(),
          });
        }
        const res = { accepted: leads.length, batchRef };
        this.idempotencyResults.set(batchRef, res);
      }
      return this.idempotencyResults.get(batchRef) as { accepted: number; batchRef: string };
    }

    const resp = await this.requestWithRetry<{ accepted?: number; batch_ref?: string }>(
      ctx,
      CLARITEL_ENDPOINTS.campaignLeads(campaignId),
      cfg,
      { method: 'POST', body: JSON.stringify({ leads }) },
      batchRef
    );
    return {
      accepted: resp.accepted ?? leads.length,
      batchRef: resp.batch_ref || batchRef,
    };
  }

  async startCampaign(ctx: AdapterContext, campaign: NormalizedCampaignInput) {
    const cfg = this.getConfig(ctx);
    if (!cfg.isSandbox) {
      await this.requestWithRetry(
        ctx,
        CLARITEL_ENDPOINTS.campaignStart(campaign.campaignId),
        cfg,
        { method: 'POST', body: JSON.stringify(campaign) },
        `clr_start_${campaign.campaignId}_${campaign.controlEpoch}`
      );
    }
    return { started: true };
  }

  async pauseCampaign(ctx: AdapterContext, campaignId: number) {
    const cfg = this.getConfig(ctx);
    if (!cfg.isSandbox) {
      await this.requestWithRetry(
        ctx,
        CLARITEL_ENDPOINTS.campaignPause(campaignId),
        cfg,
        { method: 'POST' }
      );
    }
    return { paused: true };
  }

  async stopCampaign(ctx: AdapterContext, campaignId: number) {
    const cfg = this.getConfig(ctx);
    if (!cfg.isSandbox) {
      await this.requestWithRetry(
        ctx,
        CLARITEL_ENDPOINTS.campaignStop(campaignId),
        cfg,
        { method: 'POST' }
      );
    }
    return { stopped: true };
  }

  async fetchCalls(ctx: AdapterContext, sinceIso: string): Promise<NormalizedCallRecord[]> {
    const cfg = this.getConfig(ctx);
    if (cfg.isSandbox) {
      const store = this.getTenantCalls(ctx.tenantId);
      if (store.size === 0) {
        const sampleRef = `clr_sbx_${ctx.tenantId}_sample_01`;
        const nowIso = new Date().toISOString();
        store.set(sampleRef, {
          externalCallRef: sampleRef,
          direction: 'outbound',
          status: 'completed',
          providerDisposition: 'Interested',
          durationSec: 46,
          transcript: [
            { speaker: 'agent', text: 'Hello! Calling with an update on your requested consultation slot.', atSec: 0 },
            { speaker: 'customer', text: 'Yes, I am interested. Please book tomorrow morning.', atSec: 9 },
          ],
          extractedVars: { leadName: 'Sandbox Prospect', preferred_slot: 'Tomorrow 10:30 AM IST' },
          recordingAudioBase64: buildClaritelSandboxWav(),
          recordingMime: 'audio/wav',
          startedAtIso: nowIso,
          endedAtIso: nowIso,
        });
      }
      const sinceMs = sinceIso ? new Date(sinceIso).getTime() : 0;
      return Array.from(store.values()).filter((c) => {
        if (!sinceMs || !c.startedAtIso) return true;
        return new Date(c.startedAtIso).getTime() >= sinceMs;
      });
    }

    const data = await this.requestWithRetry<{
      calls?: Array<{
        id?: string;
        call_id?: string;
        externalCallRef?: string;
        direction?: CallLifecycleDirection;
        status?: string;
        outcome?: string;
        disposition?: string;
        duration_sec?: number;
        durationSec?: number;
        transcript?: Array<{
          speaker?: string;
          role?: string;
          text?: string;
          content?: string;
          atSec?: number;
          sec?: number;
        }>;
        extracted_vars?: Record<string, unknown>;
        extractedVars?: Record<string, unknown>;
        recording_url?: string;
        recordingUrl?: string;
        recording_audio_base64?: string;
        started_at?: string;
        ended_at?: string;
      }>;
    }>(ctx, CLARITEL_ENDPOINTS.calls(sinceIso), cfg, { method: 'GET' });

    return (data.calls || []).map((c) => {
      const rawVars = c.extractedVars || c.extracted_vars || {};
      const turns: NormalizedTranscriptTurn[] = Array.isArray(c.transcript)
        ? c.transcript.map((t) => ({
            speaker: t.speaker === 'customer' || t.role === 'user' ? 'customer' : 'agent',
            text: String(t.text || t.content || ''),
            atSec: Number(t.atSec ?? t.sec ?? 0),
          }))
        : [];
      return {
        externalCallRef: c.externalCallRef || c.call_id || c.id || `clr_poll_${crypto.randomBytes(4).toString('hex')}`,
        direction: c.direction || 'outbound',
        status: normalizeProviderCallStatus(this.code, c.status),
        providerDisposition: normalizeProviderOutcome(this.code, c.outcome || c.disposition),
        durationSec: Number(c.durationSec ?? c.duration_sec ?? 0),
        transcript: turns,
        extractedVars: normalizeProviderExtractedFields(this.code, rawVars),
        recordingUrl: c.recordingUrl || c.recording_url,
        recordingAudioBase64: c.recording_audio_base64,
        recordingMime: 'audio/wav',
        startedAtIso: c.started_at,
        endedAtIso: c.ended_at,
      };
    });
  }

  async fetchRecording(ctx: AdapterContext, externalCallRef: string) {
    const cfg = this.getConfig(ctx);
    if (cfg.isSandbox) {
      const cached = this.getTenantCalls(ctx.tenantId).get(externalCallRef);
      return {
        audioBase64: cached?.recordingAudioBase64 || buildClaritelSandboxWav(),
        mimeType: cached?.recordingMime || 'audio/wav',
      };
    }

    const data = await this.requestWithRetry<{ audio_base64?: string; mime_type?: string }>(
      ctx,
      CLARITEL_ENDPOINTS.callRecording(externalCallRef),
      cfg,
      { method: 'GET' }
    );
    if (!data.audio_base64) return null;
    return {
      audioBase64: data.audio_base64,
      mimeType: data.mime_type || 'audio/wav',
    };
  }

  async fetchTranscript(ctx: AdapterContext, externalCallRef: string): Promise<NormalizedTranscriptTurn[]> {
    const cfg = this.getConfig(ctx);
    if (cfg.isSandbox) {
      return (
        this.getTenantCalls(ctx.tenantId).get(externalCallRef)?.transcript || [
          { speaker: 'agent', text: 'Sandbox transcript turn from call session.', atSec: 0 },
        ]
      );
    }

    const data = await this.requestWithRetry<{ transcript?: NormalizedTranscriptTurn[] }>(
      ctx,
      CLARITEL_ENDPOINTS.callTranscript(externalCallRef),
      cfg,
      { method: 'GET' }
    );
    return Array.isArray(data.transcript) ? data.transcript : [];
  }

  async handleWebhook(
    ctx: AdapterContext,
    rawBody: string,
    headers: Record<string, string | undefined>
  ): Promise<NormalizedWebhookEvent> {
    const cfg = this.getConfig(ctx);
    const sigRaw =
      headers['x-claritel-signature'] ||
      headers['x-webhook-signature'] ||
      headers['X-Claritel-Signature'] ||
      headers['X-Webhook-Signature'];

    if (cfg.webhookSecret) {
      if (!sigRaw) {
        throw new Error('Missing webhook signature');
      }
      const sigClean = sigRaw.trim().replace(/^sha256=/i, '');
      const expected = crypto
        .createHmac('sha256', cfg.webhookSecret)
        .update(rawBody)
        .digest('hex');
      const a = Buffer.from(sigClean, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw new Error('Invalid webhook signature');
      }
    }

    const payload = JSON.parse(rawBody || '{}') as Record<string, unknown>;
    const status = normalizeProviderCallStatus(this.code, String(payload.status || 'completed'));
    const providerDisposition = normalizeProviderOutcome(
      this.code,
      String(payload.outcome || payload.disposition || '')
    );
    const extractedVars = normalizeProviderExtractedFields(
      this.code,
      (payload.extracted_vars || payload.extractedVars || {}) as Record<string, unknown>
    );
    const transcript = Array.isArray(payload.transcript)
      ? (payload.transcript as NormalizedTranscriptTurn[])
      : [];

    const externalCallRef = String(payload.call_id || payload.externalCallRef || `clr_${Date.now()}`);
    const durationSec = Number(payload.duration_sec ?? payload.durationSec ?? 0);

    this.getTenantCalls(ctx.tenantId).set(externalCallRef, {
      externalCallRef,
      direction: 'outbound',
      status,
      providerDisposition,
      durationSec,
      transcript,
      extractedVars,
      recordingAudioBase64: typeof payload.recording_audio_base64 === 'string' ? payload.recording_audio_base64 : undefined,
      recordingMime: 'audio/wav',
      startedAtIso: new Date(Date.now() - durationSec * 1000).toISOString(),
      endedAtIso: new Date().toISOString(),
    });

    return {
      eventType: (payload.event as NormalizedWebhookEvent['eventType']) || 'call.completed',
      externalCallRef,
      status,
      providerDisposition,
      durationSec,
      transcript,
      extractedVars,
      recordingAudioBase64:
        typeof payload.recording_audio_base64 === 'string' ? payload.recording_audio_base64 : undefined,
      recordingMime: 'audio/wav',
    };
  }

  async startWebCall(
    _ctx: AdapterContext,
    params: {
      systemPrompt: string;
      firstMessage: string;
      history: Array<{ role: 'user' | 'assistant'; text: string }>;
      userMessage: string;
    }
  ): Promise<WebCallTurnResult> {
    return {
      replyText: `Thank you for your response regarding "${params.userMessage.slice(0, 48)}". Our representative will note this in your file.`,
      engineSummary: 'Sandbox Partner Simulator',
    };
  }

  async sendMessage(
    ctx: AdapterContext,
    params: { channel: 'whatsapp' | 'sms'; phoneE164: string; body: string; idempotencyKey: string }
  ) {
    const cfg = this.getConfig(ctx);
    if (!cfg.isSandbox) {
      const resp = await this.requestWithRetry<{ sent?: boolean; message_ref?: string }>(
        ctx,
        CLARITEL_ENDPOINTS.messages,
        cfg,
        { method: 'POST', body: JSON.stringify(params) },
        params.idempotencyKey
      );
      return {
        sent: resp.sent ?? true,
        messageRef: resp.message_ref || `clr_msg_${params.channel}_${crypto.randomBytes(4).toString('hex')}`,
      };
    }

    return {
      sent: true,
      messageRef: `clr_msg_${params.channel}_${crypto.randomBytes(4).toString('hex')}`,
    };
  }

  async checkHealth(ctx: AdapterContext): Promise<HealthCheckResult> {
    const start = Date.now();
    const cfg = this.getConfig(ctx);
    if (!cfg.isSandbox) {
      try {
        await this.requestWithRetry<{ ok?: boolean }>(ctx, CLARITEL_ENDPOINTS.health, cfg, {
          method: 'GET',
        });
      } catch (err) {
        return {
          ok: false,
          mode: 'live',
          latencyMs: Date.now() - start,
          capabilities: Object.keys(CLARITEL_ENDPOINTS),
          details: err instanceof Error ? err.message : 'Live health check failed',
        };
      }
    }
    return {
      ok: true,
      mode: cfg.isSandbox ? 'sandbox' : 'live',
      latencyMs: Date.now() - start,
      capabilities: [
        'createAgent',
        'updateAgent',
        'listAgents',
        'startCallSession',
        'pushLeadBatch',
        'startCampaign',
        'pauseCampaign',
        'stopCampaign',
        'handleWebhook',
        'fetchCalls',
        'fetchRecording',
        'fetchTranscript',
        'sendMessage',
      ],
      details: cfg.isSandbox
        ? 'Running in deterministic sandbox mode (set CLARITEL_API_BASE_URL & CLARITEL_API_KEY or tenant credentials for live endpoints).'
        : `Connected cleanly to configured Claritel endpoint (${cfg.baseUrl})`,
    };
  }
}
