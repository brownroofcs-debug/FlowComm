export const SYSTEM_ROLES = [
  'SUPER_ADMIN',
  'PLATFORM_ADMIN',
  'TENANT_ADMIN',
  'TENANT_USER',
] as const;
export type SystemRole = (typeof SYSTEM_ROLES)[number];

export const TENANT_PRESET_ROLES = ['CAMPAIGN_MANAGER', 'ANALYST', 'VIEWER'] as const;
export type TenantPresetRole = (typeof TENANT_PRESET_ROLES)[number];

export const TENANT_PERMISSIONS = [
  'upload_leads',
  'edit_leads',
  'start_pause_stop_campaigns',
  'view_prompts',
  'view_reports',
  'download_reports',
  'listen_recordings',
  'read_transcripts',
  'view_unmasked_phone',
  'manage_users',
  'view_billing',
] as const;
export type TenantPermission = (typeof TENANT_PERMISSIONS)[number];

export const PLATFORM_PERMISSIONS = [
  'manage_tenants',
  'manage_partners',
  'view_billing',
  'view_audit_logs',
  'impersonate_tenant',
] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

export const PRESET_ROLE_DEFAULTS: Record<TenantPresetRole, Record<TenantPermission, boolean>> = {
  CAMPAIGN_MANAGER: {
    upload_leads: true,
    edit_leads: true,
    start_pause_stop_campaigns: true,
    view_prompts: true,
    view_reports: true,
    download_reports: true,
    listen_recordings: true,
    read_transcripts: true,
    view_unmasked_phone: false,
    manage_users: false,
    view_billing: false,
  },
  ANALYST: {
    upload_leads: false,
    edit_leads: false,
    start_pause_stop_campaigns: false,
    view_prompts: true,
    view_reports: true,
    download_reports: true,
    listen_recordings: true,
    read_transcripts: true,
    view_unmasked_phone: false,
    manage_users: false,
    view_billing: true,
  },
  VIEWER: {
    upload_leads: false,
    edit_leads: false,
    start_pause_stop_campaigns: false,
    view_prompts: false,
    view_reports: true,
    download_reports: false,
    listen_recordings: false,
    read_transcripts: false,
    view_unmasked_phone: false,
    manage_users: false,
    view_billing: false,
  },
};

export function resolveEffectivePermissions(
  systemRole: string,
  presetRole: string,
  overrides: Record<string, boolean> | null | undefined
): Record<TenantPermission, boolean> {
  if (systemRole === 'SUPER_ADMIN' || systemRole === 'PLATFORM_ADMIN' || systemRole === 'TENANT_ADMIN') {
    const allTrue = {} as Record<TenantPermission, boolean>;
    for (const key of TENANT_PERMISSIONS) {
      allTrue[key] = true;
    }
    return allTrue;
  }

  const base =
    PRESET_ROLE_DEFAULTS[(presetRole as TenantPresetRole) || 'VIEWER'] ||
    PRESET_ROLE_DEFAULTS.VIEWER;

  const resolved = { ...base };
  if (overrides) {
    for (const key of TENANT_PERMISSIONS) {
      if (typeof overrides[key] === 'boolean') {
        resolved[key] = overrides[key];
      }
    }
  }
  return resolved;
}

export function resolvePlatformPermissions(
  systemRole: string,
  scoped: Record<string, boolean> | null | undefined
): Record<PlatformPermission, boolean> {
  if (systemRole === 'SUPER_ADMIN') {
    return {
      manage_tenants: true,
      manage_partners: true,
      view_billing: true,
      view_audit_logs: true,
      impersonate_tenant: true,
    };
  }
  if (systemRole === 'PLATFORM_ADMIN') {
    return {
      manage_tenants: Boolean(scoped?.manage_tenants),
      manage_partners: Boolean(scoped?.manage_partners),
      view_billing: Boolean(scoped?.view_billing),
      view_audit_logs: Boolean(scoped?.view_audit_logs),
      impersonate_tenant: Boolean(scoped?.impersonate_tenant),
    };
  }
  return {
    manage_tenants: false,
    manage_partners: false,
    view_billing: false,
    view_audit_logs: false,
    impersonate_tenant: false,
  };
}
