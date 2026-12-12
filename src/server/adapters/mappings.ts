import { NormalizedCallRecord } from './types.ts';

export type InternalCallStatus = NormalizedCallRecord['status'];

export type InternalDispositionOutcome =
  | 'Interested'
  | 'Callback Scheduled'
  | 'Follow Up'
  | 'Not Interested'
  | 'DND / Opt-Out'
  | 'Busy / No Answer'
  | 'Wrong Number';

export interface ProviderMappingSpec {
  providerCode: string;
  providerLabel: string;
  statuses: Record<string, InternalCallStatus>;
  outcomes: Record<string, InternalDispositionOutcome>;
  extractedFields: Record<string, string>;
}

const DEFAULT_STATUS_MAP: Record<string, InternalCallStatus> = {
  completed: 'completed',
  answered: 'completed',
  connected: 'completed',
  ended: 'completed',
  busy: 'busy',
  line_busy: 'busy',
  user_busy: 'busy',
  no_answer: 'no_answer',
  unanswered: 'no_answer',
  ring_timeout: 'no_answer',
  ringing_timeout: 'no_answer',
  voicemail: 'no_answer',
  failed: 'failed',
  error: 'failed',
  rejected: 'failed',
  invalid_number: 'failed',
};

const DEFAULT_OUTCOME_MAP: Record<string, InternalDispositionOutcome> = {
  interested: 'Interested',
  qualified: 'Interested',
  qualified_yes: 'Interested',
  demo_booked: 'Interested',
  hot_lead: 'Interested',
  converted: 'Interested',
  callback: 'Callback Scheduled',
  callback_scheduled: 'Callback Scheduled',
  schedule_callback: 'Callback Scheduled',
  follow_up: 'Follow Up',
  followup: 'Follow Up',
  not_interested: 'Not Interested',
  declined: 'Not Interested',
  dnd: 'DND / Opt-Out',
  dnd_request: 'DND / Opt-Out',
  dnc_requested: 'DND / Opt-Out',
  opt_out: 'DND / Opt-Out',
  do_not_call: 'DND / Opt-Out',
  busy: 'Busy / No Answer',
  no_answer: 'Busy / No Answer',
  wrong_number: 'Wrong Number',
  wrong_num: 'Wrong Number',
  invalid_contact: 'Wrong Number',
};

const DEFAULT_FIELD_MAP: Record<string, string> = {
  customer_name: 'leadName',
  full_name: 'leadName',
  lead_name: 'leadName',
  interest_level: 'intent',
  outcome: 'ai_outcome',
  ai_outcome: 'ai_outcome',
  intent: 'ai_outcome',
  lead_interest: 'ai_outcome',
  preferred_slot: 'preferred_slot',
  callback_slot: 'preferred_slot',
  callback_time: 'preferred_slot',
  dnd: 'opt_out',
  opt_out: 'opt_out',
  do_not_call: 'opt_out',
  wrong_number: 'wrong_number',
  city: 'city',
  budget_inr: 'budget_inr',
};

