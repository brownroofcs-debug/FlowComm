export type SttDriver = 'gemini_transcribe' | 'sarvam_saarika' | 'openai_whisper';
export type LlmDriver = 'gemini_4_hydrogen' | 'gemini_4_live' | 'openai_gpt4o_mini';
export type TtsDriver = 'gemini_38_tts' | 'sarvam_bulbul' | 'murf_studio';
export type TelephonyDriver = 'webrtc' | 'sip_trunk';

export interface NativeEngineProfile {
  sttDriver: SttDriver;
  llmDriver: LlmDriver;
  ttsDriver: TtsDriver;
  telephonyDriver: TelephonyDriver;
  voiceName: string;
  languageCode: string;
}

export interface AdapterContext {
  tenantId: number;
  opaqueWebhookToken?: string;
  credentials: Record<string, string>;
  engineConfig?: Record<string, unknown>;
}

export interface NormalizedAgentInput {
  name: string;
  voiceLabel: string;
  language: string;
  firstMessage: string;
  promptText: string;
  engineProfile?: Partial<NativeEngineProfile>;
}

export interface NormalizedAgent {
  externalAgentRef: string;
  name: string;
  voiceLabel: string;
  language: string;
  firstMessage: string;
  promptText: string;
  status: 'active' | 'paused' | 'draft';
}

export interface NormalizedLeadInput {
  leadId: number;
  fullName: string;
  phoneE164: string;
  variables: Record<string, unknown>;
}

export interface NormalizedCampaignInput {
  campaignId: number;
  name: string;
  externalAgentRef: string;
  callerId: string;
  concurrencyCap: number;
  controlEpoch: number;
}

export interface NormalizedCallRecord {
  externalCallRef: string;
  status: 'completed' | 'no_answer' | 'busy' | 'failed';
  durationSec: number;
  transcript: Array<{ speaker: 'agent' | 'customer'; text: string; atSec: number }>;
  extractedVars: Record<string, unknown>;
  recordingUrl?: string;
  recordingAudioBase64?: string;
  recordingMime?: string;
}

export interface NormalizedWebhookEvent {
  eventType: 'call.completed' | 'call.failed' | 'campaign.paused';
  externalCallRef: string;
  status: 'completed' | 'no_answer' | 'busy' | 'failed';
  durationSec: number;
  transcript: Array<{ speaker: 'agent' | 'customer'; text: string; atSec: number }>;
  extractedVars: Record<string, unknown>;
}

export interface WebCallTurnResult {
  replyText: string;
  audioBase64?: string;
  audioMime?: string;
  engineSummary: string; // Server-side telemetry only; stripped for tenant views
}

export interface HealthCheckResult {
  ok: boolean;
  mode: 'live' | 'sandbox' | 'stub';
  latencyMs: number;
  capabilities: string[];
  details: string;
}

export interface VoiceProviderAdapter {
  readonly code: string;
  readonly displayName: string;
  readonly kind: 'native' | 'external';
  createAgent(ctx: AdapterContext, input: NormalizedAgentInput): Promise<NormalizedAgent>;
  updateAgent(
    ctx: AdapterContext,
    externalAgentRef: string,
    input: Partial<NormalizedAgentInput>
  ): Promise<NormalizedAgent>;
  listAgents(ctx: AdapterContext): Promise<NormalizedAgent[]>;
  pushLeadBatch(
    ctx: AdapterContext,
    campaignId: number,
    leads: NormalizedLeadInput[]
  ): Promise<{ accepted: number; batchRef: string }>;
  startCampaign(ctx: AdapterContext, campaign: NormalizedCampaignInput): Promise<{ started: boolean }>;
  pauseCampaign(ctx: AdapterContext, campaignId: number): Promise<{ paused: boolean }>;
  stopCampaign(ctx: AdapterContext, campaignId: number): Promise<{ stopped: boolean }>;
  fetchCalls(ctx: AdapterContext, sinceIso: string): Promise<NormalizedCallRecord[]>;
  fetchRecording(
    ctx: AdapterContext,
    externalCallRef: string
  ): Promise<{ audioBase64?: string; mimeType: string } | null>;
  fetchTranscript(
    ctx: AdapterContext,
    externalCallRef: string
  ): Promise<Array<{ speaker: 'agent' | 'customer'; text: string; atSec: number }>>;
  handleWebhook(
    ctx: AdapterContext,
    rawBody: string,
    headers: Record<string, string | undefined>
  ): Promise<NormalizedWebhookEvent>;
  startWebCall(
    ctx: AdapterContext,
    params: {
      systemPrompt: string;
      firstMessage: string;
      history: Array<{ role: 'user' | 'assistant'; text: string }>;
      userMessage: string;
      engineProfile?: Partial<NativeEngineProfile>;
    }
  ): Promise<WebCallTurnResult>;
  sendMessage(
    ctx: AdapterContext,
    params: { channel: 'whatsapp' | 'sms'; phoneE164: string; body: string; idempotencyKey: string }
  ): Promise<{ sent: boolean; messageRef: string }>;
  checkHealth(ctx: AdapterContext): Promise<HealthCheckResult>;
}
