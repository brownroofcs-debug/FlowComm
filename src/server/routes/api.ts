import crypto from 'node:crypto';
import express, { Router } from 'express';
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  agentPromptVersions,
  agents,
  auditLogs,
  billingStatements,
  callLogs,
  campaignDispatchJobs,
  campaigns,
  deadLetterEvents,
  dispositionReclassJobs,
  dispositionRules,
  dncOptOuts,
  exportJobs,
  followupMessages,
  followupTemplates,
  impersonationSessions,
  inboundRoutes,
  leadFieldDefinitions,
  leadImportJobs,
  leadLists,
  leads,
  partners,
  providerSyncLogs,
  reportDeliveries,
  savedReports,
  sessions,
  tenantDispositions,
  tenantDomains,
  tenantPartnerAccounts,
  tenantProviderConfigs,
  tenantThemes,
  tenants,
  userPermissions,
  users,
  voiceProviders,
} from '../../db/schema.ts';
import { computeNextRunAt } from '../../shared/billing.ts';
import {
  registerForbiddenWhiteLabelTerms,
  sanitizeStringForWhiteLabel,
  toWhiteLabelError,
} from '../../shared/error-codes.ts';
import { PLATFORM_PERMISSIONS, TENANT_PERMISSIONS } from '../../shared/permissions.ts';
import { computePromptLineDiff } from '../../shared/prompt-diff.ts';
import { validatePartnerBaseUrl } from '../adapters/claritel.ts';
import { getProviderMappingSpecs } from '../adapters/mappings.ts';
import { calculateNativeCostMetadata } from '../adapters/native-voicebot.ts';
import { getVoiceAdapter, listRegisteredAdapters, registerPartnerAdapter } from '../adapters/registry.ts';
import { NativeEngineProfile } from '../adapters/types.ts';
import { listAuthProviders, LocalPasswordProvider } from '../auth/providers.ts';
import { auditFromRequest, extractRequestIp, recordAuditLog } from '../lib/audit.ts';
import { getTenantBillingAndStatements } from '../lib/billing-engine.ts';
import { ensurePlatformSeeded } from '../lib/bootstrap.ts';
import {
  dispatchMatchingFollowups,
  evaluateAndRouteInboundCall,
  getCampaignMonitor,
  haltCampaignDispatchJobs,
  processCampaignBatch,
} from '../lib/campaign-engine.ts';
import {
  archiveCallRecording,
  archiveCallTranscript,
  archiveExportArtifact,
  buildConfirmationWavBuffer,
  createSignedExportDownloadUrl,
  createSignedMediaUrl,
  getMediaStorageStatus,
  readEncryptedMediaObject,
  verifySignedExportToken,
  verifySignedMediaToken,
} from '../lib/media-storage.ts';
import { getQueueRuntimeInfo } from '../lib/queue.ts';
import {
  buildCallSummary,
  buildTenantDashboardData,
  executeCustomReportQuery,
  getDateKeyInTimezone,
  getReportSchemaColumns,
  getTenantThemeColors,
} from '../lib/reporting.ts';
import { collectTenantExportRows, processExportJobInBackground } from '../lib/export-worker.ts';
import {
  buildOtpAuthUri,
  decryptField,
  encryptField,
  generateOpaqueToken,
  generateTotpSecret,
  hashOpaqueToken,
  hashPassword,
  hmacPhoneHash,
  maskPhoneNumber,
  normalizePhoneE164,
  signChallengeToken,
  validateStrongPassword,
  verifyChallengeToken,
  verifyTotpCode,
} from '../lib/crypto.ts';
import {
  enqueueDispositionReclassJob,
  ensureTenantDispositions,
  evaluateDisposition,
  simulateDispositionsAcrossTenant,
  waitForReclassJob,
} from '../lib/dispositions.ts';
import {
  ExportCallRow,
  ExportLeadRow,
  generateBrandedCsvString,
  generateBrandedExcelBuffer,
  generateBrandedLeadsCsvString,
  generateBrandedLeadsExcelBuffer,
  generateBrandedPdfBuffer,
  generateStreamedBrandedExcelBuffer,
  resolveExportColumns,
} from '../lib/exports.ts';
import {
  enqueueLeadImportJob,
  inspectLeadFile,
  validateAndCoerceCustomField,
  validateLeadUploadPayload,
  waitForImportJob,
} from '../lib/lead-import.ts';
import {
  ABSOLUTE_TIMEOUT_HOURS,
  AuthedRequest,
  IDLE_TIMEOUT_MINUTES,
  requireAdminAccess,
  requireAuth,
  requireTenantPermission,
} from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rate-limit.ts';

export const apiRouter = Router();

const authRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: Math.max(5, Number(process.env.AUTH_RATE_LIMIT_MAX || 25)),
  keyPrefix: 'auth',
});

const resolveRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: Math.max(10, Number(process.env.RESOLVE_RATE_LIMIT_MAX || 60)),
  keyPrefix: 'resolve',
});

const importRateLimit = createRateLimiter({
  windowMs: 60_000,
  maxRequests: Math.max(5, Number(process.env.IMPORT_RATE_LIMIT_MAX || 30)),
  keyPrefix: 'lead_import',
});

function isSafeThemeAssetUrl(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return true;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^data:image\/(?:png|jpeg|jpg|webp|x-icon|vnd\.microsoft\.icon);base64,/i.test(trimmed)) {
    return true;
  }
  return false;
}

function isPlatformHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === 'app.flowcomm.com' ||
    h === 'flowcomm.com' ||
    h.endsWith('.run.app')
  );
}

function pickAllowedBooleanKeys(
  raw: Record<string, boolean> | undefined,
  allowedKeys: readonly string[]
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!raw) return out;
  for (const key of allowedKeys) {
    if (typeof raw[key] === 'boolean') {
      out[key] = raw[key];
    }
  }
  return out;
}

async function createUserSession(opts: {
  userId: number;
  tenantId: number | null;
  authProvider: string;
  twoFactorVerified: boolean;
  ipAddress?: string;
  userAgent?: string;
}) {
  const rawToken = generateOpaqueToken('fc_sess_');
  const now = new Date();
  const idleExpiresAt = new Date(now.getTime() + IDLE_TIMEOUT_MINUTES * 60_000);
  const absoluteExpiresAt = new Date(now.getTime() + ABSOLUTE_TIMEOUT_HOURS * 3600_000);

  const [sess] = await db
    .insert(sessions)
    .values({
      userId: opts.userId,
      tenantId: opts.tenantId,
      tokenHash: hashOpaqueToken(rawToken),
      authProvider: opts.authProvider,
      twoFactorVerified: opts.twoFactorVerified,
      ipAddress: opts.ipAddress || '0.0.0.0',
      userAgent: (opts.userAgent || 'unknown').slice(0, 240),
      lastActivityAt: now,
      idleExpiresAt,
      absoluteExpiresAt,
    })
    .returning();

  return {
    sessionToken: rawToken,
    sessionId: sess.id,
    idleExpiresAt: idleExpiresAt.toISOString(),
    absoluteExpiresAt: absoluteExpiresAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// 0. Domain-Based Tenant Resolution (Pre-Auth, Zero-Leakage)
// ---------------------------------------------------------------------------
apiRouter.get('/tenant/resolve', resolveRateLimit, async (req, res) => {
  await ensurePlatformSeeded();

  const overrideHost = typeof req.query.host === 'string' ? req.query.host.trim() : '';
  const headerHost = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost');
  const rawHost = (overrideHost || headerHost).split(',')[0].trim().split(':')[0].toLowerCase();

  const superAdmins = await db
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.systemRole, 'SUPER_ADMIN'));
  const needsFirstRunAdminClaim =
    !process.env.BOOTSTRAP_ADMIN_PASSWORD &&
    superAdmins.every((s) => !s.passwordHash);

  if (!overrideHost && isPlatformHost(rawHost)) {
    return res.json({
      resolved: true,
      isDefaultPlatform: true,
      hostname: rawHost,
      tenant: null,
      theme: {
        productName: 'Flow Comm',
        logoUrl: '',
        faviconUrl: '',
        primaryColor: '#3730A3',
        accentColor: '#0D9488',
        darkPrimaryColor: '#6366F1',
        darkAccentColor: '#14B8A6',
        defaultMode: 'light',
      },
      needsFirstRunAdminClaim,
      authProviders: listAuthProviders(),
    });
  }

  if (overrideHost && isPlatformHost(rawHost)) {
    return res.json({
      resolved: true,
      isDefaultPlatform: true,
      hostname: rawHost,
      tenant: null,
      theme: {
        productName: 'Flow Comm',
        logoUrl: '',
        faviconUrl: '',
        primaryColor: '#3730A3',
        accentColor: '#0D9488',
        darkPrimaryColor: '#6366F1',
        darkAccentColor: '#14B8A6',
        defaultMode: 'light',
      },
      needsFirstRunAdminClaim,
      authProviders: listAuthProviders(),
    });
  }

  const [domainRow] = await db
    .select()
    .from(tenantDomains)
    .where(eq(tenantDomains.hostname, rawHost))
    .limit(1);

  if (!domainRow || domainRow.status !== 'active' || !domainRow.verified) {
    return res.status(404).json({
      resolved: false,
      reason: 'unavailable',
      hostname: rawHost,
    });
  }

  const [tenantRow] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, domainRow.tenantId))
    .limit(1);

  if (!tenantRow || tenantRow.status !== 'active') {
    return res.status(404).json({
      resolved: false,
      reason: 'unavailable',
      hostname: rawHost,
    });
  }

  const [themeRow] = await db
    .select()
    .from(tenantThemes)
    .where(eq(tenantThemes.tenantId, tenantRow.id))
    .limit(1);

  res.json({
    resolved: true,
    isDefaultPlatform: false,
    hostname: rawHost,
    tenant: {
      id: tenantRow.id,
      slug: tenantRow.slug,
      name: tenantRow.name,
      brandTitle: tenantRow.brandTitle,
      timezone: tenantRow.timezone,
    },
    theme: {
      productName: themeRow?.productName || tenantRow.brandTitle || 'Flow Comm',
      logoUrl: themeRow?.logoUrl || '',
      faviconUrl: themeRow?.faviconUrl || '',
      primaryColor: themeRow?.primaryColor || tenantRow.accentColor || '#3730A3',
      accentColor: themeRow?.accentColor || '#0D9488',
      darkPrimaryColor: themeRow?.darkPrimaryColor || '#6366F1',
      darkAccentColor: themeRow?.darkAccentColor || '#14B8A6',
      defaultMode: themeRow?.defaultMode || 'light',
    },
    needsFirstRunAdminClaim,
    authProviders: listAuthProviders(),
  });
});

// ---------------------------------------------------------------------------
// 1. Auth Profile, Local Login, TOTP 2FA, Password Reset & Session Governance
// ---------------------------------------------------------------------------
apiRouter.post('/auth/claim-super-admin', authRateLimit, async (req, res) => {
  await ensurePlatformSeeded();
  if (process.env.BOOTSTRAP_ADMIN_PASSWORD) {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN', 'Bootstrap password is managed via environment secrets.'));
  }

  const schema = z.object({
    email: z.string().email().default('superadmin@flowcomm.in'),
    password: z.string().min(12).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Provide a valid email and strong password (12+ chars).'));
  }

  const pwCheck = validateStrongPassword(parsed.data.password);
  if (!pwCheck.valid) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', pwCheck.reason));
  }

  const superAdmins = await db.select().from(users).where(eq(users.systemRole, 'SUPER_ADMIN'));
  if (superAdmins.some((s) => Boolean(s.passwordHash))) {
    return res.status(409).json(toWhiteLabelError('FC_FORBIDDEN', 'Super Admin password has already been claimed.'));
  }

  const targetEmail = parsed.data.email.toLowerCase();
  let targetUser = superAdmins.find((s) => s.email === targetEmail) || superAdmins[0];
  if (!targetUser) {
    const [defaultTenant] = await db.select().from(tenants).limit(1);
    const [created] = await db
      .insert(users)
      .values({
        uid: `super_${crypto.randomBytes(8).toString('hex')}`,
        email: targetEmail,
        name: 'Flow Comm Super Admin',
        systemRole: 'SUPER_ADMIN',
        tenantId: defaultTenant?.id ?? null,
        presetRole: 'CAMPAIGN_MANAGER',
        passwordHash: hashPassword(parsed.data.password),
        authProvider: 'local',
        status: 'active',
        lastLoginAt: new Date(),
      })
      .returning();
    targetUser = created;
  } else {
    const [updated] = await db
      .update(users)
      .set({
        email: targetEmail,
        passwordHash: hashPassword(parsed.data.password),
        status: 'active',
        lastLoginAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(users.id, targetUser.id))
      .returning();
    targetUser = updated;
  }

  const sess = await createUserSession({
    userId: targetUser.id,
    tenantId: targetUser.tenantId,
    authProvider: 'local',
    twoFactorVerified: true,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  });

  await recordAuditLog({
    actorUserId: targetUser.id,
    tenantId: targetUser.tenantId,
    action: 'SUPER_ADMIN_CLAIMED',
    resourceType: 'user',
    resourceId: targetUser.id,
    ipAddress: req.ip,
  });

  res.status(201).json({ ...sess, requires2fa: false });
});

apiRouter.post('/auth/login', authRateLimit, async (req, res) => {
  await ensurePlatformSeeded();
  const schema = z.object({
    email: z.string().email(),
    password: z.string().min(1).max(128),
    tenantId: z.number().int().positive().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Enter a valid email address and password.'));
  }

  const email = parsed.data.email.toLowerCase();
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);

  if (!user) {
    return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED', 'Invalid email or password.'));
  }

  if (user.status === 'disabled') {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN', 'This account has been deactivated.'));
  }

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    return res.status(423).json(toWhiteLabelError('FC_ACCOUNT_LOCKED'));
  }

  // Enforce domain-to-tenant scoping when logging into a custom domain (except Super/Platform Admins)
  if (
    parsed.data.tenantId &&
    user.systemRole !== 'SUPER_ADMIN' &&
    user.systemRole !== 'PLATFORM_ADMIN' &&
    user.tenantId !== parsed.data.tenantId
  ) {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN', 'Account does not belong to this workspace domain.'));
  }

  if (!user.passwordHash) {
    return res.status(401).json(
      toWhiteLabelError(
        'FC_AUTH_REQUIRED',
        'Password sign-in is not yet activated for this account. Use your invitation link or Google sign-in.'
      )
    );
  }

  const verified = await LocalPasswordProvider.verifyCredentials({
    password: parsed.data.password,
    storedHash: user.passwordHash,
  });

  if (!verified.ok) {
    const nextAttempts = user.failedLoginAttempts + 1;
    const lockedUntil = nextAttempts >= 5 ? new Date(Date.now() + 15 * 60_000) : null;
    await db
      .update(users)
      .set({ failedLoginAttempts: nextAttempts, lockedUntil, updatedAt: new Date() })
      .where(eq(users.id, user.id));

    await recordAuditLog({
      actorUserId: user.id,
      tenantId: user.tenantId,
      action: lockedUntil ? 'AUTH_ACCOUNT_LOCKED' : 'AUTH_LOGIN_FAILED',
      resourceType: 'user',
      resourceId: user.id,
      ipAddress: req.ip,
      metadata: { attempts: nextAttempts },
    });

    if (lockedUntil) {
      return res.status(423).json(toWhiteLabelError('FC_ACCOUNT_LOCKED'));
    }
    return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED', 'Invalid email or password.'));
  }

  await db
    .update(users)
    .set({ failedLoginAttempts: 0, lockedUntil: null, lastLoginAt: new Date(), updatedAt: new Date() })
    .where(eq(users.id, user.id));

  if (user.totpEnabled) {
    const challengeToken = signChallengeToken({ userId: user.id, purpose: 'login_2fa' }, 300);
    return res.json({
      requires2fa: true,
      challengeToken,
      email: user.email,
    });
  }

  const sess = await createUserSession({
    userId: user.id,
    tenantId: parsed.data.tenantId || user.tenantId,
    authProvider: 'local',
    twoFactorVerified: true,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  });

  await recordAuditLog({
    actorUserId: user.id,
    tenantId: user.tenantId,
    action: 'AUTH_LOGIN_SUCCESS',
    resourceType: 'session',
    resourceId: sess.sessionId,
    ipAddress: req.ip,
  });

  res.json({ ...sess, requires2fa: false });
});

apiRouter.post('/auth/login/2fa', authRateLimit, async (req, res) => {
  const schema = z.object({
    challengeToken: z.string().min(10),
    code: z.string().regex(/^\d{6}$/),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Enter a valid 6-digit authenticator code.'));
  }

  const payload = verifyChallengeToken<{ userId: number; purpose: string }>(parsed.data.challengeToken);
  if (!payload || payload.purpose !== 'login_2fa') {
    return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED', '2FA challenge expired. Please sign in again.'));
  }

  const [user] = await db.select().from(users).where(eq(users.id, payload.userId)).limit(1);
  if (!user) return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED'));
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    return res.status(423).json(toWhiteLabelError('FC_ACCOUNT_LOCKED'));
  }

  const secret = user.totpSecretEnc ? decryptField(user.totpSecretEnc) : '';
  if (!secret || !verifyTotpCode(secret, parsed.data.code)) {
    const nextAttempts = user.failedLoginAttempts + 1;
    const lockedUntil = nextAttempts >= 5 ? new Date(Date.now() + 15 * 60_000) : null;
    await db
      .update(users)
      .set({ failedLoginAttempts: nextAttempts, lockedUntil, updatedAt: new Date() })
      .where(eq(users.id, user.id));
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Invalid 6-digit authenticator code.'));
  }

  await db
    .update(users)
    .set({ failedLoginAttempts: 0, lockedUntil: null, updatedAt: new Date() })
    .where(eq(users.id, user.id));

  const sess = await createUserSession({
    userId: user.id,
    tenantId: user.tenantId,
    authProvider: 'local',
    twoFactorVerified: true,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  });

  await recordAuditLog({
    actorUserId: user.id,
    tenantId: user.tenantId,
    action: 'AUTH_2FA_LOGIN_VERIFIED',
    resourceType: 'session',
    resourceId: sess.sessionId,
    ipAddress: req.ip,
  });

  res.json(sess);
});

apiRouter.post('/auth/activate-invite', authRateLimit, async (req, res) => {
  const schema = z.object({
    token: z.string().min(10),
    password: z.string().min(12).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Provide a valid invite token and strong password.'));
  }

  const pwCheck = validateStrongPassword(parsed.data.password);
  if (!pwCheck.valid) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', pwCheck.reason));
  }

  const tokenHash = hashOpaqueToken(parsed.data.token.trim());
  const [user] = await db.select().from(users).where(eq(users.inviteTokenHash, tokenHash)).limit(1);
  if (!user || !user.inviteExpiresAt || user.inviteExpiresAt <= new Date()) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Invitation token is invalid or expired.'));
  }

  await db
    .update(users)
    .set({
      passwordHash: hashPassword(parsed.data.password),
      inviteTokenHash: null,
      inviteExpiresAt: null,
      status: 'active',
      failedLoginAttempts: 0,
      lockedUntil: null,
      updatedAt: new Date(),
    })
    .where(eq(users.id, user.id));

  await recordAuditLog({
    actorUserId: user.id,
    tenantId: user.tenantId,
    action: 'USER_INVITE_ACTIVATED',
    resourceType: 'user',
    resourceId: user.id,
    ipAddress: req.ip,
  });

  res.json({ activated: true, email: user.email });
});

apiRouter.post('/auth/password-reset/request', authRateLimit, async (req, res) => {
  const schema = z.object({ email: z.string().email() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const email = parsed.data.email.toLowerCase();
  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (user) {
    const rawReset = generateOpaqueToken('fc_rst_');
    await db
      .update(users)
      .set({
        passwordResetTokenHash: hashOpaqueToken(rawReset),
        passwordResetExpiresAt: new Date(Date.now() + 30 * 60_000),
        updatedAt: new Date(),
      })
      .where(eq(users.id, user.id));

    await recordAuditLog({
      actorUserId: user.id,
      tenantId: user.tenantId,
      action: 'PASSWORD_RESET_REQUESTED',
      resourceType: 'user',
      resourceId: user.id,
      ipAddress: req.ip,
    });
  }

  res.json({
    ok: true,
    message: 'If an account matches this email, password reset instructions have been issued.',
  });
});

apiRouter.post('/auth/password-reset/confirm', authRateLimit, async (req, res) => {
  const schema = z.object({
    token: z.string().min(10),
    password: z.string().min(12).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const pwCheck = validateStrongPassword(parsed.data.password);
  if (!pwCheck.valid) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', pwCheck.reason));
  }

  const tokenHash = hashOpaqueToken(parsed.data.token.trim());
  const [user] = await db.select().from(users).where(eq(users.passwordResetTokenHash, tokenHash)).limit(1);
  if (!user || !user.passwordResetExpiresAt || user.passwordResetExpiresAt <= new Date()) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Reset token is invalid or expired.'));
  }

  await db
    .update(users)
    .set({
      passwordHash: hashPassword(parsed.data.password),
      passwordResetTokenHash: null,
      passwordResetExpiresAt: null,
      failedLoginAttempts: 0,
      lockedUntil: null,
      sessionVersion: user.sessionVersion + 1,
      updatedAt: new Date(),
    })
    .where(eq(users.id, user.id));

  await db
    .update(sessions)
    .set({ revokedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));

  await recordAuditLog({
    actorUserId: user.id,
    tenantId: user.tenantId,
    action: 'PASSWORD_RESET_COMPLETED',
    resourceType: 'user',
    resourceId: user.id,
    ipAddress: req.ip,
  });

  res.json({ reset: true });
});

apiRouter.get('/auth/me', requireAuth, async (req: AuthedRequest, res) => {
  const { user, tenant, theme, sessionId, effectivePermissions, platformPermissions, impersonation } = req.auth!;
  res.json({
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      systemRole: user.systemRole,
      presetRole: user.presetRole,
      totpEnabled: user.totpEnabled,
      sessionVersion: user.sessionVersion,
      authProvider: user.authProvider,
    },
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      brandTitle: tenant.brandTitle,
      accentColor: tenant.accentColor,
      timezone: tenant.timezone,
      maskPhoneByDefault: tenant.maskPhoneByDefault,
      retentionDays: tenant.retentionDays,
      showUsageToTenant: tenant.showUsageToTenant,
      ratePerMinuteInr: tenant.showUsageToTenant ? tenant.ratePerMinuteInr : undefined,
      billingPulseSec: tenant.billingPulseSec,
      gstPercent: tenant.gstPercent,
    },
    theme: theme
      ? {
          productName: theme.productName,
          logoUrl: theme.logoUrl,
          faviconUrl: theme.faviconUrl,
          primaryColor: theme.primaryColor,
          accentColor: theme.accentColor,
          darkPrimaryColor: theme.darkPrimaryColor,
          darkAccentColor: theme.darkAccentColor,
          defaultMode: theme.defaultMode,
        }
      : null,
    sessionId,
    authProviders: listAuthProviders(),
    permissions: effectivePermissions,
    platformPermissions,
    impersonation,
  });
});

apiRouter.get('/auth/sessions', requireAuth, async (req: AuthedRequest, res) => {
  const rows = await db
    .select({
      id: sessions.id,
      authProvider: sessions.authProvider,
      twoFactorVerified: sessions.twoFactorVerified,
      ipAddress: sessions.ipAddress,
      userAgent: sessions.userAgent,
      lastActivityAt: sessions.lastActivityAt,
      idleExpiresAt: sessions.idleExpiresAt,
      absoluteExpiresAt: sessions.absoluteExpiresAt,
      revokedAt: sessions.revokedAt,
      createdAt: sessions.createdAt,
    })
    .from(sessions)
    .where(eq(sessions.userId, req.auth!.user.id))
    .orderBy(desc(sessions.id))
    .limit(20);
  res.json({ sessions: rows });
});

apiRouter.post('/auth/logout', requireAuth, async (req: AuthedRequest, res) => {
  if (req.auth!.sessionId) {
    await db
      .update(sessions)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(eq(sessions.id, req.auth!.sessionId));
  }
  res.json({ ok: true });
});

apiRouter.post('/auth/totp/setup', requireAuth, async (req: AuthedRequest, res) => {
  const { user } = req.auth!;
  const secret = generateTotpSecret();
  await db
    .update(users)
    .set({ totpSecretEnc: encryptField(secret), totpEnabled: false, updatedAt: new Date() })
    .where(eq(users.id, user.id));

  await recordAuditLog({
    actorUserId: user.id,
    tenantId: req.auth!.effectiveTenantId,
    action: 'TOTP_SETUP_INITIATED',
    resourceType: 'user',
    resourceId: user.id,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  });

  res.json({
    secret,
    otpauthUri: buildOtpAuthUri(user.email, secret, req.auth!.tenant.brandTitle || 'Flow Comm'),
  });
});

apiRouter.post('/auth/totp/verify', requireAuth, async (req: AuthedRequest, res) => {
  const schema = z.object({ code: z.string().regex(/^\d{6}$/) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Enter a valid 6-digit authenticator code.'));
  }
  const { user } = req.auth!;
  const secret = user.totpSecretEnc ? decryptField(user.totpSecretEnc) : '';
  if (!secret || !verifyTotpCode(secret, parsed.data.code)) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Invalid authenticator code. Please try again.'));
  }
  await db.update(users).set({ totpEnabled: true, updatedAt: new Date() }).where(eq(users.id, user.id));
  await recordAuditLog({
    actorUserId: user.id,
    tenantId: req.auth!.effectiveTenantId,
    action: 'TOTP_ENABLED',
    resourceType: 'user',
    resourceId: user.id,
    ipAddress: req.ip,
  });
  res.json({ totpEnabled: true });
});

apiRouter.post('/auth/totp/disable', requireAuth, async (req: AuthedRequest, res) => {
  const { user } = req.auth!;
  await db
    .update(users)
    .set({ totpEnabled: false, totpSecretEnc: null, updatedAt: new Date() })
    .where(eq(users.id, user.id));
  await recordAuditLog({
    actorUserId: user.id,
    tenantId: req.auth!.effectiveTenantId,
    action: 'TOTP_DISABLED',
    resourceType: 'user',
    resourceId: user.id,
  });
  res.json({ totpEnabled: false });
});

apiRouter.post('/auth/sign-out-everywhere', requireAuth, async (req: AuthedRequest, res) => {
  const { user } = req.auth!;
  const nextVer = user.sessionVersion + 1;
  await db.update(users).set({ sessionVersion: nextVer, updatedAt: new Date() }).where(eq(users.id, user.id));
  await db
    .update(sessions)
    .set({ revokedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)));
  await recordAuditLog({
    actorUserId: user.id,
    tenantId: req.auth!.effectiveTenantId,
    action: 'SIGN_OUT_EVERYWHERE',
    resourceType: 'user',
    resourceId: user.id,
    ipAddress: req.ip,
  });
  res.json({ sessionVersion: nextVer });
});

