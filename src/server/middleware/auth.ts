import { NextFunction, Request, Response } from 'express';
import { and, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  impersonationSessions,
  sessions,
  tenantThemes,
  tenants,
  userPermissions,
  users,
} from '../../db/schema.ts';
import { adminAuth } from '../../lib/firebase-admin.ts';
import { toWhiteLabelError } from '../../shared/error-codes.ts';
import {
  PlatformPermission,
  resolveEffectivePermissions,
  resolvePlatformPermissions,
  TenantPermission,
} from '../../shared/permissions.ts';
import { ensurePlatformSeeded } from '../lib/bootstrap.ts';
import { hashOpaqueToken } from '../lib/crypto.ts';
import { logError } from '../lib/logger.ts';

export const IDLE_TIMEOUT_MINUTES = Math.max(5, Number(process.env.SESSION_IDLE_MINUTES || 30));
export const ABSOLUTE_TIMEOUT_HOURS = Math.max(1, Number(process.env.SESSION_ABSOLUTE_HOURS || 12));

export interface AuthContext {
  user: typeof users.$inferSelect;
  effectiveTenantId: number;
  tenant: typeof tenants.$inferSelect;
  theme: typeof tenantThemes.$inferSelect | null;
  sessionId: number | null;
  effectivePermissions: Record<TenantPermission, boolean>;
  platformPermissions: Record<PlatformPermission, boolean>;
  impersonation: {
    active: boolean;
    sessionId?: number;
    actorUserId?: number;
    reason?: string;
  };
}

export interface AuthedRequest extends Request {
  auth?: AuthContext;
}

