import crypto from 'node:crypto';
import { and, desc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agentShareLinks,
  agents,
  callLogs,
  tenantThemes,
  tenants,
} from '../../db/schema.ts';
import { sanitizeStringForWhiteLabel } from '../../shared/error-codes.ts';
import { runPostCallExtractionAndWebhooks } from './agent-studio-runtime.ts';
import {
  encryptField,
  hashPassword,
  signChallengeToken,
  verifyChallengeToken,
  verifyPassword,
} from './crypto.ts';

export type ShareLinkStatus = 'active' | 'revoked' | 'expired' | 'limit_reached';

export interface PublicShareTheme {
  productName: string;
  logoUrl: string;
  faviconUrl: string;
  primaryColor: string;
  accentColor: string;
  darkPrimaryColor: string;
  darkAccentColor: string;
  defaultMode: string;
}

export interface LiveTranscriptTurn {
  speaker: 'agent' | 'customer';
  text: string;
  atSec: number;
}

export function generateShareToken(): string {
  return crypto.randomBytes(18).toString('base64url');
}

export function isSafePublicAssetUrl(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^data:image\/(?:png|jpeg|jpg|webp|x-icon|vnd\.microsoft\.icon);base64,/i.test(trimmed)) {
    return true;
  }
  return false;
}

export function getShareLinkStatus(link: typeof agentShareLinks.$inferSelect, now = new Date()): ShareLinkStatus {
  if (link.revokedAt) return 'revoked';
  if (link.expiresAt && link.expiresAt <= now) return 'expired';
  if (link.maxCalls !== null && link.usedCalls >= link.maxCalls) return 'limit_reached';
  return 'active';
}

export function serializeShareLinkForWorkspace(link: typeof agentShareLinks.$inferSelect) {
  const status = getShareLinkStatus(link);
  const remainingCalls =
    link.maxCalls === null ? null : Math.max(0, link.maxCalls - link.usedCalls);
  return {
    id: link.id,
    agentId: link.agentId,
    label: link.label,
    shareToken: link.shareToken,
    hasPasscode: Boolean(link.passcodeHash),
    maxCalls: link.maxCalls,
    usedCalls: link.usedCalls,
    remainingCalls,
    expiresAt: link.expiresAt,
    revokedAt: link.revokedAt,
    lastTestedAt: link.lastTestedAt,
    createdAt: link.createdAt,
    status,
  };
}

export function hashSharePasscode(passcode: string): string {
  return hashPassword(passcode.trim());
}

export function verifySharePasscode(passcode: string, storedHash: string): boolean {
  return verifyPassword(passcode.trim(), storedHash);
}

export function signShareUnlockToken(shareToken: string, linkId: number): string {
  return signChallengeToken({ scope: 'share_unlock', shareToken, linkId }, 1800);
}

export function verifyShareUnlockToken(unlockToken: string, shareToken: string, linkId: number): boolean {
  if (!unlockToken) return false;
  const decoded = verifyChallengeToken<{ scope?: string; shareToken?: string; linkId?: number }>(
    unlockToken
  );
  if (!decoded) return false;
  return decoded.scope === 'share_unlock' && decoded.shareToken === shareToken && decoded.linkId === linkId;
}

export function signLiveCallTicket(params: {
  shareToken: string;
  linkId: number;
  tenantId: number;
  agentId: number;
  callId: number;
}): string {
  return signChallengeToken(
    {
      scope: 'share_live_call',
      jti: crypto.randomBytes(12).toString('hex'),
      ...params,
    },
    300
  );
}

export function verifyLiveCallTicket(ticket: string) {
  const decoded = verifyChallengeToken<{
    scope?: string;
    jti?: string;
    shareToken?: string;
    linkId?: number;
    tenantId?: number;
    agentId?: number;
    callId?: number;
  }>(ticket);
  if (
    !decoded ||
    decoded.scope !== 'share_live_call' ||
    !decoded.jti ||
    !decoded.shareToken ||
    !decoded.linkId ||
    !decoded.tenantId ||
    !decoded.agentId ||
    !decoded.callId
  ) {
    return null;
  }
  return decoded as {
    scope: 'share_live_call';
    jti: string;
    shareToken: string;
    linkId: number;
    tenantId: number;
    agentId: number;
    callId: number;
    exp: number;
  };
}

