import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  Cpu,
  Edit3,
  ExternalLink,
  Globe,
  Palette,
  Plus,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { isSafeMediaUrl, useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
import { formatDateTimeIst } from '../../shared/formatters.ts';
import { PLATFORM_PERMISSIONS } from '../../shared/permissions.ts';

interface TenantDomainItem {
  id: number;
  tenantId: number;
  hostname: string;
  isPrimary: boolean;
  verified: boolean;
  status: string;
}

interface TenantThemeItem {
  productName: string;
  logoUrl: string;
  faviconUrl: string;
  primaryColor: string;
  accentColor: string;
  darkPrimaryColor: string;
  darkAccentColor: string;
  defaultMode: 'light' | 'dark';
}

interface AdminTenant {
  id: number;
  slug: string;
  name: string;
  brandTitle: string;
  accentColor: string;
  timezone: string;
  maskPhoneByDefault: boolean;
  retentionDays: number;
  ratePerMinuteInr: string;
  billingPulseSec: number;
  internalCostPerMinuteInr: string;
  showUsageToTenant: boolean;
  status: string;
  domains: TenantDomainItem[];
  theme: TenantThemeItem | null;
  userCount: number;
  adminEmail: string | null;
}

interface DriverOption {
  code: string;
  label: string;
}

interface PartnersData {
  providers: Array<{
    id: number;
    code: string;
    displayName: string;
    kind: string;
    status: string;
    capabilitiesJson: Record<string, unknown>;
  }>;
  driverCatalog: {
    stt: DriverOption[];
    llm: DriverOption[];
    tts: DriverOption[];
  };
  mappings: Array<{
    id: number;
    tenantId: number;
    tenantName: string;
    providerId: number;
    opaqueWebhookToken: string;
    engineConfigJson: Record<string, string>;
    rateLimitPerSec: number;
    lastHealthStatus: string | null;
  }>;
}

interface PlatformAdminItem {
  id: number;
  email: string;
  name: string;
  systemRole: string;
  platformPermissionsJson: Record<string, boolean>;
  totpEnabled: boolean;
  status: string;
}

interface AuditItem {
  id: number;
  occurredAt: string;
  actorEmail: string;
  actorRole: string;
  impersonatorEmail: string | null;
  tenantId: number | null;
  tenantName: string;
  action: string;
  resourceType: string;
  resourceId: string;
  ipAddress: string;
  userAgent: string;
  beforeSanitized: Record<string, unknown> | null;
  afterSanitized: Record<string, unknown> | null;
  metadataSanitized: Record<string, unknown>;
  prevHash: string;
}

interface DlqItem {
  id: number;
  queueName: string;
  errorMessage: string;
  attempts: number;
  status: string;
}

interface TenantFormState {
  mode: 'create' | 'edit';
  tenantId: number | null;
  name: string;
  brandTitle: string;
  timezone: string;
  retentionDays: number;
  ratePerMinuteInr: string;
  billingPulseSec: number;
  internalCostPerMinuteInr: string;
  status: 'active' | 'suspended';
  providerCode: string;
  productName: string;
  logoUrl: string;
  faviconUrl: string;
  primaryColor: string;
  accentColor: string;
  darkPrimaryColor: string;
  darkAccentColor: string;
  defaultMode: 'light' | 'dark';
  newDomainHost: string;
  newDomainPrimary: boolean;
  inviteAdminEmail: string;
  inviteAdminName: string;
  domains: TenantDomainItem[];
}

const EMPTY_FORM: TenantFormState = {
  mode: 'create',
  tenantId: null,
  name: '',
  brandTitle: '',
  timezone: 'Asia/Kolkata',
  retentionDays: 180,
  ratePerMinuteInr: '3.3000',
  billingPulseSec: 1,
  internalCostPerMinuteInr: '1.4500',
  status: 'active',
  providerCode: 'native_voicebot',
  productName: '',
  logoUrl: '',
  faviconUrl: '',
  primaryColor: '#3730A3',
  accentColor: '#0D9488',
  darkPrimaryColor: '#6366F1',
  darkAccentColor: '#14B8A6',
  defaultMode: 'light',
  newDomainHost: '',
  newDomainPrimary: true,
  inviteAdminEmail: '',
  inviteAdminName: '',
  domains: [],
};

export const AdminConsoleView: React.FC = () => {
  const { apiFetch, refreshProfile, profile } = useAuth();
  const isSuperAdmin = profile?.user.systemRole === 'SUPER_ADMIN';
  const canManageTenants = Boolean(profile?.platformPermissions.manage_tenants);
  const canManagePartners = Boolean(profile?.platformPermissions.manage_partners);
  const canViewAudit = Boolean(profile?.platformPermissions.view_audit_logs);
  const canImpersonate = Boolean(profile?.platformPermissions.impersonate_tenant);

  const initialTab = canManageTenants
    ? 'tenants'
    : canManagePartners
    ? 'partners'
    : canViewAudit
    ? 'audit'
    : 'tenants';

  const [subTab, setSubTab] = useState<'tenants' | 'partners' | 'admins' | 'audit' | 'dlq'>(initialTab);
  const [tenants, setTenants] = useState<AdminTenant[]>([]);
  const [partners, setPartners] = useState<PartnersData | null>(null);
  const [platformAdmins, setPlatformAdmins] = useState<PlatformAdminItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditItem[]>([]);
  const [auditTenantFilter, setAuditTenantFilter] = useState<string>('');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('');
  const [expandedAuditId, setExpandedAuditId] = useState<number | null>(null);
  const [dlq, setDlq] = useState<DlqItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [issuedInviteToken, setIssuedInviteToken] = useState<string | null>(null);
  const [issuedAdminToken, setIssuedAdminToken] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [tenantForm, setTenantForm] = useState<TenantFormState>(EMPTY_FORM);
  const [previewDark, setPreviewDark] = useState(false);
  const [savingTenant, setSavingTenant] = useState(false);

  const [mapForm, setMapForm] = useState({
    tenantId: 1,
    providerCode: 'native_voicebot',
    sttDriver: '',
    llmDriver: '',
    ttsDriver: '',
    telephonyDriver: 'webrtc',
  });

  const [adminInvite, setAdminInvite] = useState({
    email: '',
    name: '',
    perms: {
      manage_tenants: true,
      manage_partners: false,
      view_billing: true,
      view_audit_logs: true,
      impersonate_tenant: false,
    } as Record<string, boolean>,
  });

  const [healthOut, setHealthOut] = useState<string | null>(null);

  const loadAuditLogs = async (tid = auditTenantFilter, act = auditActionFilter) => {
    if (!canViewAudit) return;
    const qs = new URLSearchParams();
    if (tid) qs.set('tenantId', tid);
    if (act) qs.set('action', act);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const aRes = await apiFetch<{ logs: AuditItem[] }>(`/api/admin/audit-logs${suffix}`).catch(() => ({ logs: [] }));
    setAuditLogs(aRes.logs);
  };

  const load = async () => {
    const [tRes, pRes, dRes, paRes] = await Promise.all([
      canManageTenants
        ? apiFetch<{ tenants: AdminTenant[] }>('/api/admin/tenants').catch(() => ({ tenants: [] }))
        : Promise.resolve({ tenants: [] }),
      canManagePartners
        ? apiFetch<PartnersData>('/api/admin/partners').catch(() => null)
        : Promise.resolve(null),
      canManagePartners
        ? apiFetch<{ events: DlqItem[] }>('/api/admin/dlq').catch(() => ({ events: [] }))
        : Promise.resolve({ events: [] }),
      isSuperAdmin
        ? apiFetch<{ admins: PlatformAdminItem[] }>('/api/admin/platform-admins').catch(() => ({ admins: [] }))
        : Promise.resolve({ admins: [] }),
    ]);
    setTenants(tRes.tenants);
    setPartners(pRes);
    if (pRes?.driverCatalog) {
      setMapForm((prev) => ({
        ...prev,
        sttDriver: prev.sttDriver || pRes.driverCatalog.stt[0]?.code || '',
        llmDriver: prev.llmDriver || pRes.driverCatalog.llm[0]?.code || '',
        ttsDriver: prev.ttsDriver || pRes.driverCatalog.tts[0]?.code || '',
      }));
    }
    setDlq(dRes.events);
    setPlatformAdmins(paRes.admins);
    await loadAuditLogs();
  };

  useEffect(() => {
    void load();
  }, [isSuperAdmin, canManageTenants, canManagePartners, canViewAudit]);

  useEffect(() => {
    void loadAuditLogs();
  }, [auditTenantFilter, auditActionFilter]);

  const openCreateModal = () => {
    setIssuedInviteToken(null);
    setPreviewDark(false);
    setTenantForm({
      ...EMPTY_FORM,
      providerCode: partners?.providers[0]?.code || 'native_voicebot',
    });
    setModalOpen(true);
  };

  const openEditModal = (t: AdminTenant) => {
    setIssuedInviteToken(null);
    setPreviewDark(t.theme?.defaultMode === 'dark');
    setTenantForm({
      mode: 'edit',
      tenantId: t.id,
      name: t.name,
      brandTitle: t.brandTitle,
      timezone: t.timezone || 'Asia/Kolkata',
      retentionDays: t.retentionDays,
      ratePerMinuteInr: t.ratePerMinuteInr,
      billingPulseSec: t.billingPulseSec || 1,
      internalCostPerMinuteInr: t.internalCostPerMinuteInr,
      status: t.status === 'suspended' ? 'suspended' : 'active',
      providerCode: partners?.providers[0]?.code || 'native_voicebot',
      productName: t.theme?.productName || t.brandTitle,
      logoUrl: t.theme?.logoUrl || '',
      faviconUrl: t.theme?.faviconUrl || '',
      primaryColor: t.theme?.primaryColor || t.accentColor || '#3730A3',
      accentColor: t.theme?.accentColor || '#0D9488',
      darkPrimaryColor: t.theme?.darkPrimaryColor || '#6366F1',
      darkAccentColor: t.theme?.darkAccentColor || '#14B8A6',
      defaultMode: t.theme?.defaultMode === 'dark' ? 'dark' : 'light',
      newDomainHost: '',
      newDomainPrimary: t.domains.length === 0,
      inviteAdminEmail: t.adminEmail || '',
      inviteAdminName: '',
      domains: t.domains || [],
    });
    setModalOpen(true);
  };

  const handleSaveTenantModal = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingTenant(true);
    try {
      if (tenantForm.mode === 'create') {
        const res = await apiFetch<{ tenant: AdminTenant; firstAdminInviteToken: string | null }>(
          '/api/admin/tenants',
          {
            method: 'POST',
            body: JSON.stringify({
              name: tenantForm.name,
              brandTitle: tenantForm.brandTitle || tenantForm.productName,
              primaryColor: tenantForm.primaryColor,
              accentColor: tenantForm.accentColor,
              darkPrimaryColor: tenantForm.darkPrimaryColor,
              darkAccentColor: tenantForm.darkAccentColor,
              defaultMode: tenantForm.defaultMode,
              logoUrl: tenantForm.logoUrl,
              faviconUrl: tenantForm.faviconUrl,
              timezone: tenantForm.timezone,
              retentionDays: tenantForm.retentionDays,
              ratePerMinuteInr: tenantForm.ratePerMinuteInr,
              billingPulseSec: tenantForm.billingPulseSec,
              internalCostPerMinuteInr: tenantForm.internalCostPerMinuteInr,
              providerCode: tenantForm.providerCode,
              domainHostname: tenantForm.newDomainHost.trim() || undefined,
              inviteAdminEmail: tenantForm.inviteAdminEmail.trim() || '',
              inviteAdminName: tenantForm.inviteAdminName.trim() || undefined,
            }),
          }
        );
        if (res.firstAdminInviteToken) {
          setIssuedInviteToken(res.firstAdminInviteToken);
        } else {
          setModalOpen(false);
        }
        setNotice(`Tenant "${res.tenant.name}" provisioned with encrypted isolation.`);
      } else if (tenantForm.tenantId) {
        await apiFetch(`/api/admin/tenants/${tenantForm.tenantId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: tenantForm.name,
            brandTitle: tenantForm.brandTitle || tenantForm.productName,
            timezone: tenantForm.timezone,
            retentionDays: tenantForm.retentionDays,
            ratePerMinuteInr: tenantForm.ratePerMinuteInr,
            billingPulseSec: tenantForm.billingPulseSec,
            internalCostPerMinuteInr: tenantForm.internalCostPerMinuteInr,
            status: tenantForm.status,
          }),
        });
        await apiFetch(`/api/admin/tenants/${tenantForm.tenantId}/theme`, {
          method: 'PUT',
          body: JSON.stringify({
            productName: tenantForm.productName || tenantForm.brandTitle,
            logoUrl: tenantForm.logoUrl,
            faviconUrl: tenantForm.faviconUrl,
            primaryColor: tenantForm.primaryColor,
            accentColor: tenantForm.accentColor,
            darkPrimaryColor: tenantForm.darkPrimaryColor,
            darkAccentColor: tenantForm.darkAccentColor,
            defaultMode: tenantForm.defaultMode,
          }),
        });
        setNotice(`Tenant "${tenantForm.name}" and theme updated.`);
        setModalOpen(false);
      }
      await load();
      await refreshProfile();
    } finally {
      setSavingTenant(false);
    }
  };

  const handleAddDomain = async () => {
    if (!tenantForm.tenantId || !tenantForm.newDomainHost.trim()) return;
    const res = await apiFetch<{ domain: TenantDomainItem }>(
      `/api/admin/tenants/${tenantForm.tenantId}/domains`,
      {
        method: 'POST',
        body: JSON.stringify({
          hostname: tenantForm.newDomainHost.trim().toLowerCase(),
          isPrimary: tenantForm.newDomainPrimary,
          verified: true,
          status: 'active',
        }),
      }
    );
    setTenantForm((prev) => ({
      ...prev,
      newDomainHost: '',
      domains: [...prev.domains, res.domain],
    }));
    await load();
  };

  const handleRemoveDomain = async (domainId: number) => {
    if (!tenantForm.tenantId) return;
    await apiFetch(`/api/admin/tenants/${tenantForm.tenantId}/domains/${domainId}`, {
      method: 'DELETE',
    });
    setTenantForm((prev) => ({
      ...prev,
      domains: prev.domains.filter((d) => d.id !== domainId),
    }));
    await load();
  };

  const handleInviteTenantAdmin = async () => {
    if (!tenantForm.tenantId || !tenantForm.inviteAdminEmail.trim()) return;
    const res = await apiFetch<{ inviteToken: string }>(
      `/api/admin/tenants/${tenantForm.tenantId}/invite-admin`,
      {
        method: 'POST',
        body: JSON.stringify({
          email: tenantForm.inviteAdminEmail.trim(),
          name: tenantForm.inviteAdminName.trim() || `${tenantForm.name} Admin`,
        }),
      }
    );
    setIssuedInviteToken(res.inviteToken);
    setNotice('Tenant Admin invitation issued.');
    await load();
  };

  const toggleTenantStatus = async (t: AdminTenant) => {
    const next = t.status === 'active' ? 'suspended' : 'active';
    await apiFetch(`/api/admin/tenants/${t.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: next }),
    });
    setNotice(`Tenant "${t.name}" status changed to ${next}.`);
    await load();
  };

  const handleDeleteTenant = async (t: AdminTenant) => {
    await apiFetch(`/api/admin/tenants/${t.id}`, { method: 'DELETE' });
    setNotice(`Tenant "${t.name}" deleted.`);
    await load();
  };

  const handleImpersonate = async (tenantId: number, tenantName: string) => {
    await apiFetch('/api/admin/impersonate/start', {
      method: 'POST',
      body: JSON.stringify({
        targetTenantId: tenantId,
        reason: `Platform Admin diagnostic review for ${tenantName}`,
      }),
    });
    await refreshProfile();
    setNotice(`Now viewing workspace as ${tenantName} (audited 60m session).`);
  };

  const handleSaveMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/admin/partners/mapping', {
      method: 'POST',
      body: JSON.stringify({
        tenantId: mapForm.tenantId,
        providerCode: mapForm.providerCode,
        engineConfig: {
          sttDriver: mapForm.sttDriver,
          llmDriver: mapForm.llmDriver,
          ttsDriver: mapForm.ttsDriver,
          telephonyDriver: mapForm.telephonyDriver,
        },
      }),
    });
    setNotice('Provider & modular voice engine drivers saved.');
    await load();
  };

  const runCapabilityCheck = async (providerCode: string) => {
    const res = await apiFetch<{ health: { ok: boolean; mode: string; latencyMs: number; details: string } }>(
      '/api/admin/partners/capability-check',
      {
        method: 'POST',
        body: JSON.stringify({ providerCode, tenantId: mapForm.tenantId }),
      }
    );
    setHealthOut(`${providerCode} [${res.health.mode.toUpperCase()}, ${res.health.latencyMs}ms]: ${res.health.details}`);
  };

  const handleInvitePlatformAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch<{ inviteToken?: string }>('/api/admin/platform-admins', {
      method: 'POST',
      body: JSON.stringify({
        email: adminInvite.email,
        name: adminInvite.name,
        platformPermissionsJson: adminInvite.perms,
      }),
    });
    if (res.inviteToken) setIssuedAdminToken(res.inviteToken);
    setAdminInvite({
      email: '',
      name: '',
      perms: {
        manage_tenants: true,
        manage_partners: false,
        view_billing: true,
        view_audit_logs: true,
        impersonate_tenant: false,
      },
    });
    setNotice('Scoped Platform Admin access granted.');
    await load();
  };

  const togglePlatformAdminCap = async (admin: PlatformAdminItem, cap: string) => {
    const next = {
      ...(admin.platformPermissionsJson || {}),
      [cap]: !admin.platformPermissionsJson?.[cap],
    };
    await apiFetch(`/api/admin/platform-admins/${admin.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ platformPermissionsJson: next }),
    });
    await load();
  };

  const togglePlatformAdminStatus = async (admin: PlatformAdminItem) => {
    const next = admin.status === 'disabled' ? 'active' : 'disabled';
    await apiFetch(`/api/admin/platform-admins/${admin.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: next }),
    });
    setNotice(`Platform Admin ${admin.email} set to ${next}.`);
    await load();
  };

  const revokePlatformAdmin = async (admin: PlatformAdminItem) => {
    await apiFetch(`/api/admin/platform-admins/${admin.id}`, { method: 'DELETE' });
    setNotice(`Platform Admin privileges revoked for ${admin.email}.`);
    await load();
  };

  const handleDlqAction = async (id: number, action: 'replayed' | 'dismissed') => {
    await apiFetch(`/api/admin/dlq/${id}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
    await load();
  };

  const runRetentionPurge = async () => {
    const res = await apiFetch<{ purgedCalls: number }>('/api/admin/retention/run', { method: 'POST' });
    setNotice(`DPDP retention purge completed: ${res.purgedCalls} expired records removed.`);
  };

  const previewPrimaryColor = previewDark ? tenantForm.darkPrimaryColor : tenantForm.primaryColor;
  const previewAccentColor = previewDark ? tenantForm.darkAccentColor : tenantForm.accentColor;
  const previewSafeLogo = isSafeMediaUrl(tenantForm.logoUrl) ? tenantForm.logoUrl : '';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Super Admin Governance Console
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Manage tenants, custom domains, white-label themes, retention policies, and restricted integrations
          </p>
        </div>
        {canManageTenants && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void runRetentionPurge()}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
            >
              Run Retention Purge
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Create Tenant</span>
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-6 border-b border-[var(--border-subtle)] text-xs font-medium">
        {[
          ...(canManageTenants ? [{ id: 'tenants', label: 'Tenants, Domains & Themes' }] : []),
          ...(canManagePartners ? [{ id: 'partners', label: 'Partners & Native Engine' }] : []),
          ...(isSuperAdmin ? [{ id: 'admins', label: 'Platform Admins' }] : []),
          ...(canViewAudit ? [{ id: 'audit', label: 'CERT-In Audit Logs' }] : []),
          ...(canManagePartners ? [{ id: 'dlq', label: 'Dead Letter Queue' }] : []),
        ].map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as typeof subTab)}
              className="pb-2.5 transition-colors whitespace-nowrap"
              style={{
                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                borderBottom: active ? '2px solid var(--brand-primary)' : '2px solid transparent',
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {notice && (
        <div
          className="rounded-md px-4 py-2.5 text-xs font-medium"
          style={{ backgroundColor: 'var(--status-info-bg)', color: 'var(--status-info-text)' }}
        >
          {notice}
        </div>
      )}

      {subTab === 'tenants' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="border-b border-[var(--border-subtle)] px-5 py-3 flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Building2 className="h-4 w-4" style={{ color: 'var(--brand-primary)' }} />
              <span>Provisioned Tenants ({tenants.length})</span>
            </div>
            <span className="text-[11px] text-[var(--text-secondary)]">
              Preview domain login via <span className="font-mono">?domain=hostname</span>
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Tenant &amp; Brand</th>
                  <th className="px-4 py-2.5 font-medium">Domains</th>
                  <th className="px-4 py-2.5 font-medium">Rate / Pulse / TZ</th>
                  <th className="px-4 py-2.5 font-medium">Retention</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {tenants.map((t) => (
                  <tr key={t.id}>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span
                          className="h-3 w-3 rounded-full shrink-0 border border-[var(--border-subtle)]"
                          style={{ backgroundColor: t.theme?.primaryColor || t.accentColor }}
                        />
                        <span className="font-medium text-[var(--text-primary)]">{t.name}</span>
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                        {t.theme?.productName || t.brandTitle} · {t.userCount} user(s)
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="space-y-1">
                        {t.domains.length === 0 && (
                          <span className="text-[11px] text-[var(--text-secondary)]">Default host only</span>
                        )}
                        {t.domains.map((d) => (
                          <div key={d.id} className="flex items-center gap-1.5 font-mono text-[11px]">
                            <Globe className="h-3 w-3 text-[var(--text-secondary)]" />
                            <span>{d.hostname}</span>
                            <a
                              href={`/?domain=${encodeURIComponent(d.hostname)}`}
                              target="_blank"
                              rel="noreferrer"
                              title="Preview domain branding"
                              className="text-[var(--brand-primary)] hover:underline inline-flex items-center"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-[11px] text-[var(--text-primary)]">
                      <div>Rs {Number(t.ratePerMinuteInr).toFixed(2)}/m ({t.billingPulseSec || 1}s pulse)</div>
                      <div className="text-[var(--text-secondary)]">{t.timezone}</div>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-[var(--text-primary)]">
                      {t.retentionDays}d
                    </td>
                    <td className="px-4 py-3">
                      <StatusLabel label={t.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(t)}
                          className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                        >
                          <Edit3 className="h-3 w-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleTenantStatus(t)}
                          className="rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                          {t.status === 'active' ? 'Suspend' : 'Activate'}
                        </button>
                        {canImpersonate && (
                          <button
                            type="button"
                            onClick={() => void handleImpersonate(t.id, t.name)}
                            className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                          >
                            <UserCheck className="h-3 w-3" />
                            <span>View</span>
                          </button>
                        )}
                        {t.id !== profile?.tenant.id && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteTenant(t)}
                            title="Delete tenant"
                            className="rounded border border-[var(--border-subtle)] p-1 text-[var(--status-danger-text)] hover:bg-[var(--bg-subtle)]"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tenant Create / Edit & Live Theme Preview Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 overflow-y-auto">
          <div className="w-full max-w-5xl rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
              <div className="flex items-center gap-2">
                <Palette className="h-4 w-4" style={{ color: 'var(--brand-primary)' }} />
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  {tenantForm.mode === 'create' ? 'Create White-Label Tenant' : `Edit Tenant — ${tenantForm.name}`}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 p-6 overflow-y-auto">
              {/* Configuration Form */}
              <form onSubmit={(e) => void handleSaveTenantModal(e)} className="lg:col-span-7 space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">Organization Name</label>
                    <input
                      required
                      value={tenantForm.name}
                      onChange={(e) => setTenantForm({ ...tenantForm, name: e.target.value })}
                      placeholder="Demo Staffing Co"
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">Product / Brand Title</label>
                    <input
                      required
                      value={tenantForm.brandTitle}
                      onChange={(e) =>
                        setTenantForm({ ...tenantForm, brandTitle: e.target.value, productName: e.target.value })
                      }
                      placeholder="Demo Staffing Voice"
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">Timezone</label>
                    <select
                      value={tenantForm.timezone}
                      onChange={(e) => setTenantForm({ ...tenantForm, timezone: e.target.value })}
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    >
                      <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                      <option value="UTC">UTC</option>
                      <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                      <option value="Europe/London">Europe/London</option>
                      <option value="America/New_York">America/New_York</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">Retention (Days)</label>
                    <input
                      type="number"
                      min={30}
                      max={3650}
                      value={tenantForm.retentionDays}
                      onChange={(e) => setTenantForm({ ...tenantForm, retentionDays: Number(e.target.value) })}
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">Billing Rate (INR/min)</label>
                    <input
                      value={tenantForm.ratePerMinuteInr}
                      onChange={(e) => setTenantForm({ ...tenantForm, ratePerMinuteInr: e.target.value })}
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">Billing Pulse (Seconds)</label>
                    <select
                      value={tenantForm.billingPulseSec}
                      onChange={(e) => setTenantForm({ ...tenantForm, billingPulseSec: Number(e.target.value) })}
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                    >
                      <option value={1}>1s per-second pulse</option>
                      <option value={30}>30s pulse</option>
                      <option value={60}>60s pulse</option>
                    </select>
                  </div>
                </div>

                {/* Theme Customization */}
                <div className="border-t border-[var(--border-subtle)] pt-4 space-y-3">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">White-Label Theme &amp; Assets</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[10px] text-[var(--text-secondary)] mb-1">Light Primary</label>
                      <input
                        type="color"
                        value={tenantForm.primaryColor}
                        onChange={(e) => setTenantForm({ ...tenantForm, primaryColor: e.target.value })}
                        className="h-8 w-full rounded border border-[var(--border-subtle)] bg-transparent"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[var(--text-secondary)] mb-1">Light Accent</label>
                      <input
                        type="color"
                        value={tenantForm.accentColor}
                        onChange={(e) => setTenantForm({ ...tenantForm, accentColor: e.target.value })}
                        className="h-8 w-full rounded border border-[var(--border-subtle)] bg-transparent"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[var(--text-secondary)] mb-1">Dark Primary</label>
                      <input
                        type="color"
                        value={tenantForm.darkPrimaryColor}
                        onChange={(e) => setTenantForm({ ...tenantForm, darkPrimaryColor: e.target.value })}
                        className="h-8 w-full rounded border border-[var(--border-subtle)] bg-transparent"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[var(--text-secondary)] mb-1">Dark Accent</label>
                      <input
                        type="color"
                        value={tenantForm.darkAccentColor}
                        onChange={(e) => setTenantForm({ ...tenantForm, darkAccentColor: e.target.value })}
                        className="h-8 w-full rounded border border-[var(--border-subtle)] bg-transparent"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <input
                      value={tenantForm.logoUrl}
                      onChange={(e) => setTenantForm({ ...tenantForm, logoUrl: e.target.value })}
                      placeholder="Logo HTTPS URL (optional)"
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
                    />
                    <input
                      value={tenantForm.faviconUrl}
                      onChange={(e) => setTenantForm({ ...tenantForm, faviconUrl: e.target.value })}
                      placeholder="Favicon HTTPS URL (optional)"
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
                    />
                    <select
                      value={tenantForm.defaultMode}
                      onChange={(e) => {
                        const val = e.target.value as 'light' | 'dark';
                        setTenantForm({ ...tenantForm, defaultMode: val });
                        setPreviewDark(val === 'dark');
                      }}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
                    >
                      <option value="light">Default: Light Mode</option>
                      <option value="dark">Default: Dark Mode</option>
                    </select>
                  </div>
                </div>

                {/* Custom Domains */}
                <div className="border-t border-[var(--border-subtle)] pt-4 space-y-2.5">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">Custom Domains</div>
                  {tenantForm.domains.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {tenantForm.domains.map((d) => (
                        <span
                          key={d.id}
                          className="inline-flex items-center gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 font-mono text-[11px]"
                        >
                          <span>{d.hostname}</span>
                          <button
                            type="button"
                            onClick={() => void handleRemoveDomain(d.id)}
                            className="text-[var(--status-danger-text)]"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-2">
                    <input
                      value={tenantForm.newDomainHost}
                      onChange={(e) => setTenantForm({ ...tenantForm, newDomainHost: e.target.value })}
                      placeholder="voice.client.com"
                      className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-xs"
                    />
                    {tenantForm.mode === 'edit' && (
                      <button
                        type="button"
                        onClick={() => void handleAddDomain()}
                        className="rounded-md border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
                      >
                        Add Domain
                      </button>
                    )}
                  </div>
                </div>

                {/* Invite First Tenant Admin */}
                <div className="border-t border-[var(--border-subtle)] pt-4 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                    <UserPlus className="h-3.5 w-3.5" />
                    <span>Invite First Tenant Admin</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="email"
                      value={tenantForm.inviteAdminEmail}
                      onChange={(e) => setTenantForm({ ...tenantForm, inviteAdminEmail: e.target.value })}
                      placeholder="admin@client.com"
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
                    />
                    <input
                      value={tenantForm.inviteAdminName}
                      onChange={(e) => setTenantForm({ ...tenantForm, inviteAdminName: e.target.value })}
                      placeholder="Admin Full Name"
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
                    />
                    {tenantForm.mode === 'edit' && (
                      <button
                        type="button"
                        onClick={() => void handleInviteTenantAdmin()}
                        className="rounded-md border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
                      >
                        Send / Re-issue Invite
                      </button>
                    )}
                  </div>
                  {issuedInviteToken && (
                    <div
                      className="rounded-md p-3 text-xs space-y-1"
                      style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
                    >
                      <div className="font-semibold">One-Time Tenant Admin Activation Token (7 days):</div>
                      <div className="font-mono text-[11px] break-all select-all">{issuedInviteToken}</div>
                      <div className="font-mono text-[11px] break-all select-all">
                        {`${window.location.origin}/?invite=${encodeURIComponent(issuedInviteToken)}`}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="rounded-md border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingTenant}
                    className="rounded-md px-4 py-2 text-xs font-medium text-white disabled:opacity-60"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    {savingTenant ? 'Saving...' : tenantForm.mode === 'create' ? 'Create Tenant' : 'Save Changes'}
                  </button>
                </div>
              </form>

              {/* Live Theme Preview Panel */}
              <div className="lg:col-span-5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">Live Theme Preview</span>
                  <div className="inline-flex rounded border border-[var(--border-subtle)] overflow-hidden text-[11px]">
                    <button
                      type="button"
                      onClick={() => setPreviewDark(false)}
                      className="px-2.5 py-1"
                      style={{
                        backgroundColor: !previewDark ? previewPrimaryColor : 'transparent',
                        color: !previewDark ? '#FFFFFF' : 'var(--text-secondary)',
                      }}
                    >
                      Light
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewDark(true)}
                      className="px-2.5 py-1"
                      style={{
                        backgroundColor: previewDark ? previewPrimaryColor : 'transparent',
                        color: previewDark ? '#FFFFFF' : 'var(--text-secondary)',
                      }}
                    >
                      Dark
                    </button>
                  </div>
                </div>

                <div
                  className="rounded-lg border p-4 space-y-4 transition-colors"
                  style={{
                    backgroundColor: previewDark ? '#0B1120' : '#F8FAFC',
                    borderColor: previewDark ? '#1E293B' : '#E2E8F0',
                    color: previewDark ? '#F1F5F9' : '#0F172A',
                  }}
                >
                  {/* Preview Top Nav */}
                  <div
                    className="flex items-center justify-between rounded-md border px-3 py-2"
                    style={{
                      backgroundColor: previewDark ? '#111827' : '#FFFFFF',
                      borderColor: previewDark ? '#1E293B' : '#E2E8F0',
                    }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {previewSafeLogo ? (
                        <img src={previewSafeLogo} alt="Logo" className="h-5 w-5 rounded object-contain" />
                      ) : (
                        <div
                          className="h-5 w-5 rounded flex items-center justify-center text-[10px] font-bold text-white"
                          style={{ backgroundColor: previewPrimaryColor }}
                        >
                          {(tenantForm.brandTitle || 'FC').slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <span className="truncate text-xs font-semibold">
                        {tenantForm.brandTitle || 'Client Voice Portal'}
                      </span>
                    </div>
                    <span
                      className="rounded px-2 py-0.5 text-[10px] font-medium text-white"
                      style={{ backgroundColor: previewAccentColor }}
                    >
                      Active
                    </span>
                  </div>

                  {/* Preview Login Card */}
                  <div
                    className="rounded-md border p-4 space-y-3"
                    style={{
                      backgroundColor: previewDark ? '#111827' : '#FFFFFF',
                      borderColor: previewDark ? '#1E293B' : '#E2E8F0',
                    }}
                  >
                    <div className="text-[11px]" style={{ color: previewDark ? '#94A3B8' : '#475569' }}>
                      {tenantForm.newDomainHost || tenantForm.domains[0]?.hostname || 'voice.client.com'}
                    </div>
                    <div className="text-sm font-semibold">
                      Sign in to {tenantForm.brandTitle || 'Client Voice Portal'}
                    </div>
                    <div
                      className="rounded border px-2.5 py-1.5 text-[11px]"
                      style={{
                        backgroundColor: previewDark ? '#1E293B' : '#F1F5F9',
                        borderColor: previewDark ? '#334155' : '#E2E8F0',
                        color: previewDark ? '#94A3B8' : '#64748B',
                      }}
                    >
                      name@company.in
                    </div>
                    <button
                      type="button"
                      className="w-full rounded px-3 py-1.5 text-xs font-medium text-white"
                      style={{ backgroundColor: previewPrimaryColor }}
                    >
                      Sign in with Email
                    </button>
                  </div>

                  <div className="flex items-center justify-between text-[10px]" style={{ color: previewDark ? '#94A3B8' : '#475569' }}>
                    <span>{tenantForm.timezone}</span>
                    <span>Retention: {tenantForm.retentionDays}d</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'partners' && partners && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            {partners.providers.map((p) => (
              <div key={p.id} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">{p.displayName}</span>
                  <StatusLabel label={p.status} />
                </div>
                <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                  Code: {p.code} · {p.kind}
                </div>
                <button
                  type="button"
                  onClick={() => void runCapabilityCheck(p.code)}
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium hover:underline"
                  style={{ color: 'var(--brand-primary)' }}
                >
                  <Activity className="h-3 w-3" />
                  <span>Run Capability Check</span>
                </button>
              </div>
            ))}
          </div>

          {healthOut && (
            <div className="rounded-md bg-[var(--bg-subtle)] px-4 py-2.5 font-mono text-xs text-[var(--text-primary)]">
              {healthOut}
            </div>
          )}

          <form
            onSubmit={(e) => void handleSaveMapping(e)}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
              <Cpu className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
              <span>Per-Project Partner &amp; Modular Voicebot Driver Assignment</span>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1">Tenant</label>
                <select
                  value={mapForm.tenantId}
                  onChange={(e) => setMapForm({ ...mapForm, tenantId: Number(e.target.value) })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  {tenants.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1">Voice Provider Adapter</label>
                <select
                  value={mapForm.providerCode}
                  onChange={(e) => setMapForm({ ...mapForm, providerCode: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  {partners.providers.map((p) => (
                    <option key={p.code} value={p.code}>{p.displayName}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1">STT Driver</label>
                <select
                  value={mapForm.sttDriver}
                  onChange={(e) => setMapForm({ ...mapForm, sttDriver: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  {partners.driverCatalog.stt.map((d) => (
                    <option key={d.code} value={d.code}>{d.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1">LLM Driver</label>
                <select
                  value={mapForm.llmDriver}
                  onChange={(e) => setMapForm({ ...mapForm, llmDriver: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  {partners.driverCatalog.llm.map((d) => (
                    <option key={d.code} value={d.code}>{d.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1">TTS Voice Driver</label>
                <select
                  value={mapForm.ttsDriver}
                  onChange={(e) => setMapForm({ ...mapForm, ttsDriver: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  {partners.driverCatalog.tts.map((d) => (
                    <option key={d.code} value={d.code}>{d.label}</option>
                  ))}
                </select>
              </div>
              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full rounded-md px-3 py-2 text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  Assign Pipeline Drivers
                </button>
              </div>
            </div>

            <div className="border-t border-[var(--border-subtle)] pt-3">
              <div className="text-xs font-semibold text-[var(--text-primary)] mb-2">Active Opaque Webhook Routes</div>
              <div className="space-y-1.5">
                {partners.mappings.map((m) => (
                  <div key={m.id} className="flex flex-wrap items-center justify-between text-xs">
                    <span className="font-medium text-[var(--text-primary)]">{m.tenantName}</span>
                    <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                      /api/webhooks/v1/{m.opaqueWebhookToken} · {m.engineConfigJson?.llmDriver || 'default'} / {m.engineConfigJson?.ttsDriver || 'default'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </form>
        </div>
      )}

      {subTab === 'admins' && isSuperAdmin && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="border-b border-[var(--border-subtle)] px-5 py-3 flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Users className="h-4 w-4" style={{ color: 'var(--brand-primary)' }} />
              <span>Super Admin &amp; Scoped Platform Admins</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2 font-medium">Staff Member</th>
                    <th className="px-4 py-2 font-medium">Role</th>
                    <th className="px-4 py-2 font-medium">Granular Capabilities</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {platformAdmins.map((a) => {
                    const isRootSuper = a.systemRole === 'SUPER_ADMIN';
                    return (
                      <tr key={a.id}>
                        <td className="px-4 py-2.5 align-top">
                          <div className="font-medium text-[var(--text-primary)]">{a.name}</div>
                          <div className="text-[11px] text-[var(--text-secondary)]">{a.email}</div>
                        </td>
                        <td className="px-4 py-2.5 align-top font-mono text-[var(--text-primary)]">{a.systemRole}</td>
                        <td className="px-4 py-2.5">
                          {isRootSuper ? (
                            <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                              All platform capabilities (immutable)
                            </span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {PLATFORM_PERMISSIONS.map((cap) => {
                                const enabled = Boolean(a.platformPermissionsJson?.[cap]);
                                return (
                                  <button
                                    key={cap}
                                    type="button"
                                    onClick={() => void togglePlatformAdminCap(a, cap)}
                                    className="rounded border px-2 py-0.5 font-mono text-[10px] transition-colors"
                                    style={{
                                      borderColor: enabled ? 'var(--brand-primary)' : 'var(--border-subtle)',
                                      color: enabled ? 'var(--brand-primary)' : 'var(--text-secondary)',
                                      backgroundColor: enabled ? 'var(--bg-subtle)' : 'transparent',
                                    }}
                                  >
                                    {cap}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 align-top space-y-1.5">
                          <StatusLabel label={a.status} />
                          {!isRootSuper && (
                            <div className="flex items-center gap-2 text-[11px]">
                              <button
                                type="button"
                                onClick={() => void togglePlatformAdminStatus(a)}
                                className="underline text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              >
                                {a.status === 'disabled' ? 'Activate' : 'Suspend'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void revokePlatformAdmin(a)}
                                className="underline text-[var(--status-danger-text)]"
                              >
                                Revoke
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
          </div>

          <form
            onSubmit={(e) => void handleInvitePlatformAdmin(e)}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3"
          >
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Grant Scoped Platform Admin</h2>
            <input
              required
              type="email"
              value={adminInvite.email}
              onChange={(e) => setAdminInvite({ ...adminInvite, email: e.target.value })}
              placeholder="staff@flowcomm.in"
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
            />
            <input
              required
              value={adminInvite.name}
              onChange={(e) => setAdminInvite({ ...adminInvite, name: e.target.value })}
              placeholder="Full Name"
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
            />
            <div className="space-y-1.5 pt-1">
              {PLATFORM_PERMISSIONS.map((perm) => (
                <label key={perm} className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    checked={Boolean(adminInvite.perms[perm])}
                    onChange={(e) =>
                      setAdminInvite({
                        ...adminInvite,
                        perms: { ...adminInvite.perms, [perm]: e.target.checked },
                      })
                    }
                  />
                  <span className="font-mono text-[11px]">{perm}</span>
                </label>
              ))}
            </div>
            <button
              type="submit"
              className="w-full rounded-md px-3 py-2 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              Invite Platform Admin
            </button>
            {issuedAdminToken && (
              <div
                className="rounded-md p-3 text-xs space-y-1"
                style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
              >
                <div className="font-semibold">One-Time Platform Admin Activation Link:</div>
                <div className="font-mono text-[10px] break-all select-all">{issuedAdminToken}</div>
                <div className="font-mono text-[10px] break-all select-all">
                  {`${window.location.origin}/?invite=${encodeURIComponent(issuedAdminToken)}`}
                </div>
              </div>
            )}
          </form>
        </div>
      )}

      {subTab === 'audit' && canViewAudit && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="border-b border-[var(--border-subtle)] px-5 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Shield className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
              <span>CERT-In Hash-Chained Immutable Audit Trail</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={auditTenantFilter}
                onChange={(e) => setAuditTenantFilter(e.target.value)}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
              >
                <option value="">All Scopes / Tenants</option>
                {tenants.map((t) => (
                  <option key={t.id} value={String(t.id)}>{t.name}</option>
                ))}
              </select>
              <input
                value={auditActionFilter}
                onChange={(e) => setAuditActionFilter(e.target.value.toUpperCase())}
                placeholder="Filter action..."
                className="w-48 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-2 font-medium">Timestamp (IST)</th>
                  <th className="px-4 py-2 font-medium">Scope</th>
                  <th className="px-4 py-2 font-medium">Actor &amp; Role</th>
                  <th className="px-4 py-2 font-medium">Action &amp; Resource</th>
                  <th className="px-4 py-2 font-medium">IP / Chain Hash</th>
                  <th className="px-4 py-2 font-medium text-right">Diff</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {auditLogs.map((l) => {
                  const expanded = expandedAuditId === l.id;
                  return (
                    <React.Fragment key={l.id}>
                      <tr>
                        <td className="px-4 py-2 font-mono text-[11px] text-[var(--text-secondary)] whitespace-nowrap">
                          {formatDateTimeIst(l.occurredAt)}
                        </td>
                        <td className="px-4 py-2 text-[11px] text-[var(--text-primary)]">{l.tenantName}</td>
                        <td className="px-4 py-2">
                          <div className="text-[11px] font-medium text-[var(--text-primary)]">{l.actorEmail}</div>
                          <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                            {l.actorRole}
                            {l.impersonatorEmail ? ` · Impersonated by ${l.impersonatorEmail}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-2">
                          <div className="font-mono font-medium text-[var(--text-primary)]">{l.action}</div>
                          <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                            {l.resourceType}#{l.resourceId}
                          </div>
                        </td>
                        <td className="px-4 py-2 font-mono text-[10px] text-[var(--text-secondary)]">
                          <div>{l.ipAddress}</div>
                          <div>{l.prevHash.slice(0, 14)}...</div>
                        </td>
                        <td className="px-4 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => setExpandedAuditId(expanded ? null : l.id)}
                            className="text-[11px] font-medium hover:underline"
                            style={{ color: 'var(--brand-primary)' }}
                          >
                            {expanded ? 'Hide' : 'Diff'}
                          </button>
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="bg-[var(--bg-subtle)]/60">
                          <td colSpan={6} className="px-4 py-3">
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
                                  Metadata · UA: {l.userAgent.slice(0, 40)}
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
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'dlq' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="border-b border-[var(--border-subtle)] px-5 py-3 flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
            <AlertTriangle className="h-4 w-4 text-[var(--status-warning-text)]" />
            <span>Dead Letter Queue Events</span>
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {dlq.map((d) => (
              <div key={d.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-mono font-semibold text-[var(--text-primary)]">
                    [{d.queueName}] · Attempts: {d.attempts}
                  </div>
                  <div className="mt-0.5 text-[var(--text-secondary)]">{d.errorMessage}</div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusLabel label={d.status} />
                  {d.status === 'open' && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleDlqAction(d.id, 'replayed')}
                        className="rounded border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                      >
                        Replay
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDlqAction(d.id, 'dismissed')}
                        className="rounded border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)]"
                      >
                        Dismiss
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
