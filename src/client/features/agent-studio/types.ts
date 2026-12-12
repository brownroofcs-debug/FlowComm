import type {
  ActionsConfig,
  AgentStudioPayload,
  BehaviorConfig,
  CallDynamicsConfig,
  CallType,
  DictionaryEntry,
  ExtractionFieldDef,
  KnowledgeFileSummary,
} from '../../../shared/agent-studio.ts';
import {
  DEFAULT_ACTIONS_CONFIG,
  DEFAULT_BEHAVIOR_CONFIG,
  DEFAULT_CALL_DYNAMICS,
  normalizeBehaviorConfig,
} from '../../../shared/agent-studio.ts';

export type StudioStepKey =
  | 'identity'
  | 'prompt'
  | 'behavior'
  | 'knowledge'
  | 'actions'
  | 'test_share';

export interface DriverOption {
  code: string;
  providerCode?: string;
  providerName?: string;
  modelName?: string;
  label: string;
  category: string;
  description: string;
  configured: boolean;
  envKeyHint: string;
  latencyMs: number;
  costPerMinInr: number;
  costPerMinUsd: number;
  supportsRealtimeLive?: boolean;
}

export interface EstimationConfig {
  usdToInr: number;
  modularOverheadMs: number;
  nativeDuplexLatencyMs: number;
  nativeDuplexCostPerMinInr: number;
  nativeDuplexCostPerMinUsd: number;
}

export interface VoiceCatalogResponse {
  credentialsStatus: Record<string, boolean>;
  estimationConfig: EstimationConfig;
  stt: DriverOption[];
  llm: DriverOption[];
  tts: DriverOption[];
  languages: string[];
}

export interface VoiceChoiceItem {
  id: string;
  label: string;
  ttsDriver: string;
  locale: string;
  gender: string;
  style: string;
  model?: string;
  source: 'live' | 'preset';
  available: boolean;
}

export interface VoicesFetchResponse {
  ttsDriver: string;
  voices: VoiceChoiceItem[];
  liveFetched: boolean;
  configured: boolean;
  note?: string;
}

export interface EngineProfileData {
  sttDriver: string;
  llmDriver: string;
  ttsDriver: string;
  telephonyDriver?: string;
  voiceName: string;
  languageCode: string;
}

export interface AgentAdminMeta {
  id: number;
  name: string;
  voiceLabel?: string;
  language?: string;
  status?: string;
  activeVersion: number;
  sourceOfTruth: 'platform' | 'provider';
  syncStatus: 'synced' | 'pending' | 'failed';
  lastSyncedAt: string | null;
  engineProfile?: EngineProfileData;
}

export interface PromptVersion {
  id: number;
  version: number;
  promptText: string;
  firstMessage: string;
  sourceOfTruth: string;
  changeNote: string;
  syncStatus?: string;
  syncedAt?: string | null;
  createdAt: string;
}

export interface AgentShareLinkItem {
  id: number;
  agentId: number;
  label: string;
  shareToken: string;
  hasPasscode: boolean;
  maxCalls: number | null;
  usedCalls: number;
  remainingCalls: number | null;
  expiresAt: string | null;
  revokedAt: string | null;
  lastTestedAt: string | null;
  createdAt: string;
  status: 'active' | 'revoked' | 'expired' | 'limit_reached';
}

export interface AgentStudioDraft {
  name: string;
  callType: CallType;
  specialization: string;
  language: string;
  status: 'active' | 'paused' | 'draft';
  voiceLabel: string;
  firstMessage: string;
  promptText: string;
  sourceOfTruth: 'platform' | 'provider';
  enableRag: boolean;
  callDynamics: CallDynamicsConfig;
  postCallExtraction: ExtractionFieldDef[];
  behaviorConfig: BehaviorConfig;
  dictionary: DictionaryEntry[];
  actionsConfig: ActionsConfig;
  sttDriver: string;
  llmDriver: string;
  ttsDriver: string;
  voiceName: string;
  languageCode: string;
}

export interface ProviderGroup {
  providerCode: string;
  providerName: string;
  anyConfigured: boolean;
  models: DriverOption[];
}

export interface ActionEndpointTestResult {
  ok: boolean;
  status: number;
  responseText: string;
  error?: string;
}

export function groupDriversByProvider(options: DriverOption[]): ProviderGroup[] {
  const map = new Map<string, ProviderGroup>();
  for (const opt of options) {
    const providerCode = opt.providerCode || opt.code.split('_')[0] || 'standard';
    const providerName = opt.providerName || opt.label.split(' ')[0] || 'Standard';
    const existing = map.get(providerCode);
    if (existing) {
      existing.models.push(opt);
      if (opt.configured) existing.anyConfigured = true;
    } else {
      map.set(providerCode, {
        providerCode,
        providerName,
        anyConfigured: opt.configured,
        models: [opt],
      });
    }
  }
  return Array.from(map.values());
}