export const PROVIDER_MAPPINGS: Record<string, ProviderMappingSpec> = {
  native_voicebot: {
    providerCode: 'native_voicebot',
    providerLabel: 'Flow Comm Native Voicebot',
    statuses: {
      ...DEFAULT_STATUS_MAP,
      turn_completed: 'completed',
      hangup_normal: 'completed',
      caller_busy: 'busy',
      no_input_timeout: 'no_answer',
      sip_error: 'failed',
    },
    outcomes: {
      ...DEFAULT_OUTCOME_MAP,
      intent_high: 'Interested',
      callback_requested: 'Callback Scheduled',
      dnc_requested: 'DND / Opt-Out',
    },
    extractedFields: {
      ...DEFAULT_FIELD_MAP,
      nv_intent: 'ai_outcome',
      nv_slot: 'preferred_slot',
      nv_opt_out: 'opt_out',
      nv_wrong_number: 'wrong_number',
    },
  },
  claritel: {
    providerCode: 'claritel',
    providerLabel: 'Claritel Voice Cloud',
    statuses: {
      ...DEFAULT_STATUS_MAP,
      clr_answered: 'completed',
      clr_complete: 'completed',
      clr_busy: 'busy',
      clr_congestion: 'busy',
      clr_no_answer: 'no_answer',
      clr_ringing_timeout: 'no_answer',
      clr_failed: 'failed',
      clr_carrier_reject: 'failed',
    },
    outcomes: {
      ...DEFAULT_OUTCOME_MAP,
      clr_interested: 'Interested',
      clr_qualified_yes: 'Interested',
      clr_callback_requested: 'Callback Scheduled',
      clr_not_interested: 'Not Interested',
      clr_dnc_optout: 'DND / Opt-Out',
      clr_wrong_party: 'Wrong Number',
      clr_unreachable: 'Busy / No Answer',
    },
    extractedFields: {
      ...DEFAULT_FIELD_MAP,
      clr_intent: 'ai_outcome',
      clr_disposition: 'ai_outcome',
      clr_callback_window: 'preferred_slot',
      clr_dnc_flag: 'opt_out',
      clr_wrong_party: 'wrong_number',
      clr_city: 'city',
    },
  },
  voxket: {
    providerCode: 'voxket',
    providerLabel: 'Voxket AI Voice',
    statuses: {
      ...DEFAULT_STATUS_MAP,
      vx_connected: 'completed',
      vx_busy: 'busy',
      vx_no_reply: 'no_answer',
      vx_drop: 'failed',
    },
    outcomes: {
      ...DEFAULT_OUTCOME_MAP,
      vx_positive: 'Interested',
      vx_callback: 'Callback Scheduled',
      vx_negative: 'Not Interested',
      vx_opt_out: 'DND / Opt-Out',
    },
    extractedFields: {
      ...DEFAULT_FIELD_MAP,
      vx_sentiment: 'ai_outcome',
      vx_preferred_time: 'preferred_slot',
      vx_opt_out: 'opt_out',
    },
  },
  aurexion: {
    providerCode: 'aurexion',
    providerLabel: 'Aurexion Telephony',
    statuses: {
      ...DEFAULT_STATUS_MAP,
      aur_normal_clearing: 'completed',
      aur_user_busy: 'busy',
      aur_no_answer: 'no_answer',
      aur_network_fail: 'failed',
    },
    outcomes: {
      ...DEFAULT_OUTCOME_MAP,
      aur_confirmed: 'Interested',
      aur_reschedule: 'Callback Scheduled',
      aur_declined: 'Not Interested',
      aur_dnc: 'DND / Opt-Out',
      aur_wrong_num: 'Wrong Number',
    },
    extractedFields: {
      ...DEFAULT_FIELD_MAP,
      aur_outcome: 'ai_outcome',
      aur_callback_slot: 'preferred_slot',
      aur_dnc: 'opt_out',
      aur_wrong_num: 'wrong_number',
    },
  },
};

const customMappings: Record<string, ProviderMappingSpec> = {};

const VALID_STATUSES = new Set<InternalCallStatus>(['completed', 'busy', 'no_answer', 'failed']);
const VALID_OUTCOMES = new Set<InternalDispositionOutcome>([
  'Interested',
  'Callback Scheduled',
  'Follow Up',
  'Not Interested',
  'DND / Opt-Out',
  'Busy / No Answer',
  'Wrong Number',
]);

export interface RawMappingConfigInput {
  statuses?: Record<string, unknown>;
  outcomes?: Record<string, unknown>;
  extractedFields?: Record<string, unknown>;
}

function normalizeStatusDict(raw?: Record<string, unknown>): Record<string, InternalCallStatus> {
  const out: Record<string, InternalCallStatus> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    const val = String(v || '').trim().toLowerCase().replace(/[\s-]+/g, '_') as InternalCallStatus;
    if (key && VALID_STATUSES.has(val)) {
      out[key] = val;
    }
  }
  return out;
}

function normalizeOutcomeDict(raw?: Record<string, unknown>): Record<string, InternalDispositionOutcome> {
  const out: Record<string, InternalDispositionOutcome> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim().toLowerCase().replace(/[\s/]+/g, '_');
    const val = String(v || '').trim() as InternalDispositionOutcome;
    if (key && VALID_OUTCOMES.has(val)) {
      out[key] = val;
    }
  }
  return out;
}

function normalizeFieldDict(raw?: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim().toLowerCase();
    const val = String(v || '').trim();
    if (key && val) {
      out[key] = val;
    }
  }
  return out;
}

