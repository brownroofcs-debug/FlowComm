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

const PARTNER_LEAK_TERMS = [
  'claritel',
  'voxket',
  'aurexion',
  'sarvam',
  'murf',
  'openai',
  'elevenlabs',
  'plivo',
  'exotel',
  'twilio',
];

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
  for (const term of PARTNER_LEAK_TERMS) {
    if (lower.includes(term)) {
      msg = TENANT_SAFE_MESSAGES[code];
      break;
    }
  }
  return { code, error: msg };
}

export function sanitizeStringForWhiteLabel(input: string): string {
  let sanitized = input;
  for (const term of PARTNER_LEAK_TERMS) {
    const regex = new RegExp(term, 'gi');
    sanitized = sanitized.replace(regex, 'Flow Comm Voice Engine');
  }
  return sanitized;
}