// ---------------------------------------------------------------------------
// 2. Dashboard Overview (Phase 6 Filterable Analytics, Excludes Web Test Calls)
// ---------------------------------------------------------------------------
apiRouter.get('/dashboard', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const campaignId = req.query.campaignId ? Number(req.query.campaignId) : undefined;
  const dateFrom = typeof req.query.dateFrom === 'string' && req.query.dateFrom ? req.query.dateFrom : undefined;
  const dateTo = typeof req.query.dateTo === 'string' && req.query.dateTo ? req.query.dateTo : undefined;
  const disposition =
    typeof req.query.disposition === 'string' && req.query.disposition ? req.query.disposition : undefined;
  const includeTests = req.query.includeTests === 'true';

  const data = await buildTenantDashboardData({
    tenantId,
    timezone: req.auth!.tenant.timezone || 'Asia/Kolkata',
    showUsageToTenant: req.auth!.tenant.showUsageToTenant,
    filters: {
      dateFrom,
      dateTo,
      campaignId: Number.isFinite(campaignId) && (campaignId || 0) > 0 ? campaignId : undefined,
      disposition,
      includeTests,
    },
  });

  res.json(data);
});

// ---------------------------------------------------------------------------
// 3. Agents & Read-Only Prompts (Tenant) + Interactive Web Test Call
// ---------------------------------------------------------------------------
apiRouter.get('/agents', requireAuth, async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const canViewPrompts = req.auth!.effectivePermissions.view_prompts;

  const list = await db
    .select()
    .from(agents)
    .where(eq(agents.tenantId, tenantId))
    .orderBy(desc(agents.updatedAt));

  // HARD WHITE-LABEL: strip providerId, externalAgentRef, and engineProfileJson
  res.json({
    agents: list.map((a) => ({
      id: a.id,
      name: a.name,
      voiceLabel: a.voiceLabel,
      language: a.language,
      firstMessage: a.firstMessage,
      activePromptText: canViewPrompts ? a.activePromptText : null,
      activeVersion: a.activeVersion,
      status: a.status,
      updatedAt: a.updatedAt,
    })),
  });
});

apiRouter.post('/agents/:id/web-test-call', requireAuth, async (req: AuthedRequest, res) => {
  const schema = z.object({
    userMessage: z.string().min(1).max(1000),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string() }))
      .max(30)
      .default([]),
    saveLog: z.boolean().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const tenantId = req.auth!.effectiveTenantId;
  const agentId = Number(req.params.id);
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.tenantId, tenantId)))
    .limit(1);

  if (!agent) {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  }

  const [provider] = await db
    .select()
    .from(voiceProviders)
    .where(eq(voiceProviders.id, agent.providerId))
    .limit(1);

  const [providerCfg] = await db
    .select()
    .from(tenantProviderConfigs)
    .where(and(eq(tenantProviderConfigs.tenantId, tenantId), eq(tenantProviderConfigs.providerId, agent.providerId)))
    .limit(1);

  const credentials = providerCfg?.credentialsEnc
    ? JSON.parse(decryptField(providerCfg.credentialsEnc) || '{}')
    : {};

  try {
    const adapter = getVoiceAdapter(provider?.code || 'native_voicebot');
    const result = await adapter.startWebCall(
      {
        tenantId,
        credentials,
        engineConfig: {
          ...(providerCfg?.engineConfigJson || {}),
          ...(agent.engineProfileJson || {}),
        },
      },
      {
        systemPrompt: agent.activePromptText,
        firstMessage: agent.firstMessage,
        history: parsed.data.history,
        userMessage: parsed.data.userMessage,
        engineProfile: agent.engineProfileJson as Record<string, never>,
      }
    );

    if (parsed.data.saveLog) {
      const fullTranscript = [
        ...parsed.data.history.map((m, i) => ({
          speaker: m.role === 'assistant' ? 'agent' : 'customer',
          text: m.text,
          atSec: i * 8,
        })),
        { speaker: 'customer', text: parsed.data.userMessage, atSec: parsed.data.history.length * 8 + 4 },
        { speaker: 'agent', text: result.replyText, atSec: parsed.data.history.length * 8 + 9 },
      ];
      const [savedLog] = await db
        .insert(callLogs)
        .values({
          tenantId,
          agentId: agent.id,
          direction: 'web_test',
          leadName: `${req.auth!.user.name} (Test Call)`,
          phoneE164Enc: encryptField('+910000000000'),
          phoneMasked: 'Web Test Session',
          status: 'completed',
          disposition: 'Test Call',
          durationSec: fullTranscript.length * 6,
          billableSec: 0,
          transcriptEnc: encryptField(JSON.stringify(fullTranscript)),
          isTestCall: true,
          tenantChargeInr: '0.0000',
          gstInr: '0.0000',
          internalCostInr: '0.0000',
          marginInr: '0.0000',
        })
        .returning({ id: callLogs.id });

      await auditFromRequest(req, {
        tenantId,
        action: 'WEB_TEST_CALL_SAVED',
        resourceType: 'call_log',
        resourceId: savedLog.id,
        metadata: { agentId: agent.id, isTestCall: true, billableSec: 0 },
      });
    }

    // HARD WHITE-LABEL: strip engineSummary before returning to tenant
    res.json({
      replyText: sanitizeStringForWhiteLabel(result.replyText),
      audioBase64: result.audioBase64,
      audioMime: result.audioMime,
      isTestCall: true,
      excludedFromBilling: true,
    });
  } catch (err) {
    console.error('Web test call error:', err);
    return res.status(502).json(toWhiteLabelError('FC_VOICE_DISPATCH_UNAVAILABLE'));
  }
});

// ---------------------------------------------------------------------------
// 4. Leads, Custom Fields, High-Volume Batch Ingestion, Bulk Edits & DND
// ---------------------------------------------------------------------------
apiRouter.get('/leads/fields', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const fields = await db
    .select()
    .from(leadFieldDefinitions)
    .where(eq(leadFieldDefinitions.tenantId, req.auth!.effectiveTenantId))
    .orderBy(asc(leadFieldDefinitions.sortOrder), asc(leadFieldDefinitions.id));
  res.json({
    fields: fields.map((f) => ({
      ...f,
      passToAgent: f.isAgentVar,
    })),
  });
});

apiRouter.post('/leads/fields', requireAuth, requireTenantPermission('edit_leads'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    fieldKey: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
    label: z.string().min(1).max(80),
    fieldType: z.enum(['text', 'number', 'date', 'boolean', 'choice']),
    required: z.boolean().default(false),
    isAgentVar: z.boolean().optional(),
    passToAgent: z.boolean().optional(),
    options: z.array(z.string().min(1).max(80)).default([]),
    validationRules: z
      .object({
        minLength: z.number().int().min(0).max(500).optional(),
        maxLength: z.number().int().min(1).max(2000).optional(),
        pattern: z.string().max(120).optional(),
        min: z.number().optional(),
        max: z.number().optional(),
        minDate: z.string().max(20).optional(),
        maxDate: z.string().max(20).optional(),
      })
      .default({}),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const passToAgent = parsed.data.passToAgent ?? parsed.data.isAgentVar ?? true;
  const existingFields = await db
    .select({ id: leadFieldDefinitions.id })
    .from(leadFieldDefinitions)
    .where(eq(leadFieldDefinitions.tenantId, tenantId));

  const [created] = await db
    .insert(leadFieldDefinitions)
    .values({
      tenantId,
      fieldKey: parsed.data.fieldKey,
      label: parsed.data.label,
      fieldType: parsed.data.fieldType,
      required: parsed.data.required,
      isAgentVar: passToAgent,
      optionsJson: parsed.data.options,
      validationRulesJson: parsed.data.validationRules,
      sortOrder: existingFields.length + 1,
    })
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'LEAD_FIELD_CREATED',
    resourceType: 'lead_field_definition',
    resourceId: created.id,
    before: null,
    after: {
      fieldKey: created.fieldKey,
      label: created.label,
      fieldType: created.fieldType,
      required: created.required,
      passToAgent: created.isAgentVar,
    },
  });

  res.status(201).json({ field: { ...created, passToAgent: created.isAgentVar } });
});

apiRouter.patch('/leads/fields/:id', requireAuth, requireTenantPermission('edit_leads'), async (req: AuthedRequest, res) => {
  const fieldId = Number(req.params.id);
  if (!Number.isInteger(fieldId) || fieldId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const schema = z.object({
    label: z.string().min(1).max(80).optional(),
    fieldType: z.enum(['text', 'number', 'date', 'boolean', 'choice']).optional(),
    required: z.boolean().optional(),
    isAgentVar: z.boolean().optional(),
    passToAgent: z.boolean().optional(),
    options: z.array(z.string().min(1).max(80)).optional(),
    validationRules: z
      .object({
        minLength: z.number().int().min(0).max(500).optional(),
        maxLength: z.number().int().min(1).max(2000).optional(),
        pattern: z.string().max(120).optional(),
        min: z.number().optional(),
        max: z.number().optional(),
        minDate: z.string().max(20).optional(),
        maxDate: z.string().max(20).optional(),
      })
      .optional(),
    sortOrder: z.number().int().min(0).max(500).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [before] = await db
    .select()
    .from(leadFieldDefinitions)
    .where(and(eq(leadFieldDefinitions.id, fieldId), eq(leadFieldDefinitions.tenantId, tenantId)))
    .limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const passOverride = parsed.data.passToAgent ?? parsed.data.isAgentVar;
  const [updated] = await db
    .update(leadFieldDefinitions)
    .set({
      ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
      ...(parsed.data.fieldType !== undefined ? { fieldType: parsed.data.fieldType } : {}),
      ...(parsed.data.required !== undefined ? { required: parsed.data.required } : {}),
      ...(passOverride !== undefined ? { isAgentVar: passOverride } : {}),
      ...(parsed.data.options !== undefined ? { optionsJson: parsed.data.options } : {}),
      ...(parsed.data.validationRules !== undefined ? { validationRulesJson: parsed.data.validationRules } : {}),
      ...(parsed.data.sortOrder !== undefined ? { sortOrder: parsed.data.sortOrder } : {}),
    })
    .where(and(eq(leadFieldDefinitions.id, fieldId), eq(leadFieldDefinitions.tenantId, tenantId)))
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'LEAD_FIELD_UPDATED',
    resourceType: 'lead_field_definition',
    resourceId: updated.id,
    before: { label: before.label, fieldType: before.fieldType, required: before.required, passToAgent: before.isAgentVar },
    after: { label: updated.label, fieldType: updated.fieldType, required: updated.required, passToAgent: updated.isAgentVar },
  });

  res.json({ field: { ...updated, passToAgent: updated.isAgentVar } });
});

apiRouter.delete('/leads/fields/:id', requireAuth, requireTenantPermission('edit_leads'), async (req: AuthedRequest, res) => {
  const fieldId = Number(req.params.id);
  if (!Number.isInteger(fieldId) || fieldId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const tenantId = req.auth!.effectiveTenantId;
  const [deleted] = await db
    .delete(leadFieldDefinitions)
    .where(and(eq(leadFieldDefinitions.id, fieldId), eq(leadFieldDefinitions.tenantId, tenantId)))
    .returning();
  if (!deleted) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  await auditFromRequest(req, {
    tenantId,
    action: 'LEAD_FIELD_DELETED',
    resourceType: 'lead_field_definition',
    resourceId: deleted.id,
    before: { fieldKey: deleted.fieldKey, label: deleted.label },
    after: null,
  });

  res.json({ deleted: true, id: deleted.id });
});

function filterLeadsInMemory<
  T extends {
    listId: number;
    fullName: string;
    phoneMasked: string;
    status: string;
    dndFlag: boolean;
    optOutFlag: boolean;
    tagsJson: string[];
    customDataJson: Record<string, unknown>;
  }
>(
  rows: T[],
  filters: {
    listId?: number;
    q?: string;
    status?: string;
    dnd?: string;
    tag?: string;
  }
): T[] {
  const qLower = (filters.q || '').trim().toLowerCase();
  const tagLower = (filters.tag || '').trim().toLowerCase();

  return rows.filter((l) => {
    if (filters.listId && l.listId !== filters.listId) return false;
    if (filters.status && filters.status !== 'all' && l.status !== filters.status) return false;
    if (filters.dnd === 'suppressed' && !l.dndFlag && !l.optOutFlag) return false;
    if (filters.dnd === 'clear' && (l.dndFlag || l.optOutFlag)) return false;
    if (tagLower && !(l.tagsJson || []).some((t) => t.toLowerCase() === tagLower)) return false;
    if (qLower) {
      const hay = [
        l.fullName,
        l.phoneMasked,
        ...(l.tagsJson || []),
        ...Object.values(l.customDataJson || {}).map((v) => String(v ?? '')),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });
}

apiRouter.get('/leads/overview', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const canUnmask = req.auth!.effectivePermissions.view_unmasked_phone;
  if (req.query.unmask === 'true' && !canUnmask) {
    return res
      .status(403)
      .json(toWhiteLabelError('FC_FORBIDDEN', 'Unmasked phone access is restricted for your role permissions.'));
  }
  const unmaskRequested = req.query.unmask === 'true' && canUnmask;
  if (unmaskRequested) {
    await auditFromRequest(req, {
      tenantId,
      action: 'UNMASKED_PII_ACCESSED',
      resourceType: 'leads',
      resourceId: tenantId,
      metadata: { scope: 'leads_overview' },
    });
  }

  const listId = typeof req.query.listId === 'string' && Number(req.query.listId) > 0 ? Number(req.query.listId) : undefined;
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const status = typeof req.query.status === 'string' ? req.query.status : 'all';
  const dnd = typeof req.query.dnd === 'string' ? req.query.dnd : 'all';
  const tag = typeof req.query.tag === 'string' ? req.query.tag : '';
  const limit = Math.min(250, Math.max(10, Number(req.query.limit) || 100));

  const [lists, jobs, allLeadRows, dncRows] = await Promise.all([
    db.select().from(leadLists).where(eq(leadLists.tenantId, tenantId)).orderBy(desc(leadLists.createdAt)),
    db.select().from(leadImportJobs).where(eq(leadImportJobs.tenantId, tenantId)).orderBy(desc(leadImportJobs.createdAt)).limit(20),
    db.select().from(leads).where(eq(leads.tenantId, tenantId)).orderBy(desc(leads.id)).limit(5000),
    db.select().from(dncOptOuts).where(eq(dncOptOuts.tenantId, tenantId)).orderBy(desc(dncOptOuts.createdAt)),
  ]);

  const tagSet = new Set<string>();
  for (const r of allLeadRows) {
    for (const t of r.tagsJson || []) tagSet.add(t);
  }

  const filtered = filterLeadsInMemory(allLeadRows, { listId, q, status, dnd, tag });

  res.json({
    lists,
    importJobs: jobs.map((j) => ({
      ...j,
      progressPct: j.totalRows > 0 ? Math.min(100, Math.round((j.processedRows / j.totalRows) * 100)) : 100,
    })),
    totalFiltered: filtered.length,
    availableTags: Array.from(tagSet).sort(),
    leads: filtered.slice(0, limit).map((l) => ({
      id: l.id,
      listId: l.listId,
      fullName: l.fullName,
      phoneDisplay: unmaskRequested ? decryptField(l.phoneE164Enc) : l.phoneMasked,
      customDataJson: l.customDataJson,
      tagsJson: l.tagsJson || [],
      dndFlag: l.dndFlag,
      optOutFlag: l.optOutFlag,
      status: l.status,
      createdAt: l.createdAt,
    })),
    dncOptOuts: dncRows,
  });
});

apiRouter.post('/leads/import/inspect', importRateLimit, requireAuth, requireTenantPermission('upload_leads'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    filename: z.string().min(1).max(160),
    mimeType: z.string().max(120).optional(),
    csvText: z.string().max(40_000_000).optional(),
    fileBase64: z.string().max(42_000_000).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const uploadCheck = validateLeadUploadPayload({
    filename: parsed.data.filename,
    mimeType: parsed.data.mimeType,
    csvText: parsed.data.csvText,
    fileBase64: parsed.data.fileBase64,
  });
  if (!uploadCheck.ok) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', uploadCheck.reason));
  }

  const inspected = await inspectLeadFile({
    tenantId: req.auth!.effectiveTenantId,
    filename: parsed.data.filename,
    csvText: parsed.data.csvText,
    fileBase64: parsed.data.fileBase64,
  });

  if (inspected.headers.length === 0) {
    return res
      .status(400)
      .json(toWhiteLabelError('FC_VALIDATION_ERROR', 'No readable header row found in uploaded CSV or Excel file.'));
  }

  res.json(inspected);
});

apiRouter.post('/leads/import', importRateLimit, requireAuth, requireTenantPermission('upload_leads'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    listId: z.number().int().positive().optional(),
    listName: z.string().min(2).max(120),
    filename: z.string().min(1).max(160).default('leads_upload.csv'),
    mimeType: z.string().max(120).optional(),
    defaultCountryCode: z.string().regex(/^\+\d{1,4}$/).default('+91'),
    columnMapping: z.record(z.string(), z.string()).optional(),
    csvText: z.string().max(40_000_000).optional(),
    fileBase64: z.string().max(42_000_000).optional(),
    awaitCompletion: z.boolean().default(false),
    rows: z
      .array(
        z.object({
          fullName: z.string().default(''),
          phone: z.string(),
          customData: z.record(z.string(), z.unknown()).default({}),
          tags: z.array(z.string()).default([]),
          dnd: z.boolean().default(false),
        })
      )
      .min(1)
      .max(150000)
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.rows && !parsed.data.csvText && !parsed.data.fileBase64)) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Provide rows, CSV text, or an Excel/CSV file.'));
  }

  if (parsed.data.csvText || parsed.data.fileBase64 || parsed.data.mimeType) {
    const uploadCheck = validateLeadUploadPayload({
      filename: parsed.data.filename,
      mimeType: parsed.data.mimeType,
      csvText: parsed.data.csvText,
      fileBase64: parsed.data.fileBase64,
    });
    if (!uploadCheck.ok) {
      return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', uploadCheck.reason));
    }
  }

  const tenantId = req.auth!.effectiveTenantId;
  const enqueued = await enqueueLeadImportJob({
    tenantId,
    actorUserId: req.auth!.user.id,
    actorRole: req.auth!.user.systemRole,
    impersonatorUserId: req.auth!.impersonation.active ? (req.auth!.impersonation.actorUserId ?? null) : null,
    ipAddress: extractRequestIp(req),
    userAgent: String(req.headers['user-agent'] || 'unknown').slice(0, 240),
    listId: parsed.data.listId,
    listName: parsed.data.listName,
    filename: parsed.data.filename,
    defaultCountryCode: parsed.data.defaultCountryCode,
    columnMapping: parsed.data.columnMapping,
    csvText: parsed.data.csvText,
    fileBase64: parsed.data.fileBase64,
    rows: parsed.data.rows,
  });

  if (parsed.data.awaitCompletion) {
    await waitForImportJob(enqueued.importJob.id);
    const [freshJob] = await db
      .select()
      .from(leadImportJobs)
      .where(eq(leadImportJobs.id, enqueued.importJob.id))
      .limit(1);
    const [freshList] = await db
      .select()
      .from(leadLists)
      .where(eq(leadLists.id, enqueued.list.id))
      .limit(1);
    return res.status(201).json({ list: freshList || enqueued.list, importJob: freshJob || enqueued.importJob });
  }

  res.status(201).json(enqueued);
});

apiRouter.get('/leads/import/:jobId', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const jobId = Number(req.params.jobId);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const [job] = await db
    .select()
    .from(leadImportJobs)
    .where(and(eq(leadImportJobs.id, jobId), eq(leadImportJobs.tenantId, req.auth!.effectiveTenantId)))
    .limit(1);
  if (!job) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  res.json({
    importJob: {
      ...job,
      progressPct: job.totalRows > 0 ? Math.min(100, Math.round((job.processedRows / job.totalRows) * 100)) : 100,
    },
  });
});

