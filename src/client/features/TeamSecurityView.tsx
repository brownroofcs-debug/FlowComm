import React, { useEffect, useState } from 'react';
import { History, KeyRound, LogOut, ShieldCheck, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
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

  // Branding settings
  const [brandTitle, setBrandTitle] = useState(profile?.tenant.brandTitle || '');
  const [accentColor, setAccentColor] = useState(profile?.tenant.accentColor || '#3730A3');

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
    }
  }, [profile?.tenant.id, profile?.tenant.brandTitle, profile?.tenant.accentColor]);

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

  const saveBranding = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg(null);
    await apiFetch('/api/settings/tenant', {
      method: 'PATCH',
      body: JSON.stringify({ brandTitle, accentColor }),
    });
    await refreshProfile();
    await load();
    setMsg('Workspace branding updated.');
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
              <span>White-Label Workspace Branding</span>
            </div>
            <form onSubmit={(e) => void saveBranding(e)} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  Workspace Display Title
                </label>
                <input
                  value={brandTitle}
                  onChange={(e) => setBrandTitle(e.target.value)}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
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
              <button
                type="submit"
                className="rounded-md px-4 py-2 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                Apply Branding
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
                        {m.id !== profile?.user.id && (
                          <div>
                            <button
                              type="button"
                              onClick={() =>
                                void updateMember(m, {
                                  status: m.status === 'disabled' ? 'active' : 'disabled',
                                })
                              }
                              className="text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline"
                            >
                              {m.status === 'disabled' ? 'Reactivate' : 'Deactivate'}
                            </button>
                          </div>
                        )}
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
    </div>
  );
};