export function findProviderCodeForDriver(options: DriverOption[], driverCode: string): string {
  const match = options.find((o) => o.code === driverCode);
  if (match?.providerCode) return match.providerCode;
  const groups = groupDriversByProvider(options);
  return groups[0]?.providerCode || '';
}

export function computeStackMetrics(
  catalog: VoiceCatalogResponse | null,
  sttCode: string,
  llmCode: string,
  ttsCode: string
) {
  if (!catalog) return null;
  const stt = catalog.stt.find((d) => d.code === sttCode) || catalog.stt[0];
  const llm = catalog.llm.find((d) => d.code === llmCode) || catalog.llm[0];
  const tts = catalog.tts.find((d) => d.code === ttsCode) || catalog.tts[0];
  if (!stt || !llm || !tts) return null;

  const isNativeDuplex = Boolean(
    stt.supportsRealtimeLive && llm.supportsRealtimeLive && tts.supportsRealtimeLive
  );
  const cfg = catalog.estimationConfig;
  const totalLatencyMs = isNativeDuplex
    ? cfg.nativeDuplexLatencyMs
    : stt.latencyMs + llm.latencyMs + tts.latencyMs + cfg.modularOverheadMs;

  const totalCostInr = isNativeDuplex
    ? cfg.nativeDuplexCostPerMinInr
    : Number((stt.costPerMinInr + llm.costPerMinInr + tts.costPerMinInr).toFixed(2));
  const totalCostUsd = isNativeDuplex
    ? cfg.nativeDuplexCostPerMinUsd
    : Number((stt.costPerMinUsd + llm.costPerMinUsd + tts.costPerMinUsd).toFixed(4));

  const missingKeys = Array.from(
    new Set([stt, llm, tts].filter((d) => !d.configured).map((d) => d.envKeyHint))
  );

  return {
    isNativeDuplex,
    totalLatencyMs,
    totalCostInr,
    totalCostUsd,
    allConfigured: missingKeys.length === 0,
    missingKeys,
    stt,
    llm,
    tts,
  };
}

export function buildInitialStudioDraft(
  agent: AgentStudioPayload,
  adminMeta: AgentAdminMeta | null,
  catalog: VoiceCatalogResponse | null
): AgentStudioDraft {
  const prof = adminMeta?.engineProfile;
  const behaviorConfig = normalizeBehaviorConfig(
    agent.behaviorConfig || DEFAULT_BEHAVIOR_CONFIG,
    agent.language
  );
  return {
    name: agent.name,
    callType: agent.callType || 'both',
    specialization: agent.specialization || 'General',
    language: agent.language || 'en-IN / hi-IN',
    status: agent.status || 'active',
    voiceLabel: agent.voiceLabel || '',
    firstMessage: agent.firstMessage || '',
    promptText: agent.activePromptText || '',
    sourceOfTruth: adminMeta?.sourceOfTruth || 'platform',
    enableRag: Boolean(agent.enableRag),
    callDynamics: agent.callDynamics || { ...DEFAULT_CALL_DYNAMICS },
    postCallExtraction: agent.postCallExtraction || [],
    behaviorConfig,
    dictionary: agent.dictionary || [],
    actionsConfig: agent.actionsConfig || { ...DEFAULT_ACTIONS_CONFIG },
    sttDriver: prof?.sttDriver || catalog?.stt[0]?.code || '',
    llmDriver: prof?.llmDriver || catalog?.llm[0]?.code || '',
    ttsDriver: prof?.ttsDriver || catalog?.tts[0]?.code || '',
    voiceName: prof?.voiceName || '',
    languageCode: prof?.languageCode || behaviorConfig.languagePolicy.primaryLanguage || 'en-IN',
  };
}

export function serializeDraftForCompare(
  draft: AgentStudioDraft,
  isPlatformOwner: boolean
): string {
  const base = {
    name: draft.name.trim(),
    callType: draft.callType,
    specialization: draft.specialization,
    language: draft.language.trim(),
    status: draft.status,
    voiceLabel: draft.voiceLabel.trim(),
    firstMessage: draft.firstMessage.trim(),
    promptText: draft.promptText,
    enableRag: draft.enableRag,
    callDynamics: draft.callDynamics,
    postCallExtraction: draft.postCallExtraction,
    behaviorConfig: draft.behaviorConfig,
    dictionary: draft.dictionary,
    actionsConfig: draft.actionsConfig,
  };
  if (!isPlatformOwner) return JSON.stringify(base);
  return JSON.stringify({
    ...base,
    sourceOfTruth: draft.sourceOfTruth,
    sttDriver: draft.sttDriver,
    llmDriver: draft.llmDriver,
    ttsDriver: draft.ttsDriver,
    voiceName: draft.voiceName,
    languageCode: draft.languageCode,
  });
}

export type KnowledgeFileList = KnowledgeFileSummary[];
