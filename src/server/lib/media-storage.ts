import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { signChallengeToken, verifyChallengeToken } from './crypto.ts';

const LOCAL_MEDIA_ROOT = path.resolve(process.cwd(), '.storage/media');

function getMediaEncryptionKey(): Buffer {
  const raw = process.env.ENCRYPTION_MASTER_KEY?.trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    return crypto.createHash('sha256').update(raw).digest();
  }
  const seed = process.env.SQL_PASSWORD || process.env.GEMINI_API_KEY || 'flow-comm-dev-session-seed';
  return crypto.scryptSync(seed, 'flow-comm-envelope-salt', 32);
}

function encryptMediaEnvelope(plainBuffer: Buffer, mimeType: string): Buffer {
  const key = getMediaEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  const header = JSON.stringify({
    v: 1,
    alg: 'aes-256-gcm',
    mimeType,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
  });
  const headerBuf = Buffer.from(header, 'utf8');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(headerBuf.length, 0);
  return Buffer.concat([Buffer.from('FCENC'), lenBuf, headerBuf, encrypted]);
}

function decryptMediaEnvelope(envelope: Buffer): { buffer: Buffer; mimeType: string } {
  if (envelope.length < 9 || envelope.subarray(0, 5).toString('utf8') !== 'FCENC') {
    throw new Error('Invalid encrypted media envelope');
  }
  const headerLen = envelope.readUInt32BE(5);
  const headerStart = 9;
  const headerEnd = headerStart + headerLen;
  const meta = JSON.parse(envelope.subarray(headerStart, headerEnd).toString('utf8')) as {
    mimeType: string;
    iv: string;
    tag: string;
  };
  const key = getMediaEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(meta.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(meta.tag, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(envelope.subarray(headerEnd)),
    decipher.final(),
  ]);
  return { buffer: decrypted, mimeType: meta.mimeType || 'application/octet-stream' };
}

function getS3Config() {
  const bucket = process.env.S3_BUCKET?.trim() || '';
  const region = process.env.S3_REGION?.trim() || 'ap-south-1';
  const endpoint = process.env.S3_ENDPOINT?.trim() || '';
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim() || '';
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim() || '';
  return {
    configured: Boolean(bucket && accessKeyId && secretAccessKey),
    bucket,
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
  };
}

function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function buildS3Url(storageKey: string): { url: string; host: string; canonicalUri: string } {
  const cfg = getS3Config();
  const encodedKey = storageKey
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');

  if (cfg.endpoint) {
    const base = cfg.endpoint.replace(/\/+$/, '');
    const parsed = new URL(base);
    const basePath = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '');
    const canonicalUri = `${basePath}/${encodeURIComponent(cfg.bucket)}/${encodedKey}`;
    return {
      url: `${parsed.origin}${canonicalUri}`,
      host: parsed.host,
      canonicalUri,
    };
  }

  const host = `${cfg.bucket}.s3.${cfg.region}.amazonaws.com`;
  const canonicalUri = `/${encodedKey}`;
  return {
    url: `https://${host}${canonicalUri}`,
    host,
    canonicalUri,
  };
}

async function s3SignedRequest(
  method: 'PUT' | 'GET',
  storageKey: string,
  payload?: Buffer
): Promise<Response> {
  const cfg = getS3Config();
  const { url, host, canonicalUri } = buildS3Url(storageKey);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(payload || Buffer.alloc(0));

  const headersToSign: Record<string, string> = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...(method === 'PUT' ? { 'x-amz-server-side-encryption': 'AES256' } : {}),
  };

  const sortedHeaderKeys = Object.keys(headersToSign).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headersToSign[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [method, canonicalUri, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, cfg.region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return fetch(url, {
    method,
    headers: {
      ...headersToSign,
      Authorization: authorization,
      ...(method === 'PUT' ? { 'Content-Type': 'application/octet-stream' } : {}),
    },
    body: method === 'PUT' && payload ? new Uint8Array(payload) : undefined,
  });
}

function sanitizeStorageKey(storageKey: string): string {
  const clean = storageKey.replace(/^\/+/, '').replace(/\.\./g, '');
  if (!clean || !clean.startsWith('tenants/')) {
    throw new Error('Invalid media storage key');
  }
  return clean;
}

async function putEncryptedObject(
  storageKey: string,
  plainBuffer: Buffer,
  mimeType: string
): Promise<{ storageKey: string; driver: 's3' | 'encrypted_local_vault'; sha256: string; sizeBytes: number }> {
  const safeKey = sanitizeStorageKey(storageKey);
  const envelope = encryptMediaEnvelope(plainBuffer, mimeType);
  const sha256 = sha256Hex(plainBuffer);
  const cfg = getS3Config();

  if (cfg.configured) {
    try {
      const resp = await s3SignedRequest('PUT', safeKey, envelope);
      if (resp.ok) {
        return { storageKey: safeKey, driver: 's3', sha256, sizeBytes: plainBuffer.length };
      }
    } catch {
      // Fallback to encrypted local object vault if upstream S3 endpoint is unreachable
    }
  }

  const filePath = path.join(LOCAL_MEDIA_ROOT, `${safeKey}.enc`);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, envelope);
  return {
    storageKey: safeKey,
    driver: 'encrypted_local_vault',
    sha256,
    sizeBytes: plainBuffer.length,
  };
}

