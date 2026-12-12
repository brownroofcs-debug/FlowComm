export type CallType = 'inbound' | 'outbound' | 'both';

export const CALL_TYPE_OPTIONS: Array<{ value: CallType; label: string }> = [
  { value: 'inbound', label: 'Inbound' },
  { value: 'outbound', label: 'Outbound' },
  { value: 'both', label: 'Inbound & Outbound' },
];

export const SPECIALIZATION_OPTIONS = [
  'General',
  'Insurance',
  'Healthcare',
  'BFSI',
  'Recruitment',
  'Real Estate',
  'Retail & Support',
] as const;

export const PROMPT_VARIABLE_TOKENS = [
  { token: '{{customer_name}}', label: 'Customer Name' },
  { token: '{{phone}}', label: 'Phone Number' },
  { token: '{{campaign_name}}', label: 'Campaign Name' },
  { token: '{{city}}', label: 'City' },
  { token: '{{agent_name}}', label: 'Agent Name' },
];

export interface CallDynamicsConfig {
  responseDelayMs: number;
  interruptionSensitivity: 'low' | 'balanced' | 'high';
  silenceTimeoutSec: number;
  maxDurationSec: number;
  backchanneling: boolean;
  idleReminderEnabled: boolean;
  idleReminderText: string;
}

export interface ExtractionFieldDef {
  id: string;
  key: string;
  label: string;
  type: 'text' | 'number' | 'boolean' | 'enum';
  enumValues?: string[];
  description: string;
  required?: boolean;
}

export interface BehaviorConfig {
  turnDetection: {
    eagerness: 'low' | 'balanced' | 'high';
    minSpeechMs: number;
    endpointSilenceMs: number;
    allowBargeIn: boolean;
  };
  transfer: {
    enabled: boolean;
    targetNumber: string;
    transferMode: 'warm' | 'cold';
    triggerPhrases: string[];
  };
  noiseCancellation: {
    enabled: boolean;
    level: 'standard' | 'aggressive';
  };
  advanceSettings: {
    thinkingDepth: 'minimal' | 'low' | 'medium' | 'high';
    speakingRate: number;
    fillerWords: boolean;
    fillerChoices: string[];
  };
}

export const FILLER_PRESET_GROUPS: Array<{
  id: 'english' | 'tamil' | 'hindi';
  label: string;
  choices: string[];
}> = [
  {
    id: 'english',
    label: 'English',
    choices: ['Okay', 'Got it', 'Umm', 'Uh-huh', 'One moment', 'Let me check', 'Sure thing', 'Right'],
  },
  {
    id: 'tamil',
    label: 'Tamil (தமிழ்)',
    choices: ['சரிங்க', 'ம்ம்', 'ஆமாங்க', 'ஒரு நிமிஷம்', 'புரியுதுங்க', 'பார்க்கிறேன்'],
  },
  {
    id: 'hindi',
    label: 'Hindi (हिन्दी)',
    choices: ['जी', 'अच्छा', 'हम्म', 'एक मिनट', 'ठीक है', 'समझ गया'],
  },
];

export function getRecommendedFillersForLanguage(language?: string): string[] {
  const lower = (language || '').toLowerCase();
  if (lower.includes('tamil') || lower.includes('ta-in')) {
    return ['சரிங்க', 'ம்ம்', 'ஒரு நிமிஷம்', 'புரியுதுங்க'];
  }
  if (lower.includes('hindi') || lower.includes('hi-in')) {
    return ['जी', 'अच्छा', 'हम्म', 'एक मिनट'];
  }
  return ['Okay', 'Got it', 'Umm', 'One moment'];
}

export interface DictionaryEntry {
  id: string;
  term: string;
  pronunciation: string;
  caseSensitive?: boolean;
}

export interface AgentFunctionToolDef {
  id: string;
  name: string;
  description: string;
  method: 'GET' | 'POST' | 'PUT';
  url: string;
  headersJson?: Record<string, string>;
  parametersSchemaJson?: string;
  enabled: boolean;
  builtin?: boolean;
}

export interface HttpPipelineConfig {
  enabled: boolean;
  method: 'GET' | 'POST';
  url: string;
  headersJson?: Record<string, string>;
  bodyTemplate?: string;
}

export interface PostCallWebhookConfig {
  enabled: boolean;
  url: string;
  secretHeaderName?: string;
  includeTranscript: boolean;
  includeExtraction: boolean;
}

