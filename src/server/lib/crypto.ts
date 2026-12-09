import crypto from 'node:crypto';

let cachedKey: Buffer | null = null;

function getMasterKey(): Buffer {
  if (cachedKey) return cachedKey;
  const raw = process.env.ENCRYPTION_MASTER_KEY?.trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      cachedKey = Buffer.from(raw, 'hex');
      return cachedKey;
    }
    cachedKey = crypto.createHash('sha256').update(raw).digest();
    return cachedKey;
  }
  // Ephemeral fallback derived from SQL_PASSWORD/process entropy in preview when ENCRYPTION_MASTER_KEY is not yet configured
  const seed = process.env.SQL_PASSWORD || process.env.GEMINI_API_KEY || 'flow-comm-dev-session-seed';
  cachedKey = crypto.scryptSync(seed, 'flow-comm-envelope-salt', 32);
  return cachedKey;
}

export function encryptField(plaintext: string): string {
  if (!plaintext) return '';
  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptField(payload: string): string {
  if (!payload) return '';
  if (!payload.startsWith('v1:')) return payload;
  const parts = payload.split(':');
  if (parts.length !== 4) return '';
  try {
    const key = getMasterKey();
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const data = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '[Encrypted Data]';
  }
}

export function hmacPhoneHash(phoneE164: string): string {
  return crypto.createHmac('sha256', getMasterKey()).update(phoneE164).digest('hex');
}

export function normalizePhoneE164(raw: string, defaultCountryCode = '+91'): string | null {
  const cleaned = String(raw || '').trim().replace(/[\s\-().]/g, '');
  if (!cleaned) return null;
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    if (cleaned.startsWith('+91')) {
      return /^\+91[6-9]\d{9}$/.test(cleaned) ? cleaned : null;
    }
    return cleaned;
  }
  if (/^00[1-9]\d{7,14}$/.test(cleaned)) {
    const candidate = `+${cleaned.slice(2)}`;
    return candidate.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(candidate) ? null : candidate;
  }
  if (defaultCountryCode === '+91') {
    if (/^0[6-9]\d{9}$/.test(cleaned)) return `+91${cleaned.slice(1)}`;
    if (/^91[6-9]\d{9}$/.test(cleaned)) return `+${cleaned}`;
    if (/^[6-9]\d{9}$/.test(cleaned)) return `+91${cleaned}`;
    return null;
  }
  if (/^0\d{7,14}$/.test(cleaned)) {
    return `${defaultCountryCode}${cleaned.slice(1)}`;
  }
  if (/^\d{7,14}$/.test(cleaned)) {
    return `${defaultCountryCode}${cleaned}`;
  }
  return null;
}

export function maskPhoneNumber(phoneE164: string): string {
  if (!phoneE164 || phoneE164.length < 6) return '••••••';
  const prefix = phoneE164.slice(0, 3);
  const suffix = phoneE164.slice(-4);
  return `${prefix} ••••••${suffix}`;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, original] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const origBuf = Buffer.from(original, 'hex');
  if (derived.length !== origBuf.length) return false;
  return crypto.timingSafeEqual(derived, origBuf);
}

// RFC 4648 Base32 & RFC 6238 TOTP (Authenticator App 2FA)
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(byteLength = 20): string {
  const bytes = crypto.randomBytes(byteLength);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32ToBuffer(base32: string): Buffer {
  const clean = base32.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function hotp(secret: string, counter: number): string {
  const key = base32ToBuffer(secret);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secret: string, code: string, windowSteps = 1): boolean {
  const cleanCode = code.trim();
  if (!/^\d{6}$/.test(cleanCode)) return false;
  const step = Math.floor(Date.now() / 1000 / 30);
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    if (hotp(secret, step + delta) === cleanCode) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUri(email: string, secret: string, issuer = 'Flow Comm'): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

export function validateStrongPassword(password: string): { valid: boolean; reason?: string } {
  if (typeof password !== 'string' || password.length < 12) {
    return { valid: false, reason: 'Password must be at least 12 characters long.' };
  }
  if (password.length > 128) {
    return { valid: false, reason: 'Password must not exceed 128 characters.' };
  }
  if (!/[A-Z]/.test(password)) {
    return { valid: false, reason: 'Password must include at least one uppercase letter.' };
  }
  if (!/[a-z]/.test(password)) {
    return { valid: false, reason: 'Password must include at least one lowercase letter.' };
  }
  if (!/\d/.test(password)) {
    return { valid: false, reason: 'Password must include at least one number.' };
  }
  if (!/[^A-Za-z0-9]/.test(password)) {
    return { valid: false, reason: 'Password must include at least one special character.' };
  }
  return { valid: true };
}

export function hashOpaqueToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateOpaqueToken(prefix = 'fc_tok_'): string {
  return `${prefix}${crypto.randomBytes(32).toString('hex')}`;
}

export function signChallengeToken(payload: Record<string, unknown>, ttlSeconds = 300): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', getMasterKey()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyChallengeToken<T extends Record<string, unknown>>(token: string): (T & { exp: number }) | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getMasterKey()).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & { exp: number };
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

