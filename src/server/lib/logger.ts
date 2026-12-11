import type { Request } from 'express';

const SECRET_KEY_PATTERNS = [
  'password',
  'passwd',
  'token',
  'secret',
  'apikey',
  'api_key',
  'authorization',
  'cookie',
  'totp',
  'credential',
  'encryption',
  'pepper',
  'privatekey',
  'private_key',
];

const PII_KEY_PATTERNS = ['phone', 'mobile', 'e164', 'transcript', 'email'];

function maskStringSecretsAndPii(val: string): string {
  let out = val;
  // Scrub Bearer tokens
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  // Scrub opaque Flow Comm session/invite/webhook tokens if accidentally logged
  out = out.replace(/\bfc_(?:sess|inv|rst|tok)_[a-z0-9]+/gi, 'fc_tok_[REDACTED]');
  // Mask E.164 phone numbers (+919876543210 -> +91••••••3210)
  out = out.replace(/\+([1-9]\d{1,2})\d{4,9}(\d{4})\b/g, '+$1••••••$2');
  return out;
}

function maskEmailValue(val: string): string {
  const parts = val.split('@');
  if (parts.length !== 2) return '[REDACTED_EMAIL]';
  const local = parts[0];
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${parts[1]}`;
}

export function sanitizeForLog(
  input: unknown,
  seen = new WeakSet<object>(),
  depth = 0
): unknown {
  if (input === null || input === undefined) return input;
  if (depth > 6) return '[MAX_DEPTH]';

  if (typeof input === 'string') {
    return maskStringSecretsAndPii(input);
  }
  if (typeof input === 'number' || typeof input === 'boolean') {
    return input;
  }
  if (input instanceof Date) {
    return input.toISOString();
  }
  if (input instanceof Error) {
    return {
      name: input.name,
      message: maskStringSecretsAndPii(input.message),
      ...(process.env.NODE_ENV !== 'production' && input.stack
        ? { stack: maskStringSecretsAndPii(input.stack.split('\n').slice(0, 4).join(' | ')) }
        : {}),
    };
  }
  if (Array.isArray(input)) {
    return input.slice(0, 50).map((item) => sanitizeForLog(item, seen, depth + 1));
  }
  if (typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    if (seen.has(obj)) return '[CIRCULAR]';
    seen.add(obj);

    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(obj)) {
      const lower = key.toLowerCase();
      if (SECRET_KEY_PATTERNS.some((term) => lower.includes(term))) {
        out[key] = '[REDACTED]';
        continue;
      }
      if (lower.includes('email') && typeof val === 'string') {
        out[key] = maskEmailValue(val);
        continue;
      }
      if (PII_KEY_PATTERNS.some((term) => lower.includes(term)) && typeof val === 'string') {
        out[key] = lower.includes('phone') || lower.includes('e164') || lower.includes('mobile')
          ? maskStringSecretsAndPii(val)
          : '[REDACTED_PII]';
        continue;
      }
      out[key] = sanitizeForLog(val, seen, depth + 1);
    }
    return out;
  }
  return String(input);
}

export interface LogRecord {
  timestamp: string;
  level: 'info' | 'warn' | 'error';
  service: 'flow-comm';
  event: string;
  fields?: Record<string, unknown>;
  error?: unknown;
}

function emitLog(record: LogRecord) {
  const line = JSON.stringify(record);
  if (record.level === 'error') {
    console.error(line);
  } else if (record.level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export function logInfo(event: string, fields?: Record<string, unknown>) {
  emitLog({
    timestamp: new Date().toISOString(),
    level: 'info',
    service: 'flow-comm',
    event,
    ...(fields ? { fields: sanitizeForLog(fields) as Record<string, unknown> } : {}),
  });
}

export function logWarn(event: string, fields?: Record<string, unknown>) {
  emitLog({
    timestamp: new Date().toISOString(),
    level: 'warn',
    service: 'flow-comm',
    event,
    ...(fields ? { fields: sanitizeForLog(fields) as Record<string, unknown> } : {}),
  });
}

function isSafeWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function logError(event: string, err: unknown, fields?: Record<string, unknown>) {
  const sanitizedFields = fields ? (sanitizeForLog(fields) as Record<string, unknown>) : undefined;
  const sanitizedError = sanitizeForLog(err);
  const record: LogRecord = {
    timestamp: new Date().toISOString(),
    level: 'error',
    service: 'flow-comm',
    event,
    ...(sanitizedFields ? { fields: sanitizedFields } : {}),
    error: sanitizedError,
  };
  emitLog(record);

  const hookUrl = process.env.ERROR_TRACKING_WEBHOOK_URL?.trim();
  if (hookUrl && isSafeWebhookUrl(hookUrl)) {
    void fetch(hookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});
  }
}

export function summarizeRequestForLog(req: Request, statusCode: number, durationMs: number) {
  const rawPath = (req.originalUrl || req.url || '/').split('?')[0];
  const scrubbedPath = rawPath.replace(/\/webhooks\/v1\/[^/]+/i, '/webhooks/v1/[REDACTED]');
  return {
    method: req.method,
    path: scrubbedPath,
    statusCode,
    durationMs,
    ip: req.ip || '0.0.0.0',
  };
}