apiRouter.get('/leads/import/:jobId/errors.csv', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const jobId = Number(req.params.jobId);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const [job] = await db
    .select()
    .from(leadImportJobs)
    .where(and(eq(leadImportJobs.id, jobId), eq(leadImportJobs.tenantId, req.auth!.effectiveTenantId)))
    .limit(1);
  if (!job) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const safeName = job.filename.replace(/[^a-z0-9._-]/gi, '_');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="errors_${safeName}.csv"`);
  return res.send(job.errorReportCsv || 'row_number,raw_phone,category,reason\n');
});

apiRouter.patch('/leads/:id', requireAuth, requireTenantPermission('edit_leads'), async (req: AuthedRequest, res) => {
  const leadId = Number(req.params.id);
  if (!Number.isInteger(leadId) || leadId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const schema = z.object({
    fullName: z.string().min(1).max(120).optional(),
    customData: z.record(z.string(), z.unknown()).optional(),
    tags: z.array(z.string().min(1).max(40)).max(20).optional(),
    dndFlag: z.boolean().optional(),
    optOutFlag: z.boolean().optional(),
    status: z.enum(['pending', 'dialed', 'completed', 'suppressed']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [before] = await db
    .select()
    .from(leads)
    .where(and(eq(leads.id, leadId), eq(leads.tenantId, tenantId)))
    .limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  let nextCustomData = before.customDataJson;
  if (parsed.data.customData !== undefined) {
    const fieldDefs = await db
      .select()
      .from(leadFieldDefinitions)
      .where(eq(leadFieldDefinitions.tenantId, tenantId));
    nextCustomData = { ...before.customDataJson, ...parsed.data.customData };
    for (const def of fieldDefs) {
      const resCheck = validateAndCoerceCustomField(def, nextCustomData[def.fieldKey]);
      if (!resCheck.ok) {
        return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', resCheck.reason));
      }
      if (resCheck.value !== undefined) nextCustomData[def.fieldKey] = resCheck.value;
    }
  }

  const nextOptOut = parsed.data.optOutFlag ?? before.optOutFlag;
  const nextDnd = parsed.data.dndFlag ?? before.dndFlag;
  const nextStatus = nextOptOut || nextDnd ? 'suppressed' : parsed.data.status ?? before.status;

  if ((parsed.data.optOutFlag === true || parsed.data.dndFlag === true) && !before.optOutFlag && !before.dndFlag) {
    await db
      .insert(dncOptOuts)
      .values({
        tenantId,
        phoneHash: before.phoneHash,
        phoneMasked: before.phoneMasked,
        source: 'user_opt_out',
        reason: 'Lead marked opted out',
      })
      .onConflictDoNothing();
  }

  const [updated] = await db
    .update(leads)
    .set({
      ...(parsed.data.fullName !== undefined ? { fullName: parsed.data.fullName } : {}),
      customDataJson: nextCustomData,
      ...(parsed.data.tags !== undefined ? { tagsJson: Array.from(new Set(parsed.data.tags)) } : {}),
      dndFlag: nextDnd,
      optOutFlag: nextOptOut,
      status: nextStatus,
      updatedAt: new Date(),
    })
    .where(and(eq(leads.id, leadId), eq(leads.tenantId, tenantId)))
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'LEAD_UPDATED',
    resourceType: 'lead',
    resourceId: updated.id,
    before: { status: before.status, dndFlag: before.dndFlag, optOutFlag: before.optOutFlag, tags: before.tagsJson },
    after: { status: updated.status, dndFlag: updated.dndFlag, optOutFlag: updated.optOutFlag, tags: updated.tagsJson },
  });

  res.json({
    lead: {
      id: updated.id,
      listId: updated.listId,
      fullName: updated.fullName,
      phoneDisplay: updated.phoneMasked,
      customDataJson: updated.customDataJson,
      tagsJson: updated.tagsJson,
      dndFlag: updated.dndFlag,
      optOutFlag: updated.optOutFlag,
      status: updated.status,
    },
  });
});

apiRouter.post('/leads/bulk-edit', requireAuth, requireTenantPermission('edit_leads'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    leadIds: z.array(z.number().int().positive()).min(1).max(5000),
    status: z.enum(['pending', 'dialed', 'completed', 'suppressed']).optional(),
    addTags: z.array(z.string().min(1).max(40)).default([]),
    removeTags: z.array(z.string().min(1).max(40)).default([]),
    optOut: z.boolean().optional(),
    dndFlag: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const targetRows = await db
    .select()
    .from(leads)
    .where(and(eq(leads.tenantId, tenantId), inArray(leads.id, parsed.data.leadIds)));

  if (targetRows.length === 0) {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  }

  const removeSet = new Set(parsed.data.removeTags.map((t) => t.toLowerCase()));
  let updatedCount = 0;

  for (const row of targetRows) {
    const mergedTags = Array.from(
      new Set([
        ...(row.tagsJson || []).filter((t) => !removeSet.has(t.toLowerCase())),
        ...parsed.data.addTags.map((t) => t.trim()).filter(Boolean),
      ])
    ).slice(0, 20);

    const nextOptOut = parsed.data.optOut !== undefined ? parsed.data.optOut : row.optOutFlag;
    const nextDnd = parsed.data.dndFlag !== undefined ? parsed.data.dndFlag : row.dndFlag;
    const nextStatus =
      nextOptOut || nextDnd ? 'suppressed' : parsed.data.status || row.status;

    await db
      .update(leads)
      .set({
        tagsJson: mergedTags,
        optOutFlag: nextOptOut,
        dndFlag: nextDnd,
        status: nextStatus,
        updatedAt: new Date(),
      })
      .where(and(eq(leads.id, row.id), eq(leads.tenantId, tenantId)));

    if (parsed.data.optOut === true || parsed.data.dndFlag === true) {
      await db
        .insert(dncOptOuts)
        .values({
          tenantId,
          phoneHash: row.phoneHash,
          phoneMasked: row.phoneMasked,
          source: 'user_opt_out',
          reason: 'Bulk opt-out suppression',
        })
        .onConflictDoNothing();
    }
    updatedCount++;
  }

  await auditFromRequest(req, {
    tenantId,
    action: 'LEADS_BULK_EDITED',
    resourceType: 'leads',
    resourceId: `${updatedCount}_leads`,
    after: {
      updatedCount,
      status: parsed.data.status,
      addTags: parsed.data.addTags,
      removeTags: parsed.data.removeTags,
      optOut: parsed.data.optOut,
      dndFlag: parsed.data.dndFlag,
    },
  });

  res.json({ updatedCount });
});

apiRouter.post('/leads/export', requireAuth, requireTenantPermission('download_reports'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    format: z.enum(['csv', 'xlsx']).default('csv'),
    listId: z.number().int().positive().optional(),
    q: z.string().optional(),
    status: z.string().optional(),
    dnd: z.string().optional(),
    tag: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const tenant = req.auth!.tenant;
  const canUnmask = req.auth!.effectivePermissions.view_unmasked_phone;

  const [allLeads, lists, fields] = await Promise.all([
    db.select().from(leads).where(eq(leads.tenantId, tenantId)).orderBy(desc(leads.id)).limit(50000),
    db.select().from(leadLists).where(eq(leadLists.tenantId, tenantId)),
    db.select().from(leadFieldDefinitions).where(eq(leadFieldDefinitions.tenantId, tenantId)).orderBy(asc(leadFieldDefinitions.sortOrder)),
  ]);

  const listMap = new Map(lists.map((l) => [l.id, l.name]));
  const filtered = filterLeadsInMemory(allLeads, parsed.data);

  const exportRows: ExportLeadRow[] = filtered.map((l) => ({
    id: l.id,
    listName: listMap.get(l.listId) || `List #${l.listId}`,
    fullName: l.fullName,
    phoneDisplay: canUnmask ? decryptField(l.phoneE164Enc) : l.phoneMasked,
    status: l.status,
    dndFlag: l.dndFlag,
    optOutFlag: l.optOutFlag,
    tags: l.tagsJson || [],
    customData: l.customDataJson || {},
    createdAt: l.createdAt,
  }));

  const safeSlug = tenant.slug.replace(/[^a-z0-9-_]/gi, '_');
  const filename = `${safeSlug}_leads_${Date.now()}.${parsed.data.format}`;

  await db.insert(exportJobs).values({
    tenantId,
    format: parsed.data.format,
    status: 'completed',
    filename,
    rowCount: exportRows.length,
    createdByUserId: req.auth!.user.id,
    expiresAt: new Date(Date.now() + 48 * 3600_000),
  });

  await auditFromRequest(req, {
    tenantId,
    action: 'LEADS_EXPORTED',
    resourceType: 'export_job',
    resourceId: filename,
    after: { format: parsed.data.format, rowCount: exportRows.length, unmaskedIncluded: canUnmask },
  });

  const customFieldKeys = fields.map((f) => ({ fieldKey: f.fieldKey, label: f.label }));
  if (parsed.data.format === 'xlsx') {
    const buf = await generateBrandedLeadsExcelBuffer({
      brandTitle: tenant.brandTitle,
      timezone: tenant.timezone,
      customFieldKeys,
      rows: exportRows,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(buf);
  }

  const csv = generateBrandedLeadsCsvString({
    timezone: tenant.timezone,
    customFieldKeys,
    rows: exportRows,
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return res.send(csv);
});

apiRouter.post('/leads/dnc', requireAuth, requireTenantPermission('edit_leads'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    phone: z.string().min(8),
    reason: z.string().min(2).max(200).default('Added to DND suppression'),
    source: z.enum(['admin', 'user_opt_out', 'dnd']).default('admin'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const e164 = normalizePhoneE164(parsed.data.phone, '+91');
  if (!e164) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Invalid phone number format.'));

  const tenantId = req.auth!.effectiveTenantId;
  const pHash = hmacPhoneHash(e164);
  const masked = maskPhoneNumber(e164);

  await db
    .insert(dncOptOuts)
    .values({
      tenantId,
      phoneHash: pHash,
      phoneMasked: masked,
      source: parsed.data.source,
      reason: parsed.data.reason,
    })
    .onConflictDoNothing();

  await db
    .update(leads)
    .set({
      optOutFlag: parsed.data.source === 'user_opt_out',
      dndFlag: parsed.data.source !== 'user_opt_out',
      status: 'suppressed',
      updatedAt: new Date(),
    })
    .where(and(eq(leads.tenantId, tenantId), eq(leads.phoneHash, pHash)));

  await auditFromRequest(req, {
    tenantId,
    action: 'DND_OPT_OUT_ADDED',
    resourceType: 'dnc_opt_out',
    resourceId: masked,
    before: null,
    after: { phoneMasked: masked, source: parsed.data.source, reason: parsed.data.reason },
  });

  res.status(201).json({ phoneMasked: masked });
});

apiRouter.post('/leads/dnc/bulk-check', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    phones: z.array(z.string()).min(1).max(5000),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const canUnmask = req.auth!.effectivePermissions.view_unmasked_phone;
  const dncRows = await db
    .select()
    .from(dncOptOuts)
    .where(eq(dncOptOuts.tenantId, tenantId));
  const dncMap = new Map(dncRows.map((d) => [d.phoneHash, d]));

  let suppressed = 0;
  let clear = 0;
  let invalid = 0;

  const results = parsed.data.phones.slice(0, 500).map((raw) => {
    const e164 = normalizePhoneE164(raw, '+91');
    if (!e164) {
      invalid++;
      return { raw, phoneDisplay: 'Invalid', status: 'invalid' as const, reason: 'Invalid phone number' };
    }
    const pHash = hmacPhoneHash(e164);
    const hit = dncMap.get(pHash);
    const phoneDisplay = canUnmask ? e164 : maskPhoneNumber(e164);
    if (hit) {
      suppressed++;
      return { raw, phoneDisplay, status: 'suppressed' as const, reason: hit.reason, source: hit.source };
    }
    clear++;
    return { raw, phoneDisplay, status: 'clear' as const, reason: 'Eligible for outreach' };
  });

  res.json({
    summary: { checked: results.length, suppressed, clear, invalid },
    results,
  });
});

apiRouter.post('/leads/dnc/rescan', requireAuth, requireTenantPermission('edit_leads'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const dncRows = await db.select({ phoneHash: dncOptOuts.phoneHash }).from(dncOptOuts).where(eq(dncOptOuts.tenantId, tenantId));
  const dncSet = new Set(dncRows.map((d) => d.phoneHash));

  const tenantLeads = await db.select({ id: leads.id, phoneHash: leads.phoneHash, status: leads.status, dndFlag: leads.dndFlag }).from(leads).where(eq(leads.tenantId, tenantId));
  let flaggedCount = 0;
  for (const l of tenantLeads) {
    if (dncSet.has(l.phoneHash) && (!l.dndFlag || l.status !== 'suppressed')) {
      await db
        .update(leads)
        .set({ dndFlag: true, status: 'suppressed', updatedAt: new Date() })
        .where(and(eq(leads.id, l.id), eq(leads.tenantId, tenantId)));
      flaggedCount++;
    }
  }

  await auditFromRequest(req, {
    tenantId,
    action: 'DND_LIST_RESCANNED',
    resourceType: 'leads',
    resourceId: tenantId,
    after: { scannedLeads: tenantLeads.length, newlySuppressed: flaggedCount },
  });

  res.json({ scannedLeads: tenantLeads.length, newlySuppressed: flaggedCount });
});

apiRouter.delete('/leads/dnc/:id', requireAuth, requireTenantPermission('edit_leads'), async (req: AuthedRequest, res) => {
  const dncId = Number(req.params.id);
  if (!Number.isInteger(dncId) || dncId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const tenantId = req.auth!.effectiveTenantId;
  const [removed] = await db
    .delete(dncOptOuts)
    .where(and(eq(dncOptOuts.id, dncId), eq(dncOptOuts.tenantId, tenantId)))
    .returning();
  if (!removed) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  await auditFromRequest(req, {
    tenantId,
    action: 'DND_OPT_OUT_REMOVED',
    resourceType: 'dnc_opt_out',
    resourceId: removed.phoneMasked,
    before: { phoneMasked: removed.phoneMasked, reason: removed.reason },
    after: null,
  });

  res.json({ removed: true, id: removed.id });
});

// ---------------------------------------------------------------------------
// 5. Campaigns, Calling Engine, Live Monitor & <60s Control Engine
// ---------------------------------------------------------------------------
const VALID_CALL_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const VALID_RETRY_STATUSES = ['busy', 'no_answer', 'failed'] as const;

apiRouter.get('/campaigns', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const rows = await db
    .select()
    .from(campaigns)
    .where(eq(campaigns.tenantId, tenantId))
    .orderBy(desc(campaigns.updatedAt));

  const enriched = await Promise.all(
    rows.map(async (c) => ({
      ...c,
      monitor: await getCampaignMonitor(c.id, tenantId),
    }))
  );

  res.json({ campaigns: enriched, queueRuntime: getQueueRuntimeInfo() });
});

apiRouter.get('/campaigns/:id/monitor', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const campaignId = Number(req.params.id);
  if (!Number.isInteger(campaignId) || campaignId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const monitor = await getCampaignMonitor(campaignId, tenantId);
  if (!monitor) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  res.json({ monitor });
});

apiRouter.post('/campaigns', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2).max(120),
    agentId: z.number().int().positive(),
    listId: z.number().int().positive(),
    callingWindowStart: z.string().regex(/^\d{2}:\d{2}$/).default('09:00'),
    callingWindowEnd: z.string().regex(/^\d{2}:\d{2}$/).default('20:00'),
    callingDays: z.array(z.enum(VALID_CALL_DAYS)).min(1).default(['mon', 'tue', 'wed', 'thu', 'fri', 'sat']),
    timezone: z.string().min(2).max(60).optional(),
    maxRetries: z.number().int().min(0).max(5).default(2),
    retryIntervalMin: z.number().int().min(1).max(1440).default(30),
    retryableStatuses: z.array(z.enum(VALID_RETRY_STATUSES)).default(['busy', 'no_answer', 'failed']),
    retryBackoffType: z.enum(['exponential', 'fixed']).default('exponential'),
    concurrencyCap: z.number().int().min(1).max(100).default(10),
    callerId: z.string().min(6).max(20).default('+918045681100'),
    scheduledStartAt: z.string().datetime().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;

  // Enforce strict tenant ownership on referenced agent & lead list
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.id, parsed.data.agentId), eq(agents.tenantId, tenantId)))
    .limit(1);
  const [list] = await db
    .select({ id: leadLists.id })
    .from(leadLists)
    .where(and(eq(leadLists.id, parsed.data.listId), eq(leadLists.tenantId, tenantId)))
    .limit(1);

  if (!agent || !list) {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND', 'Referenced agent or lead list is unavailable in this workspace.'));
  }

  const [created] = await db
    .insert(campaigns)
    .values({
      tenantId,
      name: parsed.data.name.trim(),
      agentId: parsed.data.agentId,
      listId: parsed.data.listId,
      callingWindowStart: parsed.data.callingWindowStart,
      callingWindowEnd: parsed.data.callingWindowEnd,
      callingDaysJson: parsed.data.callingDays,
      timezone: parsed.data.timezone || req.auth!.tenant.timezone,
      maxRetries: parsed.data.maxRetries,
      retryIntervalMin: parsed.data.retryIntervalMin,
      retryableStatusesJson: parsed.data.retryableStatuses,
      retryBackoffType: parsed.data.retryBackoffType,
      concurrencyCap: parsed.data.concurrencyCap,
      callerId: parsed.data.callerId.trim(),
      scheduledStartAt: parsed.data.scheduledStartAt ? new Date(parsed.data.scheduledStartAt) : null,
      status: 'draft',
      createdByUserId: req.auth!.user.id,
    })
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'CAMPAIGN_CREATED',
    resourceType: 'campaign',
    resourceId: created.id,
    before: null,
    after: {
      name: created.name,
      status: created.status,
      agentId: created.agentId,
      listId: created.listId,
      callingDays: created.callingDaysJson,
      retryableStatuses: created.retryableStatusesJson,
      retryBackoffType: created.retryBackoffType,
    },
  });

  res.status(201).json({ campaign: created });
});

apiRouter.patch('/campaigns/:id', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const campaignId = Number(req.params.id);
  if (!Number.isInteger(campaignId) || campaignId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const schema = z.object({
    name: z.string().min(2).max(120).optional(),
    callingWindowStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    callingWindowEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    callingDays: z.array(z.enum(VALID_CALL_DAYS)).min(1).optional(),
    timezone: z.string().min(2).max(60).optional(),
    maxRetries: z.number().int().min(0).max(5).optional(),
    retryIntervalMin: z.number().int().min(1).max(1440).optional(),
    retryableStatuses: z.array(z.enum(VALID_RETRY_STATUSES)).optional(),
    retryBackoffType: z.enum(['exponential', 'fixed']).optional(),
    concurrencyCap: z.number().int().min(1).max(100).optional(),
    callerId: z.string().min(6).max(20).optional(),
    scheduledStartAt: z.string().datetime().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [before] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.tenantId, tenantId)))
    .limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const [updated] = await db
    .update(campaigns)
    .set({
      ...(parsed.data.name !== undefined ? { name: parsed.data.name.trim() } : {}),
      ...(parsed.data.callingWindowStart !== undefined ? { callingWindowStart: parsed.data.callingWindowStart } : {}),
      ...(parsed.data.callingWindowEnd !== undefined ? { callingWindowEnd: parsed.data.callingWindowEnd } : {}),
      ...(parsed.data.callingDays !== undefined ? { callingDaysJson: parsed.data.callingDays } : {}),
      ...(parsed.data.timezone !== undefined ? { timezone: parsed.data.timezone } : {}),
      ...(parsed.data.maxRetries !== undefined ? { maxRetries: parsed.data.maxRetries } : {}),
      ...(parsed.data.retryIntervalMin !== undefined ? { retryIntervalMin: parsed.data.retryIntervalMin } : {}),
      ...(parsed.data.retryableStatuses !== undefined ? { retryableStatusesJson: parsed.data.retryableStatuses } : {}),
      ...(parsed.data.retryBackoffType !== undefined ? { retryBackoffType: parsed.data.retryBackoffType } : {}),
      ...(parsed.data.concurrencyCap !== undefined ? { concurrencyCap: parsed.data.concurrencyCap } : {}),
      ...(parsed.data.callerId !== undefined ? { callerId: parsed.data.callerId.trim() } : {}),
      ...(parsed.data.scheduledStartAt !== undefined
        ? { scheduledStartAt: parsed.data.scheduledStartAt ? new Date(parsed.data.scheduledStartAt) : null }
        : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.tenantId, tenantId)))
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'CAMPAIGN_UPDATED',
    resourceType: 'campaign',
    resourceId: updated.id,
    before: {
      callingWindowStart: before.callingWindowStart,
      callingWindowEnd: before.callingWindowEnd,
      concurrencyCap: before.concurrencyCap,
    },
    after: {
      callingWindowStart: updated.callingWindowStart,
      callingWindowEnd: updated.callingWindowEnd,
      concurrencyCap: updated.concurrencyCap,
    },
  });

  res.json({ campaign: updated });
});

apiRouter.post('/campaigns/:id/control', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    action: z.enum(['start', 'resume', 'pause', 'stop', 'run_batch']),
    maxBatch: z.number().int().min(1).max(50).optional(),
    bypassWindowCheck: z.boolean().optional(),
    simulateOutcome: z.enum(['completed', 'busy', 'no_answer', 'failed', 'adapter_error']).optional(),
    atTimestamp: z.string().datetime().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const campaignId = Number(req.params.id);
  if (!Number.isInteger(campaignId) || campaignId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }
  const [existing] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.tenantId, tenantId)))
    .limit(1);

  if (!existing) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const nextStatus =
    parsed.data.action === 'start' || parsed.data.action === 'resume' || parsed.data.action === 'run_batch'
      ? 'running'
      : parsed.data.action === 'pause'
      ? 'paused'
      : 'stopped';

  const nextEpoch = existing.controlEpoch + 1;
  const [updated] = await db
    .update(campaigns)
    .set({ status: nextStatus, controlEpoch: nextEpoch, updatedAt: new Date() })
    .where(and(eq(campaigns.id, existing.id), eq(campaigns.tenantId, tenantId)))
    .returning();

  await haltCampaignDispatchJobs(
    existing.id,
    tenantId,
    parsed.data.action === 'run_batch' ? 'start' : parsed.data.action
  );

  await auditFromRequest(req, {
    tenantId,
    action: `CAMPAIGN_${parsed.data.action.toUpperCase()}`,
    resourceType: 'campaign',
    resourceId: existing.id,
    before: { status: existing.status, controlEpoch: existing.controlEpoch },
    after: { status: nextStatus, controlEpoch: nextEpoch },
  });

  let batchResult = null;
  if (parsed.data.action === 'start' || parsed.data.action === 'resume' || parsed.data.action === 'run_batch') {
    batchResult = await processCampaignBatch(existing.id, tenantId, parsed.data.maxBatch || 5, {
      bypassWindowCheck: parsed.data.bypassWindowCheck,
      simulateOutcome: parsed.data.simulateOutcome,
      atTimestamp: parsed.data.atTimestamp ? new Date(parsed.data.atTimestamp) : undefined,
    });
  }

  const [refreshed] = await db.select().from(campaigns).where(eq(campaigns.id, existing.id)).limit(1);
  const monitor = await getCampaignMonitor(existing.id, tenantId);
  res.json({ campaign: refreshed || updated, batchResult, monitor });
});

// ---------------------------------------------------------------------------
// 6. Dispositions Catalog, Ordered Rules, Live Preview & Re-classification
// ---------------------------------------------------------------------------
function triggerAutoReclass(req: AuthedRequest, reason: string) {
  return enqueueDispositionReclassJob({
    tenantId: req.auth!.effectiveTenantId,
    actorUserId: req.auth!.user.id,
    actorRole: req.auth!.user.systemRole,
    impersonatorUserId: req.auth!.impersonation.active ? (req.auth!.impersonation.actorUserId ?? null) : null,
    triggerReason: reason,
    ipAddress: extractRequestIp(req),
    userAgent: String(req.headers['user-agent'] || 'unknown').slice(0, 240),
  });
}

apiRouter.get('/dispositions', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const [statuses, rules, reclassJobs, simulation] = await Promise.all([
    ensureTenantDispositions(tenantId),
    db
      .select()
      .from(dispositionRules)
      .where(eq(dispositionRules.tenantId, tenantId))
      .orderBy(asc(dispositionRules.priority), asc(dispositionRules.id)),
    db
      .select()
      .from(dispositionReclassJobs)
      .where(eq(dispositionReclassJobs.tenantId, tenantId))
      .orderBy(desc(dispositionReclassJobs.id))
      .limit(10),
    simulateDispositionsAcrossTenant(tenantId),
  ]);

  res.json({
    statuses,
    rules,
    reclassJobs,
    liveCounts: simulation.countsByDisposition,
    simulationSummary: {
      totalCalls: simulation.totalCalls,
      manualLockedCount: simulation.manualLockedCount,
      wouldChangeCount: simulation.wouldChangeCount,
      explanations: simulation.explanations,
    },
  });
});

apiRouter.post('/dispositions/statuses', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2).max(60),
    tone: z.enum(['success', 'warning', 'danger', 'info', 'neutral']).default('neutral'),
    isFallback: z.boolean().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const existing = await ensureTenantDispositions(tenantId);

  if (parsed.data.isFallback) {
    await db
      .update(tenantDispositions)
      .set({ isFallback: false, updatedAt: new Date() })
      .where(eq(tenantDispositions.tenantId, tenantId));
  }

  const [created] = await db
    .insert(tenantDispositions)
    .values({
      tenantId,
      name: parsed.data.name.trim(),
      tone: parsed.data.tone,
      sortOrder: existing.length + 1,
      isFallback: parsed.data.isFallback,
      isActive: true,
    })
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'DISPOSITION_STATUS_CREATED',
    resourceType: 'tenant_disposition',
    resourceId: created.id,
    after: { name: created.name, tone: created.tone, isFallback: created.isFallback },
  });

  const reclassJob = await triggerAutoReclass(req, `status_created:${created.name}`);
  res.status(201).json({ status: created, reclassJob });
});

apiRouter.patch('/dispositions/statuses/:id', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const statusId = Number(req.params.id);
  if (!Number.isInteger(statusId) || statusId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const schema = z.object({
    name: z.string().min(2).max(60).optional(),
    tone: z.enum(['success', 'warning', 'danger', 'info', 'neutral']).optional(),
    isFallback: z.boolean().optional(),
    isActive: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [before] = await db
    .select()
    .from(tenantDispositions)
    .where(and(eq(tenantDispositions.id, statusId), eq(tenantDispositions.tenantId, tenantId)))
    .limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  if (parsed.data.isFallback) {
    await db
      .update(tenantDispositions)
      .set({ isFallback: false, updatedAt: new Date() })
      .where(eq(tenantDispositions.tenantId, tenantId));
    await db
      .update(dispositionRules)
      .set({ targetDisposition: parsed.data.name?.trim() || before.name })
      .where(and(eq(dispositionRules.tenantId, tenantId), eq(dispositionRules.isFallback, true)));
  }

  const nextName = parsed.data.name ? parsed.data.name.trim() : before.name;
  const [updated] = await db
    .update(tenantDispositions)
    .set({
      ...(parsed.data.name ? { name: nextName } : {}),
      ...(parsed.data.tone ? { tone: parsed.data.tone } : {}),
      ...(parsed.data.isFallback !== undefined ? { isFallback: parsed.data.isFallback } : {}),
      ...(parsed.data.isActive !== undefined ? { isActive: parsed.data.isActive } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(tenantDispositions.id, statusId), eq(tenantDispositions.tenantId, tenantId)))
    .returning();

  // Cascade rename to rules and historical call records seamlessly
  if (parsed.data.name && nextName !== before.name) {
    await db
      .update(dispositionRules)
      .set({ targetDisposition: nextName })
      .where(and(eq(dispositionRules.tenantId, tenantId), eq(dispositionRules.targetDisposition, before.name)));
    await db
      .update(callLogs)
      .set({ disposition: nextName })
      .where(and(eq(callLogs.tenantId, tenantId), eq(callLogs.disposition, before.name)));
  }

  await auditFromRequest(req, {
    tenantId,
    action: 'DISPOSITION_STATUS_UPDATED',
    resourceType: 'tenant_disposition',
    resourceId: updated.id,
    before: { name: before.name, tone: before.tone, isFallback: before.isFallback },
    after: { name: updated.name, tone: updated.tone, isFallback: updated.isFallback },
  });

  const reclassJob = await triggerAutoReclass(req, `status_updated:${updated.name}`);
  res.json({ status: updated, reclassJob });
});

apiRouter.put('/dispositions/statuses/reorder', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const schema = z.object({ orderedIds: z.array(z.number().int().positive()).min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  for (let idx = 0; idx < parsed.data.orderedIds.length; idx++) {
    await db
      .update(tenantDispositions)
      .set({ sortOrder: idx + 1, updatedAt: new Date() })
      .where(and(eq(tenantDispositions.id, parsed.data.orderedIds[idx]), eq(tenantDispositions.tenantId, tenantId)));
  }

  const statuses = await ensureTenantDispositions(tenantId);
  res.json({ statuses });
});

apiRouter.delete('/dispositions/statuses/:id', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const statusId = Number(req.params.id);
  if (!Number.isInteger(statusId) || statusId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const tenantId = req.auth!.effectiveTenantId;
  const [target] = await db
    .select()
    .from(tenantDispositions)
    .where(and(eq(tenantDispositions.id, statusId), eq(tenantDispositions.tenantId, tenantId)))
    .limit(1);
  if (!target) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  if (target.isFallback) {
    return res
      .status(400)
      .json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Designate another status as Fallback before removing this status.'));
  }

  await db
    .delete(tenantDispositions)
    .where(and(eq(tenantDispositions.id, statusId), eq(tenantDispositions.tenantId, tenantId)));

  await auditFromRequest(req, {
    tenantId,
    action: 'DISPOSITION_STATUS_DELETED',
    resourceType: 'tenant_disposition',
    resourceId: statusId,
    before: { name: target.name },
    after: null,
  });

  const reclassJob = await triggerAutoReclass(req, `status_deleted:${target.name}`);
  res.json({ deleted: true, reclassJob });
});

apiRouter.post('/dispositions', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2).max(80),
    priority: z.number().int().min(1).max(999).optional(),
    keywords: z.array(z.string()).default([]),
    minDurationSec: z.number().int().min(0).default(0),
    maxDurationSec: z.number().int().min(0).nullable().optional(),
    callStatusMatch: z.enum(['any', 'completed', 'busy', 'no_answer', 'failed']).default('any'),
    aiOutcomeMatch: z.string().max(80).default(''),
    signalMatch: z.enum(['none', 'dnd_opt_out', 'wrong_number', 'busy_no_answer']).default('none'),
    extractedFieldKey: z.string().max(60).default(''),
    extractedFieldOp: z.enum(['equals', 'contains', 'exists', 'gt', 'lt']).default('equals'),
    extractedFieldValue: z.string().max(120).default(''),
    targetDisposition: z.string().min(2).max(60),
    isFallback: z.boolean().default(false),
    active: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const existingRules = await db.select().from(dispositionRules).where(eq(dispositionRules.tenantId, tenantId));

  const [created] = await db
    .insert(dispositionRules)
    .values({
      tenantId,
      name: parsed.data.name.trim(),
      priority: parsed.data.priority ?? existingRules.filter((r) => !r.isFallback).length + 1,
      keywordsJson: parsed.data.keywords.map((k) => k.trim()).filter(Boolean),
      minDurationSec: parsed.data.minDurationSec,
      maxDurationSec: parsed.data.maxDurationSec ?? null,
      callStatusMatch: parsed.data.callStatusMatch,
      aiOutcomeMatch: parsed.data.aiOutcomeMatch.trim(),
      signalMatch: parsed.data.signalMatch,
      extractedFieldKey: parsed.data.extractedFieldKey.trim(),
      extractedFieldOp: parsed.data.extractedFieldOp,
      extractedFieldValue: parsed.data.extractedFieldValue.trim(),
      targetDisposition: parsed.data.targetDisposition.trim(),
      isFallback: parsed.data.isFallback,
      active: parsed.data.active,
    })
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'DISPOSITION_RULE_CREATED',
    resourceType: 'disposition_rule',
    resourceId: created.id,
    before: null,
    after: { name: created.name, priority: created.priority, targetDisposition: created.targetDisposition },
  });

  const reclassJob = await triggerAutoReclass(req, `rule_created:${created.name}`);
  res.status(201).json({ rule: created, reclassJob });
});

apiRouter.patch('/dispositions/:id', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const ruleId = Number(req.params.id);
  if (!Number.isInteger(ruleId) || ruleId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const schema = z.object({
    name: z.string().min(2).max(80).optional(),
    priority: z.number().int().min(1).max(999).optional(),
    keywords: z.array(z.string()).optional(),
    minDurationSec: z.number().int().min(0).optional(),
    maxDurationSec: z.number().int().min(0).nullable().optional(),
    callStatusMatch: z.enum(['any', 'completed', 'busy', 'no_answer', 'failed']).optional(),
    aiOutcomeMatch: z.string().max(80).optional(),
    signalMatch: z.enum(['none', 'dnd_opt_out', 'wrong_number', 'busy_no_answer']).optional(),
    extractedFieldKey: z.string().max(60).optional(),
    extractedFieldOp: z.enum(['equals', 'contains', 'exists', 'gt', 'lt']).optional(),
    extractedFieldValue: z.string().max(120).optional(),
    targetDisposition: z.string().min(2).max(60).optional(),
    active: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [before] = await db
    .select()
    .from(dispositionRules)
    .where(and(eq(dispositionRules.id, ruleId), eq(dispositionRules.tenantId, tenantId)))
    .limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const [updated] = await db
    .update(dispositionRules)
    .set({
      ...(parsed.data.name !== undefined ? { name: parsed.data.name.trim() } : {}),
      ...(parsed.data.priority !== undefined ? { priority: parsed.data.priority } : {}),
      ...(parsed.data.keywords !== undefined ? { keywordsJson: parsed.data.keywords.map((k) => k.trim()).filter(Boolean) } : {}),
      ...(parsed.data.minDurationSec !== undefined ? { minDurationSec: parsed.data.minDurationSec } : {}),
      ...(parsed.data.maxDurationSec !== undefined ? { maxDurationSec: parsed.data.maxDurationSec } : {}),
      ...(parsed.data.callStatusMatch !== undefined ? { callStatusMatch: parsed.data.callStatusMatch } : {}),
      ...(parsed.data.aiOutcomeMatch !== undefined ? { aiOutcomeMatch: parsed.data.aiOutcomeMatch.trim() } : {}),
      ...(parsed.data.signalMatch !== undefined ? { signalMatch: parsed.data.signalMatch } : {}),
      ...(parsed.data.extractedFieldKey !== undefined ? { extractedFieldKey: parsed.data.extractedFieldKey.trim() } : {}),
      ...(parsed.data.extractedFieldOp !== undefined ? { extractedFieldOp: parsed.data.extractedFieldOp } : {}),
      ...(parsed.data.extractedFieldValue !== undefined ? { extractedFieldValue: parsed.data.extractedFieldValue.trim() } : {}),
      ...(parsed.data.targetDisposition !== undefined ? { targetDisposition: parsed.data.targetDisposition.trim() } : {}),
      ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
    })
    .where(and(eq(dispositionRules.id, ruleId), eq(dispositionRules.tenantId, tenantId)))
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'DISPOSITION_RULE_UPDATED',
    resourceType: 'disposition_rule',
    resourceId: updated.id,
    before: { name: before.name, priority: before.priority, targetDisposition: before.targetDisposition, active: before.active },
    after: { name: updated.name, priority: updated.priority, targetDisposition: updated.targetDisposition, active: updated.active },
  });

  const reclassJob = await triggerAutoReclass(req, `rule_updated:${updated.name}`);
  res.json({ rule: updated, reclassJob });
});

