import crypto from 'node:crypto';
import {
  generateAgentReplyTurn,
  getCostTariffsForDriverProfile,
  normalizeEngineProfile,
  synthesizeAgentSpeech,
} from '../lib/voice-catalog.ts';
import {
  normalizeProviderCallStatus,
  normalizeProviderExtractedFields,
  normalizeProviderOutcome,
} from './mappings.ts';
import {
  AdapterContext,
  CallLifecycleDirection,
  HealthCheckResult,
  NativeCostMetadata,
  NativeEngineProfile,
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

const TELEPHONY_RATE_PER_MIN_INR: Record<string, number> = {
  webrtc: 0.04,
  sip_trunk: 0.65,
};

export function calculateNativeCostMetadata(params: {
  profile: NativeEngineProfile;
  durationSec: number;
  inputChars?: number;
  outputChars?: number;
  ttsCharacters?: number;
  direction?: CallLifecycleDirection;
}): NativeCostMetadata {
  const safeDuration = Math.max(0, Math.round(params.durationSec));
  const durationMin = safeDuration / 60;
  const inputTokens = Math.max(40, Math.round((params.inputChars || Math.max(180, safeDuration * 22)) / 4));
  const outputTokens = Math.max(24, Math.round((params.outputChars || Math.max(90, safeDuration * 14)) / 4));
  const ttsChars = Math.max(0, params.ttsCharacters ?? (params.outputChars || Math.max(80, safeDuration * 14)));

  const tariffs = getCostTariffsForDriverProfile(params.profile);
  const telDriver = params.direction === 'web_test' ? 'webrtc' : params.profile.telephonyDriver;
  const telRate = TELEPHONY_RATE_PER_MIN_INR[telDriver] ?? 0.65;

  const sttCostInr = Number((durationMin * tariffs.sttPerMinInr).toFixed(4));
  const llmCostInr = Number((durationMin * tariffs.llmPerMinInr).toFixed(4));
  const ttsCostInr = Number((durationMin * tariffs.ttsPerMinInr).toFixed(4));
  const telephonyCostInr =
    params.direction === 'web_test' ? 0 : Number((durationMin * telRate).toFixed(4));
  const totalCostInr = Number((sttCostInr + llmCostInr + ttsCostInr + telephonyCostInr).toFixed(4));

  return {
    engine: 'native_voicebot',
    sttDriver: params.profile.sttDriver,
    llmDriver: params.profile.llmDriver,
    ttsDriver: params.profile.ttsDriver,
    telephonyDriver: telDriver,
    durationSec: safeDuration,
    inputTokens,
    outputTokens,
    ttsCharacters: ttsChars,
    sttCostInr,
    llmCostInr,
    ttsCostInr,
    telephonyCostInr,
    totalCostInr,
    currency: 'INR',
  };
}

function createSilentTestWavBase64(durationMs = 600): string {
  const sampleRate = 16000;
  const numSamples = Math.floor((sampleRate * durationMs) / 1000);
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
    const sample = Math.sin((2 * Math.PI * 520 * i) / sampleRate) * 0.1 * 32767;
    wav.writeInt16LE(Math.round(sample), 44 + i * 2);
  }
  return wav.toString('base64');
}

export class NativeVoicebotAdapter implements VoiceProviderAdapter {
  readonly code = 'native_voicebot';
  readonly displayName = 'Flow Comm Native Voicebot';
  readonly kind = 'native' as const;

  private agentRegistry = new Map<number, Map<string, NormalizedAgent>>();
  private callRegistry = new Map<number, Map<string, NormalizedCallRecord>>();
  private campaignStatus = new Map<number, Map<number, 'running' | 'paused' | 'stopped'>>();

  private getTenantAgents(tenantId: number) {
    let map = this.agentRegistry.get(tenantId);
    if (!map) {
      map = new Map();
      this.agentRegistry.set(tenantId, map);
    }
    return map;
  }