export async function readEncryptedMediaObject(
  storageKey: string
): Promise<{ buffer: Buffer; mimeType: string; sha256: string; driver: 's3' | 'encrypted_local_vault' } | null> {
  const safeKey = sanitizeStorageKey(storageKey);
  const cfg = getS3Config();

  if (cfg.configured) {
    try {
      const resp = await s3SignedRequest('GET', safeKey);
      if (resp.ok) {
        const arr = Buffer.from(await resp.arrayBuffer());
        const dec = decryptMediaEnvelope(arr);
        return { ...dec, sha256: sha256Hex(dec.buffer), driver: 's3' };
      }
    } catch {
      // Fallback to local encrypted vault
    }
  }

  const filePath = path.join(LOCAL_MEDIA_ROOT, `${safeKey}.enc`);
  try {
    const raw = await fs.readFile(filePath);
    const dec = decryptMediaEnvelope(raw);
    return { ...dec, sha256: sha256Hex(dec.buffer), driver: 'encrypted_local_vault' };
  } catch {
    return null;
  }
}

export function buildConfirmationWavBuffer(frequencyHz = 440, durationSec = 1.2): Buffer {
  const sampleRate = 16000;
  const numSamples = Math.floor(sampleRate * durationSec);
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
    const amp = Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate) * 0.12 * 32767;
    wav.writeInt16LE(Math.round(amp), 44 + i * 2);
  }
  return wav;
}

export async function archiveCallRecording(params: {
  tenantId: number;
  callId: number;
  audioBuffer: Buffer;
  mimeType?: string;
}) {
  const storageKey = `tenants/${params.tenantId}/calls/${params.callId}/recording.wav`;
  return putEncryptedObject(storageKey, params.audioBuffer, params.mimeType || 'audio/wav');
}

export async function archiveCallTranscript(params: {
  tenantId: number;
  callId: number;
  transcript: Array<{ speaker: string; text: string; atSec: number }>;
}) {
  const storageKey = `tenants/${params.tenantId}/calls/${params.callId}/transcript.json`;
  const payload = Buffer.from(JSON.stringify(params.transcript, null, 2), 'utf8');
  return putEncryptedObject(storageKey, payload, 'application/json; charset=utf-8');
}

export async function archiveExportArtifact(params: {
  tenantId: number;
  exportJobId: number;
  filename: string;
  buffer: Buffer;
  mimeType: string;
}) {
  const safeName = params.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
  const storageKey = `tenants/${params.tenantId}/exports/${params.exportJobId}_${safeName}`;
  return putEncryptedObject(storageKey, params.buffer, params.mimeType);
}

export interface SignedMediaPayload {
  tenantId: number;
  callId: number;
  kind: 'recording' | 'transcript';
  storageKey: string;
  issuedToUserId: number;
  exp: number;
}

export function createSignedMediaUrl(params: {
  tenantId: number;
  callId: number;
  kind: 'recording' | 'transcript';
  storageKey: string;
  issuedToUserId: number;
  ttlSeconds?: number;
}): { url: string; token: string; expiresAt: string; ttlSeconds: number } {
  const ttlSeconds = Math.max(15, Math.min(900, Math.round(params.ttlSeconds ?? 120)));
  const token = signChallengeToken(
    {
      tenantId: params.tenantId,
      callId: params.callId,
      kind: params.kind,
      storageKey: params.storageKey,
      issuedToUserId: params.issuedToUserId,
    },
    ttlSeconds
  );
  return {
    url: `/api/media/signed/${encodeURIComponent(token)}`,
    token,
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    ttlSeconds,
  };
}

export function verifySignedMediaToken(token: string): SignedMediaPayload | null {
  const decoded = verifyChallengeToken<Record<string, unknown>>(token);
  if (!decoded) return null;
  if (
    typeof decoded.tenantId !== 'number' ||
    typeof decoded.callId !== 'number' ||
    (decoded.kind !== 'recording' && decoded.kind !== 'transcript') ||
    typeof decoded.storageKey !== 'string' ||
    typeof decoded.issuedToUserId !== 'number'
  ) {
    return null;
  }
  return decoded as unknown as SignedMediaPayload;
}

export interface SignedExportPayload {
  tenantId: number;
  exportJobId: number;
  storageKey: string;
  filename: string;
  issuedToUserId: number;
  exp: number;
}

export function createSignedExportDownloadUrl(params: {
  tenantId: number;
  exportJobId: number;
  storageKey: string;
  filename: string;
  issuedToUserId: number;
  ttlSeconds?: number;
}): { url: string; token: string; expiresAt: string; ttlSeconds: number } {
  const ttlSeconds = Math.max(30, Math.min(3600, Math.round(params.ttlSeconds ?? 900)));
  const token = signChallengeToken(
    {
      purpose: 'export_download',
      tenantId: params.tenantId,
      exportJobId: params.exportJobId,
      storageKey: params.storageKey,
      filename: params.filename,
      issuedToUserId: params.issuedToUserId,
    },
    ttlSeconds
  );
  return {
    url: `/api/reports/exports/signed/${encodeURIComponent(token)}`,
    token,
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
    ttlSeconds,
  };
}

export function verifySignedExportToken(token: string): SignedExportPayload | null {
  const decoded = verifyChallengeToken<Record<string, unknown>>(token);
  if (!decoded || decoded.purpose !== 'export_download') return null;
  if (
    typeof decoded.tenantId !== 'number' ||
    typeof decoded.exportJobId !== 'number' ||
    typeof decoded.storageKey !== 'string' ||
    typeof decoded.filename !== 'string' ||
    typeof decoded.issuedToUserId !== 'number'
  ) {
    return null;
  }
  return decoded as unknown as SignedExportPayload;
}

export function getMediaStorageStatus() {
  const cfg = getS3Config();
  return {
    driver: cfg.configured ? ('s3' as const) : ('encrypted_local_vault' as const),
    bucketConfigured: cfg.configured,
    region: cfg.region,
    encryption: cfg.configured ? 'AES-256-GCM + S3-SSE-AES256' : 'AES-256-GCM',
  };
}