apiRouter.put('/dispositions/reorder', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const schema = z.object({ orderedRuleIds: z.array(z.number().int().positive()).min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  for (let i = 0; i < parsed.data.orderedRuleIds.length; i++) {
    await db
      .update(dispositionRules)
      .set({ priority: i + 1 })
      .where(and(eq(dispositionRules.id, parsed.data.orderedRuleIds[i]), eq(dispositionRules.tenantId, tenantId)));
  }

  await auditFromRequest(req, {
    tenantId,
    action: 'DISPOSITION_RULES_REORDERED',
    resourceType: 'disposition_rules',
    resourceId: tenantId,
    after: { orderedRuleIds: parsed.data.orderedRuleIds },
  });

  const rules = await db
    .select()
    .from(dispositionRules)
    .where(eq(dispositionRules.tenantId, tenantId))
    .orderBy(asc(dispositionRules.priority), asc(dispositionRules.id));

  const reclassJob = await triggerAutoReclass(req, 'rules_reordered');
  res.json({ rules, reclassJob });
});

apiRouter.delete('/dispositions/:id', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const ruleId = Number(req.params.id);
  if (!Number.isInteger(ruleId) || ruleId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const tenantId = req.auth!.effectiveTenantId;
  const [deleted] = await db
    .delete(dispositionRules)
    .where(and(eq(dispositionRules.id, ruleId), eq(dispositionRules.tenantId, tenantId)))
    .returning();
  if (!deleted) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  await auditFromRequest(req, {
    tenantId,
    action: 'DISPOSITION_RULE_DELETED',
    resourceType: 'disposition_rule',
    resourceId: deleted.id,
    before: { name: deleted.name, targetDisposition: deleted.targetDisposition },
    after: null,
  });

  const reclassJob = await triggerAutoReclass(req, `rule_deleted:${deleted.name}`);
  res.json({ deleted: true, reclassJob });
});

apiRouter.post('/dispositions/preview', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    transcript: z.string().default(''),
    durationSec: z.number().int().min(0).default(0),
    callStatus: z.string().default('completed'),
    aiOutcome: z.string().optional(),
    extractedVars: z.record(z.string(), z.unknown()).default({}),
    providerDisposition: z.string().optional(),
    manualOverride: z.boolean().default(false),
    existingDisposition: z.string().optional(),
    simulateBatch: z.boolean().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const extracted = {
    ...parsed.data.extractedVars,
    ...(parsed.data.aiOutcome ? { ai_outcome: parsed.data.aiOutcome } : {}),
  };

  const singleResult = await evaluateDisposition(tenantId, {
    transcriptText: parsed.data.transcript,
    durationSec: parsed.data.durationSec,
    callStatus: parsed.data.callStatus,
    extractedVars: extracted,
    providerDisposition: parsed.data.providerDisposition,
    manualOverride: parsed.data.manualOverride,
    existingDisposition: parsed.data.existingDisposition,
  });

  if (parsed.data.simulateBatch) {
    const batch = await simulateDispositionsAcrossTenant(tenantId);
    return res.json({ ...singleResult, batchPreview: batch });
  }

  res.json(singleResult);
});

apiRouter.post('/dispositions/reclassify', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const awaitCompletion = Boolean(req.body?.awaitCompletion);
  const job = await triggerAutoReclass(req, 'manual_trigger');

  if (awaitCompletion) {
    await waitForReclassJob(job.id);
    const [fresh] = await db
      .select()
      .from(dispositionReclassJobs)
      .where(eq(dispositionReclassJobs.id, job.id))
      .limit(1);
    return res.json({
      reclassJob: fresh || job,
      evaluated: fresh?.evaluatedCount || 0,
      updatedCount: fresh?.updatedCount || 0,
    });
  }

  res.status(202).json({ reclassJob: job });
});

apiRouter.get('/dispositions/reclassify/:jobId', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const jobId = Number(req.params.jobId);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const [job] = await db
    .select()
    .from(dispositionReclassJobs)
    .where(and(eq(dispositionReclassJobs.id, jobId), eq(dispositionReclassJobs.tenantId, req.auth!.effectiveTenantId)))
    .limit(1);
  if (!job) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  res.json({ reclassJob: job });
});

// ---------------------------------------------------------------------------
// 7. Inbound Routing & Follow-Up Messaging Rules
// ---------------------------------------------------------------------------
apiRouter.get('/inbound', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const routes = await db
    .select()
    .from(inboundRoutes)
    .where(eq(inboundRoutes.tenantId, req.auth!.effectiveTenantId))
    .orderBy(asc(inboundRoutes.id));
  res.json({ routes, queueRuntime: getQueueRuntimeInfo() });
});

apiRouter.post('/inbound', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    didNumber: z.string().min(6).max(20),
    label: z.string().min(2).max(100),
    agentId: z.number().int().positive(),
    businessHoursStart: z.string().regex(/^\d{2}:\d{2}$/).default('09:00'),
    businessHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).default('21:00'),
    businessDays: z.array(z.enum(VALID_CALL_DAYS)).min(1).default(['mon', 'tue', 'wed', 'thu', 'fri']),
    timezone: z.string().min(2).max(60).optional(),
    fallbackAction: z.string().min(2).max(60).default('voicemail_callback'),
    fallbackMessage: z.string().min(5).max(500).optional(),
    active: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.id, parsed.data.agentId), eq(agents.tenantId, tenantId)))
    .limit(1);
  if (!agent) {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  }

  const [created] = await db
    .insert(inboundRoutes)
    .values({
      tenantId,
      didNumber: parsed.data.didNumber.trim(),
      label: parsed.data.label.trim(),
      agentId: parsed.data.agentId,
      businessHoursStart: parsed.data.businessHoursStart,
      businessHoursEnd: parsed.data.businessHoursEnd,
      businessDaysJson: parsed.data.businessDays,
      timezone: parsed.data.timezone || req.auth!.tenant.timezone,
      fallbackAction: parsed.data.fallbackAction,
      ...(parsed.data.fallbackMessage ? { fallbackMessage: parsed.data.fallbackMessage.trim() } : {}),
      active: parsed.data.active,
    })
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'INBOUND_ROUTE_CREATED',
    resourceType: 'inbound_route',
    resourceId: created.id,
    before: null,
    after: { didNumber: created.didNumber, label: created.label, agentId: created.agentId, active: created.active },
  });

  res.status(201).json({ route: created });
});

apiRouter.patch('/inbound/:id', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const routeId = Number(req.params.id);
  if (!Number.isInteger(routeId) || routeId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const schema = z.object({
    label: z.string().min(2).max(100).optional(),
    agentId: z.number().int().positive().optional(),
    businessHoursStart: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    businessHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    businessDays: z.array(z.enum(VALID_CALL_DAYS)).min(1).optional(),
    timezone: z.string().min(2).max(60).optional(),
    fallbackAction: z.string().min(2).max(60).optional(),
    fallbackMessage: z.string().min(5).max(500).optional(),
    active: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [before] = await db
    .select()
    .from(inboundRoutes)
    .where(and(eq(inboundRoutes.id, routeId), eq(inboundRoutes.tenantId, tenantId)))
    .limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  if (parsed.data.agentId !== undefined) {
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(and(eq(agents.id, parsed.data.agentId), eq(agents.tenantId, tenantId)))
      .limit(1);
    if (!agent) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  }

  const [updated] = await db
    .update(inboundRoutes)
    .set({
      ...(parsed.data.label !== undefined ? { label: parsed.data.label.trim() } : {}),
      ...(parsed.data.agentId !== undefined ? { agentId: parsed.data.agentId } : {}),
      ...(parsed.data.businessHoursStart !== undefined ? { businessHoursStart: parsed.data.businessHoursStart } : {}),
      ...(parsed.data.businessHoursEnd !== undefined ? { businessHoursEnd: parsed.data.businessHoursEnd } : {}),
      ...(parsed.data.businessDays !== undefined ? { businessDaysJson: parsed.data.businessDays } : {}),
      ...(parsed.data.timezone !== undefined ? { timezone: parsed.data.timezone } : {}),
      ...(parsed.data.fallbackAction !== undefined ? { fallbackAction: parsed.data.fallbackAction } : {}),
      ...(parsed.data.fallbackMessage !== undefined ? { fallbackMessage: parsed.data.fallbackMessage.trim() } : {}),
      ...(parsed.data.active !== undefined ? { active: parsed.data.active } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(inboundRoutes.id, routeId), eq(inboundRoutes.tenantId, tenantId)))
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'INBOUND_ROUTE_UPDATED',
    resourceType: 'inbound_route',
    resourceId: updated.id,
    before: { active: before.active, agentId: before.agentId, fallbackAction: before.fallbackAction },
    after: { active: updated.active, agentId: updated.agentId, fallbackAction: updated.fallbackAction },
  });

  res.json({ route: updated });
});

apiRouter.delete('/inbound/:id', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const routeId = Number(req.params.id);
  if (!Number.isInteger(routeId) || routeId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const tenantId = req.auth!.effectiveTenantId;
  const [deleted] = await db
    .delete(inboundRoutes)
    .where(and(eq(inboundRoutes.id, routeId), eq(inboundRoutes.tenantId, tenantId)))
    .returning();
  if (!deleted) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  await auditFromRequest(req, {
    tenantId,
    action: 'INBOUND_ROUTE_DELETED',
    resourceType: 'inbound_route',
    resourceId: deleted.id,
    before: { didNumber: deleted.didNumber, label: deleted.label },
    after: null,
  });

  res.json({ deleted: true, id: deleted.id });
});

apiRouter.post('/inbound/simulate', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    routeId: z.number().int().positive().optional(),
    didNumber: z.string().min(6).max(20).optional(),
    callerPhone: z.string().min(6).max(20).default('+919820012345'),
    callerName: z.string().max(100).default('Inbound Caller'),
    callerMessage: z.string().max(500).default('Hello, I would like assistance with my account.'),
    atTimestamp: z.string().datetime().optional(),
    simulateFailure: z.boolean().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.routeId && !parsed.data.didNumber)) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const result = await evaluateAndRouteInboundCall({
    tenantId: req.auth!.effectiveTenantId,
    routeId: parsed.data.routeId,
    didNumber: parsed.data.didNumber,
    callerPhone: parsed.data.callerPhone,
    callerName: parsed.data.callerName,
    callerMessage: parsed.data.callerMessage,
    atTimestamp: parsed.data.atTimestamp ? new Date(parsed.data.atTimestamp) : undefined,
    simulateFailure: parsed.data.simulateFailure,
  });

  if (!result) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  res.json(result);
});

apiRouter.get('/followups', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const templates = await db
    .select()
    .from(followupTemplates)
    .where(eq(followupTemplates.tenantId, tenantId))
    .orderBy(asc(followupTemplates.id));
  const messages = await db
    .select()
    .from(followupMessages)
    .where(eq(followupMessages.tenantId, tenantId))
    .orderBy(desc(followupMessages.createdAt))
    .limit(100);

  const summary = {
    totalMessages: messages.length,
    queuedCount: messages.filter((m) => m.status === 'queued').length,
    sentCount: messages.filter((m) => m.status === 'sent').length,
    deliveredCount: messages.filter((m) => m.status === 'delivered').length,
    failedCount: messages.filter((m) => m.status === 'failed').length,
    totalCostInr: messages.reduce((sum, m) => sum + Number(m.costInr || 0), 0),
  };

  res.json({ templates, messages, summary });
});

apiRouter.post('/followups/templates', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    channel: z.enum(['whatsapp', 'sms']),
    triggerDisposition: z.string().min(2),
    name: z.string().min(2).max(100),
    bodyTemplate: z.string().min(5).max(1000),
    unitCostInr: z.string().default('0.4500'),
    active: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [created] = await db
    .insert(followupTemplates)
    .values({
      tenantId,
      ...parsed.data,
    })
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'FOLLOWUP_TEMPLATE_CREATED',
    resourceType: 'followup_template',
    resourceId: created.id,
    after: { name: created.name, channel: created.channel, triggerDisposition: created.triggerDisposition },
  });

  res.status(201).json({ template: created });
});

apiRouter.patch('/followups/templates/:id', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const tplId = Number(req.params.id);
  if (!Number.isInteger(tplId) || tplId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const schema = z.object({
    channel: z.enum(['whatsapp', 'sms']).optional(),
    triggerDisposition: z.string().min(2).optional(),
    name: z.string().min(2).max(100).optional(),
    bodyTemplate: z.string().min(5).max(1000).optional(),
    unitCostInr: z.string().optional(),
    active: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [before] = await db
    .select()
    .from(followupTemplates)
    .where(and(eq(followupTemplates.id, tplId), eq(followupTemplates.tenantId, tenantId)))
    .limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const [updated] = await db
    .update(followupTemplates)
    .set(parsed.data)
    .where(and(eq(followupTemplates.id, tplId), eq(followupTemplates.tenantId, tenantId)))
    .returning();

  res.json({ template: updated });
});

apiRouter.delete('/followups/templates/:id', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const tplId = Number(req.params.id);
  if (!Number.isInteger(tplId) || tplId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }
  const tenantId = req.auth!.effectiveTenantId;
  const [deleted] = await db
    .delete(followupTemplates)
    .where(and(eq(followupTemplates.id, tplId), eq(followupTemplates.tenantId, tenantId)))
    .returning();
  if (!deleted) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  res.json({ deleted: true, id: deleted.id });
});

apiRouter.post('/followups/dispatch', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    callId: z.number().int().positive(),
    disposition: z.string().min(2).max(60).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [call] = await db
    .select()
    .from(callLogs)
    .where(and(eq(callLogs.id, parsed.data.callId), eq(callLogs.tenantId, tenantId)))
    .limit(1);
  if (!call) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const [agent] = await db.select().from(agents).where(eq(agents.id, call.agentId)).limit(1);
  const [provider] = agent
    ? await db.select().from(voiceProviders).where(eq(voiceProviders.id, agent.providerId)).limit(1)
    : [];
  const [providerCfg] = agent
    ? await db
        .select()
        .from(tenantProviderConfigs)
        .where(and(eq(tenantProviderConfigs.tenantId, tenantId), eq(tenantProviderConfigs.providerId, agent.providerId)))
        .limit(1)
    : [];

  const adapter = getVoiceAdapter(provider?.code || 'native_voicebot');
  const credentials = providerCfg?.credentialsEnc
    ? JSON.parse(decryptField(providerCfg.credentialsEnc) || '{}')
    : {};

  const phoneE164 = decryptField(call.phoneE164Enc) || '+919820000000';
  const dispatched = await dispatchMatchingFollowups({
    tenantId,
    callId: call.id,
    phoneE164,
    leadName: call.leadName,
    disposition: parsed.data.disposition || call.disposition,
    vars: call.extractedVarsJson || {},
    adapter,
    credentials,
  });

  res.status(201).json({ dispatchedCount: dispatched.length, messages: dispatched });
});

apiRouter.patch('/followups/messages/:id/status', requireAuth, requireTenantPermission('start_pause_stop_campaigns'), async (req: AuthedRequest, res) => {
  const msgId = Number(req.params.id);
  if (!Number.isInteger(msgId) || msgId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const schema = z.object({
    status: z.enum(['queued', 'sent', 'delivered', 'failed']),
    errorMessage: z.string().max(240).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const [before] = await db
    .select()
    .from(followupMessages)
    .where(and(eq(followupMessages.id, msgId), eq(followupMessages.tenantId, tenantId)))
    .limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const [updated] = await db
    .update(followupMessages)
    .set({
      status: parsed.data.status,
      ...(parsed.data.status === 'delivered' ? { deliveredAt: new Date() } : {}),
      ...(parsed.data.status === 'failed'
        ? { costInr: '0.0000', errorMessage: parsed.data.errorMessage || 'Delivery failed by downstream gateway' }
        : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(followupMessages.id, msgId), eq(followupMessages.tenantId, tenantId)))
    .returning();

  res.json({ message: updated });
});

// ---------------------------------------------------------------------------
// 8. Call Details, Search/Pagination, Masked PII, Transcripts & Manual Override
// ---------------------------------------------------------------------------
apiRouter.get('/calls', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const canUnmask = req.auth!.effectivePermissions.view_unmasked_phone;
  if (req.query.unmask === 'true' && !canUnmask) {
    return res
      .status(403)
      .json(toWhiteLabelError('FC_FORBIDDEN', 'Unmasked phone access is restricted for your role permissions.'));
  }
  const unmask = req.query.unmask === 'true' && canUnmask;
  if (unmask) {
    await auditFromRequest(req, {
      tenantId,
      action: 'UNMASKED_PII_ACCESSED',
      resourceType: 'call_logs',
      resourceId: tenantId,
      metadata: { scope: 'calls_list' },
    });
  }
  const includeTests = req.query.includeTests === 'true';
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const dispositionFilter = typeof req.query.disposition === 'string' ? req.query.disposition.trim() : '';
  const directionFilter = typeof req.query.direction === 'string' ? req.query.direction.trim() : '';
  const campaignFilter = req.query.campaignId ? Number(req.query.campaignId) : 0;
  const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
  const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';

  const page = Math.max(1, Number(req.query.page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 25));

  const conds = [eq(callLogs.tenantId, tenantId)];
  if (!includeTests) conds.push(eq(callLogs.isTestCall, false));
  if (statusFilter) conds.push(eq(callLogs.status, statusFilter));
  if (dispositionFilter) conds.push(eq(callLogs.disposition, dispositionFilter));
  if (directionFilter) conds.push(eq(callLogs.direction, directionFilter));
  if (campaignFilter > 0) conds.push(eq(callLogs.campaignId, campaignFilter));
  if (dateFrom) {
    const df = new Date(`${dateFrom}T00:00:00.000+05:30`);
    if (!Number.isNaN(df.getTime())) conds.push(gte(callLogs.startedAt, df));
  }
  if (dateTo) {
    const dt = new Date(`${dateTo}T23:59:59.999+05:30`);
    if (!Number.isNaN(dt.getTime())) conds.push(lte(callLogs.startedAt, dt));
  }

  const [rows, tenantAgents, tenantCampaigns] = await Promise.all([
    db.select().from(callLogs).where(and(...conds)).orderBy(desc(callLogs.startedAt)).limit(2000),
    db.select().from(agents).where(eq(agents.tenantId, tenantId)),
    db.select().from(campaigns).where(eq(campaigns.tenantId, tenantId)),
  ]);

  const agentMap = new Map(tenantAgents.map((a) => [a.id, a.name]));
  const campMap = new Map(tenantCampaigns.map((c) => [c.id, c.name]));

  const mapped = rows.map((c) => {
    const phoneDisplay = unmask ? decryptField(c.phoneE164Enc) : c.phoneMasked;
    const agentName = agentMap.get(c.agentId) || 'Voice Agent';
    const campaignName = c.campaignId ? campMap.get(c.campaignId) || `Campaign #${c.campaignId}` : 'Inbound / Direct';
    return {
      id: c.id,
      campaignId: c.campaignId,
      campaignName,
      agentId: c.agentId,
      agentName,
      direction: c.direction,
      leadName: c.leadName,
      phoneDisplay,
      status: c.status,
      disposition: c.disposition,
      providerDisposition: c.providerDisposition,
      dispositionReason: c.dispositionReason,
      manualOverride: c.manualOverride,
      durationSec: c.durationSec,
      billableSec: c.billableSec,
      extractedVarsJson: c.extractedVarsJson,
      summary: buildCallSummary({
        leadName: c.leadName,
        direction: c.direction,
        status: c.status,
        disposition: c.disposition,
        dispositionReason: c.dispositionReason,
        durationSec: c.durationSec,
        extractedVars: c.extractedVarsJson || {},
      }),
      isTestCall: c.isTestCall,
      tenantChargeInr: req.auth!.tenant.showUsageToTenant ? c.tenantChargeInr : null,
      gstInr: req.auth!.tenant.showUsageToTenant ? c.gstInr : null,
      startedAt: c.startedAt,
      endedAt: c.endedAt,
    };
  });

  const filtered = q
    ? mapped.filter(
        (c) =>
          `fc-${c.id}`.includes(q) ||
          String(c.id).includes(q) ||
          c.leadName.toLowerCase().includes(q) ||
          c.phoneDisplay.toLowerCase().includes(q) ||
          c.agentName.toLowerCase().includes(q) ||
          c.campaignName.toLowerCase().includes(q) ||
          c.disposition.toLowerCase().includes(q)
      )
    : mapped;

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * pageSize;
  const paginated = filtered.slice(start, start + pageSize);

  res.json({
    calls: paginated,
    total,
    page: safePage,
    pageSize,
    totalPages,
    filterOptions: {
      campaigns: tenantCampaigns.map((c) => ({ id: c.id, name: c.name })),
      dispositions: Array.from(new Set(mapped.map((m) => m.disposition))).filter(Boolean),
    },
  });
});

apiRouter.get('/calls/:id', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const callId = Number(req.params.id);
  const [call] = await db
    .select()
    .from(callLogs)
    .where(and(eq(callLogs.id, callId), eq(callLogs.tenantId, tenantId)))
    .limit(1);

  if (!call) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const canUnmask = req.auth!.effectivePermissions.view_unmasked_phone;
  const canTranscript = req.auth!.effectivePermissions.read_transcripts;
  const canRecording = req.auth!.effectivePermissions.listen_recordings;

  let decodedTranscript: Array<{ speaker: string; text: string; atSec: number }> = [];
  if (call.transcriptEnc) {
    try {
      decodedTranscript = JSON.parse(decryptField(call.transcriptEnc) || '[]');
    } catch {
      decodedTranscript = [];
    }
  }

  let campaignName = 'Inbound / Direct';
  if (call.campaignId) {
    const [camp] = await db
      .select({ name: campaigns.name })
      .from(campaigns)
      .where(and(eq(campaigns.id, call.campaignId), eq(campaigns.tenantId, tenantId)))
      .limit(1);
    if (camp) campaignName = camp.name;
  }
  const [ag] = await db
    .select({ name: agents.name })
    .from(agents)
    .where(and(eq(agents.id, call.agentId), eq(agents.tenantId, tenantId)))
    .limit(1);

  const summary = buildCallSummary({
    leadName: call.leadName,
    direction: call.direction,
    status: call.status,
    disposition: call.disposition,
    dispositionReason: call.dispositionReason,
    durationSec: call.durationSec,
    extractedVars: call.extractedVarsJson || {},
    transcript: canTranscript ? decodedTranscript : null,
  });

  res.json({
    call: {
      id: call.id,
      campaignId: call.campaignId,
      campaignName,
      agentName: ag?.name || 'Voice Agent',
      direction: call.direction,
      leadName: call.leadName,
      phoneDisplay: canUnmask ? decryptField(call.phoneE164Enc) : call.phoneMasked,
      phoneMasked: call.phoneMasked,
      status: call.status,
      disposition: call.disposition,
      providerDisposition: call.providerDisposition,
      dispositionReason: call.dispositionReason,
      summary,
      manualOverride: call.manualOverride,
      durationSec: call.durationSec,
      billableSec: call.billableSec,
      extractedVarsJson: call.extractedVarsJson,
      transcript: canTranscript ? decodedTranscript : null,
      hasRecordingAccess: canRecording,
      recordingAvailable: Boolean(call.recordingAudioBase64 || call.recordingStorageKey || call.status === 'completed'),
      hasEncryptedArchive: Boolean(call.recordingStorageKey || call.transcriptStorageKey),
      startedAt: call.startedAt,
      tenantChargeInr: req.auth!.tenant.showUsageToTenant ? call.tenantChargeInr : null,
      gstInr: req.auth!.tenant.showUsageToTenant ? call.gstInr : null,
    },
  });
});

apiRouter.get('/calls/:id/recording', requireAuth, requireTenantPermission('listen_recordings'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const callId = Number(req.params.id);
  const [call] = await db
    .select()
    .from(callLogs)
    .where(and(eq(callLogs.id, callId), eq(callLogs.tenantId, tenantId)))
    .limit(1);

  if (!call) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const cutoff = new Date(Date.now() - req.auth!.tenant.retentionDays * 86400_000);
  if (call.createdAt < cutoff) {
    return res.status(410).json(toWhiteLabelError('FC_MEDIA_UNAVAILABLE'));
  }

  await auditFromRequest(req, {
    tenantId,
    action: 'CALL_RECORDING_ACCESSED',
    resourceType: 'call_log',
    resourceId: call.id,
  });

  if (call.recordingStorageKey) {
    const stored = await readEncryptedMediaObject(call.recordingStorageKey);
    if (stored) {
      res.setHeader('Content-Type', stored.mimeType || call.recordingMime || 'audio/wav');
      res.setHeader('Cache-Control', 'private, no-store');
      return res.send(stored.buffer);
    }
  }

  const audioBuffer = call.recordingAudioBase64
    ? Buffer.from(call.recordingAudioBase64, 'base64')
    : buildConfirmationWavBuffer(440, 1.2);

  try {
    const archived = await archiveCallRecording({
      tenantId,
      callId: call.id,
      audioBuffer,
      mimeType: call.recordingMime || 'audio/wav',
    });
    await db
      .update(callLogs)
      .set({ recordingStorageKey: archived.storageKey })
      .where(eq(callLogs.id, call.id));
  } catch {
    // Non-blocking fallback
  }

  res.setHeader('Content-Type', call.recordingMime || 'audio/wav');
  res.setHeader('Cache-Control', 'private, max-age=120');
  return res.send(audioBuffer);
});

apiRouter.get('/calls/:id/recording-url', requireAuth, requireTenantPermission('listen_recordings'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const callId = Number(req.params.id);
  const [call] = await db
    .select()
    .from(callLogs)
    .where(and(eq(callLogs.id, callId), eq(callLogs.tenantId, tenantId)))
    .limit(1);

  if (!call) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const cutoff = new Date(Date.now() - req.auth!.tenant.retentionDays * 86400_000);
  if (call.createdAt < cutoff) {
    return res.status(410).json(toWhiteLabelError('FC_MEDIA_UNAVAILABLE'));
  }

  let storageKey = call.recordingStorageKey || '';
  if (!storageKey) {
    const audioBuffer = call.recordingAudioBase64
      ? Buffer.from(call.recordingAudioBase64, 'base64')
      : buildConfirmationWavBuffer(440, 1.2);
    const archived = await archiveCallRecording({
      tenantId,
      callId: call.id,
      audioBuffer,
      mimeType: call.recordingMime || 'audio/wav',
    });
    storageKey = archived.storageKey;
    await db.update(callLogs).set({ recordingStorageKey: storageKey }).where(eq(callLogs.id, call.id));
  }

  const ttlSeconds = Math.min(300, Math.max(30, Number(req.query.ttl) || 120));
  const signed = createSignedMediaUrl({
    tenantId,
    callId: call.id,
    kind: 'recording',
    storageKey,
    issuedToUserId: req.auth!.user.id,
    ttlSeconds,
  });

  await auditFromRequest(req, {
    tenantId,
    action: 'CALL_RECORDING_SIGNED_URL_ISSUED',
    resourceType: 'call_log',
    resourceId: call.id,
    metadata: { ttlSeconds: signed.ttlSeconds, expiresAt: signed.expiresAt },
  });

  res.json({
    url: signed.url,
    expiresAt: signed.expiresAt,
    ttlSeconds: signed.ttlSeconds,
    mimeType: call.recordingMime || 'audio/wav',
  });
});

apiRouter.get('/calls/:id/transcript-url', requireAuth, requireTenantPermission('read_transcripts'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const callId = Number(req.params.id);
  const [call] = await db
    .select()
    .from(callLogs)
    .where(and(eq(callLogs.id, callId), eq(callLogs.tenantId, tenantId)))
    .limit(1);

  if (!call) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const cutoff = new Date(Date.now() - req.auth!.tenant.retentionDays * 86400_000);
  if (call.createdAt < cutoff) {
    return res.status(410).json(toWhiteLabelError('FC_MEDIA_UNAVAILABLE'));
  }

  let storageKey = call.transcriptStorageKey || '';
  if (!storageKey) {
    let parsedTranscript: Array<{ speaker: string; text: string; atSec: number }> = [];
    if (call.transcriptEnc) {
      try {
        parsedTranscript = JSON.parse(decryptField(call.transcriptEnc) || '[]');
      } catch {
        parsedTranscript = [];
      }
    }
    const archived = await archiveCallTranscript({
      tenantId,
      callId: call.id,
      transcript: parsedTranscript,
    });
    storageKey = archived.storageKey;
    await db.update(callLogs).set({ transcriptStorageKey: storageKey }).where(eq(callLogs.id, call.id));
  }

  const ttlSeconds = Math.min(300, Math.max(30, Number(req.query.ttl) || 120));
  const signed = createSignedMediaUrl({
    tenantId,
    callId: call.id,
    kind: 'transcript',
    storageKey,
    issuedToUserId: req.auth!.user.id,
    ttlSeconds,
  });

  await auditFromRequest(req, {
    tenantId,
    action: 'CALL_TRANSCRIPT_SIGNED_URL_ISSUED',
    resourceType: 'call_log',
    resourceId: call.id,
    metadata: { ttlSeconds: signed.ttlSeconds, expiresAt: signed.expiresAt },
  });

  res.json({
    url: signed.url,
    expiresAt: signed.expiresAt,
    ttlSeconds: signed.ttlSeconds,
    mimeType: 'application/json',
  });
});

apiRouter.get('/media/signed/:token', async (req, res) => {
  const payload = verifySignedMediaToken(req.params.token);
  if (!payload) {
    return res
      .status(403)
      .json(toWhiteLabelError('FC_FORBIDDEN', 'Signed media link has expired or failed verification.'));
  }

  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, payload.tenantId)).limit(1);
  if (!tenant || tenant.status !== 'active') {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  }

  const [call] = await db
    .select()
    .from(callLogs)
    .where(and(eq(callLogs.id, payload.callId), eq(callLogs.tenantId, payload.tenantId)))
    .limit(1);

  if (!call) {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  }

  const cutoff = new Date(Date.now() - tenant.retentionDays * 86400_000);
  if (call.createdAt < cutoff) {
    return res.status(410).json(toWhiteLabelError('FC_MEDIA_UNAVAILABLE'));
  }

  const expectedKey = payload.kind === 'recording' ? call.recordingStorageKey : call.transcriptStorageKey;
  if (!expectedKey || expectedKey !== payload.storageKey) {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN', 'Signed media object key mismatch.'));
  }

  const media = await readEncryptedMediaObject(payload.storageKey);
  if (!media) {
    return res.status(404).json(toWhiteLabelError('FC_MEDIA_UNAVAILABLE'));
  }

  await recordAuditLog({
    actorUserId: payload.issuedToUserId,
    tenantId: payload.tenantId,
    action: 'CALL_SIGNED_MEDIA_STREAMED',
    resourceType: 'call_log',
    resourceId: call.id,
    metadata: { kind: payload.kind, driver: media.driver },
  });

  res.setHeader('Content-Type', media.mimeType);
  res.setHeader('Cache-Control', 'private, no-store');
  if (payload.kind === 'transcript') {
    const cleanJsonText = sanitizeStringForWhiteLabel(media.buffer.toString('utf8'));
    return res.send(Buffer.from(cleanJsonText, 'utf8'));
  }
  return res.send(media.buffer);
});