  private getTenantCalls(tenantId: number) {
    let map = this.callRegistry.get(tenantId);
    if (!map) {
      map = new Map();
      this.callRegistry.set(tenantId, map);
    }
    return map;
  }

  resolveProfile(
    ctx: AdapterContext,
    override?: Partial<NativeEngineProfile>
  ): NativeEngineProfile {
    const cfg = (ctx.engineConfig || {}) as Partial<NativeEngineProfile>;
    return normalizeEngineProfile({
      ...cfg,
      ...override,
      telephonyDriver:
        override?.telephonyDriver ||
        cfg.telephonyDriver ||
        (process.env.NATIVE_VOICEBOT_DEFAULT_TELEPHONY as NativeEngineProfile['telephonyDriver']) ||
        'webrtc',
    });
  }

  async createAgent(ctx: AdapterContext, input: NormalizedAgentInput): Promise<NormalizedAgent> {
    const agent: NormalizedAgent = {
      externalAgentRef: `nv_agent_${crypto.randomBytes(6).toString('hex')}`,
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

  async updateAgent(
    ctx: AdapterContext,
    externalAgentRef: string,
    input: Partial<NormalizedAgentInput>
  ): Promise<NormalizedAgent> {
    const map = this.getTenantAgents(ctx.tenantId);
    const existing = map.get(externalAgentRef);
    const updated: NormalizedAgent = {
      externalAgentRef,
      name: input.name || existing?.name || 'Updated Voice Agent',
      voiceLabel: input.voiceLabel || existing?.voiceLabel || 'Kore',
      language: input.language || existing?.language || 'en-IN / hi-IN',
      firstMessage: input.firstMessage || existing?.firstMessage || 'Hello, calling from our team.',
      promptText: input.promptText ?? existing?.promptText ?? '',
      variables: input.variables || existing?.variables || [],
      status: existing?.status || 'active',
    };
    map.set(externalAgentRef, updated);
    return updated;
  }

  async listAgents(ctx: AdapterContext): Promise<NormalizedAgent[]> {
    return Array.from(this.getTenantAgents(ctx.tenantId).values());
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
    const externalCallRef = `nv_call_${crypto.randomBytes(6).toString('hex')}`;
    const startedAtIso = new Date().toISOString();
    const profile = this.resolveProfile(ctx);
    const transcript: NormalizedTranscriptTurn[] = [
      {
        speaker: 'agent',
        text: `Session initialized for ${params.direction} interaction.`,
        atSec: 0,
      },
    ];
    this.getTenantCalls(ctx.tenantId).set(externalCallRef, {
      externalCallRef,
      direction: params.direction,
      status: 'completed',
      providerDisposition: 'Follow Up',
      durationSec: 32,
      transcript,
      extractedVars: normalizeProviderExtractedFields(this.code, params.variables || {}),
      recordingAudioBase64: createSilentTestWavBase64(500),
      recordingMime: 'audio/wav',
      startedAtIso,
      endedAtIso: new Date(Date.now() + 32_000).toISOString(),
      costMetadata: calculateNativeCostMetadata({
        profile,
        durationSec: 32,
        direction: params.direction,
      }),
    });

    return {
      sessionRef: `nv_sess_${crypto.randomBytes(5).toString('hex')}`,
      externalCallRef,
      direction: params.direction,
      startedAtIso,
      mode: process.env.GEMINI_API_KEY ? 'live' : 'sandbox',
    };
  }

  async pushLeadBatch(
    ctx: AdapterContext,
    campaignId: number,
    leads: NormalizedLeadInput[]
  ): Promise<{ accepted: number; batchRef: string }> {
    const profile = this.resolveProfile(ctx);
    const callMap = this.getTenantCalls(ctx.tenantId);

    for (const lead of leads) {
      const ref = `nv_call_${campaignId}_${lead.leadId}_${crypto.randomBytes(3).toString('hex')}`;
      const durationSec = 42;
      const transcript: NormalizedTranscriptTurn[] = [
        {
          speaker: 'agent',
          text: `Hello ${lead.fullName || 'there'}, following up on your inquiry.`,
          atSec: 0,
        },
        {
          speaker: 'customer',
          text: 'Yes, please share the requested information.',
          atSec: 15,
        },
      ];
      callMap.set(ref, {
        externalCallRef: ref,
        direction: 'outbound',
        status: 'completed',
        providerDisposition: 'Follow Up',
        durationSec,
        transcript,
        extractedVars: normalizeProviderExtractedFields(this.code, lead.variables),
        recordingMime: 'audio/wav',
        startedAtIso: new Date(Date.now() - durationSec * 1000).toISOString(),
        endedAtIso: new Date().toISOString(),
        costMetadata: calculateNativeCostMetadata({
          profile,
          durationSec,
          direction: 'outbound',
          inputChars: JSON.stringify(lead.variables || {}).length + 220,
          outputChars: transcript[0].text.length + 120,
        }),
      });
    }

    return {
      accepted: leads.length,
      batchRef: `nv_batch_${crypto.randomBytes(5).toString('hex')}`,
    };
  }

  async startCampaign(ctx: AdapterContext, campaign: NormalizedCampaignInput) {
    const map = this.campaignStatus.get(ctx.tenantId) || new Map();
    map.set(campaign.campaignId, 'running');
    this.campaignStatus.set(ctx.tenantId, map);
    return { started: true };
  }

  async pauseCampaign(ctx: AdapterContext, campaignId: number) {
    const map = this.campaignStatus.get(ctx.tenantId) || new Map();
    map.set(campaignId, 'paused');
    this.campaignStatus.set(ctx.tenantId, map);
    return { paused: true };
  }

  async stopCampaign(ctx: AdapterContext, campaignId: number) {
    const map = this.campaignStatus.get(ctx.tenantId) || new Map();
    map.set(campaignId, 'stopped');
    this.campaignStatus.set(ctx.tenantId, map);
    return { stopped: true };
  }

  async fetchCalls(ctx: AdapterContext, sinceIso: string): Promise<NormalizedCallRecord[]> {
    const sinceMs = sinceIso ? new Date(sinceIso).getTime() : 0;
    return Array.from(this.getTenantCalls(ctx.tenantId).values()).filter((c) => {
      if (!sinceMs || !c.startedAtIso) return true;
      return new Date(c.startedAtIso).getTime() >= sinceMs;
    });
  }

  async fetchRecording(ctx: AdapterContext, externalCallRef: string) {
    const rec = this.getTenantCalls(ctx.tenantId).get(externalCallRef);
    if (!rec) return null;
    return {
      audioBase64: rec.recordingAudioBase64 || createSilentTestWavBase64(500),
      mimeType: rec.recordingMime || 'audio/wav',
    };
  }

  async fetchTranscript(ctx: AdapterContext, externalCallRef: string) {
    return this.getTenantCalls(ctx.tenantId).get(externalCallRef)?.transcript || [];
  }

  async handleWebhook(
    ctx: AdapterContext,
    rawBody: string
  ): Promise<NormalizedWebhookEvent> {
    const parsed = JSON.parse(rawBody || '{}') as Record<string, unknown>;
    const profile = this.resolveProfile(ctx);
    const status = normalizeProviderCallStatus(this.code, String(parsed.status || 'completed'));
    const durationSec = Number(parsed.durationSec ?? parsed.duration_sec ?? 0);
    const transcript = Array.isArray(parsed.transcript)
      ? (parsed.transcript as NormalizedTranscriptTurn[])
      : [];
    const extractedVars = normalizeProviderExtractedFields(
      this.code,
      (parsed.extractedVars || parsed.extracted_vars || {}) as Record<string, unknown>
    );
    const providerDisposition = normalizeProviderOutcome(
      this.code,
      String(parsed.outcome || parsed.disposition || '')
    );

    const externalCallRef = String(parsed.externalCallRef || parsed.call_id || `nv_call_${Date.now()}`);
    const costMetadata = calculateNativeCostMetadata({
      profile,
      durationSec,
      direction: 'outbound',
      outputChars: transcript.map((t) => t.text || '').join(' ').length,
    });

    this.getTenantCalls(ctx.tenantId).set(externalCallRef, {
      externalCallRef,
      direction: 'outbound',
      status,
      providerDisposition,
      durationSec,
      transcript,
      extractedVars,
      recordingMime: 'audio/wav',
      startedAtIso: new Date(Date.now() - durationSec * 1000).toISOString(),
      endedAtIso: new Date().toISOString(),
      costMetadata,
    });

    return {
      eventType: (parsed.eventType as NormalizedWebhookEvent['eventType']) || 'call.completed',
      externalCallRef,
      status,
      providerDisposition,
      durationSec,
      transcript,
      extractedVars,
      costMetadata,
    };
  }

  async startWebCall(
    ctx: AdapterContext,
    params: {
      systemPrompt: string;
      firstMessage: string;
      history: Array<{ role: 'user' | 'assistant'; text: string }>;
      userMessage: string;
      engineProfile?: Partial<NativeEngineProfile>;
    }
  ): Promise<WebCallTurnResult> {
    const profile = this.resolveProfile(ctx, params.engineProfile);
    const { replyText } = await generateAgentReplyTurn({
      llmDriver: profile.llmDriver,
      systemPrompt: params.systemPrompt,
      firstMessage: params.firstMessage,
      history: params.history,
      userMessage: params.userMessage,
      credentials: ctx.credentials,
    });

    const speech = await synthesizeAgentSpeech({
      ttsDriver: profile.ttsDriver,
      voiceName: profile.voiceName,
      languageCode: profile.languageCode,
      text: replyText,
      credentials: ctx.credentials,
    });

    const inputChars =
      params.systemPrompt.length +
      params.userMessage.length +
      params.history.reduce((sum, h) => sum + h.text.length, 0);
    const costMetadata = calculateNativeCostMetadata({
      profile,
      durationSec: Math.max(8, Math.round(replyText.length / 12)),
      inputChars,
      outputChars: replyText.length,
      ttsCharacters: replyText.length,
      direction: 'web_test',
    });

    return {
      replyText,
      audioBase64: speech.audioBase64,
      audioMime: speech.audioMime,
      engineSummary: `STT=${profile.sttDriver} | LLM=${profile.llmDriver} | TTS=${profile.ttsDriver} (${speech.voiceUsed})`,
      costMetadata,
    };
  }

  async sendMessage(
    _ctx: AdapterContext,
    params: { channel: 'whatsapp' | 'sms'; phoneE164: string; body: string; idempotencyKey: string }
  ) {
    return {
      sent: true,
      messageRef: `nv_msg_${params.channel}_${crypto.randomBytes(5).toString('hex')}`,
    };
  }

  async checkHealth(ctx: AdapterContext): Promise<HealthCheckResult> {
    const start = Date.now();
    const profile = this.resolveProfile(ctx);
    const hasGemini = Boolean(process.env.GEMINI_API_KEY);
    return {
      ok: true,
      mode: hasGemini ? 'live' : 'sandbox',
      latencyMs: Date.now() - start,
      capabilities: [
        'createAgent',
        'updateAgent',
        'listAgents',
        'startCallSession',
        'startCampaign',
        'pauseCampaign',
        'stopCampaign',
        'fetchCalls',
        'fetchRecording',
        'fetchTranscript',
        'startWebCall',
        'tts',
        'stt',
        'costTelemetry',
      ],
      details: `Active pipeline: STT(${profile.sttDriver}), LLM(${profile.llmDriver}), TTS(${profile.ttsDriver}), Transport(${profile.telephonyDriver})`,
    };
  }
}
