import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  Cpu,
  Edit3,
  ExternalLink,
  Globe,
  KeyRound,
  Palette,
  Plus,
  RefreshCw,
  Shield,
  Sliders,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { ApiError, isSafeMediaUrl, useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
import { EditDrawer } from '../components/EditDrawer.tsx';
import { ConfirmActionModal, DependencyConflictState } from '../components/ConfirmActionModal.tsx';
import { formatDateTimeIst, formatDurationHuman, formatInr, formatInrLakhSummary } from '../../shared/formatters.ts';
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

interface MappingSpecItem {
  providerCode: string;
  providerLabel?: string;
  statuses: Record<string, string>;
  outcomes: Record<string, string>;
  extractedFields: Record<string, string>;
  code?: string;
  statusMap?: Record<string, string>;
  outcomeMap?: Record<string, string>;
  extractedFieldMap?: Record<string, string>;
}

interface PartnersData {
  providers: Array<{
    id: number;
    code: string;
    displayName: string;
    kind: string;
    status: string;
    capabilitiesJson: Record<string, unknown>;
    mappingConfigJson?: {
      statuses?: Record<string, string>;
      outcomes?: Record<string, string>;
      extractedFields?: Record<string, string>;
    };
    usage?: {
      bindings: number;
      agents: number;
      calls: number;
    };
  }>;
  registeredAdapters?: Array<{ code: string; displayName: string; kind: string }>;
  mappingSpecs?: MappingSpecItem[] | Record<string, MappingSpecItem>;
  mediaStorageStatus?: {
    driver: string;
    bucketConfigured: boolean;
    region: string;
    localVaultRoot?: string;
    encryption: string;
    s3ServerSideEncryption?: string;
  };
  driverCatalog: {
    stt: DriverOption[];
    llm: DriverOption[];
    tts: DriverOption[];
    telephony?: DriverOption[];
  };
  mappings: Array<{
    id: number;
    tenantId: number;
    tenantName: string;
    providerId: number;
    providerCode: string;
    providerName: string;
    opaqueWebhookToken: string;
    engineConfigJson: Record<string, string>;
    credentialsSummary?: {
      configured: boolean;
      keys: string[];
      maskedHints: Record<string, string>;
    };
    rateLimitPerSec: number;
    status?: string;
    lastHealthCheckAt?: string | null;
    lastHealthStatus: string | null;
  }>;
  syncLogs?: Array<{
    id: number;
    tenantId: number | null;
    tenantName: string;
    providerCode: string;
    providerName: string;
    operation: string;
    status: string;
    latencyMs: number;
    syncedCount: number;
    errorMessage: string;
    createdAt: string;
  }>;
  nativeMarginSummary?: {
    totalNativeCalls: number;
    totalDurationSec: number;
    totalRevenueInr: number;
    totalInternalCostInr: number;
    totalMarginInr: number;
    breakdown: {
      sttInr: number;
      llmInr: number;
      ttsInr: number;
      telephonyInr: number;
    };
    recentCalls: Array<{
      id: number;
      tenantId: number;
      tenantName: string;
      direction: string;
      durationSec: number;
      tenantChargeInr: string;
      internalCostInr: string;
      marginInr: string;
      costMetadata: Record<string, unknown>;
      startedAt: string;
    }>;
  };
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

interface QueueMetricsData {
  runtime: {
    backend: string;
    redisConfigured: boolean;
    queueName: string;
  };
  campaignDispatch: Record<string, number>;
  leadImports: Record<string, number>;
  exports: Record<string, number>;
  dispositionReclass: Record<string, number>;
  dlq: Record<string, number>;
  checkedAt: string;
}

interface AdminOverviewData {
  summary: {
    activeTenants: number;
    suspendedTenants: number;
    totalTenants: number;
    todaysCalls: number;
    todaysConnectedCalls: number;
    totalCallsAllTime: number;
    activeCampaigns: number;
    totalCampaigns: number;
    openDlqJobs: number;
    failedJobsTotal: number;
    revenueInr: number | null;
    gstInr: number | null;
    internalCostInr: number | null;
    marginInr: number | null;
    marginPct: number | null;
  };
  providerHealth: Array<{
    id: number;
    code: string;
    displayName: string;
    kind: string;
    status: string;
    assignedTenantsCount: number;
    recentSyncTotal: number;
    recentErrorCount: number;
    lastHealthStatus: string;
    lastHealthCheckAt: string | null;
  }>;
  tenantBreakdown: Array<{
    id: number;
    name: string;
    slug: string;
    status: string;
    ratePerMinuteInr: number;
    billingPulseSec: number;
    showUsageToTenant: boolean;
    todaysCalls: number;
    totalCalls: number;
    activeCampaigns: number;
    billableSec: number;
    revenueInr?: number;
    internalCostInr?: number;
    marginInr?: number;
  }>;
  recentFailedJobs: Array<{
    kind: 'dlq' | 'export' | 'import';
    id: number;
    tenantName: string;
    queueOrJob: string;
    errorMessage: string;
    attempts: number;
    status: string;
    createdAt: string;
  }>;
  monthlyStatements: Array<{
    id: number;
    tenantId: number;
    tenantName: string;
    periodMonth: string;
    statementNumber: string;
    totalCalls: number;
    telephonyChargeInr: string;
    gstInr: string;
    totalPayableInr: string;
    marginInr: string;
    status: string;
  }>;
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
  const canViewBilling = isSuperAdmin || Boolean(profile?.platformPermissions.view_billing);
  const canViewAudit = Boolean(profile?.platformPermissions.view_audit_logs);
  const canImpersonate = Boolean(profile?.platformPermissions.impersonate_tenant);

  const [subTab, setSubTab] = useState<'overview' | 'tenants' | 'partners' | 'admins' | 'audit' | 'dlq'>('overview');
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [tenants, setTenants] = useState<AdminTenant[]>([]);
  const [partners, setPartners] = useState<PartnersData | null>(null);
  const [partnersLoading, setPartnersLoading] = useState(false);
  const [partnersError, setPartnersError] = useState<string | null>(null);
  const [platformAdmins, setPlatformAdmins] = useState<PlatformAdminItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditItem[]>([]);
  const [auditTenantFilter, setAuditTenantFilter] = useState<string>('');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('');
  const [expandedAuditId, setExpandedAuditId] = useState<number | null>(null);
  const [dlq, setDlq] = useState<DlqItem[]>([]);
  const [queueMetrics, setQueueMetrics] = useState<QueueMetricsData | null>(null);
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
    telephonyDriver: 'sip_trunk',
    rateLimitPerSec: 20,
    baseUrl: '',
    apiKey: '',
    webhookSecret: '',
  });

  const [newPartner, setNewPartner] = useState({
    code: '',
    displayName: '',
    status: 'stub' as 'stub' | 'sandbox' | 'active',
  });
  const [selectedMappingSpec, setSelectedMappingSpec] = useState('');

  const [partnerDrawer, setPartnerDrawer] = useState<{
    open: boolean;
    mode: 'create' | 'edit';
    tab: 'profile' | 'mappings';
    kind: string;
    code: string;
    displayName: string;
    status: 'active' | 'sandbox' | 'stub' | 'archived';
    defaultBaseUrl: string;
    defaultTimeoutMs: number;
    apiVersion: string;
    capFlags: Record<string, boolean>;
    statusRows: Array<{ ext: string; internal: string }>;
    outcomeRows: Array<{ ext: string; internal: string }>;
    fieldRows: Array<{ ext: string; internal: string }>;
  } | null>(null);
  const [savingPartnerDrawer, setSavingPartnerDrawer] = useState(false);
  const [partnerDrawerError, setPartnerDrawerError] = useState<string | null>(null);

  const [bindingDrawer, setBindingDrawer] = useState<{
    open: boolean;
    id: number;
    tenantId: number;
    tenantName: string;
    providerCode: string;
    sttDriver: string;
    llmDriver: string;
    ttsDriver: string;
    telephonyDriver: string;
    rateLimitPerSec: number;
    status: 'active' | 'paused';
    baseUrl: string;
    apiKey: string;
    webhookSecret: string;
    replaceCredentials: boolean;
  } | null>(null);
  const [savingBindingDrawer, setSavingBindingDrawer] = useState(false);
  const [bindingDrawerError, setBindingDrawerError] = useState<string | null>(null);

  const [confirmTarget, setConfirmTarget] = useState<{
    kind: 'partner' | 'binding';
    idOrCode: string;
    title: string;
    description: string;
    conflict: DependencyConflictState | null;
    busy: 'archive' | 'delete' | null;
    error: string | null;
  } | null>(null);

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
    let pError: string | null = null;
    if (canManagePartners) {
      setPartnersLoading(true);
    }
    try {
      const [ovRes, tRes, pRes, dRes, qRes, paRes] = await Promise.all([
        apiFetch<AdminOverviewData>('/api/admin/overview').catch(() => null),
        canManageTenants
          ? apiFetch<{ tenants: AdminTenant[] }>('/api/admin/tenants').catch(() => ({ tenants: [] }))
          : Promise.resolve({ tenants: [] }),
        canManagePartners
          ? apiFetch<PartnersData>('/api/admin/partners').catch((err: Error) => {
              pError = err?.message || 'Unable to load partners and native engine configuration.';
              return null;
            })
          : Promise.resolve(null),
        canManagePartners
          ? apiFetch<{ events: DlqItem[] }>('/api/admin/dlq').catch(() => ({ events: [] }))
          : Promise.resolve({ events: [] }),
        canManagePartners
          ? apiFetch<QueueMetricsData>('/api/admin/queues').catch(() => null)
          : Promise.resolve(null),
        isSuperAdmin
          ? apiFetch<{ admins: PlatformAdminItem[] }>('/api/admin/platform-admins').catch(() => ({ admins: [] }))
          : Promise.resolve({ admins: [] }),
      ]);
      setOverview(ovRes);
      setTenants(tRes.tenants);
      setPartners(pRes);
      setPartnersError(pError);
      if (pRes?.mappingSpecs) {
        const specCodes = Array.isArray(pRes.mappingSpecs)
          ? (pRes.mappingSpecs.map((s) => s?.providerCode || s?.code).filter(Boolean) as string[])
          : Object.keys(pRes.mappingSpecs);
        if (specCodes.length > 0) {
          setSelectedMappingSpec((prev) => (prev && specCodes.includes(prev) ? prev : specCodes[0]));
        }
      }
      setMapForm((prev) => ({
        ...prev,
        tenantId:
          tRes.tenants.length > 0 && !tRes.tenants.some((t) => t.id === prev.tenantId)
            ? tRes.tenants[0].id
            : prev.tenantId,
        sttDriver: prev.sttDriver || pRes?.driverCatalog?.stt?.[0]?.code || '',
        llmDriver: prev.llmDriver || pRes?.driverCatalog?.llm?.[0]?.code || '',
        ttsDriver: prev.ttsDriver || pRes?.driverCatalog?.tts?.[0]?.code || '',
      }));
      setDlq(dRes.events);
      setQueueMetrics(qRes);
      setPlatformAdmins(paRes.admins);
      await loadAuditLogs();
    } finally {
      setPartnersLoading(false);
    }
  };

  const mappingSpecsMap = useMemo(() => {
    const raw = partners?.mappingSpecs;
    const out: Record<
      string,
      {
        providerCode: string;
        providerLabel: string;
        statuses: Record<string, string>;
        outcomes: Record<string, string>;
        extractedFields: Record<string, string>;
      }
    > = {};
    if (!raw) return out;
    const list = Array.isArray(raw)
      ? raw
      : Object.entries(raw).map(([key, val]) => ({
          ...val,
          providerCode: val?.providerCode || val?.code || key,
        }));
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const code = item.providerCode || item.code;
      if (!code) continue;
      out[code] = {
        providerCode: code,
        providerLabel: item.providerLabel || code,
        statuses: item.statuses || item.statusMap || {},
        outcomes: item.outcomes || item.outcomeMap || {},
        extractedFields: item.extractedFields || item.extractedFieldMap || {},
      };
    }
    return out;
  }, [partners?.mappingSpecs]);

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
    const credentials: Record<string, string> = {};
    if (mapForm.baseUrl.trim()) credentials.baseUrl = mapForm.baseUrl.trim();
    if (mapForm.apiKey.trim()) credentials.apiKey = mapForm.apiKey.trim();
    if (mapForm.webhookSecret.trim()) credentials.webhookSecret = mapForm.webhookSecret.trim();

    await apiFetch('/api/admin/partners/mapping', {
      method: 'POST',
      body: JSON.stringify({
        tenantId: mapForm.tenantId,
        providerCode: mapForm.providerCode,
        rateLimitPerSec: Number(mapForm.rateLimitPerSec) || 20,
        engineConfig: {
          sttDriver: mapForm.sttDriver,
          llmDriver: mapForm.llmDriver,
          ttsDriver: mapForm.ttsDriver,
          telephonyDriver: mapForm.telephonyDriver,
        },
        credentials,
      }),
    });
    setMapForm((prev) => ({ ...prev, apiKey: '', webhookSecret: '', baseUrl: '' }));
    setNotice('Provider assignment, voice pipeline drivers, and encrypted credentials saved.');
    await load();
  };

  const handleRegisterPartner = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPartner.code.trim() || !newPartner.displayName.trim()) return;
    await apiFetch('/api/admin/partners', {
      method: 'POST',
      body: JSON.stringify({
        code: newPartner.code.trim().toLowerCase(),
        displayName: newPartner.displayName.trim(),
        status: newPartner.status,
      }),
    });
    setNotice(`External partner "${newPartner.displayName.trim()}" registered behind unified adapter interface.`);
    setNewPartner({ code: '', displayName: '', status: 'stub' });
    await load();
  };

  const handleUpdatePartnerStatus = async (code: string, status: string) => {
    await apiFetch(`/api/admin/partners/${encodeURIComponent(code)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    setNotice(`Provider ${code} mode set to ${status}.`);
    await load();
  };

  const openPartnerDrawerCreate = () => {
    setPartnerDrawerError(null);
    setPartnerDrawer({
      open: true,
      mode: 'create',
      tab: 'profile',
      kind: 'external',
      code: '',
      displayName: '',
      status: 'stub',
      defaultBaseUrl: '',
      defaultTimeoutMs: 15000,
      apiVersion: 'v1',
      capFlags: {
        outboundBatch: true,
        inboundDid: true,
        webhooks: true,
        pollingFallback: true,
        streaming: false,
        webTestCalls: false,
        stub: true,
      },
      statusRows: [{ ext: 'partner_answered', internal: 'completed' }],
      outcomeRows: [{ ext: 'partner_interested', internal: 'Interested' }],
      fieldRows: [{ ext: 'partner_slot', internal: 'preferred_slot' }],
    });
  };

  const openPartnerDrawerEdit = (
    p: PartnersData['providers'][number],
    initialTab: 'profile' | 'mappings' = 'profile'
  ) => {
    const caps = (p.capabilitiesJson || {}) as Record<string, unknown>;
    const customMaps = p.mappingConfigJson || {};
    const resolvedSpec = mappingSpecsMap[p.code];

    const statusObj =
      customMaps.statuses && Object.keys(customMaps.statuses).length > 0
        ? customMaps.statuses
        : resolvedSpec?.statuses || {};
    const outcomeObj =
      customMaps.outcomes && Object.keys(customMaps.outcomes).length > 0
        ? customMaps.outcomes
        : resolvedSpec?.outcomes || {};
    const fieldObj =
      customMaps.extractedFields && Object.keys(customMaps.extractedFields).length > 0
        ? customMaps.extractedFields
        : resolvedSpec?.extractedFields || {};

    setPartnerDrawerError(null);
    setPartnerDrawer({
      open: true,
      mode: 'edit',
      tab: initialTab,
      kind: p.kind,
      code: p.code,
      displayName: p.displayName,
      status: (p.status as 'active' | 'sandbox' | 'stub' | 'archived') || 'stub',
      defaultBaseUrl: typeof caps.defaultBaseUrl === 'string' ? caps.defaultBaseUrl : '',
      defaultTimeoutMs: Number(caps.defaultTimeoutMs) || 15000,
      apiVersion: typeof caps.apiVersion === 'string' ? caps.apiVersion : 'v1',
      capFlags: {
        outboundBatch: Boolean(caps.outboundBatch),
        inboundDid: Boolean(caps.inboundDid),
        webhooks: Boolean(caps.webhooks),
        pollingFallback: Boolean(caps.pollingFallback),
        streaming: Boolean(caps.streaming),
        webTestCalls: Boolean(caps.webTestCalls),
        stub: Boolean(caps.stub),
      },
      statusRows: Object.entries(statusObj).map(([ext, internal]) => ({ ext, internal })),
      outcomeRows: Object.entries(outcomeObj).map(([ext, internal]) => ({ ext, internal })),
      fieldRows: Object.entries(fieldObj).map(([ext, internal]) => ({ ext, internal })),
    });
  };

  const handleSavePartnerDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!partnerDrawer) return;
    setSavingPartnerDrawer(true);
    setPartnerDrawerError(null);
    try {
      const capabilitiesJson: Record<string, unknown> = {
        ...partnerDrawer.capFlags,
        defaultTimeoutMs: Number(partnerDrawer.defaultTimeoutMs) || 15000,
        apiVersion: partnerDrawer.apiVersion.trim() || 'v1',
      };
      if (partnerDrawer.defaultBaseUrl.trim()) {
        capabilitiesJson.defaultBaseUrl = partnerDrawer.defaultBaseUrl.trim();
      }

      const toDict = (rows: Array<{ ext: string; internal: string }>) => {
        const obj: Record<string, string> = {};
        for (const r of rows) {
          const k = r.ext.trim();
          const v = r.internal.trim();
          if (k && v) obj[k] = v;
        }
        return obj;
      };

      const mappingConfig = {
        statuses: toDict(partnerDrawer.statusRows),
        outcomes: toDict(partnerDrawer.outcomeRows),
        extractedFields: toDict(partnerDrawer.fieldRows),
      };

      if (partnerDrawer.mode === 'create') {
        const cleanCode = partnerDrawer.code.trim().toLowerCase();
        await apiFetch('/api/admin/partners', {
          method: 'POST',
          body: JSON.stringify({
            code: cleanCode,
            displayName: partnerDrawer.displayName.trim(),
            status: partnerDrawer.status,
            capabilitiesJson,
            mappingConfig,
          }),
        });
        setSelectedMappingSpec(cleanCode);
        setNotice(`Partner adapter "${partnerDrawer.displayName.trim()}" registered and normalization rules saved.`);
      } else {
        await apiFetch(`/api/admin/partners/${encodeURIComponent(partnerDrawer.code)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            displayName: partnerDrawer.displayName.trim(),
            status: partnerDrawer.status,
            capabilitiesJson,
            mappingConfig,
          }),
        });
        setSelectedMappingSpec(partnerDrawer.code);
        setNotice(`Partner "${partnerDrawer.displayName.trim()}" configuration & mappings updated.`);
      }
      setPartnerDrawer(null);
      await load();
    } catch (err) {
      setPartnerDrawerError(err instanceof Error ? err.message : 'Unable to save partner configuration.');
    } finally {
      setSavingPartnerDrawer(false);
    }
  };

  const openBindingDrawerEdit = (m: PartnersData['mappings'][number]) => {
    setBindingDrawerError(null);
    setBindingDrawer({
      open: true,
      id: m.id,
      tenantId: m.tenantId,
      tenantName: m.tenantName,
      providerCode: m.providerCode,
      sttDriver: m.engineConfigJson?.sttDriver || partners?.driverCatalog?.stt?.[0]?.code || '',
      llmDriver: m.engineConfigJson?.llmDriver || partners?.driverCatalog?.llm?.[0]?.code || '',
      ttsDriver: m.engineConfigJson?.ttsDriver || partners?.driverCatalog?.tts?.[0]?.code || '',
      telephonyDriver: m.engineConfigJson?.telephonyDriver || 'sip_trunk',
      rateLimitPerSec: m.rateLimitPerSec || 20,
      status: m.status === 'paused' ? 'paused' : 'active',
      baseUrl: '',
      apiKey: '',
      webhookSecret: '',
      replaceCredentials: false,
    });
  };

  const handleSaveBindingDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bindingDrawer) return;
    setSavingBindingDrawer(true);
    setBindingDrawerError(null);
    try {
      const credentials: Record<string, string> = {};
      if (bindingDrawer.baseUrl.trim()) credentials.baseUrl = bindingDrawer.baseUrl.trim();
      if (bindingDrawer.apiKey.trim()) credentials.apiKey = bindingDrawer.apiKey.trim();
      if (bindingDrawer.webhookSecret.trim()) credentials.webhookSecret = bindingDrawer.webhookSecret.trim();

      await apiFetch('/api/admin/partners/mapping', {
        method: 'POST',
        body: JSON.stringify({
          tenantId: bindingDrawer.tenantId,
          providerCode: bindingDrawer.providerCode,
          rateLimitPerSec: Number(bindingDrawer.rateLimitPerSec) || 20,
          status: bindingDrawer.status,
          replaceCredentials: bindingDrawer.replaceCredentials,
          engineConfig: {
            sttDriver: bindingDrawer.sttDriver,
            llmDriver: bindingDrawer.llmDriver,
            ttsDriver: bindingDrawer.ttsDriver,
            telephonyDriver: bindingDrawer.telephonyDriver,
          },
          credentials,
        }),
      });
      setNotice(`Tenant binding for "${bindingDrawer.tenantName}" updated.`);
      setBindingDrawer(null);
      await load();
    } catch (err) {
      setBindingDrawerError(err instanceof Error ? err.message : 'Unable to save tenant binding.');
    } finally {
      setSavingBindingDrawer(false);
    }
  };

  const handleRotateBindingToken = async (mappingId: number, tenantName: string) => {
    const res = await apiFetch<{ opaqueWebhookToken: string }>(
      `/api/admin/partners/mapping/${mappingId}/rotate-token`,
      { method: 'POST' }
    );
    setNotice(`Webhook token rotated for ${tenantName}: /api/webhooks/v1/${res.opaqueWebhookToken}`);
    await load();
  };

  const requestConfirmPartnerDelete = (p: PartnersData['providers'][number]) => {
    const usage = p.usage;
    const hasUsage = usage && (usage.bindings > 0 || usage.agents > 0 || usage.calls > 0);
    setConfirmTarget({
      kind: 'partner',
      idOrCode: p.code,
      title: `Remove or Archive "${p.displayName}"`,
      description: hasUsage
        ? `Currently linked to ${usage.bindings} tenant binding(s), ${usage.agents} voice agent(s), and ${usage.calls} recorded call(s). Archiving keeps historical analytics intact while hiding it from active selection.`
        : `This partner adapter (${p.code}) can be archived for future reuse or permanently removed.`,
      conflict: null,
      busy: null,
      error: null,
    });
  };

  const requestConfirmBindingDelete = (m: PartnersData['mappings'][number]) => {
    setConfirmTarget({
      kind: 'binding',
      idOrCode: String(m.id),
      title: `Pause or Remove Binding for "${m.tenantName}"`,
      description: `Decide whether to pause the "${m.providerName}" route or remove this tenant binding and webhook endpoint.`,
      conflict: null,
      busy: null,
      error: null,
    });
  };

  const executeConfirmAction = async (mode: 'archive' | 'delete') => {
    if (!confirmTarget) return;
    setConfirmTarget((prev) => (prev ? { ...prev, busy: mode, error: null } : null));
    try {
      const isForce = mode === 'delete' && confirmTarget.conflict !== null;
      const qs = mode === 'archive' ? '?mode=archive' : isForce ? '?force=true' : '';
      const url =
        confirmTarget.kind === 'partner'
          ? `/api/admin/partners/${encodeURIComponent(confirmTarget.idOrCode)}${qs}`
          : `/api/admin/partners/mapping/${encodeURIComponent(confirmTarget.idOrCode)}${qs}`;

      await apiFetch(url, { method: 'DELETE' });

      setNotice(
        confirmTarget.kind === 'partner'
          ? mode === 'archive'
            ? `Partner ${confirmTarget.idOrCode} archived.`
            : `Partner ${confirmTarget.idOrCode} removed.`
          : mode === 'archive'
          ? 'Tenant binding paused.'
          : 'Tenant binding removed.'
      );
      setConfirmTarget(null);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'FC_HAS_DEPENDENCIES') {
        const body = err.data || {};
        setConfirmTarget((prev) =>
          prev
            ? {
                ...prev,
                busy: null,
                conflict: {
                  message: err.message || 'Active dependencies found.',
                  canArchive: Boolean(body.canArchive ?? true),
                  allowForceDelete: Boolean(body.allowForceDelete),
                  dependencyCount: typeof body.dependencyCount === 'number' ? body.dependencyCount : undefined,
                },
              }
            : null
        );
        return;
      }
      setConfirmTarget((prev) =>
        prev
          ? {
              ...prev,
              busy: null,
              error: err instanceof Error ? err.message : 'Unable to complete action.',
            }
          : null
      );
    }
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
    await load();
  };

  const runPartnerPoll = async (providerCode: string) => {
    const res = await apiFetch<{ status: string; syncedCount: number; latencyMs: number }>(
      '/api/admin/partners/poll',
      {
        method: 'POST',
        body: JSON.stringify({ providerCode, tenantId: mapForm.tenantId }),
      }
    );
    setHealthOut(
      `${providerCode} polling fallback complete [${res.latencyMs}ms]: synchronized ${res.syncedCount} call record(s).`
    );
    await load();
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

  const handleUpdateStatementStatus = async (id: number, status: 'open' | 'finalized' | 'paid') => {
    await apiFetch(`/api/admin/billing/statements/${id}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    });
    setNotice(`Monthly billing statement marked as ${status}.`);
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
          { id: 'overview', label: 'Platform Overview' },
          ...(canManageTenants ? [{ id: 'tenants', label: 'Tenants, Domains & Themes' }] : []),
          ...(canManagePartners ? [{ id: 'partners', label: 'Partners & Native Engine' }] : []),
          ...(isSuperAdmin ? [{ id: 'admins', label: 'Platform Admins' }] : []),
          ...(canViewAudit ? [{ id: 'audit', label: 'CERT-In Audit Logs' }] : []),
          ...(canManagePartners ? [{ id: 'dlq', label: 'Queue & DLQ Monitor' }] : []),
        ].map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as typeof subTab)}
              className="pb-2.5 transition-colors whitespace-nowrap shrink-0"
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

      {subTab === 'overview' && overview && (
        <div className="space-y-6">
          {/* Platform KPI Strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Active Tenants</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                {overview.summary.activeTenants} / {overview.summary.totalTenants}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                {overview.summary.suspendedTenants} suspended
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Today&apos;s Calls (IST)</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                {overview.summary.todaysCalls.toLocaleString('en-IN')}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
                {overview.summary.todaysConnectedCalls} connected · {overview.summary.totalCallsAllTime} all-time
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Active Campaigns</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                {overview.summary.activeCampaigns} / {overview.summary.totalCampaigns}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">Live dialing vs configured</div>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Platform Revenue &amp; Margin</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                {overview.summary.revenueInr !== null ? formatInrLakhSummary(overview.summary.revenueInr) : 'Restricted'}
              </div>
              <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[var(--status-success-text)]">
                {overview.summary.marginInr !== null
                  ? `Margin ${formatInr(overview.summary.marginInr, true)} (${overview.summary.marginPct ?? 0}%)`
                  : 'Requires view_billing capability'}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Failed &amp; Open DLQ Jobs</div>
              <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                {overview.summary.failedJobsTotal}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                {overview.summary.openDlqJobs} open DLQ event(s)
              </div>
            </div>
          </div>

          {/* Provider / Partner Health + Failed Jobs */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-5 py-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                  <Activity className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
                  <span>Voice Engine &amp; Partner Health</span>
                </div>
                <span className="text-[11px] text-[var(--text-secondary)]">Restricted platform telemetry</span>
              </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2 font-medium">Adapter</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium text-right">Tenants</th>
                    <th className="px-4 py-2 font-medium text-right">Syncs / Err</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {overview.providerHealth.map((ph) => (
                    <tr key={ph.id}>
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-[var(--text-primary)]">{ph.displayName}</div>
                        <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                          {ph.code} · {ph.kind}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusLabel label={ph.lastHealthStatus || ph.status} />
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{ph.assignedTenantsCount}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {ph.recentSyncTotal} /{' '}
                        <span className={ph.recentErrorCount > 0 ? 'text-[var(--status-danger-text)]' : ''}>
                          {ph.recentErrorCount}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-5 py-3 flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                  <AlertTriangle className="h-4 w-4 text-[var(--status-warning-text)]" />
                  <span>Recent Failed &amp; DLQ Jobs</span>
                </div>
                {canManagePartners && (
                  <button
                    type="button"
                    onClick={() => setSubTab('dlq')}
                    className="text-xs font-medium hover:underline"
                    style={{ color: 'var(--brand-primary)' }}
                  >
                    Manage DLQ
                  </button>
                )}
              </div>
              {overview.recentFailedJobs.length === 0 ? (
                <p className="p-5 text-xs text-[var(--text-secondary)]">
                  All export, lead import, and campaign dispatch queues are healthy.
                </p>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {overview.recentFailedJobs.slice(0, 8).map((fj) => (
                    <div key={`${fj.kind}-${fj.id}`} className="px-4 py-2.5 text-xs flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-mono font-medium text-[var(--text-primary)]">
                          [{fj.kind.toUpperCase()}] {fj.queueOrJob} · {fj.tenantName}
                        </div>
                        <div className="text-[11px] text-[var(--text-secondary)] truncate">{fj.errorMessage}</div>
                      </div>
                      <StatusLabel label={fj.status} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Per-Tenant Performance & Margin */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="border-b border-[var(--border-subtle)] px-5 py-3 text-xs font-semibold text-[var(--text-primary)]">
              Per-Tenant Activity, Billing Configuration &amp; Platform Margin
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2 font-medium">Tenant</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium text-right">Today Calls</th>
                    <th className="px-4 py-2 font-medium text-right">Total Calls</th>
                    <th className="px-4 py-2 font-medium text-right">Billable Time</th>
                    <th className="px-4 py-2 font-medium text-right">Rate / Pulse</th>
                    {canViewBilling && (
                      <>
                        <th className="px-4 py-2 font-medium text-right">Billed Rev</th>
                        <th className="px-4 py-2 font-medium text-right">COGS</th>
                        <th className="px-4 py-2 font-medium text-right">Margin</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {overview.tenantBreakdown.map((t) => (
                    <tr key={t.id}>
                      <td className="px-4 py-2.5 font-medium text-[var(--text-primary)]">{t.name}</td>
                      <td className="px-4 py-2.5">
                        <StatusLabel label={t.status} />
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{t.todaysCalls}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{t.totalCalls}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {formatDurationHuman(t.billableSec)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                        Rs {t.ratePerMinuteInr.toFixed(2)}/m ({t.billingPulseSec}s)
                      </td>
                      {canViewBilling && (
                        <>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {formatInr(t.revenueInr || 0, true)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                            {formatInr(t.internalCostInr || 0, true)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-medium tabular-nums text-[var(--status-success-text)]">
                            {formatInr(t.marginInr || 0, true)}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Monthly Statements Management */}
          {canViewBilling && overview.monthlyStatements.length > 0 && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-5 py-3 text-xs font-semibold text-[var(--text-primary)]">
                Platform Monthly Billing Statements
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="px-4 py-2 font-medium">Statement #</th>
                      <th className="px-4 py-2 font-medium">Tenant</th>
                      <th className="px-4 py-2 font-medium">Period</th>
                      <th className="px-4 py-2 font-medium text-right">Calls</th>
                      <th className="px-4 py-2 font-medium text-right">Total Incl. GST</th>
                      <th className="px-4 py-2 font-medium text-right">Margin</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                      <th className="px-4 py-2 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {overview.monthlyStatements.map((s) => (
                      <tr key={s.id}>
                        <td className="px-4 py-2 font-mono">{s.statementNumber}</td>
                        <td className="px-4 py-2 text-[var(--text-primary)]">{s.tenantName}</td>
                        <td className="px-4 py-2 font-mono">{s.periodMonth}</td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums">{s.totalCalls}</td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums font-medium">
                          {formatInr(s.totalPayableInr, true)}
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums text-[var(--status-success-text)]">
                          {formatInr(s.marginInr, true)}
                        </td>
                        <td className="px-4 py-2">
                          <StatusLabel label={s.status} />
                        </td>
                        <td className="px-4 py-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {s.status === 'open' && (
                              <button
                                type="button"
                                onClick={() => void handleUpdateStatementStatus(s.id, 'finalized')}
                                className="rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--bg-subtle)]"
                              >
                                Finalize
                              </button>
                            )}
                            {s.status !== 'paid' && (
                              <button
                                type="button"
                                onClick={() => void handleUpdateStatementStatus(s.id, 'paid')}
                                className="rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--bg-subtle)]"
                              >
                                Mark Paid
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

      {subTab === 'partners' && !partners && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-8 text-center space-y-3">
          <div className="text-sm font-medium text-[var(--text-primary)]">
            {partnersLoading
              ? 'Loading Partners & Native Engine configuration...'
              : partnersError || 'Partners & Native Engine data could not be loaded.'}
          </div>
          {!partnersLoading && (
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-md px-3.5 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              Retry
            </button>
          )}
        </div>
      )}

      {subTab === 'partners' && partners && (
        <div className="space-y-6">
          {/* Media Storage & White-Label Isolation Summary Strip */}
          {partners.mediaStorageStatus && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div>
                <span className="font-semibold text-[var(--text-primary)]">Encrypted Media Vault:</span>{' '}
                <span className="font-mono text-[var(--text-secondary)]">
                  {partners.mediaStorageStatus.driver} · {partners.mediaStorageStatus.encryption}
                  {partners.mediaStorageStatus.region ? ` · ${partners.mediaStorageStatus.region}` : ''}
                </span>
              </div>
              <span className="text-[11px] text-[var(--text-secondary)]">
                Tenant playback served exclusively via short-lived HMAC-signed URLs (never partner URLs)
              </span>
            </div>
          )}

          {/* Voice Provider Registry Header & Cards */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Registered Voice Engines &amp; External Partner Adapters
              </h2>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Edit partner profiles, operational modes, endpoint capabilities, and status/outcome normalization rules anytime.
              </p>
            </div>
            <button
              type="button"
              onClick={openPartnerDrawerCreate}
              className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Register Partner</span>
            </button>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            {partners.providers.map((p) => (
              <div key={p.id} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-primary)] truncate">{p.displayName}</span>
                  <StatusLabel label={p.status} />
                </div>
                <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-[var(--text-secondary)]">
                  <span className="truncate">Code: {p.code} · {p.kind}</span>
                  {p.usage && (
                    <span className="tabular-nums shrink-0 text-[10px]">
                      {p.usage.bindings}b · {p.usage.agents}a
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2.5 pt-1 border-t border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => void runCapabilityCheck(p.code)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline"
                    style={{ color: 'var(--brand-primary)' }}
                  >
                    <Activity className="h-3 w-3" />
                    <span>Health</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void runPartnerPoll(p.code)}
                    className="text-[11px] font-medium hover:underline"
                    style={{ color: 'var(--brand-accent)' }}
                  >
                    Poll
                  </button>
                  <button
                    type="button"
                    onClick={() => openPartnerDrawerEdit(p, 'profile')}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-primary)] hover:underline"
                  >
                    <Edit3 className="h-3 w-3" />
                    <span>Edit</span>
                  </button>
                  {p.kind === 'external' && (
                    <button
                      type="button"
                      onClick={() => requestConfirmPartnerDelete(p)}
                      aria-label={`Archive or remove ${p.displayName}`}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--status-danger-text)] hover:underline"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Remove</span>
                    </button>
                  )}
                  {p.kind === 'external' && (
                    <select
                      value={p.status}
                      onChange={(e) => void handleUpdatePartnerStatus(p.code, e.target.value)}
                      aria-label={`Status for ${p.code}`}
                      className="ml-auto rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px]"
                    >
                      <option value="active">active</option>
                      <option value="sandbox">sandbox</option>
                      <option value="stub">stub</option>
                      <option value="archived">archived</option>
                    </select>
                  )}
                </div>
              </div>
            ))}
          </div>

          {healthOut && (
            <div className="rounded-md bg-[var(--bg-subtle)] px-4 py-2.5 font-mono text-xs text-[var(--text-primary)]">
              {healthOut}
            </div>
          )}

          {/* Register New Partner Adapter + Assign Tenant Mapping & Encrypted Credentials */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <form
              onSubmit={(e) => void handleSaveMapping(e)}
              className="lg:col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <Cpu className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
                <span>Per-Tenant Partner Mapping, Native Engine Drivers &amp; Encrypted Credentials</span>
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
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">Rate Limit (req/s)</label>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={mapForm.rateLimitPerSec}
                    onChange={(e) => setMapForm({ ...mapForm, rateLimitPerSec: Number(e.target.value) })}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                  />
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
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3 border-t border-[var(--border-subtle)] pt-3">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    Partner Base URL (HTTPS, optional)
                  </label>
                  <input
                    value={mapForm.baseUrl}
                    onChange={(e) => setMapForm({ ...mapForm, baseUrl: e.target.value })}
                    placeholder="https://api.partner.example/v1"
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    API Key (AES-256-GCM Encrypted)
                  </label>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={mapForm.apiKey}
                    onChange={(e) => setMapForm({ ...mapForm, apiKey: e.target.value })}
                    placeholder="Leave blank to keep stored key"
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    Webhook HMAC Secret
                  </label>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={mapForm.webhookSecret}
                    onChange={(e) => setMapForm({ ...mapForm, webhookSecret: e.target.value })}
                    placeholder="Leave blank to keep stored secret"
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Secrets are encrypted at rest and never returned in API responses.
                </div>
                <button
                  type="submit"
                  className="rounded-md px-4 py-2 text-xs font-medium text-white shrink-0"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  Save Mapping &amp; Drivers
                </button>
              </div>
            </form>

            <form
              onSubmit={(e) => void handleRegisterPartner(e)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3 h-fit"
            >
              <div className="text-sm font-semibold text-[var(--text-primary)]">Register External Partner</div>
              <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                Add a partner behind the unified adapter contract. Newly added codes are scrubbed from all tenant outputs.
              </p>
              <input
                required
                value={newPartner.code}
                onChange={(e) => setNewPartner({ ...newPartner, code: e.target.value })}
                placeholder="partner_code (snake_case)"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
              />
              <input
                required
                value={newPartner.displayName}
                onChange={(e) => setNewPartner({ ...newPartner, displayName: e.target.value })}
                placeholder="Display Name (Admin-only)"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
              <select
                value={newPartner.status}
                onChange={(e) => setNewPartner({ ...newPartner, status: e.target.value as 'stub' | 'sandbox' | 'active' })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              >
                <option value="stub">Stub Adapter</option>
                <option value="sandbox">Sandbox Mode</option>
                <option value="active">Active Production</option>
              </select>
              <button
                type="submit"
                className="w-full rounded-md px-3 py-2 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--brand-accent)' }}
              >
                Register Partner Adapter
              </button>
            </form>
          </div>

          {/* Active Tenant Mappings & Opaque Webhooks Table */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="border-b border-[var(--border-subtle)] px-5 py-3 text-xs font-semibold text-[var(--text-primary)]">
              Tenant Provider Bindings &amp; Opaque Webhook Ingress Routes
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2 font-medium">Tenant</th>
                    <th className="px-4 py-2 font-medium">Assigned Adapter</th>
                    <th className="px-4 py-2 font-medium">Engine Profile</th>
                    <th className="px-4 py-2 font-medium">Encrypted Credentials</th>
                    <th className="px-4 py-2 font-medium">Opaque Webhook URL</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                    <th className="px-4 py-2 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {partners.mappings.map((m) => (
                    <tr key={m.id}>
                      <td className="px-4 py-2.5 font-medium text-[var(--text-primary)]">{m.tenantName}</td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--text-primary)]">
                        {m.providerName} ({m.providerCode})
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        {m.engineConfigJson?.sttDriver || 'default'} / {m.engineConfigJson?.llmDriver || 'default'} /{' '}
                        {m.engineConfigJson?.ttsDriver || 'default'} · {m.rateLimitPerSec}/s
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        {m.credentialsSummary?.configured
                          ? Object.entries(m.credentialsSummary.maskedHints || {})
                              .map(([k, v]) => `${k}: ${v}`)
                              .join(' · ')
                          : 'Sandbox / Managed'}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        /api/webhooks/v1/{m.opaqueWebhookToken}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-1.5">
                          <StatusLabel label={m.status || 'active'} />
                          {m.lastHealthStatus && <StatusLabel label={m.lastHealthStatus} />}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openBindingDrawerEdit(m)}
                            className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRotateBindingToken(m.id, m.tenantName)}
                            title="Rotate opaque webhook token"
                            className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                          >
                            <RefreshCw className="h-3 w-3" />
                            <span>Rotate Token</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => requestConfirmBindingDelete(m)}
                            className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--status-danger-text)] hover:bg-[var(--status-danger-bg)]"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>Remove</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Native Voicebot Compute Cost & Platform Margin Tracker */}
          {partners.nativeMarginSummary && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  Native Voicebot Internal Compute &amp; Margin Telemetry (Super Admin Only)
                </div>
                <div className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                  STT: Rs {partners.nativeMarginSummary.breakdown.sttInr.toFixed(2)} · LLM: Rs{' '}
                  {partners.nativeMarginSummary.breakdown.llmInr.toFixed(2)} · TTS: Rs{' '}
                  {partners.nativeMarginSummary.breakdown.ttsInr.toFixed(2)} · Tel: Rs{' '}
                  {partners.nativeMarginSummary.breakdown.telephonyInr.toFixed(2)}
                </div>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 p-4 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40">
                <div>
                  <div className="text-[11px] text-[var(--text-secondary)]">Native Calls Tracked</div>
                  <div className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                    {partners.nativeMarginSummary.totalNativeCalls}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--text-secondary)]">Tenant Revenue</div>
                  <div className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                    Rs {partners.nativeMarginSummary.totalRevenueInr.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--text-secondary)]">Internal Compute + Tel COGS</div>
                  <div className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                    Rs {partners.nativeMarginSummary.totalInternalCostInr.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--text-secondary)]">Net Platform Margin</div>
                  <div className="mt-0.5 text-lg font-semibold font-mono tabular-nums" style={{ color: 'var(--brand-accent)' }}>
                    Rs {partners.nativeMarginSummary.totalMarginInr.toFixed(2)}
                  </div>
                </div>
              </div>
              {partners.nativeMarginSummary.recentCalls.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                      <tr>
                        <th className="px-4 py-2 font-medium">Call / Tenant</th>
                        <th className="px-4 py-2 font-medium">Pipeline Drivers</th>
                        <th className="px-4 py-2 font-medium text-right">Tokens / Chars</th>
                        <th className="px-4 py-2 font-medium text-right">Billed (INR)</th>
                        <th className="px-4 py-2 font-medium text-right">COGS (INR)</th>
                        <th className="px-4 py-2 font-medium text-right">Margin (INR)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {partners.nativeMarginSummary.recentCalls.slice(0, 6).map((c) => {
                        const meta = (c.costMetadata || {}) as Record<string, unknown>;
                        return (
                          <tr key={c.id}>
                            <td className="px-4 py-2">
                              <span className="font-mono text-[var(--text-primary)]">FC-{c.id}</span> ·{' '}
                              <span className="text-[var(--text-secondary)]">{c.tenantName}</span>
                            </td>
                            <td className="px-4 py-2 font-mono text-[11px] text-[var(--text-secondary)]">
                              {String(meta.sttDriver || 'gemini')} / {String(meta.llmDriver || 'gemini')} /{' '}
                              {String(meta.ttsDriver || 'gemini')}
                            </td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                              {Number(meta.inputTokens || 0) + Number(meta.outputTokens || 0)} tok ·{' '}
                              {Number(meta.ttsCharacters || 0)} ch
                            </td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums">
                              Rs {Number(c.tenantChargeInr).toFixed(2)}
                            </td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                              Rs {Number(c.internalCostInr).toFixed(4)}
                            </td>
                            <td className="px-4 py-2 text-right font-mono tabular-nums font-medium">
                              Rs {Number(c.marginInr).toFixed(2)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* Normalized Provider Mapping Table Viewer + Sync Health & Error Logs */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {Object.keys(mappingSpecsMap).length > 0 && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
                <div className="border-b border-[var(--border-subtle)] px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    Normalized Status, Outcome &amp; Field Mapping Table
                  </span>
                  <div className="flex items-center gap-2">
                    <select
                      value={selectedMappingSpec && mappingSpecsMap[selectedMappingSpec] ? selectedMappingSpec : Object.keys(mappingSpecsMap)[0]}
                      onChange={(e) => setSelectedMappingSpec(e.target.value)}
                      className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[11px]"
                    >
                      {Object.values(mappingSpecsMap).map((spec) => (
                        <option key={spec.providerCode} value={spec.providerCode}>
                          {spec.providerLabel} ({spec.providerCode})
                        </option>
                      ))}
                    </select>
                    {(() => {
                      const targetCode =
                        selectedMappingSpec && mappingSpecsMap[selectedMappingSpec]
                          ? selectedMappingSpec
                          : Object.keys(mappingSpecsMap)[0];
                      const targetProvider = partners.providers.find((pr) => pr.code === targetCode);
                      return targetProvider ? (
                        <button
                          type="button"
                          onClick={() => openPartnerDrawerEdit(targetProvider, 'mappings')}
                          className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                        >
                          <Sliders className="h-3 w-3" />
                          <span>Edit Rules</span>
                        </button>
                      ) : null;
                    })()}
                  </div>
                </div>
                {(() => {
                  const activeSpec =
                    mappingSpecsMap[selectedMappingSpec] || Object.values(mappingSpecsMap)[0];
                  if (!activeSpec) return null;
                  return (
                    <div className="p-4 space-y-3 text-xs">
                      <div>
                        <div className="text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                          Provider Status → Internal Call Status
                        </div>
                        <div className="grid grid-cols-2 gap-1 font-mono text-[11px]">
                          {Object.entries(activeSpec.statuses || {}).map(([k, v]) => (
                            <div key={k} className="rounded bg-[var(--bg-subtle)] px-2 py-1">
                              {k} → <span className="text-[var(--text-primary)]">{v}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                          Provider Outcome → Tenant Disposition
                        </div>
                        <div className="grid grid-cols-2 gap-1 font-mono text-[11px]">
                          {Object.entries(activeSpec.outcomes || {}).map(([k, v]) => (
                            <div key={k} className="rounded bg-[var(--bg-subtle)] px-2 py-1">
                              {k} → <span className="text-[var(--text-primary)]">{v}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] font-semibold text-[var(--text-secondary)] mb-1">
                          Extracted Field Key Normalization
                        </div>
                        <div className="grid grid-cols-2 gap-1 font-mono text-[11px]">
                          {Object.entries(activeSpec.extractedFields || {}).map(([k, v]) => (
                            <div key={k} className="rounded bg-[var(--bg-subtle)] px-2 py-1">
                              {k} → <span className="text-[var(--text-primary)]">{v}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            )}

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-5 py-3 text-xs font-semibold text-[var(--text-primary)]">
                Provider Sync Health, Webhooks &amp; Polling Telemetry
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="px-4 py-2 font-medium">Time (IST)</th>
                      <th className="px-4 py-2 font-medium">Provider / Op</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                      <th className="px-4 py-2 font-medium text-right">Latency / Synced</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {(partners.syncLogs || []).slice(0, 10).map((log) => (
                      <tr key={log.id}>
                        <td className="px-4 py-2 font-mono text-[11px] text-[var(--text-secondary)] whitespace-nowrap">
                          {formatDateTimeIst(log.createdAt)}
                        </td>
                        <td className="px-4 py-2">
                          <div className="font-mono text-[11px] font-medium text-[var(--text-primary)]">
                            {log.providerCode} · {log.operation}
                          </div>
                          <div className="text-[10px] text-[var(--text-secondary)]">
                            {log.tenantName}
                            {log.errorMessage ? ` · ${log.errorMessage}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-2">
                          <StatusLabel label={log.status} />
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                          {log.latencyMs}ms · {log.syncedCount}
                        </td>
                      </tr>
                    ))}
                    {(!partners.syncLogs || partners.syncLogs.length === 0) && (
                      <tr>
                        <td colSpan={4} className="px-4 py-4 text-center text-xs text-[var(--text-secondary)]">
                          Run a Health Check or Poll Sync above to populate telemetry logs.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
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
        <div className="space-y-6">
          {queueMetrics && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                <div className="text-xs text-[var(--text-secondary)]">Queue Runtime</div>
                <div className="mt-1.5 text-sm font-semibold font-mono text-[var(--text-primary)]">
                  {queueMetrics.runtime.backend === 'bullmq' ? 'Redis / BullMQ' : 'PostgreSQL Worker'}
                </div>
                <div className="mt-1 text-[11px] font-mono text-[var(--text-secondary)] truncate">
                  {queueMetrics.runtime.queueName}
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                <div className="text-xs text-[var(--text-secondary)]">Outbound Dial Queue</div>
                <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                  {(queueMetrics.campaignDispatch.queued || 0) +
                    (queueMetrics.campaignDispatch.dialing || 0) +
                    (queueMetrics.campaignDispatch.retry_wait || 0)}
                </div>
                <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                  {queueMetrics.campaignDispatch.queued || 0} queued · {queueMetrics.campaignDispatch.retry_wait || 0} retry
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                <div className="text-xs text-[var(--text-secondary)]">Lead Import Jobs</div>
                <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                  {(queueMetrics.leadImports.queued || 0) + (queueMetrics.leadImports.processing || 0)}
                </div>
                <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                  {queueMetrics.leadImports.completed || 0} done · {queueMetrics.leadImports.failed || 0} failed
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                <div className="text-xs text-[var(--text-secondary)]">Streamed Exports &amp; Reclass</div>
                <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                  {(queueMetrics.exports.queued || 0) +
                    (queueMetrics.exports.processing || 0) +
                    (queueMetrics.dispositionReclass.queued || 0) +
                    (queueMetrics.dispositionReclass.processing || 0)}
                </div>
                <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                  {queueMetrics.exports.completed || 0} exports · {queueMetrics.dispositionReclass.completed || 0} reclass
                </div>
              </div>

              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
                <div className="text-xs text-[var(--text-secondary)]">Open DLQ Events</div>
                <div className="mt-1.5 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                  {queueMetrics.dlq.open || 0}
                </div>
                <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                  {queueMetrics.dlq.replayed || 0} replayed · {queueMetrics.dlq.dismissed || 0} dismissed
                </div>
              </div>
            </div>
          )}

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="border-b border-[var(--border-subtle)] px-5 py-3 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
                <AlertTriangle className="h-4 w-4 text-[var(--status-warning-text)]" />
                <span>Dead Letter Queue Events</span>
              </div>
              <button
                type="button"
                onClick={() => void load()}
                className="rounded border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
              >
                Refresh Queues
              </button>
            </div>
            <div className="divide-y divide-[var(--border-subtle)]">
              {dlq.length === 0 && (
                <div className="px-5 py-6 text-xs text-[var(--text-secondary)]">
                  No dead-letter queue events recorded.
                </div>
              )}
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
        </div>
      )}

      {/* Partner Create / Edit Slide-Over Drawer */}
      <EditDrawer
        open={Boolean(partnerDrawer?.open)}
        onClose={() => setPartnerDrawer(null)}
        title={
          partnerDrawer?.mode === 'create'
            ? 'Register External Voice Partner'
            : `Edit Partner: ${partnerDrawer?.displayName || partnerDrawer?.code || ''}`
        }
        subtitle="Configure partner profile, adapter capabilities, endpoint defaults, and call/outcome normalization dictionaries."
        submitLabel={partnerDrawer?.mode === 'create' ? 'Register Partner' : 'Save Partner Changes'}
        onSubmit={handleSavePartnerDrawer}
        saving={savingPartnerDrawer}
        error={partnerDrawerError}
        widthClass="max-w-2xl"
      >
        {partnerDrawer && (
          <div className="space-y-4">
            <div className="flex items-center gap-4 border-b border-[var(--border-subtle)] text-xs font-medium">
              <button
                type="button"
                onClick={() => setPartnerDrawer({ ...partnerDrawer, tab: 'profile' })}
                className="pb-2 border-b-2 transition-colors"
                style={{
                  borderColor: partnerDrawer.tab === 'profile' ? 'var(--brand-primary)' : 'transparent',
                  color: partnerDrawer.tab === 'profile' ? 'var(--text-primary)' : 'var(--text-secondary)',
                }}
              >
                Profile &amp; Capabilities
              </button>
              <button
                type="button"
                onClick={() => setPartnerDrawer({ ...partnerDrawer, tab: 'mappings' })}
                className="pb-2 border-b-2 transition-colors"
                style={{
                  borderColor: partnerDrawer.tab === 'mappings' ? 'var(--brand-primary)' : 'transparent',
                  color: partnerDrawer.tab === 'mappings' ? 'var(--text-primary)' : 'var(--text-secondary)',
                }}
              >
                Normalization Mappings
              </button>
            </div>

            {partnerDrawer.tab === 'profile' ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">Partner Code (snake_case)</label>
                    <input
                      required
                      disabled={partnerDrawer.mode === 'edit'}
                      value={partnerDrawer.code}
                      onChange={(e) => setPartnerDrawer({ ...partnerDrawer, code: e.target.value })}
                      placeholder="custom_voice_partner"
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">Operational Mode</label>
                    <select
                      value={partnerDrawer.status}
                      onChange={(e) =>
                        setPartnerDrawer({
                          ...partnerDrawer,
                          status: e.target.value as 'active' | 'sandbox' | 'stub' | 'archived',
                        })
                      }
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    >
                      <option value="active">Active Production</option>
                      <option value="sandbox">Sandbox Mode</option>
                      <option value="stub">Stub Adapter</option>
                      {partnerDrawer.code !== 'native_voicebot' && <option value="archived">Archived</option>}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">
                    Display Name (Admin Governance Only)
                  </label>
                  <input
                    required
                    value={partnerDrawer.displayName}
                    onChange={(e) => setPartnerDrawer({ ...partnerDrawer, displayName: e.target.value })}
                    placeholder="Enterprise Telephony Partner"
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">
                      Default API Base URL (HTTPS, optional)
                    </label>
                    <input
                      value={partnerDrawer.defaultBaseUrl}
                      onChange={(e) => setPartnerDrawer({ ...partnerDrawer, defaultBaseUrl: e.target.value })}
                      placeholder="https://api.partner-gateway.example/v1"
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--text-secondary)] mb-1">API Timeout (ms)</label>
                    <input
                      type="number"
                      min={1000}
                      max={60000}
                      value={partnerDrawer.defaultTimeoutMs}
                      onChange={(e) =>
                        setPartnerDrawer({ ...partnerDrawer, defaultTimeoutMs: Number(e.target.value) || 15000 })
                      }
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-2">
                    Supported Adapter Capabilities
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {[
                      { key: 'outboundBatch', label: 'Outbound Batch' },
                      { key: 'inboundDid', label: 'Inbound DID' },
                      { key: 'webhooks', label: 'Webhook Ingress' },
                      { key: 'pollingFallback', label: 'Polling Fallback' },
                      { key: 'streaming', label: 'Live Streaming' },
                      { key: 'webTestCalls', label: 'Web Test Calls' },
                    ].map((cap) => (
                      <label
                        key={cap.key}
                        className="flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={Boolean(partnerDrawer.capFlags[cap.key])}
                          onChange={(e) =>
                            setPartnerDrawer({
                              ...partnerDrawer,
                              capFlags: { ...partnerDrawer.capFlags, [cap.key]: e.target.checked },
                            })
                          }
                        />
                        <span>{cap.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-5 text-xs">
                <p className="text-[11px] text-[var(--text-secondary)]">
                  Map upstream partner status codes, outcomes, and extracted payload keys to standardized Flow Comm internal schemas.
                </p>

                {/* Status Mappings */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text-primary)]">Provider Status → Internal Call Status</span>
                    <button
                      type="button"
                      onClick={() =>
                        setPartnerDrawer({
                          ...partnerDrawer,
                          statusRows: [...partnerDrawer.statusRows, { ext: '', internal: 'completed' }],
                        })
                      }
                      className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)]"
                    >
                      <Plus className="h-3 w-3" /> Add Status
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {partnerDrawer.statusRows.map((row, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                        <input
                          value={row.ext}
                          onChange={(e) => {
                            const next = [...partnerDrawer.statusRows];
                            next[idx] = { ...row, ext: e.target.value };
                            setPartnerDrawer({ ...partnerDrawer, statusRows: next });
                          }}
                          placeholder="upstream_status_key"
                          className="col-span-6 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-[11px]"
                        />
                        <select
                          value={row.internal}
                          onChange={(e) => {
                            const next = [...partnerDrawer.statusRows];
                            next[idx] = { ...row, internal: e.target.value };
                            setPartnerDrawer({ ...partnerDrawer, statusRows: next });
                          }}
                          className="col-span-5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1.5 font-mono text-[11px]"
                        >
                          <option value="completed">completed</option>
                          <option value="busy">busy</option>
                          <option value="no_answer">no_answer</option>
                          <option value="failed">failed</option>
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            setPartnerDrawer({
                              ...partnerDrawer,
                              statusRows: partnerDrawer.statusRows.filter((_, i) => i !== idx),
                            })
                          }
                          aria-label="Remove status rule"
                          className="col-span-1 flex justify-center text-[var(--status-danger-text)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Outcome Mappings */}
                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text-primary)]">Provider Outcome → Tenant Disposition</span>
                    <button
                      type="button"
                      onClick={() =>
                        setPartnerDrawer({
                          ...partnerDrawer,
                          outcomeRows: [...partnerDrawer.outcomeRows, { ext: '', internal: 'Interested' }],
                        })
                      }
                      className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)]"
                    >
                      <Plus className="h-3 w-3" /> Add Outcome
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {partnerDrawer.outcomeRows.map((row, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                        <input
                          value={row.ext}
                          onChange={(e) => {
                            const next = [...partnerDrawer.outcomeRows];
                            next[idx] = { ...row, ext: e.target.value };
                            setPartnerDrawer({ ...partnerDrawer, outcomeRows: next });
                          }}
                          placeholder="upstream_outcome_key"
                          className="col-span-6 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-[11px]"
                        />
                        <select
                          value={row.internal}
                          onChange={(e) => {
                            const next = [...partnerDrawer.outcomeRows];
                            next[idx] = { ...row, internal: e.target.value };
                            setPartnerDrawer({ ...partnerDrawer, outcomeRows: next });
                          }}
                          className="col-span-5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1.5 text-[11px]"
                        >
                          <option value="Interested">Interested</option>
                          <option value="Callback Scheduled">Callback Scheduled</option>
                          <option value="Follow Up">Follow Up</option>
                          <option value="Not Interested">Not Interested</option>
                          <option value="DND / Opt-Out">DND / Opt-Out</option>
                          <option value="Busy / No Answer">Busy / No Answer</option>
                          <option value="Wrong Number">Wrong Number</option>
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            setPartnerDrawer({
                              ...partnerDrawer,
                              outcomeRows: partnerDrawer.outcomeRows.filter((_, i) => i !== idx),
                            })
                          }
                          aria-label="Remove outcome rule"
                          className="col-span-1 flex justify-center text-[var(--status-danger-text)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Extracted Field Mappings */}
                <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text-primary)]">Extracted Payload Key Normalization</span>
                    <button
                      type="button"
                      onClick={() =>
                        setPartnerDrawer({
                          ...partnerDrawer,
                          fieldRows: [...partnerDrawer.fieldRows, { ext: '', internal: 'ai_outcome' }],
                        })
                      }
                      className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)]"
                    >
                      <Plus className="h-3 w-3" /> Add Field
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {partnerDrawer.fieldRows.map((row, idx) => (
                      <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                        <input
                          value={row.ext}
                          onChange={(e) => {
                            const next = [...partnerDrawer.fieldRows];
                            next[idx] = { ...row, ext: e.target.value };
                            setPartnerDrawer({ ...partnerDrawer, fieldRows: next });
                          }}
                          placeholder="upstream_payload_key"
                          className="col-span-6 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-[11px]"
                        />
                        <input
                          value={row.internal}
                          onChange={(e) => {
                            const next = [...partnerDrawer.fieldRows];
                            next[idx] = { ...row, internal: e.target.value };
                            setPartnerDrawer({ ...partnerDrawer, fieldRows: next });
                          }}
                          placeholder="target_var (e.g. preferred_slot)"
                          className="col-span-5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setPartnerDrawer({
                              ...partnerDrawer,
                              fieldRows: partnerDrawer.fieldRows.filter((_, i) => i !== idx),
                            })
                          }
                          aria-label="Remove field rule"
                          className="col-span-1 flex justify-center text-[var(--status-danger-text)]"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </EditDrawer>

      {/* Tenant Provider Binding Edit Drawer */}
      <EditDrawer
        open={Boolean(bindingDrawer?.open)}
        onClose={() => setBindingDrawer(null)}
        title={`Edit Binding: ${bindingDrawer?.tenantName || ''}`}
        subtitle="Update assigned voice adapter, modular engine drivers, rate limit, operational status, or rotate encrypted credentials."
        submitLabel="Save Binding"
        onSubmit={handleSaveBindingDrawer}
        saving={savingBindingDrawer}
        error={bindingDrawerError}
      >
        {bindingDrawer && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[var(--text-secondary)] mb-1">Voice Provider Adapter</label>
                <select
                  value={bindingDrawer.providerCode}
                  onChange={(e) => setBindingDrawer({ ...bindingDrawer, providerCode: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2"
                >
                  {(partners?.providers || []).map((p) => (
                    <option key={p.code} value={p.code}>
                      {p.displayName} ({p.status})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[var(--text-secondary)] mb-1">Binding Status</label>
                <select
                  value={bindingDrawer.status}
                  onChange={(e) =>
                    setBindingDrawer({ ...bindingDrawer, status: e.target.value as 'active' | 'paused' })
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2"
                >
                  <option value="active">Active</option>
                  <option value="paused">Paused</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[var(--text-secondary)] mb-1">STT Driver</label>
                <select
                  value={bindingDrawer.sttDriver}
                  onChange={(e) => setBindingDrawer({ ...bindingDrawer, sttDriver: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2"
                >
                  {(partners?.driverCatalog?.stt || []).map((d) => (
                    <option key={d.code} value={d.code}>{d.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[var(--text-secondary)] mb-1">LLM Driver</label>
                <select
                  value={bindingDrawer.llmDriver}
                  onChange={(e) => setBindingDrawer({ ...bindingDrawer, llmDriver: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2"
                >
                  {(partners?.driverCatalog?.llm || []).map((d) => (
                    <option key={d.code} value={d.code}>{d.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[var(--text-secondary)] mb-1">TTS Voice Driver</label>
                <select
                  value={bindingDrawer.ttsDriver}
                  onChange={(e) => setBindingDrawer({ ...bindingDrawer, ttsDriver: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2"
                >
                  {(partners?.driverCatalog?.tts || []).map((d) => (
                    <option key={d.code} value={d.code}>{d.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[var(--text-secondary)] mb-1">Rate Limit (req/s)</label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={bindingDrawer.rateLimitPerSec}
                  onChange={(e) =>
                    setBindingDrawer({ ...bindingDrawer, rateLimitPerSec: Number(e.target.value) || 20 })
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono"
                />
              </div>
            </div>

            <div className="border-t border-[var(--border-subtle)] pt-3 space-y-3">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                <KeyRound className="h-3.5 w-3.5" />
                <span>Credential Rotation (AES-256-GCM Encrypted)</span>
              </div>
              <input
                value={bindingDrawer.baseUrl}
                onChange={(e) => setBindingDrawer({ ...bindingDrawer, baseUrl: e.target.value })}
                placeholder="Override Partner Base URL (https://..., leave blank to keep)"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
              />
              <input
                type="password"
                autoComplete="new-password"
                value={bindingDrawer.apiKey}
                onChange={(e) => setBindingDrawer({ ...bindingDrawer, apiKey: e.target.value })}
                placeholder="New API Key (leave blank to keep stored key)"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
              />
              <input
                type="password"
                autoComplete="new-password"
                value={bindingDrawer.webhookSecret}
                onChange={(e) => setBindingDrawer({ ...bindingDrawer, webhookSecret: e.target.value })}
                placeholder="New Webhook HMAC Secret (leave blank to keep stored)"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
              />
              <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={bindingDrawer.replaceCredentials}
                  onChange={(e) => setBindingDrawer({ ...bindingDrawer, replaceCredentials: e.target.checked })}
                />
                <span>Replace all existing stored keys instead of merging</span>
              </label>
            </div>
          </div>
        )}
      </EditDrawer>

      {/* Dependency-Aware Archive / Remove Confirmation */}
      <ConfirmActionModal
        open={Boolean(confirmTarget)}
        onClose={() => setConfirmTarget(null)}
        title={confirmTarget?.title || 'Confirm Action'}
        description={confirmTarget?.description || ''}
        archiveLabel={confirmTarget?.kind === 'binding' ? 'Pause Binding' : 'Archive Partner'}
        confirmDeleteLabel={confirmTarget?.kind === 'binding' ? 'Remove Binding' : 'Delete Permanently'}
        dependencyWarning={confirmTarget?.conflict || null}
        busyAction={confirmTarget?.busy || null}
        error={confirmTarget?.error || null}
        onArchive={() => void executeConfirmAction('archive')}
        onConfirmDelete={() => void executeConfirmAction('delete')}
      />
    </div>
  );
};
