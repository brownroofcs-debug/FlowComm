import React, { useEffect, useState } from 'react';
import { Edit3, History, KeyRound, LogOut, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import { ApiError, useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
import { EditDrawer } from '../components/EditDrawer.tsx';
import { ConfirmActionModal, DependencyConflictState } from '../components/ConfirmActionModal.tsx';
import {
  resolveEffectivePermissions,
  TENANT_PERMISSIONS,
  TenantPermission,
} from '../../shared/permissions.ts';
import { formatDateTimeIst } from '../../shared/formatters.ts';

interface TeamMember {
  id: number;
  email: string;
  name: string;
  systemRole: string;
  presetRole: string;
  permissionsJson: Record<string, boolean>;
  totpEnabled: boolean;
  status: string;
}

interface SessionItem {
  id: number;
  authProvider: string;
  twoFactorVerified: boolean;
  ipAddress: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  revokedAt: string | null;
}

interface TenantAuditItem {
  id: number;
  occurredAt: string;
  actorEmail: string;
  actorRole: string;
  impersonatorActive: boolean;
  action: string;
  resourceType: string;
  resourceId: string;
  ipAddress: string;
  beforeSanitized: Record<string, unknown> | null;
  afterSanitized: Record<string, unknown> | null;
  metadataSanitized: Record<string, unknown>;
  prevHash: string;
}

const PERM_LABELS: Record<TenantPermission, string> = {
  upload_leads: 'Upload Leads',
  edit_leads: 'Edit Leads & Dispositions',
  start_pause_stop_campaigns: 'Start / Pause / Stop Campaigns',
  view_prompts: 'View Agent Prompts',
  view_reports: 'View Reports & Calls',
  download_reports: 'Download Exports',
  listen_recordings: 'Listen Recordings',
  read_transcripts: 'Read Transcripts',
  view_unmasked_phone: 'View Unmasked Phone PII',
  manage_users: 'Manage Team & Audit',
  view_billing: 'View Billing',
};

export const TeamSecurityView: React.FC = () => {
  const { apiFetch, profile, refreshProfile } = useAuth();
  const canManageUsers = Boolean(profile?.permissions.manage_users);

  const [members, setMembers] = useState<TeamMember[]>([]);
  const [auditLogs, setAuditLogs] = useState<TenantAuditItem[]>([]);
  const [auditActionFilter, setAuditActionFilter] = useState('');
  const [expandedAuditId, setExpandedAuditId] = useState<number | null>(null);

  const [invite, setInvite] = useState({
    email: '',
    name: '',
    systemRole: 'TENANT_USER',
    presetRole: 'CAMPAIGN_MANAGER',
  });

  // Workspace settings
  const [brandTitle, setBrandTitle] = useState(profile?.tenant.brandTitle || '');
  const [accentColor, setAccentColor] = useState(profile?.tenant.accentColor || '#3730A3');
  const [timezone, setTimezone] = useState(profile?.tenant.timezone || 'Asia/Kolkata');
  const [maskPhoneByDefault, setMaskPhoneByDefault] = useState(Boolean(profile?.tenant.maskPhoneByDefault ?? true));

  const [editMember, setEditMember] = useState<{
    id: number;
    email: string;
    name: string;
    systemRole: 'TENANT_ADMIN' | 'TENANT_USER';
    presetRole: 'CAMPAIGN_MANAGER' | 'ANALYST' | 'VIEWER';
    status: 'active' | 'disabled';
    permissionsJson: Record<string, boolean>;
  } | null>(null);
  const [savingMember, setSavingMember] = useState(false);
  const [memberDrawerErr, setMemberDrawerErr] = useState<string | null>(null);

  const [confirmMember, setConfirmMember] = useState<{
    member: TeamMember;
    conflict: DependencyConflictState | null;
    busy: 'archive' | 'delete' | null;
    error: string | null;
  } | null>(null);

  const [totpSetup, setTotpSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionItem[]>([]);

  useEffect(() => {
    if (profile) {
      setBrandTitle(profile.tenant.brandTitle || '');
      setAccentColor(profile.tenant.accentColor || '#3730A3');
      setTimezone(profile.tenant.timezone || 'Asia/Kolkata');
      setMaskPhoneByDefault(Boolean(profile.tenant.maskPhoneByDefault ?? true));
    }
  }, [
    profile?.tenant.id,
    profile?.tenant.brandTitle,
    profile?.tenant.accentColor,
    profile?.tenant.timezone,
    profile?.tenant.maskPhoneByDefault,
  ]);

  const load = async () => {
    const sRes = await apiFetch<{ sessions: SessionItem[] }>('/api/auth/sessions').catch(() => ({ sessions: [] }));
    setSessions(sRes.sessions);
    if (!canManageUsers) return;
    const [teamRes, auditRes] = await Promise.all([
      apiFetch<{ users: TeamMember[] }>('/api/team'),
      apiFetch<{ logs: TenantAuditItem[] }>(
        `/api/audit-logs${auditActionFilter ? `?action=${encodeURIComponent(auditActionFilter)}` : ''}`
      ).catch(() => ({ logs: [] })),
    ]);
    setMembers(teamRes.users);
    setAuditLogs(auditRes.logs);
  };

  useEffect(() => {
    void load();
  }, [canManageUsers, profile?.tenant.id, auditActionFilter]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    setMsg(null);
    try {
      const res = await apiFetch<{ inviteToken?: string }>('/api/team/invite', {
        method: 'POST',
        body: JSON.stringify(invite),
      });
      if (res.inviteToken) setInviteToken(res.inviteToken);
      setInvite({ email: '', name: '', systemRole: 'TENANT_USER', presetRole: 'CAMPAIGN_MANAGER' });
      setMsg('Workspace member invited and audited.');
      await load();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to invite user.');
    }
  };

  const updateMember = async (
    member: TeamMember,
    patch: {
      presetRole?: string;
      permissionsJson?: Record<string, boolean>;
      status?: 'active' | 'disabled';
    }
  ) => {
    setErrMsg(null);
    try {
      await apiFetch(`/api/team/${member.id}/permissions`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await load();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Permission update failed.');
    }
  };

  const togglePermission = async (member: TeamMember, perm: TenantPermission) => {
    const resolved = resolveEffectivePermissions(member.systemRole, member.presetRole, member.permissionsJson);
    const currentEffective = resolved[perm];
    const next = { ...(member.permissionsJson || {}), [perm]: !currentEffective };
    await updateMember(member, { permissionsJson: next });
  };

  const openMemberDrawer = (m: TeamMember) => {
    setMemberDrawerErr(null);
    setEditMember({
      id: m.id,
      email: m.email,
      name: m.name,
      systemRole: m.systemRole === 'TENANT_ADMIN' ? 'TENANT_ADMIN' : 'TENANT_USER',
      presetRole:
        m.presetRole === 'ANALYST' || m.presetRole === 'VIEWER' ? m.presetRole : 'CAMPAIGN_MANAGER',
      status: m.status === 'disabled' ? 'disabled' : 'active',
      permissionsJson: { ...(m.permissionsJson || {}) },
    });
  };

  const handleSaveMemberDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editMember) return;
    setSavingMember(true);
    setMemberDrawerErr(null);
    try {
      await apiFetch(`/api/team/${editMember.id}/permissions`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editMember.name.trim(),
          systemRole: editMember.systemRole,
          presetRole: editMember.presetRole,
          status: editMember.status,
          permissionsJson: editMember.permissionsJson,
        }),
      });
      setMsg(`Updated profile and permissions for ${editMember.name.trim()}.`);
      setEditMember(null);
      await load();
    } catch (err) {
      setMemberDrawerErr(err instanceof Error ? err.message : 'Unable to save member changes.');
    } finally {
      setSavingMember(false);
    }
  };

  const executeConfirmMemberAction = async (mode: 'archive' | 'delete') => {
    if (!confirmMember) return;
    setConfirmMember((prev) => (prev ? { ...prev, busy: mode, error: null } : null));
    try {
      const isForce = mode === 'delete' && confirmMember.conflict !== null;
      const qs = mode === 'archive' ? '?mode=archive' : isForce ? '?force=true' : '';
      await apiFetch(`/api/team/${confirmMember.member.id}${qs}`, { method: 'DELETE' });
      setMsg(
        mode === 'archive'
          ? `Member ${confirmMember.member.name} deactivated and active sessions revoked.`
          : `Member ${confirmMember.member.name} removed from workspace.`
      );
      setConfirmMember(null);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'FC_HAS_DEPENDENCIES') {
        const body = err.data || {};
        setConfirmMember((prev) =>
          prev
            ? {
                ...prev,
                busy: null,
                conflict: {
                  message: err.message,
                  canArchive: Boolean(body.canArchive ?? true),
                  allowForceDelete: Boolean(body.allowForceDelete),
                  dependencyCount: typeof body.dependencyCount === 'number' ? body.dependencyCount : undefined,
                },
              }
            : null
        );
        return;
      }
      setConfirmMember((prev) =>
        prev ? { ...prev, busy: null, error: err instanceof Error ? err.message : 'Unable to remove member.' } : null
      );
    }
  };

  const saveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    try {
      await apiFetch('/api/settings/tenant', {
        method: 'PATCH',
        body: JSON.stringify({ brandTitle, accentColor, timezone, maskPhoneByDefault }),
      });
      await refreshProfile();
      await load();
      setMsg('Workspace branding, timezone, and privacy settings updated.');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Unable to save workspace settings.');
    }
  };

  const startTotpSetup = async () => {
    const res = await apiFetch<{ secret: string; otpauthUri: string }>('/api/auth/totp/setup', {
      method: 'POST',
    });
    setTotpSetup(res);
  };

  const verifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    try {
      await apiFetch('/api/auth/totp/verify', {
        method: 'POST',
        body: JSON.stringify({ code: totpCode }),
      });
      setTotpSetup(null);
      setTotpCode('');
      await refreshProfile();
      await load();
      setMsg('Two-factor authenticator app verified and enabled.');
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'Invalid authenticator code.');
    }
  };

  const signOutEverywhere = async () => {
    await apiFetch('/api/auth/sign-out-everywhere', { method: 'POST' });
    setMsg('All active session versions invalidated.');
    await load();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
          Team Permissions &amp; Account Security
        </h1>
        <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
          Manage preset roles, 11 per-user permission overrides, TOTP 2FA, and workspace audit trail
        </p>
      </div>

      {msg && (
        <div
          className="rounded-md px-4 py-2.5 text-xs font-medium"
          style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
        >
          {msg}
        </div>
      )}

      {errMsg && (
        <div
          className="rounded-md px-4 py-2.5 text-xs font-medium"
          style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
        >
          {errMsg}
        </div>
      )}

      {/* Personal Security & TOTP 2FA */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <KeyRound className="h-4 w-4" style={{ color: 'var(--brand-primary)' }} />
              <span>Authenticator App (TOTP 2FA)</span>
            </div>
            <StatusLabel
              label={profile?.user.totpEnabled ? 'Enabled' : 'Not Configured'}
              tone={profile?.user.totpEnabled ? 'success' : 'warning'}
            />
          </div>

          <p className="text-xs text-[var(--text-secondary)]">
            Protect administrative actions and PII access with an RFC 6238 authenticator app (Google Authenticator / Authy).
          </p>

          {!profile?.user.totpEnabled && !totpSetup && (
            <button
              type="button"
              onClick={() => void startTotpSetup()}
              className="rounded-md px-3.5 py-2 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              Configure 2FA Secret
            </button>
          )}

          {totpSetup && (
            <form onSubmit={(e) => void verifyTotp(e)} className="space-y-3 rounded-md bg-[var(--bg-subtle)] p-4">
              <div className="text-xs text-[var(--text-primary)]">
                Add this secret key manually in your authenticator app:
              </div>
              <div className="font-mono text-xs font-semibold select-all text-[var(--text-primary)]">
                {totpSetup.secret}
              </div>
              <div className="flex gap-2">
                <input
                  required
                  maxLength={6}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="6-digit code"
                  className="w-36 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 font-mono text-xs"
                />
                <button
                  type="submit"
                  className="rounded-md px-3.5 py-1.5 text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--brand-accent)' }}
                >
                  Verify &amp; Enable
                </button>
              </div>
            </form>
          )}

          <div className="border-t border-[var(--border-subtle)] pt-3 flex items-center justify-between">
            <span className="text-xs text-[var(--text-secondary)]">
              Session Version: <span className="font-mono">v{profile?.user.sessionVersion}</span>
            </span>
            <button
              type="button"
              onClick={() => void signOutEverywhere()}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--status-danger-text)] hover:underline"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out Everywhere</span>
            </button>
          </div>

          {sessions.length > 0 && (
            <div className="border-t border-[var(--border-subtle)] pt-3 space-y-1.5">
              <div className="text-[11px] font-semibold text-[var(--text-primary)]">Recent Sessions</div>
              {sessions.slice(0, 4).map((s) => (
                <div key={s.id} className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                  <span className="font-mono">{s.authProvider} · {s.ipAddress}</span>
                  <span className="font-mono">
                    {s.revokedAt ? 'Revoked' : `Idle exp: ${formatDateTimeIst(s.idleExpiresAt)}`}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        {canManageUsers && (
          <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <ShieldCheck className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
              <span>Workspace Branding, Timezone &amp; Privacy Settings</span>
            </div>
            <form onSubmit={(e) => void saveBranding(e)} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Workspace Display Title
                  </label>
                  <input
                    required
                    value={brandTitle}
                    onChange={(e) => setBrandTitle(e.target.value)}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Workspace Timezone
                  </label>
                  <select
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                  >
                    <option value="Asia/Kolkata">Asia/Kolkata (IST · UTC+05:30)</option>
                    <option value="Asia/Dubai">Asia/Dubai (GST · UTC+04:00)</option>
                    <option value="Asia/Singapore">Asia/Singapore (SGT · UTC+08:00)</option>
                    <option value="Europe/London">Europe/London (GMT/BST)</option>
                    <option value="America/New_York">America/New_York (ET)</option>
                    <option value="UTC">UTC</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Primary Brand Accent (Semantic colors stay protected)
                </label>
                <div className="flex items-center gap-3">
                  <input
                    type="color"
                    value={accentColor}
                    onChange={(e) => setAccentColor(e.target.value)}
                    className="h-9 w-12 rounded border border-[var(--border-subtle)] bg-transparent"
                  />
                  <input
                    value={accentColor}
                    onChange={(e) => setAccentColor(e.target.value)}
                    className="w-32 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={maskPhoneByDefault}
                  onChange={(e) => setMaskPhoneByDefault(e.target.checked)}
                />
                <span>Mask customer phone numbers by default across directories and logs</span>
              </label>
              <button
                type="submit"
                className="rounded-md px-4 py-2 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                Save Workspace Settings
              </button>
            </form>
          </section>
        )}
      </div>

      {/* Team Members & Granular Permission Overrides */}
      {canManageUsers && (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <UserPlus className="h-4 w-4" style={{ color: 'var(--brand-primary)' }} />
            <span>Workspace Users &amp; Granular Permissions (11 Capabilities)</span>
          </div>

          <form onSubmit={(e) => void handleInvite(e)} className="grid grid-cols-1 gap-3 md:grid-cols-5">
            <input
              required
              type="email"
              value={invite.email}
              onChange={(e) => setInvite({ ...invite, email: e.target.value })}
              placeholder="colleague@company.in"
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
            />
            <input
              required
              value={invite.name}
              onChange={(e) => setInvite({ ...invite, name: e.target.value })}
              placeholder="Full Name"
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
            />
            <select
              value={invite.systemRole}
              onChange={(e) => setInvite({ ...invite, systemRole: e.target.value })}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
            >
              <option value="TENANT_USER">Tenant User</option>
              <option value="TENANT_ADMIN">Tenant Admin</option>
            </select>
            <select
              value={invite.presetRole}
              onChange={(e) => setInvite({ ...invite, presetRole: e.target.value })}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
            >
              <option value="CAMPAIGN_MANAGER">Campaign Manager</option>
              <option value="ANALYST">Analyst</option>
              <option value="VIEWER">Viewer</option>
            </select>
            <button
              type="submit"
              className="rounded-md px-3 py-2 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              Invite User
            </button>
          </form>

          {inviteToken && (
            <div
              className="rounded-md p-3 text-xs space-y-1"
              style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
            >
              <div className="font-semibold">One-Time Invitation Token &amp; Activation URL:</div>
              <div className="font-mono text-[11px] break-all select-all">{inviteToken}</div>
              <div className="font-mono text-[11px] break-all select-all">
                {`${window.location.origin}/?invite=${encodeURIComponent(inviteToken)}`}
              </div>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-2 font-medium">Member</th>
                  <th className="px-4 py-2 font-medium">Preset Role</th>
                  <th className="px-4 py-2 font-medium">Per-User Permission Toggles</th>
                  <th className="px-4 py-2 font-medium">Access</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {members.map((m) => {
                  const isTenantAdmin = m.systemRole === 'TENANT_ADMIN';
                  const resolved = resolveEffectivePermissions(m.systemRole, m.presetRole, m.permissionsJson);
                  return (
                    <tr key={m.id}>
                      <td className="px-4 py-3 align-top">
                        <div className="font-medium text-[var(--text-primary)]">{m.name}</div>
                        <div className="text-[11px] text-[var(--text-secondary)]">{m.email}</div>
                        <div className="mt-1 font-mono text-[10px] text-[var(--text-secondary)]">{m.systemRole}</div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        {isTenantAdmin ? (
                          <span className="font-mono text-[11px] text-[var(--text-secondary)]">Full Workspace Admin</span>
                        ) : (
                          <select
                            value={m.presetRole}
                            onChange={(e) => void updateMember(m, { presetRole: e.target.value })}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
                          >
                            <option value="CAMPAIGN_MANAGER">Campaign Manager</option>
                            <option value="ANALYST">Analyst</option>
                            <option value="VIEWER">Viewer</option>
                          </select>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          {TENANT_PERMISSIONS.map((perm) => {
                            const enabled = Boolean(resolved[perm]);
                            const hasOverride = typeof m.permissionsJson?.[perm] === 'boolean';
                            return (
                              <button
                                key={perm}
                                type="button"
                                disabled={isTenantAdmin}
                                title={
                                  isTenantAdmin
                                    ? 'Tenant Admin holds all workspace permissions'
                                    : `${PERM_LABELS[perm]} (${hasOverride ? 'explicit override' : 'preset default'})`
                                }
                                onClick={() => void togglePermission(m, perm)}
                                className="rounded border px-2 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-75"
                                style={{
                                  borderColor: enabled ? 'var(--brand-primary)' : 'var(--border-subtle)',
                                  backgroundColor: enabled ? 'var(--bg-subtle)' : 'transparent',
                                  color: enabled ? 'var(--brand-primary)' : 'var(--text-secondary)',
                                }}
                              >
                                {PERM_LABELS[perm]}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top space-y-1.5">
                        <StatusLabel label={m.status} />
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => openMemberDrawer(m)}
                            className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--brand-primary)] hover:bg-[var(--bg-subtle)]"
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>Edit</span>
                          </button>
                          {m.id !== profile?.user.id && (
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmMember({
                                  member: m,
                                  conflict: null,
                                  busy: null,
                                  error: null,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-danger-text)] hover:bg-[var(--bg-subtle)]"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>Remove</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Tenant-Scoped Immutable Audit Trail */}
      {canManageUsers && (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="border-b border-[var(--border-subtle)] px-5 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <History className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
              <span>Workspace Security Audit Log (Tenant-Scoped)</span>
            </div>
            <input
              value={auditActionFilter}
              onChange={(e) => setAuditActionFilter(e.target.value.toUpperCase())}
              placeholder="Filter action (e.g. USER_PERMISSIONS_UPDATED)"
              className="w-64 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-[11px]"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-2 font-medium">Timestamp (IST)</th>
                  <th className="px-4 py-2 font-medium">Actor &amp; Role</th>
                  <th className="px-4 py-2 font-medium">Action</th>
                  <th className="px-4 py-2 font-medium">Resource &amp; IP</th>
                  <th className="px-4 py-2 font-medium text-right">Sanitized Diff</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-xs text-[var(--text-secondary)]">
                      No matching audit events found for this workspace.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((l) => {
                    const expanded = expandedAuditId === l.id;
                    return (
                      <React.Fragment key={l.id}>
                        <tr>
                          <td className="px-4 py-2 font-mono text-[11px] text-[var(--text-secondary)] whitespace-nowrap">
                            {formatDateTimeIst(l.occurredAt)}
                          </td>
                          <td className="px-4 py-2">
                            <div className="text-[var(--text-primary)] font-medium">{l.actorEmail}</div>
                            <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                              {l.actorRole}
                              {l.impersonatorActive ? ' · Support Impersonation' : ''}
                            </div>
                          </td>
                          <td className="px-4 py-2 font-mono text-[11px] font-medium text-[var(--text-primary)]">
                            {l.action}
                          </td>
                          <td className="px-4 py-2 font-mono text-[11px] text-[var(--text-secondary)]">
                            <div>{l.resourceType}#{l.resourceId}</div>
                            <div className="text-[10px]">IP: {l.ipAddress}</div>
                          </td>
                          <td className="px-4 py-2 text-right">
                            <button
                              type="button"
                              onClick={() => setExpandedAuditId(expanded ? null : l.id)}
                              className="text-[11px] font-medium hover:underline"
                              style={{ color: 'var(--brand-primary)' }}
                            >
                              {expanded ? 'Hide Diff' : 'Inspect'}
                            </button>
                          </td>
                        </tr>
                        {expanded && (
                          <tr className="bg-[var(--bg-subtle)]/60">
                            <td colSpan={5} className="px-4 py-3">
                              <div className="grid grid-cols-1 gap-3 md:grid-cols-3 font-mono text-[10px]">
                                <div>
                                  <div className="font-semibold text-[var(--text-secondary)] mb-1">Before (Sanitized)</div>
                                  <pre className="rounded bg-[var(--bg-surface)] p-2 overflow-x-auto border border-[var(--border-subtle)]">
                                    {JSON.stringify(l.beforeSanitized || {}, null, 2)}
                                  </pre>
                                </div>
                                <div>
                                  <div className="font-semibold text-[var(--text-secondary)] mb-1">After (Sanitized)</div>
                                  <pre className="rounded bg-[var(--bg-surface)] p-2 overflow-x-auto border border-[var(--border-subtle)]">
                                    {JSON.stringify(l.afterSanitized || {}, null, 2)}
                                  </pre>
                                </div>
                                <div>
                                  <div className="font-semibold text-[var(--text-secondary)] mb-1">
                                    Hash: {l.prevHash.slice(0, 14)}...
                                  </div>
                                  <pre className="rounded bg-[var(--bg-surface)] p-2 overflow-x-auto border border-[var(--border-subtle)]">
                                    {JSON.stringify(l.metadataSanitized || {}, null, 2)}
                                  </pre>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <EditDrawer
        open={Boolean(editMember)}
        onClose={() => setEditMember(null)}
        title={editMember ? `Edit Team Member — ${editMember.name}` : 'Edit Team Member'}
        subtitle={editMember?.email}
        submitLabel="Save Member Changes"
        onSubmit={(e) => void handleSaveMemberDrawer(e)}
        saving={savingMember}
        error={memberDrawerErr}
      >
        {editMember && (
          <div className="space-y-4 text-xs">
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Display Name</label>
              <input
                required
                value={editMember.name}
                onChange={(e) => setEditMember({ ...editMember, name: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Workspace Role</label>
                <select
                  value={editMember.systemRole}
                  onChange={(e) =>
                    setEditMember({ ...editMember, systemRole: e.target.value as 'TENANT_ADMIN' | 'TENANT_USER' })
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <option value="TENANT_USER">Tenant User</option>
                  <option value="TENANT_ADMIN">Tenant Admin</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Preset Role</label>
                <select
                  disabled={editMember.systemRole === 'TENANT_ADMIN'}
                  value={editMember.presetRole}
                  onChange={(e) =>
                    setEditMember({
                      ...editMember,
                      presetRole: e.target.value as 'CAMPAIGN_MANAGER' | 'ANALYST' | 'VIEWER',
                    })
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs disabled:opacity-60"
                >
                  <option value="CAMPAIGN_MANAGER">Campaign Manager</option>
                  <option value="ANALYST">Analyst</option>
                  <option value="VIEWER">Viewer</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Account Status</label>
                <select
                  disabled={editMember.id === profile?.user.id}
                  value={editMember.status}
                  onChange={(e) =>
                    setEditMember({ ...editMember, status: e.target.value as 'active' | 'disabled' })
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs disabled:opacity-60"
                >
                  <option value="active">Active</option>
                  <option value="disabled">Disabled</option>
                </select>
              </div>
            </div>

            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
              <div className="font-semibold text-[var(--text-primary)]">Granular Capabilities</div>
              {editMember.systemRole === 'TENANT_ADMIN' ? (
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Tenant Admins automatically hold all 11 workspace capabilities.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {TENANT_PERMISSIONS.map((perm) => {
                    const resolved = resolveEffectivePermissions(
                      editMember.systemRole,
                      editMember.presetRole,
                      editMember.permissionsJson
                    );
                    const checked = Boolean(resolved[perm]);
                    return (
                      <label
                        key={perm}
                        className="flex items-center gap-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-2.5 py-2 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setEditMember({
                              ...editMember,
                              permissionsJson: {
                                ...editMember.permissionsJson,
                                [perm]: !checked,
                              },
                            })
                          }
                        />
                        <span>{PERM_LABELS[perm]}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </EditDrawer>

      <ConfirmActionModal
        open={Boolean(confirmMember)}
        onClose={() => setConfirmMember(null)}
        title={confirmMember ? `Deactivate or Remove "${confirmMember.member.name}"` : 'Remove Member'}
        description="Deactivating disables sign-in and revokes active sessions while preserving CERT-In audit history. Users without audit records can be deleted permanently."
        archiveLabel="Deactivate Account"
        confirmDeleteLabel="Delete Permanently"
        canArchive={confirmMember?.member.status !== 'disabled'}
        dependencyWarning={confirmMember?.conflict || null}
        busyAction={confirmMember?.busy || null}
        error={confirmMember?.error || null}
        onArchive={() => void executeConfirmMemberAction('archive')}
        onConfirmDelete={() => void executeConfirmMemberAction('delete')}
      />
    </div>
  );
};