export async function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED'));
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED'));
  }

  try {
    await ensurePlatformSeeded();

    let user: typeof users.$inferSelect | undefined;
    let sessionId: number | null = null;

    if (token.startsWith('fc_sess_')) {
      const tokenHash = hashOpaqueToken(token);
      const [sess] = await db
        .select()
        .from(sessions)
        .where(eq(sessions.tokenHash, tokenHash))
        .limit(1);

      if (!sess || sess.revokedAt) {
        return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED', 'Session revoked or invalid. Please sign in again.'));
      }

      const now = new Date();
      if (sess.idleExpiresAt <= now || sess.absoluteExpiresAt <= now) {
        await db
          .update(sessions)
          .set({ revokedAt: now, updatedAt: now })
          .where(eq(sessions.id, sess.id));
        return res.status(401).json(
          toWhiteLabelError('FC_AUTH_REQUIRED', 'Session timed out due to inactivity or max duration. Please sign in again.')
        );
      }

      const [foundUser] = await db.select().from(users).where(eq(users.id, sess.userId)).limit(1);
      if (!foundUser) {
        return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED'));
      }
      if (foundUser.totpEnabled && !sess.twoFactorVerified) {
        return res.status(401).json(toWhiteLabelError('FC_TOTP_REQUIRED'));
      }

      // Slide idle timeout window on valid activity
      const nextIdle = new Date(now.getTime() + IDLE_TIMEOUT_MINUTES * 60_000);
      await db
        .update(sessions)
        .set({ lastActivityAt: now, idleExpiresAt: nextIdle, updatedAt: now })
        .where(eq(sessions.id, sess.id));

      user = foundUser;
      sessionId = sess.id;
    } else {
      const decoded = await adminAuth.verifyIdToken(token);
      const email = (decoded.email || `${decoded.uid}@flowcomm.local`).toLowerCase();
      const displayName = decoded.name || email.split('@')[0];

      const [byUid] = await db.select().from(users).where(eq(users.uid, decoded.uid)).limit(1);
      user = byUid;

      if (!user) {
        const [byEmail] = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (byEmail) {
          const [updated] = await db
            .update(users)
            .set({ uid: decoded.uid, name: displayName, status: 'active', lastLoginAt: new Date(), updatedAt: new Date() })
            .where(eq(users.id, byEmail.id))
            .returning();
          user = updated;
        } else {
          // First active owner authenticating via Firebase becomes SUPER_ADMIN if no claimed Super Admin exists yet
          const activeSuper = await db
            .select({ id: users.id })
            .from(users)
            .where(and(eq(users.systemRole, 'SUPER_ADMIN'), isNotNull(users.lastLoginAt)))
            .limit(1);

          const [defaultTenant] = await db.select().from(tenants).limit(1);
          const systemRole = activeSuper.length === 0 ? 'SUPER_ADMIN' : 'TENANT_USER';
          const presetRole = activeSuper.length === 0 ? 'CAMPAIGN_MANAGER' : 'VIEWER';

          const [created] = await db
            .insert(users)
            .values({
              uid: decoded.uid,
              email,
              name: displayName,
              systemRole,
              tenantId: defaultTenant?.id ?? null,
              presetRole,
              authProvider: 'firebase_google',
              status: 'active',
              lastLoginAt: new Date(),
            })
            .onConflictDoUpdate({
              target: users.uid,
              set: { lastLoginAt: new Date(), updatedAt: new Date() },
            })
            .returning();
          user = created;
        }
      } else {
        await db
          .update(users)
          .set({ lastLoginAt: new Date(), updatedAt: new Date() })
          .where(eq(users.id, user.id));
      }
    }

    if (user.status === 'disabled') {
      return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN', 'This account has been deactivated.'));
    }
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      return res.status(423).json(toWhiteLabelError('FC_ACCOUNT_LOCKED'));
    }

    const platformPermissions = resolvePlatformPermissions(
      user.systemRole,
      user.platformPermissionsJson
    );

    // Check active audited impersonation session for Super/Platform Admins
    let effectiveTenantId = user.tenantId || 0;
    let impersonation: AuthContext['impersonation'] = { active: false };

    if (user.systemRole === 'SUPER_ADMIN' || user.systemRole === 'PLATFORM_ADMIN') {
      const [activeImp] = await db
        .select()
        .from(impersonationSessions)
        .where(
          and(
            eq(impersonationSessions.actorUserId, user.id),
            isNull(impersonationSessions.endedAt),
            gt(impersonationSessions.expiresAt, new Date())
          )
        )
        .limit(1);

      if (activeImp) {
        effectiveTenantId = activeImp.targetTenantId;
        impersonation = {
          active: true,
          sessionId: activeImp.id,
          actorUserId: user.id,
          reason: activeImp.reason,
        };
      } else if (req.headers['x-active-tenant-id'] && user.systemRole === 'SUPER_ADMIN') {
        const requestedTid = Number(req.headers['x-active-tenant-id']);
        if (Number.isInteger(requestedTid) && requestedTid > 0) {
          effectiveTenantId = requestedTid;
        }
      }
    }

    let [tenant] = effectiveTenantId
      ? await db.select().from(tenants).where(eq(tenants.id, effectiveTenantId)).limit(1)
      : [];

    if (!tenant) {
      [tenant] = await db.select().from(tenants).limit(1);
      effectiveTenantId = tenant?.id || 1;
    }

    if (
      tenant &&
      tenant.status === 'suspended' &&
      user.systemRole !== 'SUPER_ADMIN' &&
      user.systemRole !== 'PLATFORM_ADMIN'
    ) {
      return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN', 'This workspace is currently unavailable.'));
    }

    const [theme] = await db
      .select()
      .from(tenantThemes)
      .where(eq(tenantThemes.tenantId, effectiveTenantId))
      .limit(1);

    // Merge user_permissions rows with permissionsJson
    const relPerms = await db
      .select()
      .from(userPermissions)
      .where(eq(userPermissions.userId, user.id));
    const mergedOverrides: Record<string, boolean> = { ...(user.permissionsJson || {}) };
    for (const rp of relPerms) {
      mergedOverrides[rp.permissionCode] = rp.allowed;
    }

    const effectivePermissions = resolveEffectivePermissions(
      user.systemRole,
      user.presetRole,
      mergedOverrides
    );

    req.auth = {
      user,
      effectiveTenantId,
      tenant,
      theme: theme ?? null,
      sessionId,
      effectivePermissions,
      platformPermissions,
      impersonation,
    };

    next();
  } catch (err) {
    logError('auth_verification_error', err);
    return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED'));
  }
}

export function requireTenantPermission(permission: TenantPermission) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED'));
    }
    if (!req.auth.effectivePermissions[permission]) {
      return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN'));
    }
    next();
  };
}

export function requireAdminAccess(platformPerm?: PlatformPermission) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.auth) {
      return res.status(401).json(toWhiteLabelError('FC_AUTH_REQUIRED'));
    }
    const role = req.auth.user.systemRole;
    if (role !== 'SUPER_ADMIN' && role !== 'PLATFORM_ADMIN') {
      return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN'));
    }
    if (platformPerm && !req.auth.platformPermissions[platformPerm]) {
      return res.status(403).json(toWhiteLabelError('FC_FORBIDDEN'));
    }
    next();
  };
}
