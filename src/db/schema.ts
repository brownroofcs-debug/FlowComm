import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. Tenants (White-label business clients)
export const tenants = pgTable('tenants', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  brandTitle: text('brand_title').notNull(),
  accentColor: text('accent_color').notNull().default('#3730A3'),
  timezone: text('timezone').notNull().default('Asia/Kolkata'),
  maskPhoneByDefault: boolean('mask_phone_by_default').notNull().default(true),
  retentionDays: integer('retention_days').notNull().default(180),
  ratePerMinuteInr: numeric('rate_per_minute_inr', { precision: 10, scale: 4 }).notNull().default('3.3000'),
  billingPulseSec: integer('billing_pulse_sec').notNull().default(1),
  internalCostPerMinuteInr: numeric('internal_cost_per_minute_inr', { precision: 10, scale: 4 }).notNull().default('1.4500'),
  gstPercent: numeric('gst_percent', { precision: 5, scale: 2 }).notNull().default('18.00'),
  showUsageToTenant: boolean('show_usage_to_tenant').notNull().default(true),
  status: text('status').notNull().default('active'), // active | suspended
  dataClassification: text('data_classification').notNull().default('confidential'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 1b. Tenant Domains (Hostname-based tenant resolution before login)
export const tenantDomains = pgTable(
  'tenant_domains',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    hostname: text('hostname').notNull().unique(),
    isPrimary: boolean('is_primary').notNull().default(false),
    verified: boolean('verified').notNull().default(true),
    status: text('status').notNull().default('active'), // active | pending | suspended
    dataClassification: text('data_classification').notNull().default('internal'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_td_tenant_id').on(table.tenantId)]
);

// 1c. Tenant Themes (Dynamic white-label branding & light/dark tokens)
export const tenantThemes = pgTable(
  'tenant_themes',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    productName: text('product_name').notNull().default('Flow Comm'),
    logoUrl: text('logo_url').notNull().default(''),
    faviconUrl: text('favicon_url').notNull().default(''),
    primaryColor: text('primary_color').notNull().default('#3730A3'),
    accentColor: text('accent_color').notNull().default('#0D9488'),
    darkPrimaryColor: text('dark_primary_color').notNull().default('#6366F1'),
    darkAccentColor: text('dark_accent_color').notNull().default('#14B8A6'),
    defaultMode: text('default_mode').notNull().default('light'), // light | dark
    dataClassification: text('data_classification').notNull().default('internal'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_tt_tenant_id').on(table.tenantId)]
);

// 2. Users & RBAC + TOTP 2FA + Extensible Auth
export const users = pgTable(
  'users',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').notNull().unique(), // Firebase Auth UID or IdP subject
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
    systemRole: text('system_role').notNull().default('TENANT_USER'), // SUPER_ADMIN | PLATFORM_ADMIN | TENANT_ADMIN | TENANT_USER
    tenantId: integer('tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    presetRole: text('preset_role').notNull().default('VIEWER'), // CAMPAIGN_MANAGER | ANALYST | VIEWER
    permissionsJson: jsonb('permissions_json').$type<Record<string, boolean>>().notNull().default({}),
    platformPermissionsJson: jsonb('platform_permissions_json').$type<Record<string, boolean>>().notNull().default({}),
    passwordHash: text('password_hash'),
    passwordResetTokenHash: text('password_reset_token_hash'),
    passwordResetExpiresAt: timestamp('password_reset_expires_at', { withTimezone: true }),
    inviteTokenHash: text('invite_token_hash'),
    inviteExpiresAt: timestamp('invite_expires_at', { withTimezone: true }),
    totpSecretEnc: text('totp_secret_enc'),
    totpEnabled: boolean('totp_enabled').notNull().default(false),
    failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    sessionVersion: integer('session_version').notNull().default(1),
    authProvider: text('auth_provider').notNull().default('firebase_google'), // firebase_google | local | saml | oidc
    status: text('status').notNull().default('active'), // active | invited | disabled
    dataClassification: text('data_classification').notNull().default('restricted_pii'),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_users_tenant_id').on(table.tenantId)]
);

// 2b. Normalized RBAC Catalog & User Permission Overrides
export const roles = pgTable('roles', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  scope: text('scope').notNull().default('tenant'), // platform | tenant
  description: text('description').notNull().default(''),
  dataClassification: text('data_classification').notNull().default('internal'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const permissions = pgTable('permissions', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  scope: text('scope').notNull().default('tenant'), // platform | tenant
  description: text('description').notNull().default(''),
  dataClassification: text('data_classification').notNull().default('internal'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const userPermissions = pgTable(
  'user_permissions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    tenantId: integer('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    permissionCode: text('permission_code').notNull(),
    allowed: boolean('allowed').notNull().default(true),
    dataClassification: text('data_classification').notNull().default('confidential'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_user_perm_code').on(table.userId, table.permissionCode),
    index('idx_up_tenant_id').on(table.tenantId),
  ]
);

// 2c. Server-side Sessions (Idle + Absolute Timeout + Revocation)
export const sessions = pgTable(
  'sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    tenantId: integer('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    authProvider: text('auth_provider').notNull().default('local'),
    twoFactorVerified: boolean('two_factor_verified').notNull().default(false),
    ipAddress: text('ip_address').notNull().default('0.0.0.0'),
    userAgent: text('user_agent').notNull().default('unknown'),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).defaultNow().notNull(),
    idleExpiresAt: timestamp('idle_expires_at', { withTimezone: true }).notNull(),
    absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    dataClassification: text('data_classification').notNull().default('confidential'),
    retentionDays: integer('retention_days').notNull().default(180),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_sessions_user_id').on(table.userId),
    index('idx_sessions_tenant_id').on(table.tenantId),
  ]
);

// 3. Audited Impersonation Sessions (Super/Platform Admin -> Tenant)
export const impersonationSessions = pgTable('impersonation_sessions', {
  id: serial('id').primaryKey(),
  actorUserId: integer('actor_user_id')
    .references(() => users.id)
    .notNull(),
  targetTenantId: integer('target_tenant_id')
    .references(() => tenants.id)
    .notNull(),
  reason: text('reason').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

// 4. Voice Providers / Partners (RESTRICTED: Super/Platform Admin ONLY — never exposed to tenants)
export const voiceProviders = pgTable('voice_providers', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(), // native_voicebot | claritel | voxket | aurexion
  displayName: text('display_name').notNull(),
  kind: text('kind').notNull().default('external'), // native | external
  capabilitiesJson: jsonb('capabilities_json').$type<Record<string, unknown>>().notNull().default({}),
  mappingConfigJson: jsonb('mapping_config_json').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').notNull().default('active'), // active | sandbox | stub | archived
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const partners = pgTable('partners', {
  id: serial('id').primaryKey(),
  code: text('code').notNull().unique(),
  displayName: text('display_name').notNull(),
  kind: text('kind').notNull().default('external'),
  capabilitiesJson: jsonb('capabilities_json').$type<Record<string, unknown>>().notNull().default({}),
  mappingConfigJson: jsonb('mapping_config_json').$type<Record<string, unknown>>().notNull().default({}),
  status: text('status').notNull().default('active'),
  dataClassification: text('data_classification').notNull().default('restricted'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 5. Tenant-to-Provider Mapping & Encrypted Credentials (RESTRICTED: Super/Platform Admin ONLY)
export const tenantProviderConfigs = pgTable(
  'tenant_provider_configs',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    providerId: integer('provider_id')
      .references(() => voiceProviders.id)
      .notNull(),
    opaqueWebhookToken: text('opaque_webhook_token').notNull().unique(),
    credentialsEnc: text('credentials_enc').notNull().default(''),
    engineConfigJson: jsonb('engine_config_json').$type<Record<string, unknown>>().notNull().default({}),
    rateLimitPerSec: integer('rate_limit_per_sec').notNull().default(15),
    isDefault: boolean('is_default').notNull().default(true),
    status: text('status').notNull().default('active'),
    lastHealthCheckAt: timestamp('last_health_check_at', { withTimezone: true }),
    lastHealthStatus: text('last_health_status'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_tpc_tenant_id').on(table.tenantId)]
);

export const tenantPartnerAccounts = pgTable(
  'tenant_partner_accounts',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    partnerId: integer('partner_id')
      .references(() => partners.id)
      .notNull(),
    opaqueAccountToken: text('opaque_account_token').notNull().unique(),
    credentialsEnc: text('credentials_enc').notNull().default(''),
    engineConfigJson: jsonb('engine_config_json').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('active'),
    dataClassification: text('data_classification').notNull().default('restricted'),
    retentionDays: integer('retention_days').notNull().default(180),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_tpa_tenant_id').on(table.tenantId)]
);

// 6. Agents (White-labeled; internal providerId stripped from tenant payloads)
export const agents = pgTable(
  'agents',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    providerId: integer('provider_id')
      .references(() => voiceProviders.id)
      .notNull(),
    externalAgentRef: text('external_agent_ref'), // Server-side only
    name: text('name').notNull(),
    callType: text('call_type').notNull().default('both'), // inbound | outbound | both
    specialization: text('specialization').notNull().default('General'),
    voiceLabel: text('voice_label').notNull().default('Kore (Warm Neutral)'),
    language: text('language').notNull().default('en-IN / hi-IN'),
    firstMessage: text('first_message').notNull(),
    activePromptText: text('active_prompt_text').notNull(),
    activeVersion: integer('active_version').notNull().default(1),
    sourceOfTruth: text('source_of_truth').notNull().default('platform'), // platform | provider
    engineProfileJson: jsonb('engine_profile_json').$type<Record<string, unknown>>().notNull().default({}),
    enableRag: boolean('enable_rag').notNull().default(false),
    callDynamicsJson: jsonb('call_dynamics_json').$type<Record<string, unknown>>().notNull().default({}),
    postCallExtractionJson: jsonb('post_call_extraction_json')
      .$type<Array<Record<string, unknown>>>()
      .notNull()
      .default([]),
    behaviorConfigJson: jsonb('behavior_config_json').$type<Record<string, unknown>>().notNull().default({}),
    dictionaryJson: jsonb('dictionary_json').$type<Array<Record<string, unknown>>>().notNull().default([]),
    actionsConfigJson: jsonb('actions_config_json').$type<Record<string, unknown>>().notNull().default({}),
    syncStatus: text('sync_status').notNull().default('synced'), // synced | pending | failed
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    status: text('status').notNull().default('active'), // active | paused | draft
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_agents_tenant_id').on(table.tenantId)]
);

// 6b. Agent Knowledge Base Files (RAG Chunks & Document Grounding)
export const agentKnowledgeFiles = pgTable(
  'agent_knowledge_files',
  {
    id: serial('id').primaryKey(),
    agentId: integer('agent_id')
      .references(() => agents.id, { onDelete: 'cascade' })
      .notNull(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull().default('text/plain'),
    sizeBytes: integer('size_bytes').notNull().default(0),
    charCount: integer('char_count').notNull().default(0),
    extractedText: text('extracted_text').notNull().default(''),
    chunksJson: jsonb('chunks_json')
      .$type<Array<{ index: number; text: string; tokens: string[]; embedding?: number[] }>>()
      .notNull()
      .default([]),
    enabled: boolean('enabled').notNull().default(true),
    createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_akf_tenant_agent').on(table.tenantId, table.agentId)]
);

// 7. Agent Prompt Versions (Version history, diff, sync & rollback)
export const agentPromptVersions = pgTable(
  'agent_prompt_versions',
  {
    id: serial('id').primaryKey(),
    agentId: integer('agent_id')
      .references(() => agents.id, { onDelete: 'cascade' })
      .notNull(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    version: integer('version').notNull(),
    promptText: text('prompt_text').notNull(),
    firstMessage: text('first_message').notNull(),
    sourceOfTruth: text('source_of_truth').notNull().default('platform'),
    changeNote: text('change_note').notNull().default('Initial version'),
    syncStatus: text('sync_status').notNull().default('synced'), // synced | pending | failed
    syncError: text('sync_error').notNull().default(''),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    syncedAt: timestamp('synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_apv_agent_id').on(table.agentId)]
);

// 7b. Public Shareable Web Test Links (No-login voice agent testing)
export const agentShareLinks = pgTable(
  'agent_share_links',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    agentId: integer('agent_id')
      .references(() => agents.id, { onDelete: 'cascade' })
      .notNull(),
    createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    label: text('label').notNull().default('Web Test Link'),
    shareToken: text('share_token').notNull().unique(),
    passcodeHash: text('passcode_hash'),
    maxCalls: integer('max_calls'), // null = unlimited
    usedCalls: integer('used_calls').notNull().default(0),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_asl_tenant_agent').on(table.tenantId, table.agentId)]
);

// 8. Custom Lead Field Definitions per Tenant
export const leadFieldDefinitions = pgTable(
  'lead_field_definitions',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    fieldKey: text('field_key').notNull(),
    label: text('label').notNull(),
    fieldType: text('field_type').notNull().default('text'), // text | number | date | boolean | choice
    required: boolean('required').notNull().default(false),
    isAgentVar: boolean('is_agent_var').notNull().default(true),
    optionsJson: jsonb('options_json').$type<string[]>().notNull().default([]),
    validationRulesJson: jsonb('validation_rules_json')
      .$type<{
        minLength?: number;
        maxLength?: number;
        pattern?: string;
        min?: number;
        max?: number;
        minDate?: string;
        maxDate?: string;
      }>()
      .notNull()
      .default({}),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_lfd_tenant_key').on(table.tenantId, table.fieldKey)]
);

// 9. Lead Lists & Import Jobs
export const leadLists = pgTable(
  'lead_lists',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    sourceFilename: text('source_filename'),
    totalRows: integer('total_rows').notNull().default(0),
    validRows: integer('valid_rows').notNull().default(0),
    errorRows: integer('error_rows').notNull().default(0),
    status: text('status').notNull().default('ready'), // processing | ready | failed
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_lead_lists_tenant_id').on(table.tenantId)]
);

export const leadImportJobs = pgTable(
  'lead_import_jobs',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    listId: integer('list_id')
      .references(() => leadLists.id, { onDelete: 'cascade' })
      .notNull(),
    filename: text('filename').notNull(),
    totalRows: integer('total_rows').notNull().default(0),
    processedRows: integer('processed_rows').notNull().default(0),
    validRows: integer('valid_rows').notNull().default(0),
    duplicateRows: integer('duplicate_rows').notNull().default(0),
    dndSuppressedRows: integer('dnd_suppressed_rows').notNull().default(0),
    invalidPhoneRows: integer('invalid_phone_rows').notNull().default(0),
    missingRequiredRows: integer('missing_required_rows').notNull().default(0),
    invalidTypeRows: integer('invalid_type_rows').notNull().default(0),
    errorRows: integer('error_rows').notNull().default(0),
    columnMappingJson: jsonb('column_mapping_json').$type<Record<string, string>>().notNull().default({}),
    status: text('status').notNull().default('completed'), // queued | processing | completed | failed
    errorMessage: text('error_message'),
    errorReportCsv: text('error_report_csv'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_lij_tenant_id').on(table.tenantId)]
);

// 10. Leads (Encrypted phone + HMAC hash for dedupe + DND/Opt-out)
export const leads = pgTable(
  'leads',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    listId: integer('list_id')
      .references(() => leadLists.id, { onDelete: 'cascade' })
      .notNull(),
    fullName: text('full_name').notNull().default(''),
    phoneE164Enc: text('phone_e164_enc').notNull(),
    phoneMasked: text('phone_masked').notNull(),
    phoneHash: text('phone_hash').notNull(),
    customDataJson: jsonb('custom_data_json').$type<Record<string, unknown>>().notNull().default({}),
    tagsJson: jsonb('tags_json').$type<string[]>().notNull().default([]),
    dndFlag: boolean('dnd_flag').notNull().default(false),
    optOutFlag: boolean('opt_out_flag').notNull().default(false),
    status: text('status').notNull().default('pending'), // pending | dialed | completed | suppressed
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_leads_tenant_list').on(table.tenantId, table.listId),
    index('idx_leads_tenant_hash').on(table.tenantId, table.phoneHash),
    index('idx_leads_tenant_status_flags').on(table.tenantId, table.status, table.dndFlag, table.optOutFlag),
  ]
);

// 11. DND / Opt-Out Registry
export const dncOptOuts = pgTable(
  'dnc_opt_outs',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    phoneHash: text('phone_hash').notNull(),
    phoneMasked: text('phone_masked').notNull(),
    source: text('source').notNull().default('admin'), // admin | user_opt_out | dnd
    reason: text('reason').notNull().default('Requested opt-out'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('uq_dnc_tenant_hash').on(table.tenantId, table.phoneHash)]
);

// 12. Campaigns (Hybrid dialer orchestrator + <60s controlEpoch)
export const campaigns = pgTable(
  'campaigns',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    agentId: integer('agent_id')
      .references(() => agents.id)
      .notNull(),
    listId: integer('list_id')
      .references(() => leadLists.id)
      .notNull(),
    status: text('status').notNull().default('draft'), // draft | running | paused | stopped | completed
    callingWindowStart: text('calling_window_start').notNull().default('09:00'),
    callingWindowEnd: text('calling_window_end').notNull().default('20:00'),
    callingDaysJson: jsonb('calling_days_json')
      .$type<string[]>()
      .notNull()
      .default(['mon', 'tue', 'wed', 'thu', 'fri', 'sat']),
    timezone: text('timezone').notNull().default('Asia/Kolkata'),
    maxRetries: integer('max_retries').notNull().default(2),
    retryIntervalMin: integer('retry_interval_min').notNull().default(60),
    retryableStatusesJson: jsonb('retryable_statuses_json')
      .$type<string[]>()
      .notNull()
      .default(['busy', 'no_answer', 'failed']),
    retryBackoffType: text('retry_backoff_type').notNull().default('exponential'), // exponential | fixed
    concurrencyCap: integer('concurrency_cap').notNull().default(10),
    callerId: text('caller_id').notNull().default('+918045680000'),
    controlEpoch: integer('control_epoch').notNull().default(1),
    scheduledStartAt: timestamp('scheduled_start_at', { withTimezone: true }),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_campaigns_tenant_status').on(table.tenantId, table.status)]
);

// 12b. Campaign Dispatch Queue Jobs (Idempotency, exponential backoff & DLQ tracking)
export const campaignDispatchJobs = pgTable(
  'campaign_dispatch_jobs',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    campaignId: integer('campaign_id')
      .references(() => campaigns.id, { onDelete: 'cascade' })
      .notNull(),
    leadId: integer('lead_id')
      .references(() => leads.id, { onDelete: 'cascade' })
      .notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    attemptNumber: integer('attempt_number').notNull().default(1),
    maxAttempts: integer('max_attempts').notNull().default(3),
    status: text('status').notNull().default('queued'), // queued | dialing | retry_wait | completed | dlq | cancelled | suppressed
    lastCallStatus: text('last_call_status'),
    lastError: text('last_error'),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).defaultNow().notNull(),
    controlEpochSnapshot: integer('control_epoch_snapshot').notNull().default(1),
    queueBackend: text('queue_backend').notNull().default('db'), // bullmq | db
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_cdj_idempotency').on(table.idempotencyKey),
    index('idx_cdj_tenant_camp_status').on(table.tenantId, table.campaignId, table.status),
    index('idx_cdj_next_run').on(table.status, table.nextRunAt),
  ]
);

// 13a. Tenant Disposition Catalog (Add/rename/reorder/remove/fallback)
export const tenantDispositions = pgTable(
  'tenant_dispositions',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    tone: text('tone').notNull().default('neutral'), // success | warning | danger | info | neutral
    sortOrder: integer('sort_order').notNull().default(0),
    isFallback: boolean('is_fallback').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_tdisp_tenant_name').on(table.tenantId, table.name),
    index('idx_tdisp_tenant_order').on(table.tenantId, table.sortOrder),
  ]
);

// 13b. Dispositions Rules (Ordered rules + fallback + re-classification)
export const dispositionRules = pgTable(
  'disposition_rules',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    priority: integer('priority').notNull().default(10),
    keywordsJson: jsonb('keywords_json').$type<string[]>().notNull().default([]),
    minDurationSec: integer('min_duration_sec').notNull().default(0),
    maxDurationSec: integer('max_duration_sec'),
    callStatusMatch: text('call_status_match').notNull().default('any'), // any | completed | busy | no_answer | failed
    aiOutcomeMatch: text('ai_outcome_match').notNull().default(''),
    signalMatch: text('signal_match').notNull().default('none'), // none | dnd_opt_out | wrong_number | busy_no_answer
    extractedFieldKey: text('extracted_field_key').notNull().default(''),
    extractedFieldOp: text('extracted_field_op').notNull().default('equals'), // equals | contains | exists | gt | lt
    extractedFieldValue: text('extracted_field_value').notNull().default(''),
    targetDisposition: text('target_disposition').notNull(),
    isFallback: boolean('is_fallback').notNull().default(false),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_disp_tenant_prio').on(table.tenantId, table.priority)]
);

// 13c. Background Disposition Re-classification Jobs
export const dispositionReclassJobs = pgTable(
  'disposition_reclass_jobs',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    triggeredByUserId: integer('triggered_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    triggerReason: text('trigger_reason').notNull().default('rule_update'),
    status: text('status').notNull().default('queued'), // queued | processing | completed | failed
    totalCalls: integer('total_calls').notNull().default(0),
    evaluatedCount: integer('evaluated_count').notNull().default(0),
    updatedCount: integer('updated_count').notNull().default(0),
    skippedManualCount: integer('skipped_manual_count').notNull().default(0),
    countsByDispositionJson: jsonb('counts_by_disposition_json').$type<Record<string, number>>().notNull().default({}),
    sampleExplanationsJson: jsonb('sample_explanations_json')
      .$type<Array<{ callId: number; leadName: string; disposition: string; reason: string; changed: boolean }>>()
      .notNull()
      .default([]),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_drj_tenant_id').on(table.tenantId)]
);

// 14. Inbound Number-to-Agent Routing
export const inboundRoutes = pgTable(
  'inbound_routes',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    didNumber: text('did_number').notNull(),
    label: text('label').notNull(),
    agentId: integer('agent_id')
      .references(() => agents.id)
      .notNull(),
    businessHoursStart: text('business_hours_start').notNull().default('09:00'),
    businessHoursEnd: text('business_hours_end').notNull().default('21:00'),
    businessDaysJson: jsonb('business_days_json')
      .$type<string[]>()
      .notNull()
      .default(['mon', 'tue', 'wed', 'thu', 'fri']),
    timezone: text('timezone').notNull().default('Asia/Kolkata'),
    fallbackAction: text('fallback_action').notNull().default('voicemail_callback'),
    fallbackMessage: text('fallback_message')
      .notNull()
      .default('Thank you for calling. Our team is currently outside business hours. Please leave your query and we will call you back shortly.'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_inbound_tenant_id').on(table.tenantId)]
);

// 15. Follow-up Templates & Dispatched Messages (WhatsApp / SMS)
export const followupTemplates = pgTable(
  'followup_templates',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    channel: text('channel').notNull().default('whatsapp'), // whatsapp | sms
    triggerDisposition: text('trigger_disposition').notNull(),
    name: text('name').notNull(),
    bodyTemplate: text('body_template').notNull(),
    unitCostInr: numeric('unit_cost_inr', { precision: 8, scale: 4 }).notNull().default('0.4500'),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_ft_tenant_id').on(table.tenantId)]
);

export const followupMessages = pgTable(
  'followup_messages',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    callId: integer('call_id').notNull(),
    templateId: integer('template_id').references(() => followupTemplates.id),
    channel: text('channel').notNull(),
    recipientMasked: text('recipient_masked').notNull(),
    renderedBody: text('rendered_body').notNull(),
    status: text('status').notNull().default('sent'), // queued | sent | delivered | failed
    costInr: numeric('cost_inr', { precision: 8, scale: 4 }).notNull().default('0.0000'),
    providerMessageRef: text('provider_message_ref'),
    errorMessage: text('error_message'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_fm_tenant_id').on(table.tenantId)]
);

// 16. Call Logs & Billing Ledger (High-volume indexed + retention controlled)
export const callLogs = pgTable(
  'call_logs',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    campaignId: integer('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    leadId: integer('lead_id').references(() => leads.id, { onDelete: 'set null' }),
    agentId: integer('agent_id')
      .references(() => agents.id)
      .notNull(),
    providerId: integer('provider_id').references(() => voiceProviders.id),
    direction: text('direction').notNull().default('outbound'), // outbound | inbound | web_test
    leadName: text('lead_name').notNull().default('Prospect'),
    phoneE164Enc: text('phone_e164_enc').notNull(),
    phoneMasked: text('phone_masked').notNull(),
    status: text('status').notNull().default('completed'), // completed | no_answer | busy | failed | in_progress
    disposition: text('disposition').notNull().default('Follow Up'),
    providerDisposition: text('provider_disposition'), // White-labeled upstream/engine disposition signal
    dispositionReason: text('disposition_reason').notNull().default(''),
    manualOverride: boolean('manual_override').notNull().default(false),
    durationSec: integer('duration_sec').notNull().default(0),
    billableSec: integer('billable_sec').notNull().default(0),
    extractedVarsJson: jsonb('extracted_vars_json').$type<Record<string, unknown>>().notNull().default({}),
    extractedDataJson: jsonb('extracted_data_json').$type<Record<string, unknown>>().notNull().default({}),
    transcriptEnc: text('transcript_enc').notNull().default(''),
    recordingAudioBase64: text('recording_audio_base64'), // Platform-stored media for preview/signed access
    recordingMime: text('recording_mime').default('audio/wav'),
    recordingStorageKey: text('recording_storage_key'),
    transcriptStorageKey: text('transcript_storage_key'),
    isTestCall: boolean('is_test_call').notNull().default(false),
    externalCallRef: text('external_call_ref'), // Server-side only, never leaked to tenant
    tenantChargeInr: numeric('tenant_charge_inr', { precision: 10, scale: 4 }).notNull().default('0.0000'),
    gstInr: numeric('gst_inr', { precision: 10, scale: 4 }).notNull().default('0.0000'),
    internalCostInr: numeric('internal_cost_inr', { precision: 10, scale: 4 }).notNull().default('0.0000'),
    marginInr: numeric('margin_inr', { precision: 10, scale: 4 }).notNull().default('0.0000'),
    costMetadataJson: jsonb('cost_metadata_json').$type<Record<string, unknown>>().notNull().default({}),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_calls_tenant_created').on(table.tenantId, table.createdAt),
    index('idx_calls_tenant_campaign').on(table.tenantId, table.campaignId),
    index('idx_calls_tenant_test_started').on(table.tenantId, table.isTestCall, table.startedAt),
    index('idx_calls_tenant_status_started').on(table.tenantId, table.status, table.startedAt),
    index('idx_calls_tenant_disp_started').on(table.tenantId, table.disposition, table.startedAt),
  ]
);

// 17. Saved Reports & Scheduled Delivery
export const savedReports = pgTable(
  'saved_reports',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    configJson: jsonb('config_json').$type<Record<string, unknown>>().notNull().default({}),
    scheduleFrequency: text('schedule_frequency').notNull().default('manual'), // manual | daily | weekly | monthly
    recipientEmailsJson: jsonb('recipient_emails_json').$type<string[]>().notNull().default([]),
    sharedUserIdsJson: jsonb('shared_user_ids_json').$type<number[]>().notNull().default([]),
    shareToken: text('share_token').notNull().unique(),
    lastDeliveredAt: timestamp('last_delivered_at', { withTimezone: true }),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_sr_tenant_id').on(table.tenantId)]
);

// 17b. Scheduled Report Delivery Log
export const reportDeliveries = pgTable(
  'report_deliveries',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    reportId: integer('report_id')
      .references(() => savedReports.id, { onDelete: 'cascade' })
      .notNull(),
    frequency: text('frequency').notNull().default('manual'),
    recipientEmailsJson: jsonb('recipient_emails_json').$type<string[]>().notNull().default([]),
    rowCount: integer('row_count').notNull().default(0),
    status: text('status').notNull().default('delivered'), // queued | delivered | failed
    summaryText: text('summary_text').notNull().default(''),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_rd_tenant_report').on(table.tenantId, table.reportId),
    index('idx_rd_tenant_delivered').on(table.tenantId, table.deliveredAt),
  ]
);

// 18. Export Jobs (Streamed Branded XLSX/CSV/PDF up to 1L+ rows)
export const exportJobs = pgTable(
  'export_jobs',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    format: text('format').notNull().default('xlsx'), // xlsx | csv | pdf
    status: text('status').notNull().default('completed'), // queued | processing | completed | failed
    filename: text('filename').notNull(),
    rowCount: integer('row_count').notNull().default(0),
    totalRows: integer('total_rows').notNull().default(0),
    processedRows: integer('processed_rows').notNull().default(0),
    filtersJson: jsonb('filters_json').$type<Record<string, unknown>>().notNull().default({}),
    columnsJson: jsonb('columns_json').$type<string[]>().notNull().default([]),
    storageKey: text('storage_key'),
    errorMessage: text('error_message').notNull().default(''),
    createdByUserId: integer('created_by_user_id').references(() => users.id),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ej_tenant_id').on(table.tenantId),
    index('idx_ej_tenant_created').on(table.tenantId, table.createdAt),
  ]
);

// 18b. Monthly Billing Statements (Per-Tenant Ledger + Super Admin Margin Snapshots)
export const billingStatements = pgTable(
  'billing_statements',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id')
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    periodMonth: text('period_month').notNull(), // YYYY-MM
    statementNumber: text('statement_number').notNull().unique(),
    totalCalls: integer('total_calls').notNull().default(0),
    connectedCalls: integer('connected_calls').notNull().default(0),
    totalBillableSec: integer('total_billable_sec').notNull().default(0),
    ratePerMinuteInr: numeric('rate_per_minute_inr', { precision: 10, scale: 4 }).notNull().default('3.3000'),
    billingPulseSec: integer('billing_pulse_sec').notNull().default(1),
    telephonyChargeInr: numeric('telephony_charge_inr', { precision: 12, scale: 4 }).notNull().default('0.0000'),
    messagingChargeInr: numeric('messaging_charge_inr', { precision: 12, scale: 4 }).notNull().default('0.0000'),
    gstPercent: numeric('gst_percent', { precision: 5, scale: 2 }).notNull().default('18.00'),
    gstInr: numeric('gst_inr', { precision: 12, scale: 4 }).notNull().default('0.0000'),
    totalPayableInr: numeric('total_payable_inr', { precision: 12, scale: 4 }).notNull().default('0.0000'),
    internalCostInr: numeric('internal_cost_inr', { precision: 12, scale: 4 }).notNull().default('0.0000'),
    marginInr: numeric('margin_inr', { precision: 12, scale: 4 }).notNull().default('0.0000'),
    status: text('status').notNull().default('open'), // open | finalized | paid
    generatedAt: timestamp('generated_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_bs_tenant_period').on(table.tenantId, table.periodMonth),
    index('idx_bs_tenant_id').on(table.tenantId),
  ]
);

// 19. Immutable Audit Logs (CERT-In 180+ day retention, hash-chained)
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).defaultNow().notNull(),
    actorUserId: integer('actor_user_id').references(() => users.id),
    actorRole: text('actor_role').notNull().default('SYSTEM'),
    impersonatorUserId: integer('impersonator_user_id').references(() => users.id),
    tenantId: integer('tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    ipAddress: text('ip_address').notNull().default('0.0.0.0'),
    userAgent: text('user_agent').notNull().default('unknown'),
    beforeSanitized: jsonb('before_sanitized').$type<Record<string, unknown> | null>().default(null),
    afterSanitized: jsonb('after_sanitized').$type<Record<string, unknown> | null>().default(null),
    metadataSanitized: jsonb('metadata_sanitized').$type<Record<string, unknown>>().notNull().default({}),
    prevHash: text('prev_hash').notNull().default('GENESIS'),
    dataClassification: text('data_classification').notNull().default('restricted_audit'),
    retentionDays: integer('retention_days').notNull().default(180),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_audit_tenant_occurred').on(table.tenantId, table.occurredAt)]
);

// 20. Dead Letter Events (Ops & Troubleshooting)
export const deadLetterEvents = pgTable(
  'dead_letter_events',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    queueName: text('queue_name').notNull(),
    payloadSanitized: jsonb('payload_sanitized').$type<Record<string, unknown>>().notNull().default({}),
    errorMessage: text('error_message').notNull(),
    attempts: integer('attempts').notNull().default(1),
    status: text('status').notNull().default('open'), // open | replayed | dismissed
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_dlq_status').on(table.status),
    index('idx_dlq_tenant_status_created').on(table.tenantId, table.status, table.createdAt),
  ]
);

// 21. Provider Sync & Health Telemetry (RESTRICTED: Super/Platform Admin ONLY)
export const providerSyncLogs = pgTable(
  'provider_sync_logs',
  {
    id: serial('id').primaryKey(),
    tenantId: integer('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    providerId: integer('provider_id')
      .references(() => voiceProviders.id, { onDelete: 'cascade' })
      .notNull(),
    operation: text('operation').notNull(), // capability_check | poll_calls | webhook | agent_sync | dial_dispatch
    status: text('status').notNull().default('ok'), // ok | error | degraded
    latencyMs: integer('latency_ms').notNull().default(0),
    syncedCount: integer('synced_count').notNull().default(0),
    errorMessage: text('error_message').notNull().default(''),
    detailsJson: jsonb('details_json').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('idx_psl_provider_created').on(table.providerId, table.createdAt)]
);
