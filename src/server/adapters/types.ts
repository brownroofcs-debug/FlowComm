export type SttDriver =
  | 'gemini_transcribe'
  | 'gemini_transcribe_live'
  | 'sarvam_saarika'
  | 'deepgram_nova3'
  | 'deepgram_flux'
  | 'groq_whisper_turbo'
  | 'openai_gpt4o_transcribe'
  | 'openai_whisper'
  | 'assemblyai_streaming'
  | 'azure_speech_stt';

export type LlmDriver =
  | 'gemini_4_live'
  | 'gemini_4_hydrogen'
  | 'gemini_35_flash_lite'
  | 'gemini_4_neon'
  | 'groq_llama33_70b'
  | 'groq_llama4_scout'
  | 'openai_gpt4o_mini'
  | 'openai_gpt41_mini'
  | 'anthropic_claude_haiku'
  | 'anthropic_claude_sonnet'
  | 'sarvam_m';

export type TtsDriver =
  | 'gemini_38_tts'
  | 'gemini_38_flash_tts'
  | 'sarvam_bulbul'
  | 'sarvam_bulbul_v4'
  | 'murf_studio'
  | 'murf_falcon'
  | 'elevenlabs_flash_v25'
  | 'elevenlabs_multilingual_v2'
  | 'cartesia_sonic2'
  | 'deepgram_aura2'
  | 'openai_gpt4o_mini_tts'
  | 'azure_neural_tts';

export type TelephonyDriver = 'webrtc' | 'sip_trunk';
export type CallLifecycleDirection = 'outbound' | 'inbound' | 'web_test';

export interface NativeEngineProfile {
  sttDriver: SttDriver;
  llmDriver: LlmDriver;
  ttsDriver: TtsDriver;
  telephonyDriver: TelephonyDriver;
  voiceName: string;
  languageCode: string;
}

export interface NativeCostMetadata {
  engine: string;
  sttDriver: string;
  llmDriver: string;
  ttsDriver: string;
  telephonyDriver: string;
  durationSec: number;
  inputTokens: number;
  outputTokens: number;
  ttsCharacters: number;
  sttCostInr: number;
  llmCostInr: number;
  ttsCostInr: number;
  telephonyCostInr: number;
  totalCostInr: number;
  currency: 'INR';
}

export interface AdapterContext {
  tenantId: number;
  opaqueWebhookToken?: string;
  credentials: Record<string, string>;
  engineConfig?: Record<string, unknown>;
  rateLimitPerSec?: number;
}

export interface NormalizedAgentInput {
  name: string;
  voiceLabel: string;
  language: string;
  firstMessage: string;
  promptText: string;
  variables?: string[];
  engineProfile?: Partial<NativeEngineProfile>;
}

export interface NormalizedAgent {
  externalAgentRef: string;
  name: string;
  voiceLabel: string;
  language: string;
  firstMessage: string;
  promptText: string;
  variables?: string[];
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

export interface NormalizedTranscriptTurn {
  speaker: 'agent' | 'customer';
  text: string;
  atSec: number;
}

export interface NormalizedCallRecord {
  externalCallRef: string;
  direction?: CallLifecycleDirection;
  status: 'completed' | 'no_answer' | 'busy' | 'failed';
  providerDisposition?: string | null;
  durationSec: number;
  transcript: NormalizedTranscriptTurn[];
  extractedVars: Record<string, unknown>;
  recordingUrl?: string;
  recordingAudioBase64?: string;
  recordingMime?: string;
  startedAtIso?: string;
  endedAtIso?: string;
  costMetadata?: NativeCostMetadata;
}

export interface NormalizedWebhookEvent {
  eventType: 'call.completed' | 'call.failed' | 'campaign.paused';
  externalCallRef: string;
  status: 'completed' | 'no_answer' | 'busy' | 'failed';
  providerDisposition?: string | null;
  durationSec: number;
  transcript: NormalizedTranscriptTurn[];
  extractedVars: Record<string, unknown>;
  recordingUrl?: string;
  recordingAudioBase64?: string;
  recordingMime?: string;
  costMetadata?: NativeCostMetadata;
}

export interface WebCallTurnResult {
  replyText: string;
  audioBase64?: string;
  audioMime?: string;
  engineSummary: string; // Server-side telemetry only; stripped for tenant views
  costMetadata?: NativeCostMetadata; // Server-side telemetry only; stripped for tenant views
}

export interface NormalizedCallSessionStart {
  sessionRef: string;
  externalCallRef: string;
  direction: CallLifecycleDirection;
  startedAtIso: string;
  mode: 'live' | 'sandbox' | 'stub';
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
  ): Promise<NormalizedTranscriptTurn[]>;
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
  startCallSession?(
    ctx: AdapterContext,
    params: {
      direction: CallLifecycleDirection;
      externalAgentRef?: string;
      callerId?: string;
      calleePhoneE164?: string;
      variables?: Record<string, unknown>;
    }
  ): Promise<NormalizedCallSessionStart>;
}