apiRouter.patch('/calls/:id/disposition', requireAuth, requireTenantPermission('edit_leads'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    disposition: z.string().min(2).max(60),
    manualOverride: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const callId = Number(req.params.id);
  if (!Number.isInteger(callId) || callId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const [beforeCall] = await db
    .select()
    .from(callLogs)
    .where(and(eq(callLogs.id, callId), eq(callLogs.tenantId, tenantId)))
    .limit(1);
  if (!beforeCall) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  let nextDisposition = parsed.data.disposition;
  let nextReason = 'Manual override applied by operator.';
  const nextManual = parsed.data.manualOverride;

  if (!nextManual) {
    let transcriptText = '';
    if (beforeCall.transcriptEnc) {
      try {
        const turns = JSON.parse(decryptField(beforeCall.transcriptEnc) || '[]') as Array<{ text?: string }>;
        transcriptText = turns.map((t) => t.text || '').join(' ');
      } catch {
        transcriptText = '';
      }
    }
    const evaluated = await evaluateDisposition(tenantId, {
      transcriptText,
      durationSec: beforeCall.durationSec,
      callStatus: beforeCall.status,
      extractedVars: beforeCall.extractedVarsJson || {},
      providerDisposition: beforeCall.providerDisposition || undefined,
      manualOverride: false,
    });
    nextDisposition = evaluated.disposition;
    nextReason = evaluated.explanation;
  }

  const [updated] = await db
    .update(callLogs)
    .set({
      disposition: nextDisposition,
      manualOverride: nextManual,
      dispositionReason: nextReason,
    })
    .where(and(eq(callLogs.id, callId), eq(callLogs.tenantId, tenantId)))
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'CALL_DISPOSITION_OVERRIDDEN',
    resourceType: 'call_log',
    resourceId: updated.id,
    before: { disposition: beforeCall.disposition, manualOverride: beforeCall.manualOverride },
    after: { disposition: updated.disposition, manualOverride: updated.manualOverride, dispositionReason: updated.dispositionReason },
  });

  res.json({
    disposition: updated.disposition,
    manualOverride: updated.manualOverride,
    dispositionReason: updated.dispositionReason,
  });
});

// ---------------------------------------------------------------------------
// 9. Billing, Custom Report Builder, Scheduled Delivery & Streamed Branded Exports
// ---------------------------------------------------------------------------
apiRouter.get('/billing', requireAuth, requireTenantPermission('view_billing'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const tenant = req.auth!.tenant;
  const isAdmin =
    req.auth!.user.systemRole === 'SUPER_ADMIN' || req.auth!.platformPermissions.view_billing;

  if (!tenant.showUsageToTenant && !isAdmin) {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN', 'Usage billing is managed by your account administrator.'));
  }

  const summary = await getTenantBillingAndStatements({
    tenantId,
    includeAdminMargin: isAdmin,
  });

  res.json(summary);
});

apiRouter.get('/reports', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const currentUserId = req.auth!.user.id;
  const isAdminOrTenantOwner =
    req.auth!.user.systemRole === 'SUPER_ADMIN' ||
    req.auth!.user.systemRole === 'PLATFORM_ADMIN' ||
    req.auth!.user.systemRole === 'TENANT_ADMIN';

  const [allSaved, exportsList, schemaColumns, tenantCampaigns, tenantAgents, deliveries] = await Promise.all([
    db.select().from(savedReports).where(eq(savedReports.tenantId, tenantId)).orderBy(desc(savedReports.createdAt)),
    db.select().from(exportJobs).where(eq(exportJobs.tenantId, tenantId)).orderBy(desc(exportJobs.createdAt)).limit(30),
    getReportSchemaColumns(tenantId),
    db.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(eq(campaigns.tenantId, tenantId)),
    db.select({ id: agents.id, name: agents.name }).from(agents).where(eq(agents.tenantId, tenantId)),
    db
      .select()
      .from(reportDeliveries)
      .where(eq(reportDeliveries.tenantId, tenantId))
      .orderBy(desc(reportDeliveries.deliveredAt))
      .limit(20),
  ]);

  const visibleReports = allSaved.filter((r) => {
    if (isAdminOrTenantOwner) return true;
    if (r.createdByUserId === currentUserId) return true;
    const sharedIds = Array.isArray(r.sharedUserIdsJson) ? r.sharedUserIdsJson : [];
    return sharedIds.includes(currentUserId);
  });

  const canDownload = req.auth!.effectivePermissions.download_reports;
  const enrichedExports = exportsList.map((job) => {
    let downloadUrl: string | null = null;
    if (canDownload && job.status === 'completed' && job.storageKey && job.expiresAt > new Date()) {
      downloadUrl = createSignedExportDownloadUrl({
        tenantId,
        exportJobId: job.id,
        storageKey: job.storageKey,
        filename: job.filename,
        issuedToUserId: currentUserId,
      }).url;
    }
    return {
      ...job,
      downloadUrl,
    };
  });

  res.json({
    savedReports: visibleReports,
    exportJobs: enrichedExports,
    deliveries,
    schemaColumns,
    filterOptions: {
      campaigns: tenantCampaigns,
      agents: tenantAgents,
    },
  });
});

apiRouter.get('/reports/share-targets', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const members = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      presetRole: users.presetRole,
      systemRole: users.systemRole,
      status: users.status,
    })
    .from(users)
    .where(eq(users.tenantId, tenantId));

  res.json({
    users: members.filter((m) => m.status === 'active' || m.status === 'invited'),
  });
});

const reportConfigSchema = z.object({
  columns: z.array(z.string()).default([]),
  filters: z
    .object({
      dateFrom: z.string().optional(),
      dateTo: z.string().optional(),
      campaignId: z.number().int().positive().nullable().optional(),
      agentId: z.number().int().positive().nullable().optional(),
      disposition: z.string().optional(),
      status: z.string().optional(),
      direction: z.string().optional(),
    })
    .default({}),
  groupBy: z.enum(['none', 'day', 'campaign', 'agent', 'disposition', 'hour']).default('none'),
  sortBy: z.string().default('started_at'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
});

apiRouter.post('/reports/run', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const parsed = reportConfigSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const result = await executeCustomReportQuery({
    tenantId: req.auth!.effectiveTenantId,
    timezone: req.auth!.tenant.timezone || 'Asia/Kolkata',
    showUsageToTenant: req.auth!.tenant.showUsageToTenant,
    canUnmask: req.auth!.effectivePermissions.view_unmasked_phone && req.query.unmask === 'true',
    config: parsed.data,
  });

  res.json(result);
});

apiRouter.post('/reports/save', requireAuth, requireTenantPermission('download_reports'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2).max(120),
    description: z.string().max(300).default(''),
    scheduleFrequency: z.enum(['manual', 'daily', 'weekly', 'monthly']).default('manual'),
    recipientEmails: z.array(z.string().email()).default([]),
    sharedUserIds: z.array(z.number().int().positive()).default([]),
    config: reportConfigSchema.partial().default({}),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  // Verify sharedUserIds belong strictly to the same tenant
  let verifiedSharedIds: number[] = [];
  if (parsed.data.sharedUserIds.length > 0) {
    const validUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.tenantId, tenantId), inArray(users.id, parsed.data.sharedUserIds)));
    verifiedSharedIds = validUsers.map((u) => u.id);
  }

  const [created] = await db
    .insert(savedReports)
    .values({
      tenantId,
      name: parsed.data.name,
      description: parsed.data.description,
      scheduleFrequency: parsed.data.scheduleFrequency,
      recipientEmailsJson: parsed.data.recipientEmails,
      sharedUserIdsJson: verifiedSharedIds,
      configJson: parsed.data.config as Record<string, unknown>,
      shareToken: crypto.randomBytes(12).toString('hex'),
      nextRunAt: computeNextRunAt(parsed.data.scheduleFrequency),
      createdByUserId: req.auth!.user.id,
    })
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'CUSTOM_REPORT_SAVED',
    resourceType: 'saved_report',
    resourceId: created.id,
    after: {
      name: created.name,
      scheduleFrequency: created.scheduleFrequency,
      sharedCount: verifiedSharedIds.length,
    },
  });

  res.status(201).json({ report: created });
});

apiRouter.patch('/reports/:id', requireAuth, requireTenantPermission('download_reports'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2).max(120).optional(),
    description: z.string().max(300).optional(),
    scheduleFrequency: z.enum(['manual', 'daily', 'weekly', 'monthly']).optional(),
    recipientEmails: z.array(z.string().email()).optional(),
    sharedUserIds: z.array(z.number().int().positive()).optional(),
    config: reportConfigSchema.partial().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const reportId = Number(req.params.id);
  const [existing] = await db
    .select()
    .from(savedReports)
    .where(and(eq(savedReports.id, reportId), eq(savedReports.tenantId, tenantId)))
    .limit(1);
  if (!existing) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  let verifiedSharedIds = existing.sharedUserIdsJson;
  if (parsed.data.sharedUserIds) {
    if (parsed.data.sharedUserIds.length === 0) {
      verifiedSharedIds = [];
    } else {
      const validUsers = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.tenantId, tenantId), inArray(users.id, parsed.data.sharedUserIds)));
      verifiedSharedIds = validUsers.map((u) => u.id);
    }
  }

  const nextFreq = parsed.data.scheduleFrequency ?? (existing.scheduleFrequency as 'manual' | 'daily' | 'weekly' | 'monthly');
  const [updated] = await db
    .update(savedReports)
    .set({
      ...(parsed.data.name ? { name: parsed.data.name } : {}),
      ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
      scheduleFrequency: nextFreq,
      nextRunAt: computeNextRunAt(nextFreq),
      ...(parsed.data.recipientEmails ? { recipientEmailsJson: parsed.data.recipientEmails } : {}),
      sharedUserIdsJson: verifiedSharedIds,
      ...(parsed.data.config ? { configJson: parsed.data.config as Record<string, unknown> } : {}),
      updatedAt: new Date(),
    })
    .where(eq(savedReports.id, reportId))
    .returning();

  res.json({ report: updated });
});

apiRouter.delete('/reports/:id', requireAuth, requireTenantPermission('download_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const reportId = Number(req.params.id);
  const deleted = await db
    .delete(savedReports)
    .where(and(eq(savedReports.id, reportId), eq(savedReports.tenantId, tenantId)))
    .returning({ id: savedReports.id });
  if (deleted.length === 0) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  res.json({ deleted: true });
});

apiRouter.post('/reports/:id/deliver-now', requireAuth, requireTenantPermission('download_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const reportId = Number(req.params.id);
  const [report] = await db
    .select()
    .from(savedReports)
    .where(and(eq(savedReports.id, reportId), eq(savedReports.tenantId, tenantId)))
    .limit(1);
  if (!report) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const cfg = (report.configJson || {}) as Partial<{
    columns: string[];
    filters: Record<string, unknown>;
    groupBy: 'none' | 'day' | 'campaign' | 'agent' | 'disposition' | 'hour';
    sortBy: string;
    sortDir: 'asc' | 'desc';
  }>;

  const result = await executeCustomReportQuery({
    tenantId,
    timezone: req.auth!.tenant.timezone || 'Asia/Kolkata',
    showUsageToTenant: req.auth!.tenant.showUsageToTenant,
    canUnmask: false,
    config: cfg,
  });

  const recipients = Array.isArray(report.recipientEmailsJson) ? report.recipientEmailsJson : [];
  const summaryText = `Report "${sanitizeStringForWhiteLabel(report.name)}" (${report.scheduleFrequency}) prepared ${result.totalRows} row(s) for ${recipients.length || 1} recipient(s).`;

  const [delivery] = await db
    .insert(reportDeliveries)
    .values({
      tenantId,
      reportId: report.id,
      frequency: report.scheduleFrequency,
      recipientEmailsJson: recipients,
      rowCount: result.totalRows,
      status: 'delivered',
      summaryText,
    })
    .returning();

  await db
    .update(savedReports)
    .set({
      lastDeliveredAt: new Date(),
      nextRunAt: computeNextRunAt(report.scheduleFrequency as 'manual' | 'daily' | 'weekly' | 'monthly'),
      updatedAt: new Date(),
    })
    .where(eq(savedReports.id, report.id));

  await auditFromRequest(req, {
    tenantId,
    action: 'SCHEDULED_REPORT_DELIVERED',
    resourceType: 'report_delivery',
    resourceId: delivery.id,
    after: { reportId: report.id, rowCount: result.totalRows, recipientsCount: recipients.length },
  });

  res.json({ delivery });
});

apiRouter.post('/reports/export', requireAuth, requireTenantPermission('download_reports'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    format: z.enum(['xlsx', 'csv', 'pdf']),
    mode: z.enum(['sync', 'async']).default('sync'),
    filters: z
      .object({
        dateFrom: z.string().optional(),
        dateTo: z.string().optional(),
        campaignId: z.number().int().positive().nullable().optional(),
        agentId: z.number().int().positive().nullable().optional(),
        disposition: z.string().optional(),
        status: z.string().optional(),
        direction: z.string().optional(),
      })
      .optional(),
    columns: z.array(z.string()).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const tenant = req.auth!.tenant;
  const canUnmask = req.auth!.effectivePermissions.view_unmasked_phone;
  const safeSlug = tenant.slug.replace(/[^a-z0-9-_]/gi, '_');
  const filename = `${safeSlug}_voice_report_${Date.now()}.${parsed.data.format}`;

  // Background queued mode for 1L+ row exports
  if (parsed.data.mode === 'async') {
    const [job] = await db
      .insert(exportJobs)
      .values({
        tenantId,
        format: parsed.data.format,
        status: 'queued',
        filename,
        rowCount: 0,
        totalRows: 0,
        processedRows: 0,
        filtersJson: (parsed.data.filters || {}) as Record<string, unknown>,
        columnsJson: parsed.data.columns || [],
        createdByUserId: req.auth!.user.id,
        expiresAt: new Date(Date.now() + 48 * 3600_000),
      })
      .returning();

    setImmediate(() => {
      void processExportJobInBackground({
        exportJobId: job.id,
        tenantId,
        format: parsed.data.format,
        filename,
        canUnmask,
        filters: parsed.data.filters,
        columns: parsed.data.columns,
      });
    });

    await auditFromRequest(req, {
      tenantId,
      action: 'EXPORT_JOB_QUEUED',
      resourceType: 'export_job',
      resourceId: job.id,
      after: { format: parsed.data.format, mode: 'async' },
    });

    return res.status(202).json({ job });
  }

  // Synchronous streamed download + archive artifact for re-download link
  const theme = await getTenantThemeColors(tenantId);
  const { rows, customFields } = await collectTenantExportRows({
    tenantId,
    canUnmask,
    showUsageToTenant: tenant.showUsageToTenant,
    filters: parsed.data.filters,
    maxRows: 50_000,
  });

  const cols = resolveExportColumns(parsed.data.columns, customFields);

  const [job] = await db
    .insert(exportJobs)
    .values({
      tenantId,
      format: parsed.data.format,
      status: 'completed',
      filename,
      rowCount: rows.length,
      totalRows: rows.length,
      processedRows: rows.length,
      filtersJson: (parsed.data.filters || {}) as Record<string, unknown>,
      columnsJson: cols.map((c) => c.key),
      createdByUserId: req.auth!.user.id,
      completedAt: new Date(),
      expiresAt: new Date(Date.now() + 48 * 3600_000),
    })
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'REPORT_EXPORTED',
    resourceType: 'export_job',
    resourceId: filename,
    after: { format: parsed.data.format, rowCount: rows.length, unmaskedIncluded: canUnmask },
    metadata: { format: parsed.data.format, rowCount: rows.length },
  });

  let outBuffer: Buffer;
  let mimeType = 'application/octet-stream';

  if (parsed.data.format === 'csv') {
    const csv = generateBrandedCsvString({ timezone: tenant.timezone, rows, columns: cols });
    outBuffer = Buffer.from(csv, 'utf8');
    mimeType = 'text/csv; charset=utf-8';
  } else if (parsed.data.format === 'pdf') {
    outBuffer = await generateBrandedPdfBuffer({
      brandTitle: tenant.brandTitle || theme.productName,
      timezone: tenant.timezone,
      primaryColor: theme.primaryColor,
      accentColor: theme.accentColor,
      rows,
    });
    mimeType = 'application/pdf';
  } else {
    outBuffer = await generateStreamedBrandedExcelBuffer({
      brandTitle: tenant.brandTitle || theme.productName,
      timezone: tenant.timezone,
      primaryColor: theme.primaryColor,
      accentColor: theme.accentColor,
      rows,
      columns: cols,
    });
    mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }

  try {
    const archived = await archiveExportArtifact({
      tenantId,
      exportJobId: job.id,
      filename,
      buffer: outBuffer,
      mimeType,
    });
    await db
      .update(exportJobs)
      .set({ storageKey: archived.storageKey })
      .where(eq(exportJobs.id, job.id));
  } catch {
    // Non-blocking archival
  }

  res.setHeader('Content-Type', mimeType);
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  return res.send(outBuffer);
});

apiRouter.get('/reports/exports/signed/:token', async (req, res) => {
  const payload = verifySignedExportToken(req.params.token);
  if (!payload) {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN', 'Signed export link is invalid or expired.'));
  }

  const [job] = await db
    .select()
    .from(exportJobs)
    .where(and(eq(exportJobs.id, payload.exportJobId), eq(exportJobs.tenantId, payload.tenantId)))
    .limit(1);

  if (!job || !job.storageKey || job.expiresAt < new Date()) {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND', 'Export artifact is no longer available.'));
  }

  const stored = await readEncryptedMediaObject(job.storageKey);
  if (!stored) {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND', 'Export artifact not found in vault.'));
  }

  res.setHeader('Content-Type', stored.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${job.filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  return res.send(stored.buffer);
});

apiRouter.get('/reports/exports/:id', requireAuth, requireTenantPermission('view_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const exportId = Number(req.params.id);
  const [job] = await db
    .select()
    .from(exportJobs)
    .where(and(eq(exportJobs.id, exportId), eq(exportJobs.tenantId, tenantId)))
    .limit(1);
  if (!job) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const canDownload = req.auth!.effectivePermissions.download_reports;
  const downloadUrl =
    canDownload && job.status === 'completed' && job.storageKey && job.expiresAt > new Date()
      ? createSignedExportDownloadUrl({
          tenantId,
          exportJobId: job.id,
          storageKey: job.storageKey,
          filename: job.filename,
          issuedToUserId: req.auth!.user.id,
        }).url
      : null;

  res.json({ job: { ...job, downloadUrl } });
});

apiRouter.get('/reports/exports/:id/download', requireAuth, requireTenantPermission('download_reports'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const exportId = Number(req.params.id);
  const [job] = await db
    .select()
    .from(exportJobs)
    .where(and(eq(exportJobs.id, exportId), eq(exportJobs.tenantId, tenantId)))
    .limit(1);
  if (!job || !job.storageKey) {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND', 'Export artifact is unavailable.'));
  }
  const stored = await readEncryptedMediaObject(job.storageKey);
  if (!stored) {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND', 'Export artifact missing from vault.'));
  }
  res.setHeader('Content-Type', stored.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${job.filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  return res.send(stored.buffer);
});

// ---------------------------------------------------------------------------
// 10. Tenant Team & Settings (Users, Granular Overrides, Retention, Branding)
// ---------------------------------------------------------------------------
apiRouter.get('/team', requireAuth, requireTenantPermission('manage_users'), async (req: AuthedRequest, res) => {
  const tenantUsers = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      systemRole: users.systemRole,
      presetRole: users.presetRole,
      permissionsJson: users.permissionsJson,
      totpEnabled: users.totpEnabled,
      status: users.status,
      lastLoginAt: users.lastLoginAt,
    })
    .from(users)
    .where(eq(users.tenantId, req.auth!.effectiveTenantId));

  res.json({ users: tenantUsers });
});

apiRouter.post('/team/invite', requireAuth, requireTenantPermission('manage_users'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    email: z.string().email(),
    name: z.string().min(2).max(100),
    systemRole: z.enum(['TENANT_ADMIN', 'TENANT_USER']).default('TENANT_USER'),
    presetRole: z.enum(['CAMPAIGN_MANAGER', 'ANALYST', 'VIEWER']).default('VIEWER'),
    permissionsJson: z.record(z.string(), z.boolean()).default({}),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const email = parsed.data.email.toLowerCase();
  const safePerms = pickAllowedBooleanKeys(parsed.data.permissionsJson, TENANT_PERMISSIONS);

  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (
    existing &&
    (existing.systemRole === 'SUPER_ADMIN' ||
      existing.systemRole === 'PLATFORM_ADMIN' ||
      (existing.tenantId !== null && existing.tenantId !== tenantId))
  ) {
    return res
      .status(403)
      .json(toWhiteLabelError('FC_FORBIDDEN', 'This email address is reserved or belongs to another workspace.'));
  }

  const rawInvite = generateOpaqueToken('fc_inv_');
  const [created] = await db
    .insert(users)
    .values({
      uid: `invited_${crypto.randomBytes(8).toString('hex')}`,
      email,
      name: parsed.data.name,
      systemRole: parsed.data.systemRole,
      tenantId,
      presetRole: parsed.data.presetRole,
      permissionsJson: safePerms,
      inviteTokenHash: hashOpaqueToken(rawInvite),
      inviteExpiresAt: new Date(Date.now() + 7 * 86400_000),
      authProvider: 'local',
      status: 'invited',
    })
    .onConflictDoUpdate({
      target: users.email,
      set: {
        name: parsed.data.name,
        systemRole: parsed.data.systemRole,
        tenantId,
        presetRole: parsed.data.presetRole,
        permissionsJson: safePerms,
        inviteTokenHash: hashOpaqueToken(rawInvite),
        inviteExpiresAt: new Date(Date.now() + 7 * 86400_000),
        updatedAt: new Date(),
      },
    })
    .returning();

  for (const [permCode, allowed] of Object.entries(safePerms)) {
    await db
      .insert(userPermissions)
      .values({ userId: created.id, tenantId, permissionCode: permCode, allowed })
      .onConflictDoUpdate({
        target: [userPermissions.userId, userPermissions.permissionCode],
        set: { allowed, updatedAt: new Date() },
      });
  }

  await auditFromRequest(req, {
    tenantId,
    action: 'TEAM_USER_INVITED',
    resourceType: 'user',
    resourceId: created.id,
    before: existing
      ? { systemRole: existing.systemRole, presetRole: existing.presetRole, status: existing.status }
      : null,
    after: {
      email: created.email,
      systemRole: created.systemRole,
      presetRole: created.presetRole,
      permissionsJson: safePerms,
    },
  });

  res.status(201).json({ user: created, inviteToken: rawInvite });
});

apiRouter.patch('/team/:id/permissions', requireAuth, requireTenantPermission('manage_users'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    systemRole: z.enum(['TENANT_ADMIN', 'TENANT_USER']).optional(),
    presetRole: z.enum(['CAMPAIGN_MANAGER', 'ANALYST', 'VIEWER']).optional(),
    permissionsJson: z.record(z.string(), z.boolean()).optional(),
    status: z.enum(['active', 'disabled']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }
  const tenantId = req.auth!.effectiveTenantId;

  const [beforeUser] = await db
    .select()
    .from(users)
    .where(and(eq(users.id, targetId), eq(users.tenantId, tenantId)))
    .limit(1);
  if (!beforeUser) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  if (beforeUser.systemRole === 'SUPER_ADMIN' || beforeUser.systemRole === 'PLATFORM_ADMIN') {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN'));
  }
  if (parsed.data.status === 'disabled' && beforeUser.id === req.auth!.user.id) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'You cannot deactivate your own account.'));
  }

  const safePerms =
    parsed.data.permissionsJson !== undefined
      ? pickAllowedBooleanKeys(parsed.data.permissionsJson, TENANT_PERMISSIONS)
      : undefined;

  const [updated] = await db
    .update(users)
    .set({
      ...(parsed.data.systemRole ? { systemRole: parsed.data.systemRole } : {}),
      ...(parsed.data.presetRole ? { presetRole: parsed.data.presetRole } : {}),
      ...(safePerms ? { permissionsJson: safePerms } : {}),
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(users.id, targetId), eq(users.tenantId, tenantId)))
    .returning();

  if (safePerms) {
    for (const [permCode, allowed] of Object.entries(safePerms)) {
      await db
        .insert(userPermissions)
        .values({ userId: updated.id, tenantId, permissionCode: permCode, allowed })
        .onConflictDoUpdate({
          target: [userPermissions.userId, userPermissions.permissionCode],
          set: { allowed, updatedAt: new Date() },
        });
    }
  }

  await auditFromRequest(req, {
    tenantId,
    action: 'USER_PERMISSIONS_UPDATED',
    resourceType: 'user',
    resourceId: updated.id,
    before: {
      systemRole: beforeUser.systemRole,
      presetRole: beforeUser.presetRole,
      permissionsJson: beforeUser.permissionsJson,
      status: beforeUser.status,
    },
    after: {
      systemRole: updated.systemRole,
      presetRole: updated.presetRole,
      permissionsJson: updated.permissionsJson,
      status: updated.status,
    },
  });

  res.json({ user: updated });
});