export interface ActionsConfig {
  functions: AgentFunctionToolDef[];
  preCallPipeline: HttpPipelineConfig;
  postCallWebhook: PostCallWebhookConfig;
  postCallRequest: HttpPipelineConfig;
}

export interface KnowledgeFileSummary {
  id: number;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  charCount: number;
  chunkCount: number;
  enabled: boolean;
  previewText: string;
  createdAt: string;
}

export interface AgentStudioPayload {
  id: number;
  name: string;
  callType: CallType;
  specialization: string;
  language: string;
  status: 'active' | 'paused' | 'draft';
  voiceLabel: string;
  firstMessage: string;
  activePromptText: string;
  activeVersion: number;
  enableRag: boolean;
  callDynamics: CallDynamicsConfig;
  postCallExtraction: ExtractionFieldDef[];
  behaviorConfig: BehaviorConfig;
  dictionary: DictionaryEntry[];
  actionsConfig: ActionsConfig;
  knowledgeFiles?: KnowledgeFileSummary[];
  usageType?: string;
  createdAt?: string;
  updatedAt: string;
}

export const DEFAULT_CALL_DYNAMICS: CallDynamicsConfig = {
  responseDelayMs: 250,
  interruptionSensitivity: 'balanced',
  silenceTimeoutSec: 12,
  maxDurationSec: 600,
  backchanneling: true,
  idleReminderEnabled: true,
  idleReminderText: 'Are you still there? Please feel free to share whenever ready.',
};

export const DEFAULT_BEHAVIOR_CONFIG: BehaviorConfig = {
  turnDetection: {
    eagerness: 'balanced',
    minSpeechMs: 240,
    endpointSilenceMs: 480,
    allowBargeIn: true,
  },
  transfer: {
    enabled: false,
    targetNumber: '',
    transferMode: 'warm',
    triggerPhrases: ['speak to a human', 'transfer to agent', 'connect to manager'],
  },
  noiseCancellation: {
    enabled: true,
    level: 'standard',
  },
  advanceSettings: {
    thinkingDepth: 'minimal',
    speakingRate: 1.0,
    fillerWords: false,
    fillerChoices: ['Okay', 'Got it', 'One moment'],
  },
};

export const DEFAULT_ACTIONS_CONFIG: ActionsConfig = {
  functions: [],
  preCallPipeline: {
    enabled: false,
    method: 'POST',
    url: '',
    headersJson: {},
    bodyTemplate: '{"phone":"{{phone}}","customer_name":"{{customer_name}}"}',
  },
  postCallWebhook: {
    enabled: false,
    url: '',
    secretHeaderName: 'X-FlowComm-Signature',
    includeTranscript: true,
    includeExtraction: true,
  },
  postCallRequest: {
    enabled: false,
    method: 'POST',
    url: '',
    headersJson: {},
    bodyTemplate: '{"call_id":"{{call_id}}","disposition":"{{disposition}}","extracted":{{extracted_json}}}',
  },
};

function clampNum(val: unknown, fallback: number, min: number, max: number): number {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function normalizeCallType(raw: unknown): CallType {
  if (raw === 'inbound' || raw === 'outbound' || raw === 'both') return raw;
  return 'both';
}

export function normalizeCallDynamics(raw: unknown): CallDynamicsConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const sens = r.interruptionSensitivity;
  return {
    responseDelayMs: clampNum(r.responseDelayMs, DEFAULT_CALL_DYNAMICS.responseDelayMs, 0, 3000),
    interruptionSensitivity: sens === 'low' || sens === 'high' ? sens : 'balanced',
    silenceTimeoutSec: clampNum(r.silenceTimeoutSec, DEFAULT_CALL_DYNAMICS.silenceTimeoutSec, 3, 60),
    maxDurationSec: clampNum(r.maxDurationSec, DEFAULT_CALL_DYNAMICS.maxDurationSec, 30, 3600),
    backchanneling:
      typeof r.backchanneling === 'boolean' ? r.backchanneling : DEFAULT_CALL_DYNAMICS.backchanneling,
    idleReminderEnabled:
      typeof r.idleReminderEnabled === 'boolean'
        ? r.idleReminderEnabled
        : DEFAULT_CALL_DYNAMICS.idleReminderEnabled,
    idleReminderText:
      typeof r.idleReminderText === 'string' && r.idleReminderText.trim()
        ? r.idleReminderText.trim().slice(0, 300)
        : DEFAULT_CALL_DYNAMICS.idleReminderText,
  };
}

