import type { NextFunction, Request, Response } from 'express';
import {
  getAllPartnerLeakTerms,
  sanitizeStringForWhiteLabel,
} from '../../shared/error-codes.ts';
import type { AuthedRequest } from '../middleware/auth.ts';

const FORBIDDEN_TENANT_KEYS = new Set([
  'providerId',
  'providerCode',
  'partnerId',
  'partnerCode',
  'externalAgentRef',
  'externalCallRef',
  'engineProfileJson',
  'engineSummary',
  'credentialsEnc',
  'opaqueWebhookToken',
  'opaqueAccountToken',
  'costMetadataJson',
  'rawPayload',
  'rawProviderResponse',
  'upstreamUrl',
  'webhookSecret',
  'providerMessageRef',
  'providerDisplayName',
  'adapterCode',
]);

const ADMIN_ONLY_FINANCIAL_KEYS = new Set([
  'internalCostInr',
  'internalCostPerMinuteInr',
  'marginInr',
  'marginPct',
]);

export interface SanitizeOptions {
  allowAdminFinancialKeys?: boolean;
}

export function sanitizeValueForTenant(
  value: unknown,
  options: SanitizeOptions = {},
  seen = new WeakSet<object>()
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeStringForWhiteLabel(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return value;

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValueForTenant(item, options, seen));
  }

  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (seen.has(obj)) return null;
    seen.add(obj);

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (FORBIDDEN_TENANT_KEYS.has(k)) continue;
      if (!options.allowAdminFinancialKeys && ADMIN_ONLY_FINANCIAL_KEYS.has(k)) continue;
      out[k] = sanitizeValueForTenant(v, options, seen);
    }
    return out;
  }

  return value;
}

/**
 * Inspects any JSON object or text export for leaked partner names, URLs, or restricted fields.
 * Used by automated security tests and pre-release white-label gates.
 */
export function findWhiteLabelLeaks(
  input: unknown,
  extraForbiddenTerms: string[] = []
): string[] {
  const leaks: string[] = [];
  const terms = Array.from(new Set([...getAllPartnerLeakTerms(), ...extraForbiddenTerms.map((t) => t.toLowerCase())]));

  function walk(node: unknown, path: string) {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      const lower = node.toLowerCase();
      for (const term of terms) {
        if (lower.includes(term)) {
          leaks.push(`${path}: matched forbidden term "${term}"`);
        }
      }
      if (/\b(?:clr|vx|aur)_[a-z0-9_-]{3,}/i.test(node)) {
        leaks.push(`${path}: matched partner reference prefix`);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${path}[${idx}]`));
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (FORBIDDEN_TENANT_KEYS.has(k)) {
          leaks.push(`${path}.${k}: forbidden restricted key present`);
        }
        walk(v, `${path}.${k}`);
      }
    }
  }

  walk(input, '$');
  return leaks;
}

/**
 * Global Express serializer enforcing strict white-label isolation across all
 * tenant-facing JSON responses (skipping restricted /api/admin/* and /api/webhooks/*).
 */
export function whiteLabelSanitizerMiddleware(req: Request, res: Response, next: NextFunction) {
  const urlPath = req.originalUrl || req.url || '';
  if (urlPath.startsWith('/api/admin/') || urlPath === '/api/admin' || urlPath.startsWith('/api/webhooks/')) {
    return next();
  }

  const origJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const authed = req as AuthedRequest;
    const isAdminBilling =
      (urlPath.startsWith('/api/billing') || urlPath.startsWith('/billing')) &&
      Boolean(
        authed.auth &&
          (authed.auth.user.systemRole === 'SUPER_ADMIN' || authed.auth.platformPermissions?.view_billing)
      );

    const sanitized = sanitizeValueForTenant(body, {
      allowAdminFinancialKeys: isAdminBilling,
    });
    return origJson(sanitized);
  }) as Response['json'];

  next();
}