apiRouter.get('/audit-logs', requireAuth, requireTenantPermission('manage_users'), async (req: AuthedRequest, res) => {
  const tenantId = req.auth!.effectiveTenantId;
  const actionFilter = typeof req.query.action === 'string' ? req.query.action.trim() : '';

  const rows = await db
    .select()
    .from(auditLogs)
    .where(
      actionFilter
        ? and(eq(auditLogs.tenantId, tenantId), eq(auditLogs.action, actionFilter))
        : eq(auditLogs.tenantId, tenantId)
    )
    .orderBy(desc(auditLogs.id))
    .limit(150);

  const actorRows = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(eq(users.tenantId, tenantId));
  const actorMap = new Map(actorRows.map((u) => [u.id, { email: u.email, name: u.name }]));

  res.json({
    logs: rows.map((l) => ({
      id: l.id,
      occurredAt: l.occurredAt,
      actorUserId: l.actorUserId,
      actorEmail: l.actorUserId ? actorMap.get(l.actorUserId)?.email || (l.impersonatorUserId ? 'Platform Support' : 'System') : 'System',
      actorRole: l.actorRole,
      impersonatorActive: Boolean(l.impersonatorUserId),
      action: l.action,
      resourceType: l.resourceType,
      resourceId: l.resourceId,
      ipAddress: l.ipAddress,
      beforeSanitized: l.beforeSanitized,
      afterSanitized: l.afterSanitized,
      metadataSanitized: l.metadataSanitized,
      prevHash: l.prevHash,
    })),
  });
});

apiRouter.patch('/settings/tenant', requireAuth, requireTenantPermission('manage_users'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    brandTitle: z.string().min(2).max(80).optional(),
    accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    timezone: z.string().min(3).max(50).optional(),
    maskPhoneByDefault: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = req.auth!.effectiveTenantId;
  const beforeTenant = req.auth!.tenant;
  const [updated] = await db
    .update(tenants)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(tenants.id, tenantId))
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'TENANT_BRANDING_UPDATED',
    resourceType: 'tenant',
    resourceId: tenantId,
    before: {
      brandTitle: beforeTenant.brandTitle,
      accentColor: beforeTenant.accentColor,
      timezone: beforeTenant.timezone,
      maskPhoneByDefault: beforeTenant.maskPhoneByDefault,
    },
    after: {
      brandTitle: updated.brandTitle,
      accentColor: updated.accentColor,
      timezone: updated.timezone,
      maskPhoneByDefault: updated.maskPhoneByDefault,
    },
  });

  res.json({ tenant: updated });
});

// ---------------------------------------------------------------------------
// 11. RESTRICTED SUPER ADMIN & PLATFORM ADMIN CONSOLE (/api/admin/*)
// ---------------------------------------------------------------------------
apiRouter.get('/admin/tenants', requireAuth, requireAdminAccess('manage_tenants'), async (_req, res) => {
  const [allTenants, allDomains, allThemes, allUsers] = await Promise.all([
    db.select().from(tenants).orderBy(tenants.id),
    db.select().from(tenantDomains).orderBy(tenantDomains.id),
    db.select().from(tenantThemes),
    db.select({ id: users.id, tenantId: users.tenantId, email: users.email, systemRole: users.systemRole, status: users.status }).from(users),
  ]);

  const domainsByTenant = new Map<number, typeof allDomains>();
  for (const d of allDomains) {
    const arr = domainsByTenant.get(d.tenantId) || [];
    arr.push(d);
    domainsByTenant.set(d.tenantId, arr);
  }
  const themeByTenant = new Map(allThemes.map((t) => [t.tenantId, t]));
  const usersByTenant = new Map<number, typeof allUsers>();
  for (const u of allUsers) {
    if (!u.tenantId) continue;
    const arr = usersByTenant.get(u.tenantId) || [];
    arr.push(u);
    usersByTenant.set(u.tenantId, arr);
  }

  res.json({
    tenants: allTenants.map((t) => ({
      ...t,
      domains: domainsByTenant.get(t.id) || [],
      theme: themeByTenant.get(t.id) || null,
      userCount: (usersByTenant.get(t.id) || []).length,
      adminEmail: (usersByTenant.get(t.id) || []).find((u) => u.systemRole === 'TENANT_ADMIN')?.email || null,
    })),
  });
});

apiRouter.post('/admin/tenants', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2).max(100),
    brandTitle: z.string().min(2).max(100),
    primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#3730A3'),
    darkPrimaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#6366F1'),
    darkAccentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#14B8A6'),
    defaultMode: z.enum(['light', 'dark']).default('light'),
    logoUrl: z.string().max(500).default(''),
    faviconUrl: z.string().max(500).default(''),
    timezone: z.string().min(3).max(60).default('Asia/Kolkata'),
    retentionDays: z.number().int().min(30).max(3650).default(180),
    ratePerMinuteInr: z.string().default('3.3000'),
    billingPulseSec: z.number().int().min(1).max(60).default(1),
    internalCostPerMinuteInr: z.string().default('1.4500'),
    providerCode: z.string().default('native_voicebot'),
    domainHostname: z.string().max(120).optional(),
    inviteAdminEmail: z.string().email().optional().or(z.literal('')),
    inviteAdminName: z.string().max(100).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  if (!isSafeThemeAssetUrl(parsed.data.logoUrl) || !isSafeThemeAssetUrl(parsed.data.faviconUrl)) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Logo and favicon URLs must use HTTPS, HTTP, or PNG/JPEG/WEBP data URIs.'));
  }

  const slug = `${parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${Date.now().toString().slice(-4)}`;
  const primaryHex = parsed.data.primaryColor || parsed.data.accentColor;

  const [created] = await db
    .insert(tenants)
    .values({
      slug,
      name: parsed.data.name,
      brandTitle: parsed.data.brandTitle,
      accentColor: primaryHex,
      timezone: parsed.data.timezone,
      retentionDays: parsed.data.retentionDays,
      ratePerMinuteInr: parsed.data.ratePerMinuteInr,
      billingPulseSec: parsed.data.billingPulseSec,
      internalCostPerMinuteInr: parsed.data.internalCostPerMinuteInr,
    })
    .returning();

  await db.insert(tenantThemes).values({
    tenantId: created.id,
    productName: parsed.data.brandTitle,
    logoUrl: parsed.data.logoUrl,
    faviconUrl: parsed.data.faviconUrl,
    primaryColor: primaryHex,
    accentColor: parsed.data.accentColor === primaryHex ? '#0D9488' : parsed.data.accentColor,
    darkPrimaryColor: parsed.data.darkPrimaryColor,
    darkAccentColor: parsed.data.darkAccentColor,
    defaultMode: parsed.data.defaultMode,
  });

  if (parsed.data.domainHostname && parsed.data.domainHostname.trim().length >= 4) {
    await db
      .insert(tenantDomains)
      .values({
        tenantId: created.id,
        hostname: parsed.data.domainHostname.trim().toLowerCase(),
        isPrimary: true,
        verified: true,
        status: 'active',
      })
      .onConflictDoNothing({ target: tenantDomains.hostname });
  }

  const [provider] = await db
    .select()
    .from(voiceProviders)
    .where(eq(voiceProviders.code, parsed.data.providerCode))
    .limit(1);

  if (provider) {
    const opaqueTok = `wh_${crypto.randomBytes(12).toString('hex')}`;
    await db.insert(tenantProviderConfigs).values({
      tenantId: created.id,
      providerId: provider.id,
      opaqueWebhookToken: opaqueTok,
      credentialsEnc: encryptField(JSON.stringify({ mode: 'managed' })),
      engineConfigJson: {
        sttDriver: 'gemini_transcribe',
        llmDriver: 'gemini_4_hydrogen',
        ttsDriver: 'gemini_38_tts',
        telephonyDriver: 'webrtc',
      },
    });
    const [partner] = await db.select().from(partners).where(eq(partners.code, provider.code)).limit(1);
    if (partner) {
      await db.insert(tenantPartnerAccounts).values({
        tenantId: created.id,
        partnerId: partner.id,
        opaqueAccountToken: opaqueTok,
        credentialsEnc: encryptField(JSON.stringify({ mode: 'managed' })),
        engineConfigJson: { llmDriver: 'gemini_4_hydrogen', ttsDriver: 'gemini_38_tts' },
      });
    }
  }

  let firstAdminInviteToken: string | null = null;
  if (parsed.data.inviteAdminEmail) {
    firstAdminInviteToken = generateOpaqueToken('fc_inv_');
    const adminEmail = parsed.data.inviteAdminEmail.toLowerCase();
    await db
      .insert(users)
      .values({
        uid: `tadmin_${crypto.randomBytes(8).toString('hex')}`,
        email: adminEmail,
        name: parsed.data.inviteAdminName?.trim() || `${parsed.data.name} Admin`,
        systemRole: 'TENANT_ADMIN',
        tenantId: created.id,
        presetRole: 'CAMPAIGN_MANAGER',
        inviteTokenHash: hashOpaqueToken(firstAdminInviteToken),
        inviteExpiresAt: new Date(Date.now() + 7 * 86400_000),
        authProvider: 'local',
        status: 'invited',
      })
      .onConflictDoUpdate({
        target: users.email,
        set: {
          systemRole: 'TENANT_ADMIN',
          tenantId: created.id,
          inviteTokenHash: hashOpaqueToken(firstAdminInviteToken),
          inviteExpiresAt: new Date(Date.now() + 7 * 86400_000),
          status: 'invited',
          updatedAt: new Date(),
        },
      });
  }

  await auditFromRequest(req, {
    tenantId: created.id,
    action: 'ADMIN_TENANT_CREATED',
    resourceType: 'tenant',
    resourceId: created.id,
    before: null,
    after: { name: created.name, slug: created.slug, retentionDays: created.retentionDays },
  });

  res.status(201).json({ tenant: created, firstAdminInviteToken });
});

apiRouter.patch('/admin/tenants/:id', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    name: z.string().min(2).max(100).optional(),
    brandTitle: z.string().min(2).max(100).optional(),
    timezone: z.string().min(3).max(60).optional(),
    maskPhoneByDefault: z.boolean().optional(),
    retentionDays: z.number().int().min(30).max(3650).optional(),
    ratePerMinuteInr: z.string().optional(),
    billingPulseSec: z.number().int().min(1).max(60).optional(),
    internalCostPerMinuteInr: z.string().optional(),
    gstPercent: z.string().optional(),
    showUsageToTenant: z.boolean().optional(),
    status: z.enum(['active', 'suspended']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const id = Number(req.params.id);
  const [before] = await db.select().from(tenants).where(eq(tenants.id, id)).limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const [updated] = await db
    .update(tenants)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(tenants.id, id))
    .returning();

  await auditFromRequest(req, {
    tenantId: updated.id,
    action: 'ADMIN_TENANT_POLICY_UPDATED',
    resourceType: 'tenant',
    resourceId: updated.id,
    before: { name: before.name, status: before.status, retentionDays: before.retentionDays, timezone: before.timezone },
    after: parsed.data as Record<string, unknown>,
  });

  res.json({ tenant: updated });
});

apiRouter.delete('/admin/tenants/:id', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  if (req.auth!.effectiveTenantId === id && req.auth!.user.tenantId === id) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Cannot delete the active operator home tenant.'));
  }
  const [deleted] = await db.delete(tenants).where(eq(tenants.id, id)).returning();
  if (!deleted) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  await auditFromRequest(req, {
    tenantId: null,
    action: 'ADMIN_TENANT_DELETED',
    resourceType: 'tenant',
    resourceId: id,
    before: { name: deleted.name, slug: deleted.slug },
    after: null,
  });

  res.json({ deleted: true, id });
});

apiRouter.put('/admin/tenants/:id/theme', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    productName: z.string().min(2).max(100),
    logoUrl: z.string().max(500).default(''),
    faviconUrl: z.string().max(500).default(''),
    primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    darkPrimaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    darkAccentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    defaultMode: z.enum(['light', 'dark']).default('light'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  if (!isSafeThemeAssetUrl(parsed.data.logoUrl) || !isSafeThemeAssetUrl(parsed.data.faviconUrl)) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Logo and favicon URLs must use HTTPS, HTTP, or PNG/JPEG/WEBP data URIs.'));
  }

  const tenantId = Number(req.params.id);
  const [theme] = await db
    .insert(tenantThemes)
    .values({ tenantId, ...parsed.data })
    .onConflictDoUpdate({
      target: tenantThemes.tenantId,
      set: { ...parsed.data, updatedAt: new Date() },
    })
    .returning();

  await db
    .update(tenants)
    .set({ brandTitle: parsed.data.productName, accentColor: parsed.data.primaryColor, updatedAt: new Date() })
    .where(eq(tenants.id, tenantId));

  await auditFromRequest(req, {
    tenantId,
    action: 'ADMIN_TENANT_THEME_UPDATED',
    resourceType: 'tenant_theme',
    resourceId: theme.id,
    after: { productName: parsed.data.productName, defaultMode: parsed.data.defaultMode },
  });

  res.json({ theme });
});

apiRouter.post('/admin/tenants/:id/domains', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    hostname: z.string().min(4).max(150).regex(/^[a-z0-9.-]+$/i),
    isPrimary: z.boolean().default(false),
    verified: z.boolean().default(true),
    status: z.enum(['active', 'pending', 'suspended']).default('active'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Enter a valid domain hostname (e.g. voice.client.com).'));

  const tenantId = Number(req.params.id);
  const hostname = parsed.data.hostname.toLowerCase();
  if (parsed.data.isPrimary) {
    await db.update(tenantDomains).set({ isPrimary: false }).where(eq(tenantDomains.tenantId, tenantId));
  }

  const [domain] = await db
    .insert(tenantDomains)
    .values({
      tenantId,
      hostname,
      isPrimary: parsed.data.isPrimary,
      verified: parsed.data.verified,
      status: parsed.data.status,
    })
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'ADMIN_TENANT_DOMAIN_ADDED',
    resourceType: 'tenant_domain',
    resourceId: domain.id,
    before: null,
    after: { hostname },
  });

  res.status(201).json({ domain });
});

apiRouter.delete('/admin/tenants/:id/domains/:domainId', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const tenantId = Number(req.params.id);
  const domainId = Number(req.params.domainId);
  await db
    .delete(tenantDomains)
    .where(and(eq(tenantDomains.id, domainId), eq(tenantDomains.tenantId, tenantId)));

  await auditFromRequest(req, {
    tenantId,
    action: 'ADMIN_TENANT_DOMAIN_REMOVED',
    resourceType: 'tenant_domain',
    resourceId: domainId,
  });

  res.json({ deleted: true });
});

apiRouter.post('/admin/tenants/:id/invite-admin', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    email: z.string().email(),
    name: z.string().min(2).max(100),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const tenantId = Number(req.params.id);
  const email = parsed.data.email.toLowerCase();
  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing && (existing.systemRole === 'SUPER_ADMIN' || existing.systemRole === 'PLATFORM_ADMIN')) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Platform owner accounts cannot be reassigned as Tenant Admin.'));
  }

  const rawInvite = generateOpaqueToken('fc_inv_');

  const [user] = await db
    .insert(users)
    .values({
      uid: `tadmin_${crypto.randomBytes(8).toString('hex')}`,
      email,
      name: parsed.data.name,
      systemRole: 'TENANT_ADMIN',
      tenantId,
      presetRole: 'CAMPAIGN_MANAGER',
      inviteTokenHash: hashOpaqueToken(rawInvite),
      inviteExpiresAt: new Date(Date.now() + 7 * 86400_000),
      authProvider: 'local',
      status: 'invited',
    })
    .onConflictDoUpdate({
      target: users.email,
      set: {
        name: parsed.data.name,
        systemRole: 'TENANT_ADMIN',
        tenantId,
        inviteTokenHash: hashOpaqueToken(rawInvite),
        inviteExpiresAt: new Date(Date.now() + 7 * 86400_000),
        status: 'invited',
        updatedAt: new Date(),
      },
    })
    .returning();

  await auditFromRequest(req, {
    tenantId,
    action: 'ADMIN_TENANT_ADMIN_INVITED',
    resourceType: 'user',
    resourceId: user.id,
    after: { email: user.email, systemRole: user.systemRole },
  });

  res.status(201).json({ user: { id: user.id, email: user.email, name: user.name }, inviteToken: rawInvite });
});

// Audited Tenant Impersonation
apiRouter.post('/admin/impersonate/start', requireAuth, requireAdminAccess('impersonate_tenant'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    targetTenantId: z.number().int().positive(),
    reason: z.string().min(5).max(300),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const [targetTenant] = await db
    .select({ id: tenants.id, name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, parsed.data.targetTenantId))
    .limit(1);
  if (!targetTenant) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const actorId = req.auth!.user.id;
  // Close any open impersonations
  await db
    .update(impersonationSessions)
    .set({ endedAt: new Date() })
    .where(eq(impersonationSessions.actorUserId, actorId));

  const [session] = await db
    .insert(impersonationSessions)
    .values({
      actorUserId: actorId,
      targetTenantId: parsed.data.targetTenantId,
      reason: parsed.data.reason,
      expiresAt: new Date(Date.now() + 3600_000),
    })
    .returning();

  await auditFromRequest(req, {
    tenantId: parsed.data.targetTenantId,
    impersonatorUserId: actorId,
    action: 'IMPERSONATION_STARTED',
    resourceType: 'impersonation_session',
    resourceId: session.id,
    before: null,
    after: { targetTenantId: parsed.data.targetTenantId, targetTenantName: targetTenant.name, expiresAt: session.expiresAt },
    metadata: { reason: parsed.data.reason },
  });

  res.json({ session });
});

apiRouter.post('/admin/impersonate/end', requireAuth, requireAdminAccess(), async (req: AuthedRequest, res) => {
  const actorId = req.auth!.user.id;
  const activeTenantId = req.auth!.impersonation.active ? req.auth!.effectiveTenantId : null;
  await db
    .update(impersonationSessions)
    .set({ endedAt: new Date() })
    .where(eq(impersonationSessions.actorUserId, actorId));

  await auditFromRequest(req, {
    tenantId: activeTenantId,
    impersonatorUserId: actorId,
    action: 'IMPERSONATION_ENDED',
    resourceType: 'user',
    resourceId: actorId,
  });

  res.json({ ended: true });
});

function summarizeEncryptedCredentials(credentialsEnc: string) {
  if (!credentialsEnc) {
    return { configured: false, keys: [] as string[], maskedHints: {} as Record<string, string> };
  }
  try {
    const parsed = JSON.parse(decryptField(credentialsEnc) || '{}') as Record<string, string>;
    const keys = Object.keys(parsed).filter((k) => Boolean(parsed[k]));
    const maskedHints: Record<string, string> = {};
    for (const k of keys) {
      const val = String(parsed[k]);
      if (k === 'baseUrl' || k === 'mode') {
        maskedHints[k] = val;
      } else {
        maskedHints[k] = val.length > 4 ? `••••${val.slice(-4)}` : '••••';
      }
    }
    return { configured: keys.length > 0, keys, maskedHints };
  } catch {
    return { configured: false, keys: [] as string[], maskedHints: {} as Record<string, string> };
  }
}

// Partners & Modular Native Voicebot Engine Config (STRICTLY RESTRICTED)
apiRouter.get('/admin/partners', requireAuth, requireAdminAccess('manage_partners'), async (_req, res) => {
  const [providers, mappings, allTenants, syncLogsRaw, recentCalls] = await Promise.all([
    db.select().from(voiceProviders).orderBy(voiceProviders.id),
    db.select().from(tenantProviderConfigs),
    db.select({ id: tenants.id, name: tenants.name, brandTitle: tenants.brandTitle }).from(tenants),
    db.select().from(providerSyncLogs).orderBy(desc(providerSyncLogs.createdAt)).limit(40),
    db
      .select({
        id: callLogs.id,
        tenantId: callLogs.tenantId,
        providerId: callLogs.providerId,
        direction: callLogs.direction,
        durationSec: callLogs.durationSec,
        tenantChargeInr: callLogs.tenantChargeInr,
        internalCostInr: callLogs.internalCostInr,
        marginInr: callLogs.marginInr,
        costMetadataJson: callLogs.costMetadataJson,
        startedAt: callLogs.startedAt,
      })
      .from(callLogs)
      .where(eq(callLogs.isTestCall, false))
      .orderBy(desc(callLogs.startedAt))
      .limit(200),
  ]);

  for (const p of providers) {
    if (p.kind === 'external') {
      registerPartnerAdapter(p.code, p.displayName);
      registerForbiddenWhiteLabelTerms([p.code, p.displayName]);
    }
  }

  const tenantMap = new Map(allTenants.map((t) => [t.id, t.name]));
  const providerMap = new Map(providers.map((p) => [p.id, p]));
  const nativeProvider = providers.find((p) => p.code === 'native_voicebot');

  const nativeCalls = recentCalls.filter(
    (c) =>
      (nativeProvider && c.providerId === nativeProvider.id) ||
      (c.costMetadataJson as Record<string, unknown>)?.engine === 'native_voicebot'
  );

  let sttInr = 0;
  let llmInr = 0;
  let ttsInr = 0;
  let telephonyInr = 0;
  let totalRevenueInr = 0;
  let totalInternalCostInr = 0;
  let totalDurationSec = 0;

  for (const c of nativeCalls) {
    const meta = (c.costMetadataJson || {}) as Record<string, unknown>;
    sttInr += Number(meta.sttCostInr || 0);
    llmInr += Number(meta.llmCostInr || 0);
    ttsInr += Number(meta.ttsCostInr || 0);
    telephonyInr += Number(meta.telephonyCostInr || 0);
    totalRevenueInr += Number(c.tenantChargeInr || 0);
    totalInternalCostInr += Number(c.internalCostInr || 0);
    totalDurationSec += Number(c.durationSec || 0);
  }

  res.json({
    providers,
    registeredAdapters: listRegisteredAdapters(),
    mappingSpecs: getProviderMappingSpecs(),
    mediaStorageStatus: getMediaStorageStatus(),
    driverCatalog: {
      stt: [
        { code: 'gemini_transcribe', label: 'Gemini 3.5 Transcribe' },
        { code: 'sarvam_saarika', label: 'Sarvam AI (Saarika)' },
        { code: 'openai_whisper', label: 'OpenAI Whisper' },
      ],
      llm: [
        { code: 'gemini_4_hydrogen', label: 'Gemini 4 Hydrogen' },
        { code: 'gemini_4_live', label: 'Gemini 4 Live Audio' },
        { code: 'openai_gpt4o_mini', label: 'OpenAI GPT-4o Mini' },
      ],
      tts: [
        { code: 'gemini_38_tts', label: 'Gemini 3.8 TTS' },
        { code: 'sarvam_bulbul', label: 'Sarvam AI (Bulbul Indian)' },
        { code: 'murf_studio', label: 'Murf AI Studio' },
      ],
      telephony: [
        { code: 'sip_trunk', label: 'SIP Trunk (India DID)' },
        { code: 'webrtc', label: 'WebRTC Browser Media' },
      ],
    },
    mappings: mappings.map((m) => ({
      id: m.id,
      tenantId: m.tenantId,
      tenantName: tenantMap.get(m.tenantId) || `Tenant ${m.tenantId}`,
      providerId: m.providerId,
      providerCode: providerMap.get(m.providerId)?.code || 'native_voicebot',
      providerName: providerMap.get(m.providerId)?.displayName || 'Flow Comm Native Voicebot',
      opaqueWebhookToken: m.opaqueWebhookToken,
      engineConfigJson: m.engineConfigJson,
      credentialsSummary: summarizeEncryptedCredentials(m.credentialsEnc),
      rateLimitPerSec: m.rateLimitPerSec,
      status: m.status,
      lastHealthCheckAt: m.lastHealthCheckAt,
      lastHealthStatus: m.lastHealthStatus,
    })),
    syncLogs: syncLogsRaw.map((l) => ({
      ...l,
      tenantName: l.tenantId ? tenantMap.get(l.tenantId) || `Tenant ${l.tenantId}` : 'Platform',
      providerCode: providerMap.get(l.providerId)?.code || 'unknown',
      providerName: providerMap.get(l.providerId)?.displayName || 'Unknown Partner',
    })),
    nativeMarginSummary: {
      totalNativeCalls: nativeCalls.length,
      totalDurationSec,
      totalRevenueInr: Number(totalRevenueInr.toFixed(4)),
      totalInternalCostInr: Number(totalInternalCostInr.toFixed(4)),
      totalMarginInr: Number((totalRevenueInr - totalInternalCostInr).toFixed(4)),
      breakdown: {
        sttInr: Number(sttInr.toFixed(4)),
        llmInr: Number(llmInr.toFixed(4)),
        ttsInr: Number(ttsInr.toFixed(4)),
        telephonyInr: Number(telephonyInr.toFixed(4)),
      },
      recentCalls: nativeCalls.slice(0, 12).map((c) => ({
        id: c.id,
        tenantId: c.tenantId,
        tenantName: tenantMap.get(c.tenantId) || `Tenant ${c.tenantId}`,
        direction: c.direction,
        durationSec: c.durationSec,
        tenantChargeInr: c.tenantChargeInr,
        internalCostInr: c.internalCostInr,
        marginInr: c.marginInr,
        costMetadata: c.costMetadataJson,
        startedAt: c.startedAt,
      })),
    },
  });
});