export function resolveProviderMappingSpec(providerCode: string): ProviderMappingSpec | undefined {
  const code = providerCode.trim().toLowerCase();
  const base = PROVIDER_MAPPINGS[code];
  const override = customMappings[code];
  if (!base && !override) return undefined;
  return {
    providerCode: code,
    providerLabel: override?.providerLabel || base?.providerLabel || code,
    statuses: {
      ...DEFAULT_STATUS_MAP,
      ...(base?.statuses || {}),
      ...(override?.statuses || {}),
    },
    outcomes: {
      ...DEFAULT_OUTCOME_MAP,
      ...(base?.outcomes || {}),
      ...(override?.outcomes || {}),
    },
    extractedFields: {
      ...DEFAULT_FIELD_MAP,
      ...(base?.extractedFields || {}),
      ...(override?.extractedFields || {}),
    },
  };
}

export function upsertCustomProviderMapping(params: {
  providerCode: string;
  providerLabel?: string;
  mappingConfig?: RawMappingConfigInput | null;
}): ProviderMappingSpec {
  const code = params.providerCode.trim().toLowerCase();
  const base = PROVIDER_MAPPINGS[code];
  const prev = customMappings[code];
  const cfg = params.mappingConfig || {};
  const next: ProviderMappingSpec = {
    providerCode: code,
    providerLabel: params.providerLabel?.trim() || prev?.providerLabel || base?.providerLabel || code,
    statuses: normalizeStatusDict(cfg.statuses),
    outcomes: normalizeOutcomeDict(cfg.outcomes),
    extractedFields: normalizeFieldDict(cfg.extractedFields),
  };
  customMappings[code] = next;
  return resolveProviderMappingSpec(code)!;
}

export function removeCustomProviderMapping(providerCode: string): void {
  delete customMappings[providerCode.trim().toLowerCase()];
}

export function syncProviderMappingsFromDb(
  rows: Array<{ code: string; displayName: string; mappingConfigJson?: unknown }>
): void {
  for (const row of rows) {
    const cfg =
      row.mappingConfigJson && typeof row.mappingConfigJson === 'object'
        ? (row.mappingConfigJson as RawMappingConfigInput)
        : {};
    upsertCustomProviderMapping({
      providerCode: row.code,
      providerLabel: row.displayName,
      mappingConfig: cfg,
    });
  }
}

export function normalizeProviderCallStatus(providerCode: string, rawStatus?: string | null): InternalCallStatus {
  const key = String(rawStatus || 'completed').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const spec = resolveProviderMappingSpec(providerCode);
  return spec?.statuses[key] || DEFAULT_STATUS_MAP[key] || 'completed';
}

export function normalizeProviderOutcome(
  providerCode: string,
  rawOutcome?: string | null
): InternalDispositionOutcome | null {
  if (!rawOutcome || !rawOutcome.trim()) return null;
  const key = rawOutcome.trim().toLowerCase().replace(/[\s/]+/g, '_');
  const spec = resolveProviderMappingSpec(providerCode);
  return spec?.outcomes[key] || DEFAULT_OUTCOME_MAP[key] || null;
}

export function normalizeProviderExtractedFields(
  providerCode: string,
  rawFields?: Record<string, unknown> | null
): Record<string, unknown> {
  if (!rawFields || typeof rawFields !== 'object') return {};
  const spec = resolveProviderMappingSpec(providerCode);
  const fieldMap = spec?.extractedFields || DEFAULT_FIELD_MAP;
  const normalized: Record<string, unknown> = {};

  for (const [rawKey, value] of Object.entries(rawFields)) {
    const cleanKey = rawKey.trim().toLowerCase();
    // Skip any provider-internal raw URLs or payload wrappers
    if (cleanKey.includes('url') || cleanKey.includes('raw_') || cleanKey.includes('secret')) {
      continue;
    }
    const mappedKey = fieldMap[cleanKey] || rawKey;
    normalized[mappedKey] = value;
  }

  return normalized;
}

export function getProviderMappingSpecs(providerCode?: string): ProviderMappingSpec[] {
  if (providerCode) {
    const spec = resolveProviderMappingSpec(providerCode);
    return spec ? [spec] : [];
  }
  const codes = new Set([...Object.keys(PROVIDER_MAPPINGS), ...Object.keys(customMappings)]);
  return Array.from(codes)
    .map((c) => resolveProviderMappingSpec(c))
    .filter((s): s is ProviderMappingSpec => Boolean(s));
}
