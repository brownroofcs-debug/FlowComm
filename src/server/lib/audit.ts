import crypto from 'node:crypto';
import { desc } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { auditLogs } from '../../db/schema.ts';
import type { AuthedRequest } from '../middleware/auth.ts';
import { logError } from './logger.ts';

const REDACTED_KEYS = [
  'password',
  'token',
  'secret',
  'apikey',
  'credentials',
  'phone',
  'prompt',
  'hash',
  'salt',
  'authorization',
  'cookie',
  'totp',
  'enc',
];

function sanitizeValue(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeValue(item));
  }
  if (val instanceof Date) {
    return val.toISOString();
  }
  if (typeof val === 'object') {
    return redactMetadata(val as Record<string, unknown>);
  }
  return val;
}

export function redactMetadata(input: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!input) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    const lower = k.toLowerCase();
    if (REDACTED_KEYS.some((term) => lower.includes(term))) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeValue(v);
    }
  }
  return out;
}

export function extractRequestIp(req?: { ip?: string; headers?: Record<string, unknown> }): string {
  if (!req) return '0.0.0.0';
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return (req.ip || '0.0.0.0').slice(0, 64);
}

export async function recordAuditLog(params: {
  actorUserId?: number | null;
  actorRole?: string | null;
  impersonatorUserId?: number | null;
  tenantId?: number | null;
  action: string;
  resourceType: string;
  resourceId: string | number;
  ipAddress?: string;
  userAgent?: string | string[] | undefined;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
}) {
  try {
    const lastEntry = await db
      .select({ prevHash: auditLogs.prevHash, id: auditLogs.id, action: auditLogs.action })
      .from(auditLogs)
      .orderBy(desc(auditLogs.id))
      .limit(1);

    const baseHash = lastEntry[0]
      ? crypto
          .createHash('sha256')
          .update(`${lastEntry[0].id}:${lastEntry[0].prevHash}:${lastEntry[0].action}`)
          .digest('hex')
      : 'GENESIS';

    const uaRaw = Array.isArray(params.userAgent) ? params.userAgent[0] : params.userAgent;
    const sanitizedBefore = params.before ? redactMetadata(params.before) : null;
    const sanitizedAfter = params.after ? redactMetadata(params.after) : null;
    const sanitizedMeta = redactMetadata(params.metadata || {});

    await db.insert(auditLogs).values({
      actorUserId: params.actorUserId ?? null,
      actorRole: params.actorRole || (params.actorUserId ? 'USER' : 'SYSTEM'),
      impersonatorUserId: params.impersonatorUserId ?? null,
      tenantId: params.tenantId ?? null,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: String(params.resourceId),
      ipAddress: params.ipAddress || '0.0.0.0',
      userAgent: (uaRaw || 'unknown').slice(0, 200),
      beforeSanitized: sanitizedBefore,
      afterSanitized: sanitizedAfter,
      metadataSanitized: sanitizedMeta,
      prevHash: baseHash,
    });
  } catch (err) {
    logError('audit_log_write_failed', err);
  }
}

export async function auditFromRequest(
  req: AuthedRequest,
  params: {
    tenantId?: number | null;
    action: string;
    resourceType: string;
    resourceId: string | number;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    metadata?: Record<string, unknown>;
    impersonatorUserId?: number | null;
  }
) {
  const auth = req.auth;
  const resolvedRole = auth
    ? auth.user.systemRole === 'TENANT_USER'
      ? `${auth.user.systemRole}:${auth.user.presetRole}`
      : auth.user.systemRole
    : 'SYSTEM';

  const resolvedImpersonator =
    params.impersonatorUserId !== undefined
      ? params.impersonatorUserId
      : auth?.impersonation.active
      ? auth.impersonation.actorUserId ?? null
      : null;

  await recordAuditLog({
    actorUserId: auth?.user.id ?? null,
    actorRole: resolvedRole,
    impersonatorUserId: resolvedImpersonator,
    tenantId: params.tenantId !== undefined ? params.tenantId : auth?.effectiveTenantId ?? null,
    action: params.action,
    resourceType: params.resourceType,
    resourceId: params.resourceId,
    ipAddress: extractRequestIp(req),
    userAgent: req.headers['user-agent'],
    before: params.before,
    after: params.after,
    metadata: params.metadata,
  });
}