apiRouter.post('/admin/partners', requireAuth, requireAdminAccess('manage_partners'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    code: z
      .string()
      .min(2)
      .max(40)
      .regex(/^[a-z0-9_]+$/i),
    displayName: z.string().min(2).max(120),
    status: z.enum(['active', 'sandbox', 'stub']).default('stub'),
    capabilitiesJson: z.record(z.string(), z.unknown()).default({ stub: true, pollingFallback: true }),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const code = parsed.data.code.toLowerCase();
  const [existing] = await db.select().from(voiceProviders).where(eq(voiceProviders.code, code)).limit(1);
  if (existing) {
    return res.status(409).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'A voice provider with that code already exists.'));
  }

  const [created] = await db
    .insert(voiceProviders)
    .values({
      code,
      displayName: parsed.data.displayName.trim(),
      kind: 'external',
      status: parsed.data.status,
      capabilitiesJson: parsed.data.capabilitiesJson,
    })
    .returning();

  await db
    .insert(partners)
    .values({
      code,
      displayName: parsed.data.displayName.trim(),
      kind: 'external',
      status: parsed.data.status,
      capabilitiesJson: parsed.data.capabilitiesJson,
    })
    .onConflictDoNothing({ target: partners.code });

  registerPartnerAdapter(code, parsed.data.displayName.trim());
  registerForbiddenWhiteLabelTerms([code, parsed.data.displayName.trim()]);

  await auditFromRequest(req, {
    tenantId: null,
    action: 'ADMIN_PARTNER_REGISTERED',
    resourceType: 'voice_provider',
    resourceId: created.id,
    after: { code: created.code, displayName: created.displayName, status: created.status },
  });

  res.status(201).json({ provider: created, registeredAdapters: listRegisteredAdapters() });
});

apiRouter.patch('/admin/partners/:code', requireAuth, requireAdminAccess('manage_partners'), async (req: AuthedRequest, res) => {
  const code = req.params.code.toLowerCase();
  const schema = z.object({
    displayName: z.string().min(2).max(120).optional(),
    status: z.enum(['active', 'sandbox', 'stub']).optional(),
    capabilitiesJson: z.record(z.string(), z.unknown()).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const [before] = await db.select().from(voiceProviders).where(eq(voiceProviders.code, code)).limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const updates: Partial<typeof voiceProviders.$inferInsert> = {};
  if (parsed.data.displayName !== undefined) updates.displayName = parsed.data.displayName.trim();
  if (parsed.data.status !== undefined) updates.status = parsed.data.status;
  if (parsed.data.capabilitiesJson !== undefined) updates.capabilitiesJson = parsed.data.capabilitiesJson;

  const [updated] = await db
    .update(voiceProviders)
    .set(updates)
    .where(eq(voiceProviders.id, before.id))
    .returning();

  await db
    .update(partners)
    .set({
      ...(parsed.data.displayName !== undefined ? { displayName: parsed.data.displayName.trim() } : {}),
      ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
      ...(parsed.data.capabilitiesJson !== undefined ? { capabilitiesJson: parsed.data.capabilitiesJson } : {}),
      updatedAt: new Date(),
    })
    .where(eq(partners.code, code));

  await auditFromRequest(req, {
    tenantId: null,
    action: 'ADMIN_PARTNER_UPDATED',
    resourceType: 'voice_provider',
    resourceId: updated.id,
    before: { status: before.status, displayName: before.displayName },
    after: { status: updated.status, displayName: updated.displayName },
  });

  res.json({ provider: updated });
});

apiRouter.post('/admin/partners/mapping', requireAuth, requireAdminAccess('manage_partners'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    tenantId: z.number().int().positive(),
    providerCode: z.string().min(2),
    engineConfig: z.record(z.string(), z.unknown()).default({}),
    credentials: z.record(z.string(), z.string()).default({}),
    replaceCredentials: z.boolean().default(false),
    rateLimitPerSec: z.number().int().min(1).max(200).default(20),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const providerCode = parsed.data.providerCode.toLowerCase();
  const [provider] = await db
    .select()
    .from(voiceProviders)
    .where(eq(voiceProviders.code, providerCode))
    .limit(1);
  if (!provider) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  registerPartnerAdapter(provider.code, provider.displayName);

  // Validate SSRF-safe baseUrl if supplied
  if (parsed.data.credentials.baseUrl && parsed.data.credentials.baseUrl.trim()) {
    try {
      parsed.data.credentials.baseUrl = validatePartnerBaseUrl(parsed.data.credentials.baseUrl);
    } catch (err) {
      return res
        .status(400)
        .json(
          toWhiteLabelError(
            'FC_VALIDATION_ERROR',
            err instanceof Error ? err.message : 'Invalid partner base URL'
          )
        );
    }
  }

  const existing = await db
    .select()
    .from(tenantProviderConfigs)
    .where(eq(tenantProviderConfigs.tenantId, parsed.data.tenantId))
    .limit(1);

  const [partnerRow] = await db.select().from(partners).where(eq(partners.code, provider.code)).limit(1);

  if (existing[0]) {
    let nextCredentialsEnc = existing[0].credentialsEnc;
    const incomingClean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.data.credentials)) {
      if (typeof v === 'string' && v.trim()) {
        incomingClean[k] = v.trim();
      }
    }

    if (parsed.data.replaceCredentials) {
      nextCredentialsEnc = encryptField(JSON.stringify(incomingClean));
    } else if (Object.keys(incomingClean).length > 0) {
      const prev = existing[0].credentialsEnc
        ? (JSON.parse(decryptField(existing[0].credentialsEnc) || '{}') as Record<string, string>)
        : {};
      nextCredentialsEnc = encryptField(JSON.stringify({ ...prev, ...incomingClean }));
    }

    const [updated] = await db
      .update(tenantProviderConfigs)
      .set({
        providerId: provider.id,
        engineConfigJson: parsed.data.engineConfig,
        credentialsEnc: nextCredentialsEnc,
        rateLimitPerSec: parsed.data.rateLimitPerSec,
      })
      .where(eq(tenantProviderConfigs.id, existing[0].id))
      .returning();

    if (partnerRow) {
      await db
        .update(tenantPartnerAccounts)
        .set({
          partnerId: partnerRow.id,
          credentialsEnc: nextCredentialsEnc,
          engineConfigJson: parsed.data.engineConfig,
          updatedAt: new Date(),
        })
        .where(eq(tenantPartnerAccounts.tenantId, parsed.data.tenantId));
    }

    // Also update tenant agents' provider assignment cleanly
    await db
      .update(agents)
      .set({ providerId: provider.id, engineProfileJson: parsed.data.engineConfig })
      .where(eq(agents.tenantId, parsed.data.tenantId));

    await auditFromRequest(req, {
      tenantId: parsed.data.tenantId,
      action: 'ADMIN_PARTNER_MAPPING_UPDATED',
      resourceType: 'tenant_provider_config',
      resourceId: updated.id,
      after: {
        providerCode: provider.code,
        rateLimitPerSec: updated.rateLimitPerSec,
        credentialsRotated: Object.keys(incomingClean),
      },
    });

    return res.json({
      mapping: {
        id: updated.id,
        tenantId: updated.tenantId,
        providerId: updated.providerId,
        providerCode: provider.code,
        opaqueWebhookToken: updated.opaqueWebhookToken,
        engineConfigJson: updated.engineConfigJson,
        credentialsSummary: summarizeEncryptedCredentials(updated.credentialsEnc),
        rateLimitPerSec: updated.rateLimitPerSec,
        status: updated.status,
        lastHealthCheckAt: updated.lastHealthCheckAt,
        lastHealthStatus: updated.lastHealthStatus,
      },
    });
  }

  const opaqueTok = `wh_${crypto.randomBytes(12).toString('hex')}`;
  const cleanCreds: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed.data.credentials)) {
    if (typeof v === 'string' && v.trim()) cleanCreds[k] = v.trim();
  }
  const encryptedCreds = encryptField(JSON.stringify(cleanCreds));

  const [created] = await db
    .insert(tenantProviderConfigs)
    .values({
      tenantId: parsed.data.tenantId,
      providerId: provider.id,
      opaqueWebhookToken: opaqueTok,
      credentialsEnc: encryptedCreds,
      engineConfigJson: parsed.data.engineConfig,
      rateLimitPerSec: parsed.data.rateLimitPerSec,
    })
    .returning();

  if (partnerRow) {
    await db
      .insert(tenantPartnerAccounts)
      .values({
        tenantId: parsed.data.tenantId,
        partnerId: partnerRow.id,
        opaqueAccountToken: opaqueTok,
        credentialsEnc: encryptedCreds,
        engineConfigJson: parsed.data.engineConfig,
      })
      .onConflictDoNothing();
  }

  await auditFromRequest(req, {
    tenantId: parsed.data.tenantId,
    action: 'ADMIN_PARTNER_MAPPING_CREATED',
    resourceType: 'tenant_provider_config',
    resourceId: created.id,
    after: {
      providerCode: provider.code,
      rateLimitPerSec: created.rateLimitPerSec,
      credentialKeys: Object.keys(cleanCreds),
    },
  });

  res.status(201).json({
    mapping: {
      id: created.id,
      tenantId: created.tenantId,
      providerId: created.providerId,
      providerCode: provider.code,
      opaqueWebhookToken: created.opaqueWebhookToken,
      engineConfigJson: created.engineConfigJson,
      credentialsSummary: summarizeEncryptedCredentials(created.credentialsEnc),
      rateLimitPerSec: created.rateLimitPerSec,
      status: created.status,
      lastHealthCheckAt: created.lastHealthCheckAt,
      lastHealthStatus: created.lastHealthStatus,
    },
  });
});

apiRouter.post('/admin/partners/capability-check', requireAuth, requireAdminAccess('manage_partners'), async (req: AuthedRequest, res) => {
  const schema = z.object({ providerCode: z.string(), tenantId: z.number().int().positive().default(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const code = parsed.data.providerCode.toLowerCase();
  const [provider] = await db.select().from(voiceProviders).where(eq(voiceProviders.code, code)).limit(1);
  if (provider) {
    registerPartnerAdapter(provider.code, provider.displayName);
  }

  const adapter = getVoiceAdapter(code);
  const [cfg] = await db
    .select()
    .from(tenantProviderConfigs)
    .where(eq(tenantProviderConfigs.tenantId, parsed.data.tenantId))
    .limit(1);

  const credentials = cfg?.credentialsEnc ? JSON.parse(decryptField(cfg.credentialsEnc) || '{}') : {};
  const health = await adapter.checkHealth({
    tenantId: parsed.data.tenantId,
    credentials,
    engineConfig: cfg?.engineConfigJson || {},
    rateLimitPerSec: cfg?.rateLimitPerSec,
  });

  if (cfg) {
    await db
      .update(tenantProviderConfigs)
      .set({ lastHealthCheckAt: new Date(), lastHealthStatus: health.ok ? health.mode : 'degraded' })
      .where(eq(tenantProviderConfigs.id, cfg.id));
  }

  if (provider) {
    await db.insert(providerSyncLogs).values({
      tenantId: parsed.data.tenantId,
      providerId: provider.id,
      operation: 'capability_check',
      status: health.ok ? 'ok' : 'degraded',
      latencyMs: health.latencyMs,
      syncedCount: 0,
      errorMessage: health.ok ? '' : health.details,
      detailsJson: { mode: health.mode, capabilities: health.capabilities, details: health.details },
    });
  }

  res.json({ health });
});

apiRouter.post('/admin/partners/poll', requireAuth, requireAdminAccess('manage_partners'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    providerCode: z.string(),
    tenantId: z.number().int().positive(),
    sinceIso: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const code = parsed.data.providerCode.toLowerCase();
  const [provider] = await db.select().from(voiceProviders).where(eq(voiceProviders.code, code)).limit(1);
  if (!provider) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  registerPartnerAdapter(provider.code, provider.displayName);
  const adapter = getVoiceAdapter(provider.code);
  const [cfg] = await db
    .select()
    .from(tenantProviderConfigs)
    .where(eq(tenantProviderConfigs.tenantId, parsed.data.tenantId))
    .limit(1);

  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, parsed.data.tenantId)).limit(1);
  if (!tenant) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const [defaultAgent] = await db
    .select()
    .from(agents)
    .where(eq(agents.tenantId, tenant.id))
    .orderBy(asc(agents.id))
    .limit(1);

  const credentials = cfg?.credentialsEnc ? JSON.parse(decryptField(cfg.credentialsEnc) || '{}') : {};
  const sinceIso = parsed.data.sinceIso || new Date(Date.now() - 86400_000).toISOString();
  const startedMs = Date.now();

  try {
    const records = await adapter.fetchCalls(
      {
        tenantId: tenant.id,
        credentials,
        engineConfig: cfg?.engineConfigJson || {},
        rateLimitPerSec: cfg?.rateLimitPerSec,
      },
      sinceIso
    );

    const syncedCallIds: number[] = [];
    for (const rec of records) {
      const [existingCall] = await db
        .select()
        .from(callLogs)
        .where(and(eq(callLogs.tenantId, tenant.id), eq(callLogs.externalCallRef, rec.externalCallRef)))
        .limit(1);

      const transcriptText = rec.transcript.map((t) => `${t.speaker}: ${t.text}`).join('\n');
      const evalOutcome = await evaluateDisposition(tenant.id, {
        transcriptText,
        durationSec: rec.durationSec,
        callStatus: rec.status,
        providerDisposition: rec.providerDisposition || undefined,
        extractedVars: rec.extractedVars,
      });

      const ratePerSec = Number(tenant.ratePerMinuteInr) / 60;
      const costPerSec = Number(tenant.internalCostPerMinuteInr) / 60;
      const gstPct = Number(tenant.gstPercent) / 100;
      const charge = rec.durationSec * ratePerSec;
      const gstInr = charge * gstPct;
      const internalCost = rec.costMetadata?.totalCostInr ?? rec.durationSec * costPerSec;

      if (existingCall) {
        await db
          .update(callLogs)
          .set({
            status: rec.status,
            durationSec: rec.durationSec,
            billableSec: rec.durationSec,
            providerDisposition: rec.providerDisposition ?? existingCall.providerDisposition,
            ...(existingCall.manualOverride
              ? {}
              : { disposition: evalOutcome.disposition, dispositionReason: evalOutcome.explanation }),
            extractedVarsJson: rec.extractedVars,
            transcriptEnc: encryptField(JSON.stringify(rec.transcript)),
            ...(rec.costMetadata ? { costMetadataJson: rec.costMetadata as unknown as Record<string, unknown> } : {}),
          })
          .where(eq(callLogs.id, existingCall.id));
        syncedCallIds.push(existingCall.id);
      } else if (defaultAgent) {
        const [inserted] = await db
          .insert(callLogs)
          .values({
            tenantId: tenant.id,
            agentId: defaultAgent.id,
            providerId: provider.id,
            direction: rec.direction || 'outbound',
            leadName: String(rec.extractedVars.leadName || 'Synchronized Contact'),
            phoneE164Enc: encryptField('+910000000000'),
            phoneMasked: '+91 ••••• •••00',
            status: rec.status,
            disposition: evalOutcome.disposition,
            providerDisposition: rec.providerDisposition ?? null,
            dispositionReason: evalOutcome.explanation,
            durationSec: rec.durationSec,
            billableSec: rec.durationSec,
            extractedVarsJson: rec.extractedVars,
            transcriptEnc: encryptField(JSON.stringify(rec.transcript)),
            isTestCall: false,
            externalCallRef: rec.externalCallRef,
            tenantChargeInr: charge.toFixed(4),
            gstInr: gstInr.toFixed(4),
            internalCostInr: internalCost.toFixed(4),
            marginInr: (charge - internalCost).toFixed(4),
            costMetadataJson: (rec.costMetadata || {
              engine: provider.code,
              durationSec: rec.durationSec,
              totalCostInr: Number(internalCost.toFixed(4)),
              currency: 'INR',
            }) as Record<string, unknown>,
            startedAt: rec.startedAtIso ? new Date(rec.startedAtIso) : new Date(),
            endedAt: rec.endedAtIso ? new Date(rec.endedAtIso) : new Date(),
          })
          .returning();

        try {
          const recAudio = rec.recordingAudioBase64
            ? Buffer.from(rec.recordingAudioBase64, 'base64')
            : buildConfirmationWavBuffer(480, 0.8);
          const [recArc, txArc] = await Promise.all([
            archiveCallRecording({ tenantId: tenant.id, callId: inserted.id, audioBuffer: recAudio }),
            archiveCallTranscript({ tenantId: tenant.id, callId: inserted.id, transcript: rec.transcript }),
          ]);
          await db
            .update(callLogs)
            .set({ recordingStorageKey: recArc.storageKey, transcriptStorageKey: txArc.storageKey })
            .where(eq(callLogs.id, inserted.id));
        } catch {
          // Non-blocking fallback
        }
        syncedCallIds.push(inserted.id);
      }
    }

    const latencyMs = Math.max(1, Date.now() - startedMs);
    await db.insert(providerSyncLogs).values({
      tenantId: tenant.id,
      providerId: provider.id,
      operation: 'poll_calls',
      status: 'ok',
      latencyMs,
      syncedCount: syncedCallIds.length,
      detailsJson: { sinceIso, syncedCallIds },
    });

    await auditFromRequest(req, {
      tenantId: tenant.id,
      action: 'ADMIN_PARTNER_POLL_EXECUTED',
      resourceType: 'voice_provider',
      resourceId: provider.id,
      after: { providerCode: provider.code, syncedCount: syncedCallIds.length, latencyMs },
    });

    return res.json({ status: 'ok', syncedCount: syncedCallIds.length, callIds: syncedCallIds, latencyMs });
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedMs);
    const errMsg = err instanceof Error ? err.message.slice(0, 220) : 'Polling failed';
    await db.insert(providerSyncLogs).values({
      tenantId: tenant.id,
      providerId: provider.id,
      operation: 'poll_calls',
      status: 'error',
      latencyMs,
      syncedCount: 0,
      errorMessage: errMsg,
      detailsJson: { sinceIso },
    });
    return res.status(502).json(toWhiteLabelError('FC_VOICE_DISPATCH_UNAVAILABLE'));
  }
});

// Super/Platform Admin Agent Prompt Versioning, Diff, Sync & Rollback
async function pushAgentPromptToEngine(agent: typeof agents.$inferSelect, promptText: string, firstMessage: string) {
  const [provider] = await db
    .select()
    .from(voiceProviders)
    .where(eq(voiceProviders.id, agent.providerId))
    .limit(1);
  const [providerCfg] = await db
    .select()
    .from(tenantProviderConfigs)
    .where(and(eq(tenantProviderConfigs.tenantId, agent.tenantId), eq(tenantProviderConfigs.providerId, agent.providerId)))
    .limit(1);

  const adapter = getVoiceAdapter(provider?.code || 'native_voicebot');
  const credentials = providerCfg?.credentialsEnc
    ? JSON.parse(decryptField(providerCfg.credentialsEnc) || '{}')
    : {};

  try {
    const synced = await adapter.updateAgent(
      {
        tenantId: agent.tenantId,
        credentials,
        engineConfig: {
          ...(providerCfg?.engineConfigJson || {}),
          ...(agent.engineProfileJson || {}),
        },
      },
      agent.externalAgentRef || `agent_${agent.id}`,
      {
        name: agent.name,
        voiceLabel: agent.voiceLabel,
        language: agent.language,
        firstMessage,
        promptText,
      }
    );
    return { ok: true, externalAgentRef: synced.externalAgentRef, syncedAt: new Date(), error: '' };
  } catch (err) {
    return {
      ok: false,
      externalAgentRef: agent.externalAgentRef || '',
      syncedAt: null as Date | null,
      error: err instanceof Error ? err.message.slice(0, 200) : 'Engine sync error',
    };
  }
}

apiRouter.get('/admin/agents/:id/versions', requireAuth, requireAdminAccess('manage_tenants'), async (req, res) => {
  const agentId = Number(req.params.id);
  if (!Number.isInteger(agentId) || agentId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }
  const [agent] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const versions = await db
    .select()
    .from(agentPromptVersions)
    .where(eq(agentPromptVersions.agentId, agentId))
    .orderBy(desc(agentPromptVersions.version));

  const compareA = Number(req.query.compareA);
  const compareB = Number(req.query.compareB);
  let diff = null;
  if (Number.isInteger(compareA) && Number.isInteger(compareB)) {
    const verA = versions.find((v) => v.version === compareA);
    const verB = versions.find((v) => v.version === compareB);
    if (verA && verB) {
      diff = {
        fromVersion: verA.version,
        toVersion: verB.version,
        greetingChanged: verA.firstMessage !== verB.firstMessage,
        promptDiff: computePromptLineDiff(verA.promptText, verB.promptText),
      };
    }
  }

  res.json({
    agentMeta: {
      id: agent.id,
      name: agent.name,
      activeVersion: agent.activeVersion,
      sourceOfTruth: agent.sourceOfTruth,
      syncStatus: agent.syncStatus,
      lastSyncedAt: agent.lastSyncedAt,
      activePromptText: agent.activePromptText,
      firstMessage: agent.firstMessage,
    },
    versions,
    diff,
  });
});

apiRouter.post('/admin/agents/:id/prompt', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    promptText: z.string().min(10),
    firstMessage: z.string().min(4),
    sourceOfTruth: z.enum(['platform', 'provider']).default('platform'),
    changeNote: z.string().min(2).max(200).default('Admin prompt update'),
    syncToProvider: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const agentId = Number(req.params.id);
  const [agent] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  let syncResult: { ok: boolean; syncedAt: Date | null; error: string } = {
    ok: false,
    syncedAt: null,
    error: '',
  };
  let nextSyncStatus: 'synced' | 'pending' | 'failed' = 'pending';

  if (parsed.data.syncToProvider) {
    syncResult = await pushAgentPromptToEngine(agent, parsed.data.promptText, parsed.data.firstMessage);
    nextSyncStatus = syncResult.ok ? 'synced' : 'failed';
  }

  const nextVersion = agent.activeVersion + 1;
  const [ver] = await db
    .insert(agentPromptVersions)
    .values({
      agentId: agent.id,
      tenantId: agent.tenantId,
      version: nextVersion,
      promptText: parsed.data.promptText,
      firstMessage: parsed.data.firstMessage,
      sourceOfTruth: parsed.data.sourceOfTruth,
      changeNote: parsed.data.changeNote,
      syncStatus: nextSyncStatus,
      syncError: syncResult.error,
      createdByUserId: req.auth!.user.id,
      syncedAt: syncResult.syncedAt,
    })
    .returning();

  await db
    .update(agents)
    .set({
      activePromptText: parsed.data.promptText,
      firstMessage: parsed.data.firstMessage,
      activeVersion: nextVersion,
      sourceOfTruth: parsed.data.sourceOfTruth,
      syncStatus: nextSyncStatus,
      ...(syncResult.syncedAt ? { lastSyncedAt: syncResult.syncedAt } : {}),
      updatedAt: new Date(),
    })
    .where(eq(agents.id, agent.id));

  await recordAuditLog({
    actorUserId: req.auth!.user.id,
    tenantId: agent.tenantId,
    action: 'ADMIN_AGENT_PROMPT_UPDATED',
    resourceType: 'agent',
    resourceId: agent.id,
    before: { version: agent.activeVersion, sourceOfTruth: agent.sourceOfTruth },
    after: { version: nextVersion, sourceOfTruth: parsed.data.sourceOfTruth, syncStatus: nextSyncStatus },
  });

  res.status(201).json({ version: ver, syncResult });
});

apiRouter.post('/admin/agents/:id/sync', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const schema = z.object({
    sourceOfTruth: z.enum(['platform', 'provider']).optional(),
  });
  const parsed = schema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const agentId = Number(req.params.id);
  const [agent] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const syncResult = await pushAgentPromptToEngine(agent, agent.activePromptText, agent.firstMessage);
  const nextSyncStatus = syncResult.ok ? 'synced' : 'failed';
  const nextSource = parsed.data.sourceOfTruth || agent.sourceOfTruth;

  const [updatedAgent] = await db
    .update(agents)
    .set({
      sourceOfTruth: nextSource,
      syncStatus: nextSyncStatus,
      ...(syncResult.syncedAt ? { lastSyncedAt: syncResult.syncedAt } : {}),
      updatedAt: new Date(),
    })
    .where(eq(agents.id, agent.id))
    .returning();

  await db
    .update(agentPromptVersions)
    .set({
      sourceOfTruth: nextSource,
      syncStatus: nextSyncStatus,
      syncError: syncResult.error,
      ...(syncResult.syncedAt ? { syncedAt: syncResult.syncedAt } : {}),
    })
    .where(and(eq(agentPromptVersions.agentId, agent.id), eq(agentPromptVersions.version, agent.activeVersion)));

  await recordAuditLog({
    actorUserId: req.auth!.user.id,
    tenantId: agent.tenantId,
    action: 'ADMIN_AGENT_PROMPT_SYNCED',
    resourceType: 'agent',
    resourceId: agent.id,
    after: {
      activeVersion: agent.activeVersion,
      sourceOfTruth: nextSource,
      syncStatus: nextSyncStatus,
    },
  });

  res.json({
    syncStatus: nextSyncStatus,
    lastSyncedAt: updatedAgent.lastSyncedAt,
    sourceOfTruth: updatedAgent.sourceOfTruth,
    syncResult,
  });
});

apiRouter.post('/admin/agents/:id/rollback/:version', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const agentId = Number(req.params.id);
  const targetVer = Number(req.params.version);
  const [ver] = await db
    .select()
    .from(agentPromptVersions)
    .where(and(eq(agentPromptVersions.agentId, agentId), eq(agentPromptVersions.version, targetVer)))
    .limit(1);
  if (!ver) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const [agent] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  const syncResult = await pushAgentPromptToEngine(agent, ver.promptText, ver.firstMessage);
  const nextSyncStatus = syncResult.ok ? 'synced' : 'failed';
  const newVersionNum = agent.activeVersion + 1;

  const [created] = await db
    .insert(agentPromptVersions)
    .values({
      agentId,
      tenantId: ver.tenantId,
      version: newVersionNum,
      promptText: ver.promptText,
      firstMessage: ver.firstMessage,
      sourceOfTruth: 'platform',
      changeNote: `Rollback to v${targetVer}`,
      syncStatus: nextSyncStatus,
      syncError: syncResult.error,
      createdByUserId: req.auth!.user.id,
      syncedAt: syncResult.syncedAt,
    })
    .returning();

  await db
    .update(agents)
    .set({
      activePromptText: ver.promptText,
      firstMessage: ver.firstMessage,
      activeVersion: newVersionNum,
      sourceOfTruth: 'platform',
      syncStatus: nextSyncStatus,
      ...(syncResult.syncedAt ? { lastSyncedAt: syncResult.syncedAt } : {}),
      updatedAt: new Date(),
    })
    .where(eq(agents.id, agentId));

  await recordAuditLog({
    actorUserId: req.auth!.user.id,
    tenantId: agent.tenantId,
    action: 'ADMIN_AGENT_PROMPT_ROLLED_BACK',
    resourceType: 'agent',
    resourceId: agent.id,
    before: { version: agent.activeVersion },
    after: { version: newVersionNum, rolledBackTo: targetVer, syncStatus: nextSyncStatus },
  });

  res.json({ version: created, syncResult });
});

// Platform Admins Management (Super Admin only)
apiRouter.get('/admin/platform-admins', requireAuth, requireAdminAccess(), async (req: AuthedRequest, res) => {
  if (req.auth!.user.systemRole !== 'SUPER_ADMIN') {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN'));
  }
  const admins = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      systemRole: users.systemRole,
      platformPermissionsJson: users.platformPermissionsJson,
      totpEnabled: users.totpEnabled,
      status: users.status,
    })
    .from(users)
    .where(sql`${users.systemRole} IN ('SUPER_ADMIN', 'PLATFORM_ADMIN')`);
  res.json({ admins });
});