export function normalizePostCallExtraction(raw: unknown): ExtractionFieldDef[] {
  if (!Array.isArray(raw)) return [];
  const out: ExtractionFieldDef[] = [];
  const seenKeys = new Set<string>();
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawKey = String(rec.key || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!rawKey || seenKeys.has(rawKey)) continue;
    seenKeys.add(rawKey);
    const t = rec.type;
    const type: ExtractionFieldDef['type'] =
      t === 'number' || t === 'boolean' || t === 'enum' ? t : 'text';
    const enumValues = Array.isArray(rec.enumValues)
      ? rec.enumValues.map((v) => String(v || '').trim()).filter(Boolean).slice(0, 20)
      : undefined;
    out.push({
      id: String(rec.id || rawKey),
      key: rawKey,
      label: String(rec.label || rawKey).trim().slice(0, 80) || rawKey,
      type,
      ...(enumValues && enumValues.length > 0 ? { enumValues } : {}),
      description: String(rec.description || '').trim().slice(0, 300),
      required: Boolean(rec.required),
    });
  }
  return out;
}

export function normalizeBehaviorConfig(raw: unknown): BehaviorConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const td = (r.turnDetection && typeof r.turnDetection === 'object' ? r.turnDetection : {}) as Record<string, unknown>;
  const tr = (r.transfer && typeof r.transfer === 'object' ? r.transfer : {}) as Record<string, unknown>;
  const nc = (r.noiseCancellation && typeof r.noiseCancellation === 'object' ? r.noiseCancellation : {}) as Record<string, unknown>;
  const adv = (r.advanceSettings && typeof r.advanceSettings === 'object' ? r.advanceSettings : {}) as Record<string, unknown>;

  const eagerness = td.eagerness === 'low' || td.eagerness === 'high' ? td.eagerness : 'balanced';
  const transferMode = tr.transferMode === 'cold' ? 'cold' : 'warm';
  const ncLevel = nc.level === 'aggressive' ? 'aggressive' : 'standard';
  const depth =
    adv.thinkingDepth === 'minimal' ||
    adv.thinkingDepth === 'low' ||
    adv.thinkingDepth === 'medium' ||
    adv.thinkingDepth === 'high'
      ? adv.thinkingDepth
      : 'minimal';

  const rawFillers = Array.isArray(adv.fillerChoices) ? adv.fillerChoices : [];
  const fillerChoices = Array.from(
    new Set(
      rawFillers
        .map((f) => String(f || '').trim().slice(0, 48))
        .filter(Boolean)
    )
  ).slice(0, 15);

  return {
    turnDetection: {
      eagerness,
      minSpeechMs: clampNum(td.minSpeechMs, DEFAULT_BEHAVIOR_CONFIG.turnDetection.minSpeechMs, 80, 2000),
      endpointSilenceMs: clampNum(
        td.endpointSilenceMs,
        DEFAULT_BEHAVIOR_CONFIG.turnDetection.endpointSilenceMs,
        200,
        3000
      ),
      allowBargeIn:
        typeof td.allowBargeIn === 'boolean'
          ? td.allowBargeIn
          : DEFAULT_BEHAVIOR_CONFIG.turnDetection.allowBargeIn,
    },
    transfer: {
      enabled: Boolean(tr.enabled),
      targetNumber: typeof tr.targetNumber === 'string' ? tr.targetNumber.trim().slice(0, 32) : '',
      transferMode,
      triggerPhrases: Array.isArray(tr.triggerPhrases)
        ? tr.triggerPhrases.map((p) => String(p || '').trim()).filter(Boolean).slice(0, 15)
        : DEFAULT_BEHAVIOR_CONFIG.transfer.triggerPhrases,
    },
    noiseCancellation: {
      enabled:
        typeof nc.enabled === 'boolean'
          ? nc.enabled
          : DEFAULT_BEHAVIOR_CONFIG.noiseCancellation.enabled,
      level: ncLevel,
    },
    advanceSettings: {
      thinkingDepth: depth,
      speakingRate: Number(clampNum(adv.speakingRate, 1.0, 0.7, 1.4).toFixed(2)),
      fillerWords: Boolean(adv.fillerWords),
      fillerChoices,
    },
  };
}

