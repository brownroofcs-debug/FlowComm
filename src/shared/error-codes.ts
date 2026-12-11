export type BrandedErrorCode =
  | 'FC_AUTH_REQUIRED'
  | 'FC_FORBIDDEN'
  | 'FC_NOT_FOUND'
  | 'FC_VALIDATION_ERROR'
  | 'FC_VOICE_DISPATCH_UNAVAILABLE'
  | 'FC_MEDIA_UNAVAILABLE'
  | 'FC_RATE_LIMITED'
  | 'FC_ACCOUNT_LOCKED'
  | 'FC_TOTP_REQUIRED'
  | 'FC_INTERNAL_ERROR';

const TENANT_SAFE_MESSAGES: Record<BrandedErrorCode, string> = {
  FC_AUTH_REQUIRED: 'Authentication is required to access Flow Comm.',
  FC_FORBIDDEN: 'You do not have permission to perform this action.',
  FC_NOT_FOUND: 'The requested record could not be found.',
  FC_VALIDATION_ERROR: 'Please review the submitted fields and try again.',
  FC_VOICE_DISPATCH_UNAVAILABLE:
    'The Flow Comm voice engine is temporarily unable to process this request. Please retry shortly.',
  FC_MEDIA_UNAVAILABLE:
    'Call audio is unavailable or has expired under your retention policy.',
  FC_RATE_LIMITED: 'Too many requests. Please wait a moment before trying again.',
  FC_ACCOUNT_LOCKED: 'Account temporarily locked due to repeated failed attempts.',
  FC_TOTP_REQUIRED: 'Two-factor authenticator verification is required for this action.',
  FC_INTERNAL_ERROR: 'An unexpected Flow Comm service error occurred. Please try again.',
};

export const PARTNER_LEAK_TERMS = [
  'claritel',
  'voxket',
  'aurexion',
  'sarvam',
  'murf',
  'openai',
  'elevenlabs',
  'deepgram',
  'plivo',
  'exotel',
  'twilio',
];

const dynamicLeakTerms = new Set<string>();

export function registerForbiddenWhiteLabelTerms(terms: string[]): void {
  for (const term of terms) {
    const clean = term.trim().toLowerCase();
    if (clean.length >= 3 && !clean.includes('flow')) {
      dynamicLeakTerms.add(clean);
    }
  }
}

export function getAllPartnerLeakTerms(): string[] {
  return Array.from(new Set([...PARTNER_LEAK_TERMS, ...dynamicLeakTerms]));
}

/**
 * Sanitizes any upstream or internal error before it ever leaves an API route.
 * Guarantees external partner identifiers never appear in tenant-facing responses.
 */
export function toWhiteLabelError(
  code: BrandedErrorCode,
  overrideSafeMessage?: string
): { code: BrandedErrorCode; error: string } {
  let msg = overrideSafeMessage || TENANT_SAFE_MESSAGES[code];
  const lower = msg.toLowerCase();
  const terms = getAllPartnerLeakTerms();
  if (terms.some((term) => lower.includes(term)) || /https?:\/\/[^\s]+/i.test(msg)) {
    msg = TENANT_SAFE_MESSAGES[code];
  }
  return { code, error: msg };
}

export function sanitizeStringForWhiteLabel(input: string): string {
  if (!input || typeof input !== 'string') return input;
  let sanitized = input;

  // 1. Scrub external partner URLs first
  const urlTerms = getAllPartnerLeakTerms().map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  if (urlTerms) {
    const partnerUrlRegex = new RegExp(`https?:\\/\\/[^\\s"'<>]*(?:${urlTerms})[^\\s"'<>]*`, 'gi');
    sanitized = sanitized.replace(partnerUrlRegex, '[redacted-endpoint]');
  }

  // 2. Scrub partner external reference prefixes (clr_..., vx_..., aur_...)
  sanitized = sanitized.replace(/\b(?:clr|vx|aur)_(?:sbx_|batch_|msg_|call_|sess_|agent_)?[a-z0-9_-]{3,}/gi, 'fc_ref_redacted');

  // 3. Scrub partner names/codes
  for (const term of getAllPartnerLeakTerms()) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'gi');
    sanitized = sanitized.replace(regex, 'Flow Comm Voice Engine');
  }

  return sanitized;
}