apiRouter.post('/admin/platform-admins', requireAuth, requireAdminAccess(), async (req: AuthedRequest, res) => {
  if (req.auth!.user.systemRole !== 'SUPER_ADMIN') {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN'));
  }
  const schema = z.object({
    email: z.string().email(),
    name: z.string().min(2).max(100),
    platformPermissionsJson: z.record(z.string(), z.boolean()),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const email = parsed.data.email.toLowerCase();
  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (existing?.systemRole === 'SUPER_ADMIN') {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Cannot downgrade or modify a Super Admin via this action.'));
  }

  const safePerms = pickAllowedBooleanKeys(parsed.data.platformPermissionsJson, PLATFORM_PERMISSIONS);
  const rawInvite = generateOpaqueToken('fc_inv_');

  const [created] = await db
    .insert(users)
    .values({
      uid: `padmin_${crypto.randomBytes(8).toString('hex')}`,
      email,
      name: parsed.data.name,
      systemRole: 'PLATFORM_ADMIN',
      platformPermissionsJson: safePerms,
      inviteTokenHash: hashOpaqueToken(rawInvite),
      inviteExpiresAt: new Date(Date.now() + 7 * 86400_000),
      authProvider: 'local',
      status: 'invited',
    })
    .onConflictDoUpdate({
      target: users.email,
      set: {
        name: parsed.data.name,
        systemRole: 'PLATFORM_ADMIN',
        platformPermissionsJson: safePerms,
        inviteTokenHash: hashOpaqueToken(rawInvite),
        inviteExpiresAt: new Date(Date.now() + 7 * 86400_000),
        updatedAt: new Date(),
      },
    })
    .returning();

  await auditFromRequest(req, {
    tenantId: null,
    action: 'PLATFORM_ADMIN_GRANTED',
    resourceType: 'user',
    resourceId: created.id,
    before: existing ? { systemRole: existing.systemRole, platformPermissionsJson: existing.platformPermissionsJson } : null,
    after: { email: created.email, systemRole: created.systemRole, platformPermissionsJson: safePerms },
  });

  res.status(201).json({ admin: created, inviteToken: rawInvite });
});

apiRouter.patch('/admin/platform-admins/:id', requireAuth, requireAdminAccess(), async (req: AuthedRequest, res) => {
  if (req.auth!.user.systemRole !== 'SUPER_ADMIN') {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN'));
  }
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }

  const schema = z.object({
    platformPermissionsJson: z.record(z.string(), z.boolean()).optional(),
    status: z.enum(['active', 'disabled']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const [before] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
  if (!before || (before.systemRole !== 'PLATFORM_ADMIN' && before.systemRole !== 'SUPER_ADMIN')) {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  }
  if (before.systemRole === 'SUPER_ADMIN') {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN', 'Super Admin capabilities cannot be restricted.'));
  }

  const safePerms =
    parsed.data.platformPermissionsJson !== undefined
      ? pickAllowedBooleanKeys(parsed.data.platformPermissionsJson, PLATFORM_PERMISSIONS)
      : undefined;

  const [updated] = await db
    .update(users)
    .set({
      ...(safePerms ? { platformPermissionsJson: safePerms } : {}),
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
      updatedAt: new Date(),
    })
    .where(eq(users.id, targetId))
    .returning();

  await auditFromRequest(req, {
    tenantId: null,
    action: 'PLATFORM_ADMIN_UPDATED',
    resourceType: 'user',
    resourceId: updated.id,
    before: { platformPermissionsJson: before.platformPermissionsJson, status: before.status },
    after: { platformPermissionsJson: updated.platformPermissionsJson, status: updated.status },
  });

  res.json({ admin: updated });
});

apiRouter.delete('/admin/platform-admins/:id', requireAuth, requireAdminAccess(), async (req: AuthedRequest, res) => {
  if (req.auth!.user.systemRole !== 'SUPER_ADMIN') {
    return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN'));
  }
  const targetId = Number(req.params.id);
  if (!Number.isInteger(targetId) || targetId <= 0) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));
  }
  if (targetId === req.auth!.user.id) {
    return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR', 'Cannot revoke your own Super Admin account.'));
  }

  const [before] = await db.select().from(users).where(eq(users.id, targetId)).limit(1);
  if (!before || before.systemRole !== 'PLATFORM_ADMIN') {
    return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));
  }

  const [revoked] = await db
    .update(users)
    .set({
      status: 'disabled',
      platformPermissionsJson: {},
      sessionVersion: before.sessionVersion + 1,
      updatedAt: new Date(),
    })
    .where(eq(users.id, targetId))
    .returning();

  await db
    .update(sessions)
    .set({ revokedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(sessions.userId, targetId), isNull(sessions.revokedAt)));

  await auditFromRequest(req, {
    tenantId: null,
    action: 'PLATFORM_ADMIN_REVOKED',
    resourceType: 'user',
    resourceId: revoked.id,
    before: { systemRole: before.systemRole, status: before.status, platformPermissionsJson: before.platformPermissionsJson },
    after: { systemRole: revoked.systemRole, status: revoked.status, platformPermissionsJson: {} },
  });

  res.json({ revoked: true, id: targetId });
});

// Audit Logs & DLQ & Retention Purge
apiRouter.get('/admin/audit-logs', requireAuth, requireAdminAccess('view_audit_logs'), async (req: AuthedRequest, res) => {
  const tidRaw = typeof req.query.tenantId === 'string' ? Number(req.query.tenantId) : 0;
  const actionFilter = typeof req.query.action === 'string' ? req.query.action.trim() : '';

  const conditions = [];
  if (Number.isInteger(tidRaw) && tidRaw > 0) conditions.push(eq(auditLogs.tenantId, tidRaw));
  if (actionFilter) conditions.push(eq(auditLogs.action, actionFilter));

  const logs = await db
    .select()
    .from(auditLogs)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(auditLogs.id))
    .limit(150);

  const [allUsers, allTenants] = await Promise.all([
    db.select({ id: users.id, email: users.email, name: users.name }).from(users),
    db.select({ id: tenants.id, name: tenants.name }).from(tenants),
  ]);
  const userMap = new Map(allUsers.map((u) => [u.id, u]));
  const tenantMap = new Map(allTenants.map((t) => [t.id, t.name]));

  res.json({
    logs: logs.map((l) => ({
      id: l.id,
      occurredAt: l.occurredAt,
      actorUserId: l.actorUserId,
      actorEmail: l.actorUserId ? userMap.get(l.actorUserId)?.email || `User#${l.actorUserId}` : 'System',
      actorRole: l.actorRole,
      impersonatorUserId: l.impersonatorUserId,
      impersonatorEmail: l.impersonatorUserId ? userMap.get(l.impersonatorUserId)?.email || `Admin#${l.impersonatorUserId}` : null,
      tenantId: l.tenantId,
      tenantName: l.tenantId ? tenantMap.get(l.tenantId) || `Tenant#${l.tenantId}` : 'Platform',
      action: l.action,
      resourceType: l.resourceType,
      resourceId: l.resourceId,
      ipAddress: l.ipAddress,
      userAgent: l.userAgent,
      beforeSanitized: l.beforeSanitized,
      afterSanitized: l.afterSanitized,
      metadataSanitized: l.metadataSanitized,
      prevHash: l.prevHash,
    })),
  });
});

apiRouter.get('/admin/overview', requireAuth, requireAdminAccess(), async (req: AuthedRequest, res) => {
  const canViewBilling =
    req.auth!.user.systemRole === 'SUPER_ADMIN' || req.auth!.platformPermissions.view_billing;

  const [
    allTenants,
    allCampaigns,
    allCalls,
    allProviders,
    allProviderConfigs,
    recentSyncLogs,
    openDlq,
    failedExports,
    failedImports,
    statements,
  ] = await Promise.all([
    db.select().from(tenants).orderBy(tenants.id),
    db.select().from(campaigns),
    db.select().from(callLogs).where(eq(callLogs.isTestCall, false)).orderBy(desc(callLogs.startedAt)).limit(5000),
    db.select().from(voiceProviders).orderBy(voiceProviders.id),
    db.select().from(tenantProviderConfigs),
    db.select().from(providerSyncLogs).orderBy(desc(providerSyncLogs.createdAt)).limit(100),
    db.select().from(deadLetterEvents).where(eq(deadLetterEvents.status, 'open')).orderBy(desc(deadLetterEvents.id)).limit(50),
    db.select().from(exportJobs).where(eq(exportJobs.status, 'failed')).limit(20),
    db.select().from(leadImportJobs).where(eq(leadImportJobs.status, 'failed')).limit(20),
    canViewBilling ? db.select().from(billingStatements).orderBy(desc(billingStatements.periodMonth)).limit(50) : Promise.resolve([]),
  ]);

  const todayIst = getDateKeyInTimezone(new Date(), 'Asia/Kolkata');
  const todaysCallsList = allCalls.filter((c) => getDateKeyInTimezone(c.startedAt, 'Asia/Kolkata') === todayIst);
  const todaysCalls = todaysCallsList.length;
  const todaysConnectedCalls = todaysCallsList.filter((c) => c.status === 'completed').length;

  const totalRevenueInr = allCalls.reduce((a, b) => a + Number(b.tenantChargeInr || 0), 0);
  const totalGstInr = allCalls.reduce((a, b) => a + Number(b.gstInr || 0), 0);
  const totalInternalCostInr = allCalls.reduce((a, b) => a + Number(b.internalCostInr || 0), 0);
  const totalMarginInr = allCalls.reduce((a, b) => a + Number(b.marginInr || 0), 0);
  const marginPct = totalRevenueInr > 0 ? Math.round((totalMarginInr / totalRevenueInr) * 1000) / 10 : 0;

  const tenantMap = new Map(allTenants.map((t) => [t.id, t]));
  const tenantBreakdown = allTenants.map((t) => {
    const tCalls = allCalls.filter((c) => c.tenantId === t.id);
    const tToday = tCalls.filter((c) => getDateKeyInTimezone(c.startedAt, t.timezone || 'Asia/Kolkata') === todayIst).length;
    const tActiveCamp = allCampaigns.filter((c) => c.tenantId === t.id && c.status === 'running').length;
    const tBillableSec = tCalls.reduce((a, b) => a + b.billableSec, 0);
    const rev = tCalls.reduce((a, b) => a + Number(b.tenantChargeInr || 0), 0);
    const cost = tCalls.reduce((a, b) => a + Number(b.internalCostInr || 0), 0);
    const margin = tCalls.reduce((a, b) => a + Number(b.marginInr || 0), 0);
    return {
      id: t.id,
      name: t.name,
      slug: t.slug,
      status: t.status,
      ratePerMinuteInr: Number(t.ratePerMinuteInr),
      billingPulseSec: t.billingPulseSec || 1,
      showUsageToTenant: t.showUsageToTenant,
      todaysCalls: tToday,
      totalCalls: tCalls.length,
      activeCampaigns: tActiveCamp,
      billableSec: tBillableSec,
      ...(canViewBilling
        ? {
            revenueInr: Math.round(rev * 100) / 100,
            internalCostInr: Math.round(cost * 100) / 100,
            marginInr: Math.round(margin * 100) / 100,
          }
        : {}),
    };
  });

  const providerHealth = allProviders.map((vp) => {
    const cfgs = allProviderConfigs.filter((c) => c.providerId === vp.id);
    const logs = recentSyncLogs.filter((l) => l.providerId === vp.id);
    const errCount = logs.filter((l) => l.status !== 'ok').length;
    const latestCheck = cfgs
      .map((c) => c.lastHealthCheckAt)
      .filter((d): d is Date => Boolean(d))
      .sort((a, b) => b.getTime() - a.getTime())[0];
    return {
      id: vp.id,
      code: vp.code,
      displayName: vp.displayName,
      kind: vp.kind,
      status: vp.status,
      assignedTenantsCount: cfgs.length,
      recentSyncTotal: logs.length,
      recentErrorCount: errCount,
      lastHealthStatus: cfgs[0]?.lastHealthStatus || vp.status,
      lastHealthCheckAt: latestCheck ? latestCheck.toISOString() : null,
    };
  });

  const recentFailedJobs = [
    ...openDlq.map((d) => ({
      kind: 'dlq' as const,
      id: d.id,
      tenantName: d.tenantId ? tenantMap.get(d.tenantId)?.name || `Tenant #${d.tenantId}` : 'Platform',
      queueOrJob: d.queueName,
      errorMessage: d.errorMessage,
      attempts: d.attempts,
      status: d.status,
      createdAt: d.createdAt,
    })),
    ...failedExports.map((e) => ({
      kind: 'export' as const,
      id: e.id,
      tenantName: tenantMap.get(e.tenantId)?.name || `Tenant #${e.tenantId}`,
      queueOrJob: `export:${e.format}`,
      errorMessage: e.errorMessage || 'Export failed',
      attempts: 1,
      status: e.status,
      createdAt: e.createdAt,
    })),
    ...failedImports.map((i) => ({
      kind: 'import' as const,
      id: i.id,
      tenantName: tenantMap.get(i.tenantId)?.name || `Tenant #${i.tenantId}`,
      queueOrJob: `lead_import:${i.filename}`,
      errorMessage: i.errorMessage || 'Import failed',
      attempts: 1,
      status: i.status,
      createdAt: i.createdAt,
    })),
  ];

  res.json({
    summary: {
      activeTenants: allTenants.filter((t) => t.status === 'active').length,
      suspendedTenants: allTenants.filter((t) => t.status === 'suspended').length,
      totalTenants: allTenants.length,
      todaysCalls,
      todaysConnectedCalls,
      totalCallsAllTime: allCalls.length,
      activeCampaigns: allCampaigns.filter((c) => c.status === 'running').length,
      totalCampaigns: allCampaigns.length,
      openDlqJobs: openDlq.length,
      failedJobsTotal: openDlq.length + failedExports.length + failedImports.length,
      revenueInr: canViewBilling ? Math.round(totalRevenueInr * 100) / 100 : null,
      gstInr: canViewBilling ? Math.round(totalGstInr * 100) / 100 : null,
      internalCostInr: canViewBilling ? Math.round(totalInternalCostInr * 100) / 100 : null,
      marginInr: canViewBilling ? Math.round(totalMarginInr * 100) / 100 : null,
      marginPct: canViewBilling ? marginPct : null,
    },
    providerHealth,
    tenantBreakdown,
    recentFailedJobs,
    monthlyStatements: statements.map((s) => ({
      ...s,
      tenantName: tenantMap.get(s.tenantId)?.name || `Tenant #${s.tenantId}`,
    })),
  });
});

apiRouter.post('/admin/billing/statements/:id/status', requireAuth, requireAdminAccess('view_billing'), async (req: AuthedRequest, res) => {
  const schema = z.object({ status: z.enum(['open', 'finalized', 'paid']) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const id = Number(req.params.id);
  const [updated] = await db
    .update(billingStatements)
    .set({ status: parsed.data.status })
    .where(eq(billingStatements.id, id))
    .returning();
  if (!updated) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  await auditFromRequest(req, {
    tenantId: updated.tenantId,
    action: 'BILLING_STATEMENT_STATUS_UPDATED',
    resourceType: 'billing_statement',
    resourceId: updated.statementNumber,
    after: { status: updated.status },
  });

  res.json({ statement: updated });
});

apiRouter.get('/admin/queues', requireAuth, requireAdminAccess('manage_partners'), async (_req, res) => {
  const [dispatchRows, importRows, exportRows, reclassRows, dlqRows] = await Promise.all([
    db
      .select({ status: campaignDispatchJobs.status, count: sql<number>`count(*)::int` })
      .from(campaignDispatchJobs)
      .groupBy(campaignDispatchJobs.status),
    db
      .select({ status: leadImportJobs.status, count: sql<number>`count(*)::int` })
      .from(leadImportJobs)
      .groupBy(leadImportJobs.status),
    db
      .select({ status: exportJobs.status, count: sql<number>`count(*)::int` })
      .from(exportJobs)
      .groupBy(exportJobs.status),
    db
      .select({ status: dispositionReclassJobs.status, count: sql<number>`count(*)::int` })
      .from(dispositionReclassJobs)
      .groupBy(dispositionReclassJobs.status),
    db
      .select({ status: deadLetterEvents.status, count: sql<number>`count(*)::int` })
      .from(deadLetterEvents)
      .groupBy(deadLetterEvents.status),
  ]);

  const toMap = (rows: Array<{ status: string; count: number }>) => {
    const out: Record<string, number> = {};
    for (const r of rows) out[r.status] = Number(r.count || 0);
    return out;
  };

  res.json({
    runtime: getQueueRuntimeInfo(),
    campaignDispatch: toMap(dispatchRows),
    leadImports: toMap(importRows),
    exports: toMap(exportRows),
    dispositionReclass: toMap(reclassRows),
    dlq: toMap(dlqRows),
    checkedAt: new Date().toISOString(),
  });
});

apiRouter.get('/admin/dlq', requireAuth, requireAdminAccess('manage_partners'), async (_req, res) => {
  const events = await db.select().from(deadLetterEvents).orderBy(desc(deadLetterEvents.id)).limit(100);
  res.json({ events });
});

apiRouter.post('/admin/dlq/:id/action', requireAuth, requireAdminAccess('manage_partners'), async (req: AuthedRequest, res) => {
  const schema = z.object({ action: z.enum(['replayed', 'dismissed']) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json(toWhiteLabelError('FC_VALIDATION_ERROR'));

  const id = Number(req.params.id);
  const [before] = await db.select().from(deadLetterEvents).where(eq(deadLetterEvents.id, id)).limit(1);
  if (!before) return res.status(404).json(toWhiteLabelError('FC_NOT_FOUND'));

  let replayedLeadId: number | null = null;
  if (parsed.data.action === 'replayed' && before.queueName === 'campaign_outbound_dial' && before.tenantId) {
    const payload = (before.payloadSanitized || {}) as { campaignId?: number; leadId?: number };
    if (payload.campaignId && payload.leadId) {
      replayedLeadId = payload.leadId;
      await db
        .update(leads)
        .set({ status: 'pending', updatedAt: new Date() })
        .where(and(eq(leads.id, payload.leadId), eq(leads.tenantId, before.tenantId)));

      await db
        .update(campaignDispatchJobs)
        .set({
          status: 'queued',
          attemptNumber: 1,
          lastError: 'Replayed from DLQ by Platform Admin',
          nextRunAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(campaignDispatchJobs.campaignId, payload.campaignId),
            eq(campaignDispatchJobs.leadId, payload.leadId),
            eq(campaignDispatchJobs.status, 'dlq')
          )
        );
    }
  }

  const [updated] = await db
    .update(deadLetterEvents)
    .set({ status: parsed.data.action })
    .where(eq(deadLetterEvents.id, id))
    .returning();

  await auditFromRequest(req, {
    tenantId: before.tenantId,
    action: `DLQ_EVENT_${parsed.data.action.toUpperCase()}`,
    resourceType: 'dead_letter_event',
    resourceId: id,
    before: { status: before.status },
    after: { status: updated.status, replayedLeadId },
  });

  res.json({ event: updated, replayedLeadId });
});

apiRouter.post('/admin/retention/run', requireAuth, requireAdminAccess('manage_tenants'), async (req: AuthedRequest, res) => {
  const allTenants = await db.select().from(tenants);
  let purgedCalls = 0;

  for (const t of allTenants) {
    const cutoff = new Date(Date.now() - t.retentionDays * 86400_000);
    const deleted = await db
      .delete(callLogs)
      .where(and(eq(callLogs.tenantId, t.id), lt(callLogs.createdAt, cutoff)))
      .returning({ id: callLogs.id });
    purgedCalls += deleted.length;
  }

  await auditFromRequest(req, {
    tenantId: null,
    action: 'RETENTION_PURGE_EXECUTED',
    resourceType: 'system',
    resourceId: 'retention_job',
    after: { purgedCalls },
  });

  res.json({ purgedCalls, executedAt: new Date().toISOString() });
});

// ---------------------------------------------------------------------------
// 12. Opaque Webhook Ingress (Zero partner identifiers in URL)
// ---------------------------------------------------------------------------
apiRouter.post(
  '/webhooks/v1/:opaqueToken',
  express.text({ type: '*/*' }),
  async (req, res) => {
    const startedMs = Date.now();
    let cfgRow: typeof tenantProviderConfigs.$inferSelect | undefined;
    try {
      const token = req.params.opaqueToken;
      const [cfg] = await db
        .select()
        .from(tenantProviderConfigs)
        .where(eq(tenantProviderConfigs.opaqueWebhookToken, token))
        .limit(1);

      if (!cfg) {
        return res.status(404).json({ ok: false });
      }
      cfgRow = cfg;

      const [provider] = await db
        .select()
        .from(voiceProviders)
        .where(eq(voiceProviders.id, cfg.providerId))
        .limit(1);

      if (provider) {
        registerPartnerAdapter(provider.code, provider.displayName);
      }

      const adapter = getVoiceAdapter(provider?.code || 'native_voicebot');
      const credentials = cfg.credentialsEnc
        ? JSON.parse(decryptField(cfg.credentialsEnc) || '{}')
        : {};
      const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
      const event = await adapter.handleWebhook(
        { tenantId: cfg.tenantId, credentials, engineConfig: cfg.engineConfigJson || {} },
        rawBody,
        req.headers as Record<string, string | undefined>
      );

      // Update or persist call log from webhook event
      const [existingCall] = await db
        .select()
        .from(callLogs)
        .where(and(eq(callLogs.tenantId, cfg.tenantId), eq(callLogs.externalCallRef, event.externalCallRef)))
        .limit(1);

      const transcriptText = event.transcript.map((t) => `${t.speaker}: ${t.text}`).join('\n');
      const evalOutcome = await evaluateDisposition(cfg.tenantId, {
        transcriptText,
        durationSec: event.durationSec,
        callStatus: event.status,
        providerDisposition: event.providerDisposition || undefined,
        extractedVars: event.extractedVars,
      });

      let targetCallId = existingCall?.id;
      if (existingCall) {
        await db
          .update(callLogs)
          .set({
            status: event.status,
            durationSec: event.durationSec || existingCall.durationSec,
            billableSec: event.durationSec || existingCall.billableSec,
            providerDisposition: event.providerDisposition ?? existingCall.providerDisposition,
            ...(existingCall.manualOverride
              ? {}
              : { disposition: evalOutcome.disposition, dispositionReason: evalOutcome.explanation }),
            extractedVarsJson: { ...(existingCall.extractedVarsJson || {}), ...(event.extractedVars || {}) },
            ...(event.transcript.length > 0 ? { transcriptEnc: encryptField(JSON.stringify(event.transcript)) } : {}),
            ...(event.costMetadata ? { costMetadataJson: event.costMetadata as unknown as Record<string, unknown> } : {}),
            endedAt: new Date(),
          })
          .where(eq(callLogs.id, existingCall.id));
      } else {
        const [tenant] = await db.select().from(tenants).where(eq(tenants.id, cfg.tenantId)).limit(1);
        const [agent] = await db
          .select()
          .from(agents)
          .where(eq(agents.tenantId, cfg.tenantId))
          .orderBy(asc(agents.id))
          .limit(1);

        if (tenant && agent) {
          const ratePerSec = Number(tenant.ratePerMinuteInr) / 60;
          const costPerSec = Number(tenant.internalCostPerMinuteInr) / 60;
          const gstPct = Number(tenant.gstPercent) / 100;
          const charge = event.durationSec * ratePerSec;
          const gstInr = charge * gstPct;
          const internalCost = event.costMetadata?.totalCostInr ?? event.durationSec * costPerSec;

          const [createdCall] = await db
            .insert(callLogs)
            .values({
              tenantId: cfg.tenantId,
              agentId: agent.id,
              providerId: cfg.providerId,
              direction: 'outbound',
              leadName: String(event.extractedVars.leadName || 'Inbound / Webhook Contact'),
              phoneE164Enc: encryptField('+910000000000'),
              phoneMasked: '+91 ••••• •••00',
              status: event.status,
              disposition: evalOutcome.disposition,
              providerDisposition: event.providerDisposition ?? null,
              dispositionReason: evalOutcome.explanation,
              durationSec: event.durationSec,
              billableSec: event.durationSec,
              extractedVarsJson: event.extractedVars,
              transcriptEnc: encryptField(JSON.stringify(event.transcript)),
              isTestCall: false,
              externalCallRef: event.externalCallRef,
              tenantChargeInr: charge.toFixed(4),
              gstInr: gstInr.toFixed(4),
              internalCostInr: internalCost.toFixed(4),
              marginInr: (charge - internalCost).toFixed(4),
              costMetadataJson: (event.costMetadata || {
                engine: provider?.code || 'native_voicebot',
                durationSec: event.durationSec,
                totalCostInr: Number(internalCost.toFixed(4)),
                currency: 'INR',
              }) as Record<string, unknown>,
              startedAt: new Date(Date.now() - event.durationSec * 1000),
              endedAt: new Date(),
            })
            .returning();
          targetCallId = createdCall.id;
        }
      }

      if (targetCallId && (event.transcript.length > 0 || event.recordingAudioBase64)) {
        try {
          const updates: Partial<typeof callLogs.$inferInsert> = {};
          if (event.recordingAudioBase64) {
            const rec = await archiveCallRecording({
              tenantId: cfg.tenantId,
              callId: targetCallId,
              audioBuffer: Buffer.from(event.recordingAudioBase64, 'base64'),
              mimeType: event.recordingMime || 'audio/wav',
            });
            updates.recordingStorageKey = rec.storageKey;
          }
          if (event.transcript.length > 0) {
            const tx = await archiveCallTranscript({
              tenantId: cfg.tenantId,
              callId: targetCallId,
              transcript: event.transcript,
            });
            updates.transcriptStorageKey = tx.storageKey;
          }
          if (Object.keys(updates).length > 0) {
            await db.update(callLogs).set(updates).where(eq(callLogs.id, targetCallId));
          }
        } catch {
          // Non-blocking media archive
        }
      }

      if (provider) {
        await db.insert(providerSyncLogs).values({
          tenantId: cfg.tenantId,
          providerId: provider.id,
          operation: 'webhook',
          status: 'ok',
          latencyMs: Math.max(1, Date.now() - startedMs),
          syncedCount: 1,
          detailsJson: { eventType: event.eventType, status: event.status },
        });
      }

      await recordAuditLog({
        tenantId: cfg.tenantId,
        action: 'WEBHOOK_INGESTED',
        resourceType: 'webhook',
        resourceId: event.externalCallRef,
        metadata: { status: event.status, durationSec: event.durationSec, callId: targetCallId || null },
      });

      res.json({ ok: true, received: event.eventType, callId: targetCallId || null });
    } catch (err) {
      if (cfgRow) {
        try {
          await db.insert(providerSyncLogs).values({
            tenantId: cfgRow.tenantId,
            providerId: cfgRow.providerId,
            operation: 'webhook',
            status: 'error',
            latencyMs: Math.max(1, Date.now() - startedMs),
            syncedCount: 0,
            errorMessage: err instanceof Error ? err.message.slice(0, 200) : 'Webhook verification failed',
          });
        } catch {
          // ignore
        }
      }
      res.status(400).json({ ok: false, ...toWhiteLabelError('FC_VALIDATION_ERROR', 'Webhook payload rejected.') });
    }
  }
);
