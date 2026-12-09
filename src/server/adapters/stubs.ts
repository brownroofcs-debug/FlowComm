import {
  AdapterContext,
  HealthCheckResult,
  NormalizedAgent,
  NormalizedAgentInput,
  NormalizedCampaignInput,
  NormalizedLeadInput,
  VoiceProviderAdapter,
} from './types.ts';

abstract class BaseStubAdapter implements VoiceProviderAdapter {
  abstract readonly code: string;
  abstract readonly displayName: string;
  readonly kind = 'external' as const;

  async createAgent(_ctx: AdapterContext, input: NormalizedAgentInput): Promise<NormalizedAgent> {
    return {
      externalAgentRef: `${this.code}_stub_${Date.now()}`,
      name: input.name,
      voiceLabel: input.voiceLabel,
      language: input.language,
      firstMessage: input.firstMessage,
      promptText: input.promptText,
      status: 'draft',
    };
  }

  async updateAgent(_ctx: AdapterContext, ref: string, input: Partial<NormalizedAgentInput>): Promise<NormalizedAgent> {
    return {
      externalAgentRef: ref,
      name: input.name || 'Stub Agent',
      voiceLabel: input.voiceLabel || 'Default',
      language: input.language || 'en-IN',
      firstMessage: input.firstMessage || '',
      promptText: input.promptText || '',
      status: 'draft',
    };
  }

  async listAgents() {
    return [];
  }

  async pushLeadBatch(_ctx: AdapterContext, _cid: number, leads: NormalizedLeadInput[]) {
    return { accepted: leads.length, batchRef: `${this.code}_stub_batch` };
  }

  async startCampaign(_ctx: AdapterContext, _c: NormalizedCampaignInput) {
    return { started: true };
  }

  async pauseCampaign() {
    return { paused: true };
  }

  async stopCampaign() {
    return { stopped: true };
  }

  async fetchCalls() {
    return [];
  }

  async fetchRecording() {
    return null;
  }

  async fetchTranscript() {
    return [];
  }

  async handleWebhook(_ctx: AdapterContext, rawBody: string) {
    const p = JSON.parse(rawBody || '{}');
    return {
      eventType: 'call.completed' as const,
      externalCallRef: p.callId || `${this.code}_stub_${Date.now()}`,
      status: 'completed' as const,
      durationSec: Number(p.durationSec || 0),
      transcript: [],
      extractedVars: {},
    };
  }

  async startWebCall() {
    return {
      replyText: 'This provider is configured as a stub template. Switch to Native Voicebot or Sandbox to run live test calls.',
      engineSummary: `${this.code} stub`,
    };
  }

  async sendMessage(_ctx: AdapterContext, params: { channel: 'whatsapp' | 'sms'; phoneE164: string; body: string; idempotencyKey: string }) {
    return { sent: true, messageRef: `${this.code}_msg_${params.idempotencyKey}` };
  }

  async checkHealth(): Promise<HealthCheckResult> {
    return {
      ok: true,
      mode: 'stub',
      latencyMs: 1,
      capabilities: ['stub_template'],
      details: `${this.displayName} adapter stub ready for endpoint implementation (<1 day guide in /docs/05-voice-adapters-and-native-bot.md).`,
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
