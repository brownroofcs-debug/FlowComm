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
} from './types.ts';

/**
 * Reusable stub base class for external voice partners (<1 Day integration pattern).
 * Implement live HTTP calls against the partner's OpenAPI spec and map fields in mappings.ts.
 */
export abstract class BaseStubAdapter implements VoiceProviderAdapter {
  abstract readonly code: string;
  abstract readonly displayName: string;
  readonly kind = 'external' as const;

  protected agentsByTenant = new Map<number, Map<string, NormalizedAgent>>();

  private getAgentMap(tenantId: number) {
    let m = this.agentsByTenant.get(tenantId);
    if (!m) {
      m = new Map();
      this.agentsByTenant.set(tenantId, m);
    }
    return m;
  }

  async createAgent(ctx: AdapterContext, input: NormalizedAgentInput): Promise<NormalizedAgent> {
    const agent: NormalizedAgent = {
      externalAgentRef: `${this.code}_stub_${crypto.randomBytes(4).toString('hex')}`,
      name: input.name,
      voiceLabel: input.voiceLabel,
      language: input.language,
      firstMessage: input.firstMessage,
      promptText: input.promptText,
      variables: input.variables || [],
      status: 'draft',
    };
    this.getAgentMap(ctx.tenantId).set(agent.externalAgentRef, agent);
    return agent;
  }

  async updateAgent(
    ctx: AdapterContext,
    ref: string,
    input: Partial<NormalizedAgentInput>
  ): Promise<NormalizedAgent> {
    const prev = this.getAgentMap(ctx.tenantId).get(ref);
    const updated: NormalizedAgent = {
      externalAgentRef: ref,
      name: input.name || prev?.name || 'Stub Agent',
      voiceLabel: input.voiceLabel || prev?.voiceLabel || 'Default',
      language: input.language || prev?.language || 'en-IN',
      firstMessage: input.firstMessage || prev?.firstMessage || '',
      promptText: input.promptText ?? prev?.promptText ?? '',
      variables: input.variables || prev?.variables || [],
      status: prev?.status || 'draft',
    };
    this.getAgentMap(ctx.tenantId).set(ref, updated);
    return updated;
  }

  async listAgents(ctx: AdapterContext): Promise<NormalizedAgent[]> {
    return Array.from(this.getAgentMap(ctx.tenantId).values());
  }

  async startCallSession(
    _ctx: AdapterContext,
    params: { direction: CallLifecycleDirection }
  ): Promise<NormalizedCallSessionStart> {
    return {
      sessionRef: `${this.code}_sess_${crypto.randomBytes(4).toString('hex')}`,
      externalCallRef: `${this.code}_call_${crypto.randomBytes(4).toString('hex')}`,
      direction: params.direction,
      startedAtIso: new Date().toISOString(),
      mode: 'stub',
    };
  }

  async pushLeadBatch(_ctx: AdapterContext, campaignId: number, leads: NormalizedLeadInput[]) {
    return { accepted: leads.length, batchRef: `${this.code}_stub_batch_${campaignId}` };
  }

  async startCampaign(_ctx: AdapterContext, _c: NormalizedCampaignInput) {
    return { started: true };
  }

  async pauseCampaign(_ctx: AdapterContext, _campaignId: number) {
    return { paused: true };
  }

  async stopCampaign(_ctx: AdapterContext, _campaignId: number) {
    return { stopped: true };
  }

  async fetchCalls(_ctx: AdapterContext, _sinceIso: string): Promise<NormalizedCallRecord[]> {
    return [];
  }

  async fetchRecording(_ctx: AdapterContext, _externalCallRef: string) {
    return null;
  }

  async fetchTranscript(_ctx: AdapterContext, _externalCallRef: string): Promise<NormalizedTranscriptTurn[]> {
    return [];
  }

  async handleWebhook(
    ctx: AdapterContext,
    rawBody: string,
    headers: Record<string, string | undefined>
  ): Promise<NormalizedWebhookEvent> {
    const secret = ctx.credentials.webhookSecret;
    if (secret) {
      const sigRaw = headers[`x-${this.code}-signature`] || headers['x-webhook-signature'];
      if (!sigRaw) throw new Error('Missing webhook signature');
      const sigClean = sigRaw.trim().replace(/^sha256=/i, '');
      const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
      const a = Buffer.from(sigClean, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw new Error('Invalid webhook signature');
      }
    }

    const p = JSON.parse(rawBody || '{}') as Record<string, unknown>;
    return {
      eventType: 'call.completed',
      externalCallRef: String(p.callId || p.call_id || `${this.code}_stub_${Date.now()}`),
      status: normalizeProviderCallStatus(this.code, String(p.status || 'completed')),
      providerDisposition: normalizeProviderOutcome(this.code, String(p.outcome || p.disposition || '')),
      durationSec: Number(p.durationSec ?? p.duration_sec ?? 0),
      transcript: Array.isArray(p.transcript) ? (p.transcript as NormalizedTranscriptTurn[]) : [],
      extractedVars: normalizeProviderExtractedFields(
        this.code,
        (p.extractedVars || p.extracted_vars || {}) as Record<string, unknown>
      ),
    };
  }

  async startWebCall() {
    return {
      replyText:
        'Thank you for calling. Please hold while I confirm the requested schedule details.',
      engineSummary: `${this.code} stub`,
    };
  }

  async sendMessage(
    _ctx: AdapterContext,
    params: { channel: 'whatsapp' | 'sms'; phoneE164: string; body: string; idempotencyKey: string }
  ) {
    return { sent: true, messageRef: `${this.code}_msg_${params.idempotencyKey}` };
  }

  async checkHealth(_ctx: AdapterContext): Promise<HealthCheckResult> {
    return {
      ok: true,
      mode: 'stub',
      latencyMs: 1,
      capabilities: ['createAgent', 'updateAgent', 'listAgents', 'handleWebhook', 'stub_template'],
      details: `${this.displayName} adapter stub ready for endpoint implementation (<1 day guide in /docs/06-voicebot-adapters-and-whitelabel.md).`,
    };
  }
}

export class VoxketAdapter extends BaseStubAdapter {
  readonly code = 'voxket';
  readonly displayName = 'Voxket AI Voice';
}

export class AurexionAdapter extends BaseStubAdapter {
  readonly code = 'aurexion';
  readonly displayName = 'Aurexion Telephony';
}

export class CustomPartnerStubAdapter extends BaseStubAdapter {
  readonly code: string;
  readonly displayName: string;

  constructor(code: string, displayName: string) {
    super();
    this.code = code;
    this.displayName = displayName;
  }
}