export async function resolvePublicShareContext(shareToken: string) {
  const cleanToken = (shareToken || '').trim();
  if (!cleanToken || cleanToken.length > 120) {
    return { found: false as const, reason: 'not_found' as const };
  }

  const [link] = await db
    .select()
    .from(agentShareLinks)
    .where(eq(agentShareLinks.shareToken, cleanToken))
    .limit(1);

  if (!link) {
    return { found: false as const, reason: 'not_found' as const };
  }

  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, link.tenantId)).limit(1);
  if (!tenant || tenant.status === 'suspended') {
    return { found: false as const, reason: 'unavailable' as const };
  }

  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, link.agentId), eq(agents.tenantId, link.tenantId)))
    .limit(1);

  if (!agent) {
    return { found: false as const, reason: 'not_found' as const };
  }

  const [themeRow] = await db
    .select()
    .from(tenantThemes)
    .where(eq(tenantThemes.tenantId, tenant.id))
    .limit(1);

  const theme: PublicShareTheme = {
    productName: sanitizeStringForWhiteLabel(themeRow?.productName || tenant.brandTitle || 'Flow Comm'),
    logoUrl: isSafePublicAssetUrl(themeRow?.logoUrl || '') ? themeRow!.logoUrl : '',
    faviconUrl: isSafePublicAssetUrl(themeRow?.faviconUrl || '') ? themeRow!.faviconUrl : '',
    primaryColor: themeRow?.primaryColor || tenant.accentColor || '#3730A3',
    accentColor: themeRow?.accentColor || '#0D9488',
    darkPrimaryColor: themeRow?.darkPrimaryColor || '#6366F1',
    darkAccentColor: themeRow?.darkAccentColor || '#14B8A6',
    defaultMode: themeRow?.defaultMode || 'light',
  };

  const status = getShareLinkStatus(link);
  const remainingCalls =
    link.maxCalls === null ? null : Math.max(0, link.maxCalls - link.usedCalls);

  return {
    found: true as const,
    status,
    linkRow: link,
    tenantRow: tenant,
    agentRow: agent,
    publicPayload: {
      status,
      theme,
      agent: {
        name: sanitizeStringForWhiteLabel(agent.name),
        voiceLabel: sanitizeStringForWhiteLabel(agent.voiceLabel),
        language: sanitizeStringForWhiteLabel(agent.language),
        firstMessage: sanitizeStringForWhiteLabel(agent.firstMessage),
      },
      link: {
        label: sanitizeStringForWhiteLabel(link.label),
        requiresPasscode: Boolean(link.passcodeHash),
        maxCalls: link.maxCalls,
        usedCalls: link.usedCalls,
        remainingCalls,
        expiresAt: link.expiresAt,
      },
    },
  };
}

export async function reservePublicShareCallSession(params: {
  shareToken: string;
  unlockToken?: string;
  testerName?: string;
}) {
  const resolved = await resolvePublicShareContext(params.shareToken);
  if (!resolved.found) {
    return { ok: false as const, statusCode: 404, error: 'Share link not found or unavailable.' };
  }

  const { linkRow, agentRow, publicPayload } = resolved;
  if (linkRow.passcodeHash) {
    if (!params.unlockToken || !verifyShareUnlockToken(params.unlockToken, linkRow.shareToken, linkRow.id)) {
      return {
        ok: false as const,
        statusCode: 401,
        error: 'Passcode verification is required before starting a call.',
      };
    }
  }

  const now = new Date();
  const [updatedLink] = await db
    .update(agentShareLinks)
    .set({
      usedCalls: sql`${agentShareLinks.usedCalls} + 1`,
      lastTestedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(agentShareLinks.id, linkRow.id),
        isNull(agentShareLinks.revokedAt),
        or(isNull(agentShareLinks.expiresAt), gt(agentShareLinks.expiresAt, now)),
        or(isNull(agentShareLinks.maxCalls), lt(agentShareLinks.usedCalls, agentShareLinks.maxCalls))
      )
    )
    .returning();

  if (!updatedLink) {
    const freshStatus = getShareLinkStatus(linkRow, now);
    const msg =
      freshStatus === 'limit_reached'
        ? 'This shareable test link has reached its maximum call limit.'
        : freshStatus === 'expired'
        ? 'This shareable test link has expired.'
        : 'This shareable test link is no longer active.';
    return { ok: false as const, statusCode: 403, error: msg };
  }

  const cleanTesterName = (params.testerName || '').trim().slice(0, 80);
  const [createdCall] = await db
    .insert(callLogs)
    .values({
      tenantId: linkRow.tenantId,
      agentId: agentRow.id,
      direction: 'web_test',
      leadName: cleanTesterName ? `${cleanTesterName} (Shared Web Test)` : 'Shared Web Test Caller',
      phoneE164Enc: encryptField('+910000000000'),
      phoneMasked: 'Shared Web Link',
      status: 'in_progress',
      disposition: 'Test Call',
      durationSec: 0,
      billableSec: 0,
      transcriptEnc: encryptField('[]'),
      isTestCall: true,
      tenantChargeInr: '0.0000',
      gstInr: '0.0000',
      internalCostInr: '0.0000',
      marginInr: '0.0000',
      extractedVarsJson: {
        source: 'public_share_link',
        shareLinkId: linkRow.id,
        shareLinkLabel: linkRow.label,
        ...(cleanTesterName ? { testerName: cleanTesterName } : {}),
      },
      startedAt: now,
    })
    .returning({ id: callLogs.id });

  const wsTicket = signLiveCallTicket({
    shareToken: linkRow.shareToken,
    linkId: linkRow.id,
    tenantId: linkRow.tenantId,
    agentId: agentRow.id,
    callId: createdCall.id,
  });

  const remainingCalls =
    updatedLink.maxCalls === null ? null : Math.max(0, updatedLink.maxCalls - updatedLink.usedCalls);

  return {
    ok: true as const,
    callId: createdCall.id,
    wsTicket,
    agent: publicPayload.agent,
    remainingCalls,
    usedCalls: updatedLink.usedCalls,
    maxCalls: updatedLink.maxCalls,
  };
}

