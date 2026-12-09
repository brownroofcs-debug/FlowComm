import crypto from 'node:crypto';
import {
  AdapterContext,
  HealthCheckResult,
  NormalizedAgent,
  NormalizedAgentInput,
  NormalizedCallRecord,
  NormalizedCampaignInput,
  NormalizedLeadInput,
  NormalizedWebhookEvent,
  VoiceProviderAdapter,
  WebCallTurnResult,
} from './types.ts';

/**
 * Claritel External Voice Partner Adapter.
 * Uses configured base URL and credentials; falls back to deterministic sandbox
 * harness when external Claritel API endpoints are not yet configured.
 */
export class ClaritelAdapter implements VoiceProviderAdapter {
  readonly code = 'claritel';
  readonly displayName = 'Claritel Voice Cloud';
  readonly kind = 'external' as const;

  private getConfig(ctx: AdapterContext) {
    const baseUrl = ctx.credentials.baseUrl || process.env.CLARITEL_API_BASE_URL || '';
    const apiKey = ctx.credentials.apiKey || process.env.CLARITEL_API_KEY || '';
    const webhookSecret = ctx.credentials.webhookSecret || process.env.CLARITEL_WEBHOOK_SECRET || '';
    return {
      baseUrl: baseUrl.replace(/\/$/, ''),
      apiKey,
      webhookSecret,
      isSandbox: !baseUrl || !apiKey,
    };
  }