export function normalizeDictionary(raw: unknown): DictionaryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: DictionaryEntry[] = [];
  for (const item of raw.slice(0, 100)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const term = String(rec.term || '').trim().slice(0, 120);
    const pronunciation = String(rec.pronunciation || '').trim().slice(0, 200);
    if (!term || !pronunciation) continue;
    out.push({
      id: String(rec.id || `${term}_${out.length}`),
      term,
      pronunciation,
      caseSensitive: Boolean(rec.caseSensitive),
    });
  }
  return out;
}

function normalizeStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 20)) {
    const cleanKey = k.trim().slice(0, 80);
    if (!cleanKey) continue;
    out[cleanKey] = String(v ?? '').trim().slice(0, 500);
  }
  return out;
}

export function normalizeActionsConfig(raw: unknown): ActionsConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const rawFuncs = Array.isArray(r.functions) ? r.functions : [];
  const functions: AgentFunctionToolDef[] = [];
  const seenNames = new Set<string>();

  for (const f of rawFuncs.slice(0, 20)) {
    if (!f || typeof f !== 'object') continue;
    const rec = f as Record<string, unknown>;
    const cleanName = String(rec.name || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '_')
      .slice(0, 64);
    if (!cleanName || seenNames.has(cleanName)) continue;
    seenNames.add(cleanName);
    const method = rec.method === 'GET' || rec.method === 'PUT' ? rec.method : 'POST';
    functions.push({
      id: String(rec.id || cleanName),
      name: cleanName,
      description: String(rec.description || '').trim().slice(0, 300),
      method,
      url: String(rec.url || '').trim().slice(0, 500),
      headersJson: normalizeStringMap(rec.headersJson),
      parametersSchemaJson:
        typeof rec.parametersSchemaJson === 'string'
          ? rec.parametersSchemaJson.slice(0, 2000)
          : '{"type":"object","properties":{"query":{"type":"string"}}}',
      enabled: rec.enabled !== false,
      builtin: Boolean(rec.builtin),
    });
  }

  const pre = (r.preCallPipeline && typeof r.preCallPipeline === 'object'
    ? r.preCallPipeline
    : {}) as Record<string, unknown>;
  const hook = (r.postCallWebhook && typeof r.postCallWebhook === 'object'
    ? r.postCallWebhook
    : {}) as Record<string, unknown>;
  const req = (r.postCallRequest && typeof r.postCallRequest === 'object'
    ? r.postCallRequest
    : {}) as Record<string, unknown>;

  return {
    functions,
    preCallPipeline: {
      enabled: Boolean(pre.enabled),
      method: pre.method === 'GET' ? 'GET' : 'POST',
      url: String(pre.url || '').trim().slice(0, 500),
      headersJson: normalizeStringMap(pre.headersJson),
      bodyTemplate:
        typeof pre.bodyTemplate === 'string'
          ? pre.bodyTemplate.slice(0, 3000)
          : DEFAULT_ACTIONS_CONFIG.preCallPipeline.bodyTemplate,
    },
    postCallWebhook: {
      enabled: Boolean(hook.enabled),
      url: String(hook.url || '').trim().slice(0, 500),
      secretHeaderName:
        typeof hook.secretHeaderName === 'string' && hook.secretHeaderName.trim()
          ? hook.secretHeaderName.trim().slice(0, 80)
          : 'X-FlowComm-Signature',
      includeTranscript: hook.includeTranscript !== false,
      includeExtraction: hook.includeExtraction !== false,
    },
    postCallRequest: {
      enabled: Boolean(req.enabled),
      method: req.method === 'GET' ? 'GET' : 'POST',
      url: String(req.url || '').trim().slice(0, 500),
      headersJson: normalizeStringMap(req.headersJson),
      bodyTemplate:
        typeof req.bodyTemplate === 'string'
          ? req.bodyTemplate.slice(0, 3000)
          : DEFAULT_ACTIONS_CONFIG.postCallRequest.bodyTemplate,
    },
  };
}

export function computePromptMetrics(text: string): {
  words: number;
  chars: number;
  approxTokens: number;
} {
  const trimmed = (text || '').trim();
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  const chars = (text || '').length;
  const approxTokens = Math.max(0, Math.ceil(chars / 4));
  return { words, chars, approxTokens };
}