export async function finalizePublicShareCallLog(params: {
  callId: number;
  tenantId: number;
  transcript: LiveTranscriptTurn[];
  durationSec: number;
  recordingAudioBase64?: string;
  recordingMime?: string;
}) {
  const sanitizedTurns: LiveTranscriptTurn[] = params.transcript
    .filter((t) => t.text && t.text.trim())
    .slice(0, 250)
    .map((t) => ({
      speaker: t.speaker === 'agent' ? 'agent' : 'customer',
      text: sanitizeStringForWhiteLabel(t.text.trim()),
      atSec: Math.max(0, Math.round(t.atSec)),
    }));

  const safeDuration = Math.max(0, Math.round(params.durationSec));
  const safeAudioB64 =
    typeof params.recordingAudioBase64 === 'string' && params.recordingAudioBase64.length > 0
      ? params.recordingAudioBase64.slice(0, 6_000_000)
      : undefined;

  const [updatedCall] = await db
    .update(callLogs)
    .set({
      status: 'completed',
      disposition: 'Test Call',
      durationSec: safeDuration,
      billableSec: 0,
      transcriptEnc: encryptField(JSON.stringify(sanitizedTurns)),
      ...(safeAudioB64
        ? {
            recordingAudioBase64: safeAudioB64,
            recordingMime: params.recordingMime || 'audio/wav',
          }
        : {}),
      isTestCall: true,
      tenantChargeInr: '0.0000',
      gstInr: '0.0000',
      internalCostInr: '0.0000',
      marginInr: '0.0000',
      endedAt: new Date(),
    })
    .where(
      and(
        eq(callLogs.id, params.callId),
        eq(callLogs.tenantId, params.tenantId),
        eq(callLogs.isTestCall, true),
        eq(callLogs.direction, 'web_test')
      )
    )
    .returning({ agentId: callLogs.agentId, leadName: callLogs.leadName });

  if (updatedCall && sanitizedTurns.length > 0) {
    const [agentRow] = await db
      .select({
        name: agents.name,
        postCallExtractionJson: agents.postCallExtractionJson,
        actionsConfigJson: agents.actionsConfigJson,
      })
      .from(agents)
      .where(and(eq(agents.id, updatedCall.agentId), eq(agents.tenantId, params.tenantId)))
      .limit(1);

    if (agentRow) {
      await runPostCallExtractionAndWebhooks({
        callId: params.callId,
        tenantId: params.tenantId,
        agentName: agentRow.name,
        postCallExtractionRaw: agentRow.postCallExtractionJson,
        actionsConfigRaw: agentRow.actionsConfigJson,
        transcript: sanitizedTurns,
        leadName: updatedCall.leadName,
        disposition: 'Test Call',
        durationSec: safeDuration,
      }).catch(() => {});
    }
  }
}

export async function savePublicShareCallFeedback(params: {
  shareToken: string;
  callId: number;
  testerName?: string;
  rating?: number;
  comment?: string;
}) {
  const resolved = await resolvePublicShareContext(params.shareToken);
  if (!resolved.found) {
    return { ok: false as const, statusCode: 404, error: 'Share link not found.' };
  }

  const { linkRow } = resolved;
  const [existing] = await db
    .select()
    .from(callLogs)
    .where(
      and(
        eq(callLogs.id, params.callId),
        eq(callLogs.tenantId, linkRow.tenantId),
        eq(callLogs.agentId, linkRow.agentId),
        eq(callLogs.isTestCall, true),
        eq(callLogs.direction, 'web_test')
      )
    )
    .limit(1);

  if (!existing) {
    return { ok: false as const, statusCode: 404, error: 'Test call session not found.' };
  }

  const prevVars = existing.extractedVarsJson || {};
  if (Number(prevVars.shareLinkId) !== linkRow.id) {
    return { ok: false as const, statusCode: 403, error: 'Call does not belong to this share link.' };
  }

  const cleanName = (params.testerName || '').trim().slice(0, 80);
  const cleanComment = sanitizeStringForWhiteLabel((params.comment || '').trim().slice(0, 600));
  const safeRating =
    typeof params.rating === 'number' && params.rating >= 1 && params.rating <= 5
      ? Math.round(params.rating)
      : undefined;

  const nextVars: Record<string, unknown> = {
    ...prevVars,
    ...(cleanName ? { testerName: cleanName } : {}),
    ...(safeRating !== undefined ? { testerRating: safeRating } : {}),
    ...(cleanComment ? { testerFeedback: cleanComment } : {}),
    feedbackSubmittedAt: new Date().toISOString(),
  };

  await db
    .update(callLogs)
    .set({
      ...(cleanName ? { leadName: `${cleanName} (Shared Web Test)` } : {}),
      extractedVarsJson: nextVars,
    })
    .where(eq(callLogs.id, existing.id));

  return { ok: true as const };
}