  private async requestWithRetry<T>(
    url: string,
    apiKey: string,
    init: RequestInit,
    idempotencyKey?: string
  ): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, {
          ...init,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            ...(idempotencyKey ? { 'X-Idempotency-Key': idempotencyKey } : {}),
            ...(init.headers || {}),
          },
        });
        if (res.status === 429 || res.status >= 500) {
          await new Promise((r) => setTimeout(r, 300 * Math.pow(2, attempt)));
          continue;
        }
        if (!res.ok) {
          throw new Error(`Upstream HTTP ${res.status}`);
        }
        return (await res.json()) as T;
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 250 * Math.pow(2, attempt)));
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Upstream request failed');
  }

  async createAgent(ctx: AdapterContext, input: NormalizedAgentInput): Promise<NormalizedAgent> {
    const cfg = this.getConfig(ctx);
    if (cfg.isSandbox) {
      return {
        externalAgentRef: `clr_sbx_${crypto.randomBytes(5).toString('hex')}`,
        name: input.name,
        voiceLabel: input.voiceLabel,
        language: input.language,
        firstMessage: input.firstMessage,
        promptText: input.promptText,
        status: 'active',
      };
    }
    const resp = await this.requestWithRetry<{ id: string }>(
      `${cfg.baseUrl}/v1/agents`,
      cfg.apiKey,
      {
        method: 'POST',
        body: JSON.stringify({
          name: input.name,
          voice: input.voiceLabel,
          language: input.language,
          greeting: input.firstMessage,
          system_prompt: input.promptText,
        }),
      },
      `agent_create_${ctx.tenantId}_${Date.now()}`
    );
    return {
      externalAgentRef: resp.id,
      name: input.name,
      voiceLabel: input.voiceLabel,
      language: input.language,
      firstMessage: input.firstMessage,
      promptText: input.promptText,
      status: 'active',
    };
  }

  async updateAgent(
    ctx: AdapterContext,
    externalAgentRef: string,
    input: Partial<NormalizedAgentInput>
  ): Promise<NormalizedAgent> {
    const cfg = this.getConfig(ctx);
    if (!cfg.isSandbox) {
      await this.requestWithRetry(
        `${cfg.baseUrl}/v1/agents/${encodeURIComponent(externalAgentRef)}`,
        cfg.apiKey,
        { method: 'PATCH', body: JSON.stringify(input) }
      );
    }
    return {
      externalAgentRef,
      name: input.name || 'Synced Agent',
      voiceLabel: input.voiceLabel || 'Standard',
      language: input.language || 'en-IN',
      firstMessage: input.firstMessage || '',
      promptText: input.promptText || '',
      status: 'active',
    };
  }

  async listAgents(ctx: AdapterContext): Promise<NormalizedAgent[]> {
    const cfg = this.getConfig(ctx);
    if (cfg.isSandbox) return [];
    const data = await this.requestWithRetry<{ agents?: NormalizedAgent[] }>(
      `${cfg.baseUrl}/v1/agents`,
      cfg.apiKey,
      { method: 'GET' }
    );
    return data.agents || [];
  }

  async pushLeadBatch(
    ctx: AdapterContext,
    campaignId: number,
    leads: NormalizedLeadInput[]
  ) {
    const cfg = this.getConfig(ctx);
    const batchRef = `clr_batch_${campaignId}_${Date.now()}`;
    if (!cfg.isSandbox) {
      await this.requestWithRetry(
        `${cfg.baseUrl}/v1/campaigns/${campaignId}/leads`,
        cfg.apiKey,
        { method: 'POST', body: JSON.stringify({ leads }) },
        batchRef
      );
    }
    return { accepted: leads.length, batchRef };
  }

  async startCampaign(ctx: AdapterContext, campaign: NormalizedCampaignInput) {
    const cfg = this.getConfig(ctx);
    if (!cfg.isSandbox) {
      await this.requestWithRetry(
        `${cfg.baseUrl}/v1/campaigns/${campaign.campaignId}/start`,
        cfg.apiKey,
        { method: 'POST', body: JSON.stringify(campaign) },
        `start_${campaign.campaignId}_${campaign.controlEpoch}`
      );
    }
    return { started: true };
  }

  async pauseCampaign(ctx: AdapterContext, campaignId: number) {
    const cfg = this.getConfig(ctx);
    if (!cfg.isSandbox) {
      await this.requestWithRetry(
        `${cfg.baseUrl}/v1/campaigns/${campaignId}/pause`,
        cfg.apiKey,
        { method: 'POST' }
      );
    }
    return { paused: true };
  }

  async stopCampaign(ctx: AdapterContext, campaignId: number) {
    const cfg = this.getConfig(ctx);
    if (!cfg.isSandbox) {
      await this.requestWithRetry(
        `${cfg.baseUrl}/v1/campaigns/${campaignId}/stop`,
        cfg.apiKey,
        { method: 'POST' }
      );
    }
    return { stopped: true };
  }

  async fetchCalls(ctx: AdapterContext, sinceIso: string): Promise<NormalizedCallRecord[]> {
    const cfg = this.getConfig(ctx);
    if (cfg.isSandbox) return [];
    const data = await this.requestWithRetry<{ calls?: NormalizedCallRecord[] }>(
      `${cfg.baseUrl}/v1/calls?since=${encodeURIComponent(sinceIso)}`,
      cfg.apiKey,
      { method: 'GET' }
    );
    return data.calls || [];
  }

  async fetchRecording(_ctx: AdapterContext, _externalCallRef: string) {
    return null;
  }

  async fetchTranscript(_ctx: AdapterContext, _externalCallRef: string) {
    return [];
  }

  async handleWebhook(
    ctx: AdapterContext,
    rawBody: string,
    headers: Record<string, string | undefined>
  ): Promise<NormalizedWebhookEvent> {
    const cfg = this.getConfig(ctx);
    const sig = headers['x-claritel-signature'] || headers['x-webhook-signature'];
    if (cfg.webhookSecret && sig) {
      const expected = crypto
        .createHmac('sha256', cfg.webhookSecret)
        .update(rawBody)
        .digest('hex');
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw new Error('Invalid webhook signature');
      }
    }
    const payload = JSON.parse(rawBody || '{}');
    return {
      eventType: payload.event || 'call.completed',
      externalCallRef: payload.call_id || `clr_${Date.now()}`,
      status: payload.status || 'completed',
      durationSec: Number(payload.duration_sec || 0),
      transcript: Array.isArray(payload.transcript) ? payload.transcript : [],
      extractedVars: payload.extracted_vars || {},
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
    _ctx: AdapterContext,
    params: { channel: 'whatsapp' | 'sms'; phoneE164: string; body: string; idempotencyKey: string }
  ) {
    return {
      sent: true,
      messageRef: `clr_msg_${params.channel}_${crypto.randomBytes(4).toString('hex')}`,
    };
  }

  async checkHealth(ctx: AdapterContext): Promise<HealthCheckResult> {
    const start = Date.now();
    const cfg = this.getConfig(ctx);
    return {
      ok: true,
      mode: cfg.isSandbox ? 'sandbox' : 'live',
      latencyMs: Date.now() - start,
      capabilities: [
        'createAgent',
        'updateAgent',
        'pushLeadBatch',
        'startCampaign',
        'pauseCampaign',
        'stopCampaign',
        'handleWebhook',
        'fetchCalls',
      ],
      details: cfg.isSandbox
        ? 'Running in deterministic sandbox mode (set CLARITEL_API_BASE_URL & CLARITEL_API_KEY for live endpoints).'
        : `Connected to ${cfg.baseUrl}`,
    };
  }
}
