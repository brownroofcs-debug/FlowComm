import crypto from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agentPromptVersions,
  agents,
  callLogs,
  campaigns,
  deadLetterEvents,
  dispositionRules,
  dncOptOuts,
  followupMessages,
  followupTemplates,
  inboundRoutes,
  leadFieldDefinitions,
  leadImportJobs,
  leadLists,
  leads,
  partners,
  permissions,
  roles,
  tenantDomains,
  tenantPartnerAccounts,
  tenantProviderConfigs,
  tenantThemes,
  tenants,
  userPermissions,
  users,
  voiceProviders,
} from '../../db/schema.ts';
import { PLATFORM_PERMISSIONS, PRESET_ROLE_DEFAULTS, TENANT_PERMISSIONS } from '../../shared/permissions.ts';
import { registerForbiddenWhiteLabelTerms } from '../../shared/error-codes.ts';
import { syncProviderMappingsFromDb } from '../adapters/mappings.ts';
import { registerPartnerAdapter } from '../adapters/registry.ts';
import { recordAuditLog } from './audit.ts';
import { encryptField, hashPassword, hmacPhoneHash, maskPhoneNumber } from './crypto.ts';

let seeded = false;
let seedingPromise: Promise<void> | null = null;

export async function ensurePlatformSeeded(): Promise<void> {
  if (seeded) return;
  if (seedingPromise) return seedingPromise;

  seedingPromise = (async () => {
    try {
      const [{ value: tenantCount }] = await db.select({ value: count() }).from(tenants);
      if (Number(tenantCount) > 0) {
        await ensurePhase1FoundationSeeded();
        seeded = true;
        return;
      }

      // 1. Seed Voice Providers (Super Admin restricted)
      const insertedProviders = await db
        .insert(voiceProviders)
        .values([
          {
            code: 'native_voicebot',
            displayName: 'Flow Comm Native Voicebot',
            kind: 'native',
            status: 'active',
            capabilitiesJson: {
              stt: ['gemini_transcribe', 'sarvam_saarika', 'openai_whisper'],
              llm: ['gemini_4_hydrogen', 'gemini_4_live', 'openai_gpt4o_mini'],
              tts: ['gemini_38_tts', 'sarvam_bulbul', 'murf_studio'],
              telephony: ['webrtc', 'sip_trunk'],
              webTestCalls: true,
            },
          },
          {
            code: 'claritel',
            displayName: 'Claritel Voice Cloud',
            kind: 'external',
            status: 'sandbox',
            capabilitiesJson: {
              outboundBatch: true,
              inboundDid: true,
              webhooks: true,
              pollingFallback: true,
            },
          },
          {
            code: 'voxket',
            displayName: 'Voxket AI Voice',
            kind: 'external',
            status: 'stub',
            capabilitiesJson: { stub: true },
          },
          {
            code: 'aurexion',
            displayName: 'Aurexion Telephony',
            kind: 'external',
            status: 'stub',
            capabilitiesJson: { stub: true },
          },
        ])
        .returning();

      const nativeProvider = insertedProviders.find((p) => p.code === 'native_voicebot')!;
      const claritelProvider = insertedProviders.find((p) => p.code === 'claritel')!;

      // 2. Seed Two White-Label Tenants
      const [apexTenant, medcareTenant] = await db
        .insert(tenants)
        .values([
          {
            slug: 'apex-finserve',
            name: 'Apex FinServe India',
            brandTitle: 'Apex Voice Desk',
            accentColor: '#3730A3',
            timezone: 'Asia/Kolkata',
            maskPhoneByDefault: true,
            retentionDays: 180,
            ratePerMinuteInr: '3.3000',
            internalCostPerMinuteInr: '1.4500',
            gstPercent: '18.00',
            showUsageToTenant: true,
          },
          {
            slug: 'medcare-diagnostics',
            name: 'MedCare Diagnostics',
            brandTitle: 'MedCare Concierge',
            accentColor: '#0D9488',
            timezone: 'Asia/Kolkata',
            maskPhoneByDefault: true,
            retentionDays: 180,
            ratePerMinuteInr: '3.0000',
            internalCostPerMinuteInr: '1.3500',
            gstPercent: '18.00',
            showUsageToTenant: true,
          },
        ])
        .returning();

      // 3. Seed Tenant-to-Provider Mapping (Restricted)
      await db.insert(tenantProviderConfigs).values([
        {
          tenantId: apexTenant.id,
          providerId: nativeProvider.id,
          opaqueWebhookToken: `wh_${crypto.randomBytes(12).toString('hex')}`,
          credentialsEnc: encryptField(JSON.stringify({ mode: 'native_managed' })),
          engineConfigJson: {
            sttDriver: 'gemini_transcribe',
            llmDriver: 'gemini_4_hydrogen',
            ttsDriver: 'gemini_38_tts',
            telephonyDriver: 'webrtc',
            voiceName: 'Kore',
            languageCode: 'en-IN',
          },
          rateLimitPerSec: 25,
          isDefault: true,
          lastHealthCheckAt: new Date(),
          lastHealthStatus: 'healthy',
        },
        {
          tenantId: medcareTenant.id,
          providerId: claritelProvider.id,
          opaqueWebhookToken: `wh_${crypto.randomBytes(12).toString('hex')}`,
          credentialsEnc: encryptField(JSON.stringify({ mode: 'sandbox' })),
          engineConfigJson: {
            sttDriver: 'sarvam_saarika',
            llmDriver: 'gemini_4_hydrogen',
            ttsDriver: 'sarvam_bulbul',
            telephonyDriver: 'sip_trunk',
            voiceName: 'anushka',
            languageCode: 'hi-IN',
          },
          rateLimitPerSec: 15,
          isDefault: true,
          lastHealthCheckAt: new Date(),
          lastHealthStatus: 'sandbox_ready',
        },
      ]);

      // 4. Seed Agents + Prompt History
      const promptLoanV1 =
        'You are Ananya, a polite relationship advisor calling on behalf of Apex FinServe India. Confirm whether the customer is interested in reviewing their pre-approved personal loan top-up offer, verify their preferred callback slot, and answer queries clearly without pressure.';
      const promptLoanV2 =
        'You are Ananya, a senior advisor calling from Apex FinServe India. Greet the customer warmly using their name, mention their pre-approved top-up eligibility in INR, confirm preferred callback time in IST, and thank them politely if they opt out.';
      const promptKyc =
        'You are Vikram from Apex FinServe India compliance desk. Assist inbound callers with digital KYC document checklist questions, branch timings (9:30 AM to 6:00 PM IST), and callback scheduling.';
      const promptMed =
        'You are Meera from MedCare Diagnostics. Confirm home sample collection slots between 7:00 AM and 11:00 AM IST, mention fasting instructions politely, and capture any reschedule requests.';

      const [loanAgent, kycAgent, medAgent] = await db
        .insert(agents)
        .values([
          {
            tenantId: apexTenant.id,
            providerId: nativeProvider.id,
            externalAgentRef: 'nv_agent_apex_loan_01',
            name: 'Ananya — Pre-Approved Loan Advisor',
            voiceLabel: 'Kore (Warm Indian English)',
            language: 'en-IN / hi-IN',
            firstMessage:
              'Namaste! I am Ananya calling from Apex FinServe regarding your pre-approved credit line review. Do you have two minutes?',
            activePromptText: promptLoanV2,
            activeVersion: 2,
            sourceOfTruth: 'platform',
            engineProfileJson: {
              sttDriver: 'gemini_transcribe',
              llmDriver: 'gemini_4_hydrogen',
              ttsDriver: 'gemini_38_tts',
              voiceName: 'Kore',
            },
            status: 'active',
          },
          {
            tenantId: apexTenant.id,
            providerId: nativeProvider.id,
            externalAgentRef: 'nv_agent_apex_kyc_02',
            name: 'Vikram — Inbound KYC Concierge',
            voiceLabel: 'Charon (Clear Formal)',
            language: 'en-IN',
            firstMessage:
              'Welcome to Apex FinServe KYC support. I am Vikram. How can I assist with your verification today?',
            activePromptText: promptKyc,
            activeVersion: 1,
            sourceOfTruth: 'platform',
            engineProfileJson: {
              sttDriver: 'gemini_transcribe',
              llmDriver: 'gemini_4_hydrogen',
              ttsDriver: 'gemini_38_tts',
              voiceName: 'Charon',
            },
            status: 'active',
          },
          {
            tenantId: medcareTenant.id,
            providerId: claritelProvider.id,
            externalAgentRef: 'clr_agent_med_01',
            name: 'Meera — Home Collection Scheduler',
            voiceLabel: 'Anushka (Bilingual Hindi/English)',
            language: 'hi-IN / en-IN',
            firstMessage:
              'Hello, this is Meera from MedCare Diagnostics calling to confirm your morning diagnostic pickup slot.',
            activePromptText: promptMed,
            activeVersion: 1,
            sourceOfTruth: 'provider',
            engineProfileJson: {
              sttDriver: 'sarvam_saarika',
              llmDriver: 'gemini_4_hydrogen',
              ttsDriver: 'sarvam_bulbul',
            },
            status: 'active',
          },
        ])
        .returning();

      await db.insert(agentPromptVersions).values([
        {
          agentId: loanAgent.id,
          tenantId: apexTenant.id,
          version: 1,
          promptText: promptLoanV1,
          firstMessage: loanAgent.firstMessage,
          sourceOfTruth: 'platform',
          changeNote: 'Initial approved script',
          syncedAt: new Date(Date.now() - 86400_000 * 5),
        },
        {
          agentId: loanAgent.id,
          tenantId: apexTenant.id,
          version: 2,
          promptText: promptLoanV2,
          firstMessage: loanAgent.firstMessage,
          sourceOfTruth: 'platform',
          changeNote: 'Added explicit opt-out courtesy and IST slot check',
          syncedAt: new Date(Date.now() - 86400_000 * 1),
        },
        {
          agentId: kycAgent.id,
          tenantId: apexTenant.id,
          version: 1,
          promptText: promptKyc,
          firstMessage: kycAgent.firstMessage,
          sourceOfTruth: 'platform',
          changeNote: 'Inbound concierge baseline',
          syncedAt: new Date(),
        },
        {
          agentId: medAgent.id,
          tenantId: medcareTenant.id,
          version: 1,
          promptText: promptMed,
          firstMessage: medAgent.firstMessage,
          sourceOfTruth: 'provider',
          changeNote: 'Synced initial provider prompt',
          syncedAt: new Date(),
        },
      ]);

      // 5. Custom Lead Field Definitions
      await db.insert(leadFieldDefinitions).values([
        {
          tenantId: apexTenant.id,
          fieldKey: 'city',
          label: 'City',
          fieldType: 'text',
          required: true,
          isAgentVar: true,
          sortOrder: 1,
        },
        {
          tenantId: apexTenant.id,
          fieldKey: 'preapproved_limit_inr',
          label: 'Pre-Approved Limit (INR)',
          fieldType: 'number',
          required: false,
          isAgentVar: true,
          sortOrder: 2,
        },
        {
          tenantId: apexTenant.id,
          fieldKey: 'preferred_slot',
          label: 'Preferred Slot',
          fieldType: 'choice',
          required: false,
          isAgentVar: true,
          optionsJson: ['Morning (9-12 IST)', 'Afternoon (12-4 IST)', 'Evening (4-8 IST)'],
          sortOrder: 3,
        },
      ]);

      // 6. Lead Lists, Import Job & Sample E.164 Leads
      const [apexList, medList] = await db
        .insert(leadLists)
        .values([
          {
            tenantId: apexTenant.id,
            name: 'Q4 Top-Up Eligible Cohort — Mumbai & Bengaluru',
            sourceFilename: 'q4_topup_cohort.csv',
            totalRows: 5,
            validRows: 4,
            errorRows: 1,
            status: 'ready',
          },
          {
            tenantId: medcareTenant.id,
            name: 'Morning Blood Panel Bookings',
            sourceFilename: 'morning_panel_bookings.csv',
            totalRows: 2,
            validRows: 2,
            errorRows: 0,
            status: 'ready',
          },
        ])
        .returning();

      await db.insert(leadImportJobs).values({
        tenantId: apexTenant.id,
        listId: apexList.id,
        filename: 'q4_topup_cohort.csv',
        totalRows: 5,
        validRows: 4,
        duplicateRows: 0,
        errorRows: 1,
        status: 'completed',
        errorReportCsv: 'row_number,raw_phone,error\n5,99881,Invalid phone length for E.164 normalization',
      });

      const samplePhones = [
        { name: 'Rohan Deshmukh', phone: '+919820114210', city: 'Mumbai', limit: 450000, slot: 'Morning (9-12 IST)', dnd: false, optOut: false },
        { name: 'Priya Nair', phone: '+919845098321', city: 'Bengaluru', limit: 625000, slot: 'Evening (4-8 IST)', dnd: false, optOut: false },
        { name: 'Arjun Malhotra', phone: '+919811234567', city: 'Pune', limit: 300000, slot: 'Afternoon (12-4 IST)', dnd: false, optOut: false },
        { name: 'Sneha Kulkarni', phone: '+919765432109', city: 'Mumbai', limit: 250000, slot: 'Morning (9-12 IST)', dnd: true, optOut: false },
      ];

      const insertedLeads = await db
        .insert(leads)
        .values(
          samplePhones.map((l) => ({
            tenantId: apexTenant.id,
            listId: apexList.id,
            fullName: l.name,
            phoneE164Enc: encryptField(l.phone),
            phoneMasked: maskPhoneNumber(l.phone),
            phoneHash: hmacPhoneHash(l.phone),
            customDataJson: {
              city: l.city,
              preapproved_limit_inr: l.limit,
              preferred_slot: l.slot,
            },
            dndFlag: l.dnd,
            optOutFlag: l.optOut,
            status: l.dnd ? 'suppressed' : 'completed',
          }))
        )
        .returning();

      await db.insert(leads).values([
        {
          tenantId: medcareTenant.id,
          listId: medList.id,
          fullName: 'Kavita Sharma',
          phoneE164Enc: encryptField('+919810011223'),
          phoneMasked: maskPhoneNumber('+919810011223'),
          phoneHash: hmacPhoneHash('+919810011223'),
          customDataJson: { city: 'Delhi', slot: '7:30 AM IST' },
          status: 'pending',
        },
        {
          tenantId: medcareTenant.id,
          listId: medList.id,
          fullName: 'Vikash Verma',
          phoneE164Enc: encryptField('+919810044556'),
          phoneMasked: maskPhoneNumber('+919810044556'),
          phoneHash: hmacPhoneHash('+919810044556'),
          customDataJson: { city: 'Noida', slot: '8:30 AM IST' },
          status: 'pending',
        },
      ]);

      await db.insert(dncOptOuts).values({
        tenantId: apexTenant.id,
        phoneHash: hmacPhoneHash('+919765432109'),
        phoneMasked: maskPhoneNumber('+919765432109'),
        source: 'dnd',
        reason: 'National DND registry preference',
      });

      // 7. Disposition Rules
      await db.insert(dispositionRules).values([
        {
          tenantId: apexTenant.id,
          name: 'Opt-Out / Do Not Call',
          priority: 1,
          keywordsJson: ['do not call', 'remove my number', 'stop calling', 'opt out'],
          minDurationSec: 0,
          targetDisposition: 'DND / Opt-Out',
          isFallback: false,
        },
        {
          tenantId: apexTenant.id,
          name: 'Interested & Qualified',
          priority: 2,
          keywordsJson: ['interested', 'send details', 'proceed', 'yes please', 'share offer'],
          minDurationSec: 20,
          targetDisposition: 'Interested',
          isFallback: false,
        },
        {
          tenantId: apexTenant.id,
          name: 'Callback Requested',
          priority: 3,
          keywordsJson: ['call back', 'later', 'tomorrow', 'evening', 'busy right now'],
          minDurationSec: 5,
          targetDisposition: 'Callback Scheduled',
          isFallback: false,
        },
        {
          tenantId: apexTenant.id,
          name: 'Not Interested',
          priority: 4,
          keywordsJson: ['not interested', 'no thanks', 'already have'],
          minDurationSec: 5,
          targetDisposition: 'Not Interested',
          isFallback: false,
        },
        {
          tenantId: apexTenant.id,
          name: 'Default Fallback',
          priority: 99,
          keywordsJson: [],
          minDurationSec: 0,
          targetDisposition: 'Follow Up',
          isFallback: true,
        },
      ]);

      // 8. Campaigns
      const [camp1] = await db
        .insert(campaigns)
        .values([
          {
            tenantId: apexTenant.id,
            name: 'Q4 Top-Up Renewal Outreach',
            agentId: loanAgent.id,
            listId: apexList.id,
            status: 'paused',
            callingWindowStart: '09:30',
            callingWindowEnd: '20:00',
            timezone: 'Asia/Kolkata',
            maxRetries: 2,
            retryIntervalMin: 45,
            concurrencyCap: 15,
            callerId: '+918045681100',
            controlEpoch: 2,
          },
          {
            tenantId: medcareTenant.id,
            name: 'Morning Fasting Reminder Drive',
            agentId: medAgent.id,
            listId: medList.id,
            status: 'draft',
            callingWindowStart: '07:00',
            callingWindowEnd: '19:00',
            timezone: 'Asia/Kolkata',
            maxRetries: 1,
            retryIntervalMin: 30,
            concurrencyCap: 10,
            callerId: '+911140892200',
            controlEpoch: 1,
          },
        ])
        .returning();

      // 9. Inbound Routes
      await db.insert(inboundRoutes).values([
        {
          tenantId: apexTenant.id,
          didNumber: '+918045681122',
          label: 'Digital KYC Helpdesk Line',
          agentId: kycAgent.id,
          businessHoursStart: '09:00',
          businessHoursEnd: '21:00',
          timezone: 'Asia/Kolkata',
          fallbackAction: 'voicemail_callback',
          active: true,
        },
      ]);

      // 10. Follow-up Templates & Logs
      const [waTemplate] = await db
        .insert(followupTemplates)
        .values([
          {
            tenantId: apexTenant.id,
            channel: 'whatsapp',
            triggerDisposition: 'Interested',
            name: 'Loan Offer Summary Brochure',
            bodyTemplate:
              'Hello {{lead_name}}, thank you for speaking with Apex FinServe. Your pre-approved review reference for {{city}} has been queued for {{preferred_slot}}.',
            unitCostInr: '0.4500',
            active: true,
          },
          {
            tenantId: apexTenant.id,
            channel: 'sms',
            triggerDisposition: 'Callback Scheduled',
            name: 'Callback Confirmation SMS',
            bodyTemplate:
              'Apex FinServe: Hi {{lead_name}}, we have scheduled your requested callback. Reach us anytime on 1800-102-4500.',
            unitCostInr: '0.1800',
            active: true,
          },
        ])
        .returning();

      // 11. Sample Call Logs with Per-Second Pulse Billing
      const ratePerSec = 3.3 / 60; // 0.055 INR/sec
      const costPerSec = 1.45 / 60;

      const sampleCalls = [
        {
          lead: insertedLeads[0],
          phone: '+919820114210',
          direction: 'outbound',
          status: 'completed',
          disposition: 'Interested',
          duration: 84,
          transcript: [
            { speaker: 'agent', text: 'Namaste Rohan! Calling from Apex FinServe regarding your Rs 4,50,000 pre-approved top-up.', atSec: 0 },
            { speaker: 'customer', text: 'Yes, I am interested. Can you share the offer and call me in the morning slot?', atSec: 18 },
            { speaker: 'agent', text: 'Certainly! Sending the offer summary on WhatsApp and scheduling your specialist callback.', atSec: 44 },
          ],
          extracted: { city: 'Mumbai', intent: 'high', callback_slot: 'Morning (9-12 IST)' },
          hoursAgo: 4,
        },
        {
          lead: insertedLeads[1],
          phone: '+919845098321',
          direction: 'outbound',
          status: 'completed',
          disposition: 'Callback Scheduled',
          duration: 46,
          transcript: [
            { speaker: 'agent', text: 'Hello Priya, calling from Apex FinServe regarding your credit line review.', atSec: 0 },
            { speaker: 'customer', text: 'I am in a meeting right now, please call back tomorrow evening.', atSec: 16 },
            { speaker: 'agent', text: 'Understood, I have scheduled your callback for tomorrow evening.', atSec: 32 },
          ],
          extracted: { city: 'Bengaluru', callback_slot: 'Evening (4-8 IST)' },
          hoursAgo: 3,
        },
        {
          lead: insertedLeads[2],
          phone: '+919811234567',
          direction: 'inbound',
          status: 'completed',
          disposition: 'Interested',
          duration: 62,
          transcript: [
            { speaker: 'agent', text: 'Welcome to Apex FinServe KYC support. How can I assist today?', atSec: 0 },
            { speaker: 'customer', text: 'Wanted to check if digital Aadhaar KYC is sufficient for top-up.', atSec: 12 },
            { speaker: 'agent', text: 'Yes, e-KYC with PAN verification completes in under 5 minutes. Shall I share the link?', atSec: 34 },
          ],
          extracted: { query_type: 'kyc_docs', satisfied: true },
          hoursAgo: 1,
        },
      ];

      const createdCalls = await db
        .insert(callLogs)
        .values(
          sampleCalls.map((c, idx) => {
            const charge = c.duration * ratePerSec;
            const gst = charge * 0.18;
            const internalCost = c.duration * costPerSec;
            const margin = charge - internalCost;
            const started = new Date(Date.now() - c.hoursAgo * 3600_000);
            return {
              tenantId: apexTenant.id,
              campaignId: c.direction === 'outbound' ? camp1.id : null,
              leadId: c.lead.id,
              agentId: c.direction === 'inbound' ? kycAgent.id : loanAgent.id,
              direction: c.direction,
              leadName: c.lead.fullName,
              phoneE164Enc: encryptField(c.phone),
              phoneMasked: maskPhoneNumber(c.phone),
              status: c.status,
              disposition: c.disposition,
              manualOverride: false,
              durationSec: c.duration,
              billableSec: c.duration,
              extractedVarsJson: c.extracted,
              transcriptEnc: encryptField(JSON.stringify(c.transcript)),
              isTestCall: false,
              externalCallRef: `nv_seed_${idx + 1}`,
              tenantChargeInr: charge.toFixed(4),
              gstInr: gst.toFixed(4),
              internalCostInr: internalCost.toFixed(4),
              marginInr: margin.toFixed(4),
              startedAt: started,
              endedAt: new Date(started.getTime() + c.duration * 1000),
            };
          })
        )
        .returning();

      await db.insert(followupMessages).values({
        tenantId: apexTenant.id,
        callId: createdCalls[0].id,
        templateId: waTemplate.id,
        channel: 'whatsapp',
        recipientMasked: maskPhoneNumber('+919820114210'),
        renderedBody:
          'Hello Rohan Deshmukh, thank you for speaking with Apex FinServe. Your pre-approved review reference for Mumbai has been queued for Morning (9-12 IST).',
        status: 'delivered',
        costInr: '0.4500',
        idempotencyKey: `seed_followup_${createdCalls[0].id}`,
      });

      await db.insert(deadLetterEvents).values({
        tenantId: apexTenant.id,
        queueName: 'followup-dispatch',
        payloadSanitized: { callId: createdCalls[1].id, channel: 'sms', attempt: 1 },
        errorMessage: 'Upstream carrier timeout during peak window (queued for replay)',
        attempts: 2,
        status: 'open',
      });

      await ensurePhase1FoundationSeeded();

      await recordAuditLog({
        tenantId: apexTenant.id,
        action: 'PLATFORM_BOOTSTRAP_INITIALIZED',
        resourceType: 'system',
        resourceId: 'bootstrap',
        metadata: { defaultRetentionDays: 180, tenantsSeeded: 3 },
      });

      seeded = true;
    } finally {
      seedingPromise = null;
    }
  })();

  return seedingPromise;
}

async function ensurePhase1FoundationSeeded(): Promise<void> {
  // 1. Seed Roles catalog idempotently
  const roleSeeds = [
    { code: 'SUPER_ADMIN', name: 'Super Admin', scope: 'platform', description: 'Full platform owner across all tenants, billing, compliance, and partners' },
    { code: 'PLATFORM_ADMIN', name: 'Platform Admin', scope: 'platform', description: 'Internal platform staff with scoped operational permissions' },
    { code: 'TENANT_ADMIN', name: 'Tenant Admin', scope: 'tenant', description: 'Tenant owner managing users, leads, campaigns, dispositions, and reports' },
    { code: 'CAMPAIGN_MANAGER', name: 'Campaign Manager', scope: 'tenant', description: 'Creates and operates campaigns, leads, and recordings' },
    { code: 'ANALYST', name: 'Analyst', scope: 'tenant', description: 'Reads transcripts, reports, exports, and billing summaries' },
    { code: 'VIEWER', name: 'Viewer', scope: 'tenant', description: 'Read-only access to masked aggregate campaign reports' },
  ];
  for (const r of roleSeeds) {
    await db.insert(roles).values(r).onConflictDoNothing({ target: roles.code });
  }

  // 2. Seed Permissions catalog idempotently
  const permSeeds = [
    ...TENANT_PERMISSIONS.map((code) => ({
      code,
      scope: 'tenant',
      description: `Tenant capability: ${code.replace(/_/g, ' ')}`,
    })),
    ...PLATFORM_PERMISSIONS.map((code) => ({
      code,
      scope: 'platform',
      description: `Platform governance capability: ${code.replace(/_/g, ' ')}`,
    })),
  ];
  for (const p of permSeeds) {
    await db.insert(permissions).values(p).onConflictDoNothing({ target: permissions.code });
  }

  // 3. Mirror voice_providers into partners & tenant_partner_accounts and hydrate runtime adapters/mappings
  const providers = await db.select().from(voiceProviders);
  syncProviderMappingsFromDb(providers);
  for (const vp of providers) {
    if (vp.kind === 'external') {
      registerPartnerAdapter(vp.code, vp.displayName);
      registerForbiddenWhiteLabelTerms([vp.code, vp.displayName]);
    }
    await db
      .insert(partners)
      .values({
        code: vp.code,
        displayName: vp.displayName,
        kind: vp.kind,
        capabilitiesJson: vp.capabilitiesJson,
        mappingConfigJson: vp.mappingConfigJson,
        status: vp.status,
      })
      .onConflictDoNothing({ target: partners.code });
  }

  const allPartners = await db.select().from(partners);
  const partnerByCode = new Map(allPartners.map((p) => [p.code, p]));
  const providerById = new Map(providers.map((p) => [p.id, p]));
  const existingPartnerAccts = await db.select().from(tenantPartnerAccounts);
  const acctTenantSet = new Set(existingPartnerAccts.map((a) => a.tenantId));

  const providerConfigs = await db.select().from(tenantProviderConfigs);
  for (const cfg of providerConfigs) {
    if (!acctTenantSet.has(cfg.tenantId)) {
      const vp = providerById.get(cfg.providerId);
      const partner = vp ? partnerByCode.get(vp.code) : undefined;
      if (partner) {
        await db
          .insert(tenantPartnerAccounts)
          .values({
            tenantId: cfg.tenantId,
            partnerId: partner.id,
            opaqueAccountToken: cfg.opaqueWebhookToken,
            credentialsEnc: cfg.credentialsEnc,
            engineConfigJson: cfg.engineConfigJson,
            status: cfg.status,
          })
          .onConflictDoNothing({ target: tenantPartnerAccounts.opaqueAccountToken });
      }
    }
  }

  // 4. Ensure Demo Staffing Co tenant exists
  let [demoTenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.slug, 'demo-staffing-co'))
    .limit(1);

  if (!demoTenant) {
    const [created] = await db
      .insert(tenants)
      .values({
        slug: 'demo-staffing-co',
        name: 'Demo Staffing Co',
        brandTitle: 'Demo Staffing Voice',
        accentColor: '#3730A3',
        timezone: 'Asia/Kolkata',
        maskPhoneByDefault: true,
        retentionDays: 180,
        ratePerMinuteInr: '3.3000',
        billingPulseSec: 1,
        internalCostPerMinuteInr: '1.4500',
        gstPercent: '18.00',
        showUsageToTenant: true,
        status: 'active',
      })
      .returning();
    demoTenant = created;

    const nativeVp = providers.find((p) => p.code === 'native_voicebot');
    const nativePartner = partnerByCode.get('native_voicebot');
    if (nativeVp) {
      const opaqueTok = `wh_${crypto.randomBytes(12).toString('hex')}`;
      await db.insert(tenantProviderConfigs).values({
        tenantId: demoTenant.id,
        providerId: nativeVp.id,
        opaqueWebhookToken: opaqueTok,
        credentialsEnc: encryptField(JSON.stringify({ mode: 'native_managed' })),
        engineConfigJson: {
          sttDriver: 'gemini_transcribe',
          llmDriver: 'gemini_4_hydrogen',
          ttsDriver: 'gemini_38_tts',
          telephonyDriver: 'webrtc',
          voiceName: 'Kore',
          languageCode: 'en-IN',
        },
        rateLimitPerSec: 20,
        isDefault: true,
        lastHealthCheckAt: new Date(),
        lastHealthStatus: 'healthy',
      });
      if (nativePartner) {
        await db.insert(tenantPartnerAccounts).values({
          tenantId: demoTenant.id,
          partnerId: nativePartner.id,
          opaqueAccountToken: opaqueTok,
          credentialsEnc: encryptField(JSON.stringify({ mode: 'native_managed' })),
          engineConfigJson: { llmDriver: 'gemini_4_hydrogen', ttsDriver: 'gemini_38_tts' },
          status: 'active',
        });
      }

      const demoPrompt =
        'You are Riya from Demo Staffing Co talent outreach. Confirm the candidate availability for an interview slot in IST and capture preferred role location.';
      const [demoAgent] = await db
        .insert(agents)
        .values({
          tenantId: demoTenant.id,
          providerId: nativeVp.id,
          externalAgentRef: 'nv_agent_demo_staffing_01',
          name: 'Riya — Candidate Screening Advisor',
          voiceLabel: 'Kore (Warm Indian English)',
          language: 'en-IN / hi-IN',
          firstMessage: 'Hello! This is Riya calling from Demo Staffing Co regarding your shortlisted interview slot.',
          activePromptText: demoPrompt,
          activeVersion: 1,
          sourceOfTruth: 'platform',
          status: 'active',
        })
        .returning();

      await db.insert(agentPromptVersions).values({
        agentId: demoAgent.id,
        tenantId: demoTenant.id,
        version: 1,
        promptText: demoPrompt,
        firstMessage: demoAgent.firstMessage,
        sourceOfTruth: 'platform',
        changeNote: 'Initial approved screening prompt',
        syncedAt: new Date(),
      });
    }

    await db.insert(dispositionRules).values([
      {
        tenantId: demoTenant.id,
        name: 'Candidate Interested',
        priority: 1,
        keywordsJson: ['interested', 'available', 'yes', 'schedule'],
        minDurationSec: 10,
        targetDisposition: 'Interested',
        isFallback: false,
      },
      {
        tenantId: demoTenant.id,
        name: 'Default Fallback',
        priority: 99,
        keywordsJson: [],
        minDurationSec: 0,
        targetDisposition: 'Follow Up',
        isFallback: true,
      },
    ]);
  }

  // 5. Ensure tenant_themes & tenant_domains exist for all tenants
  const allTenants = await db.select().from(tenants);
  for (const t of allTenants) {
    await db
      .insert(tenantThemes)
      .values({
        tenantId: t.id,
        productName: t.brandTitle,
        primaryColor: t.accentColor || '#3730A3',
        accentColor: '#0D9488',
        darkPrimaryColor: '#6366F1',
        darkAccentColor: '#14B8A6',
        defaultMode: 'light',
      })
      .onConflictDoNothing({ target: tenantThemes.tenantId });
  }

  const domainMap: Array<{ slug: string; hostname: string; isPrimary: boolean }> = [
    { slug: 'demo-staffing-co', hostname: 'voice.demostaffing.com', isPrimary: true },
    { slug: 'demo-staffing-co', hostname: 'demostaffing.flowcomm.com', isPrimary: false },
    { slug: 'apex-finserve', hostname: 'voice.apexfinserve.in', isPrimary: true },
    { slug: 'medcare-diagnostics', hostname: 'voice.medcare.in', isPrimary: true },
  ];
  const tenantBySlug = new Map(allTenants.map((t) => [t.slug, t]));
  for (const d of domainMap) {
    const t = tenantBySlug.get(d.slug);
    if (t) {
      await db
        .insert(tenantDomains)
        .values({
          tenantId: t.id,
          hostname: d.hostname,
          isPrimary: d.isPrimary,
          verified: true,
          status: 'active',
        })
        .onConflictDoNothing({ target: tenantDomains.hostname });
    }
  }

  // 6. Seed 1 Super Admin + Demo Staffing Co (1 Tenant Admin + 2 Tenant Users)
  const bootstrapPw = process.env.BOOTSTRAP_ADMIN_PASSWORD?.trim();
  const seedUsers = [
    {
      uid: 'seed-super-admin-flowcomm',
      email: 'superadmin@flowcomm.in',
      name: 'Flow Comm Super Admin',
      systemRole: 'SUPER_ADMIN',
      tenantId: demoTenant.id,
      presetRole: 'CAMPAIGN_MANAGER',
      passwordHash: bootstrapPw ? hashPassword(bootstrapPw) : null,
      authProvider: 'local',
      status: 'active',
    },
    {
      uid: 'seed-demo-tenant-admin',
      email: 'admin@demostaffing.in',
      name: 'Aarav Mehta (Tenant Admin)',
      systemRole: 'TENANT_ADMIN',
      tenantId: demoTenant.id,
      presetRole: 'CAMPAIGN_MANAGER',
      passwordHash: null,
      authProvider: 'local',
      status: 'invited',
    },
    {
      uid: 'seed-demo-user-manager',
      email: 'manager@demostaffing.in',
      name: 'Neha Kapoor (Campaign Manager)',
      systemRole: 'TENANT_USER',
      tenantId: demoTenant.id,
      presetRole: 'CAMPAIGN_MANAGER',
      passwordHash: null,
      authProvider: 'local',
      status: 'invited',
    },
    {
      uid: 'seed-demo-user-analyst',
      email: 'analyst@demostaffing.in',
      name: 'Siddharth Rao (Analyst)',
      systemRole: 'TENANT_USER',
      tenantId: demoTenant.id,
      presetRole: 'ANALYST',
      passwordHash: null,
      authProvider: 'local',
      status: 'invited',
    },
  ];

  for (const su of seedUsers) {
    await db
      .insert(users)
      .values(su)
      .onConflictDoNothing({ target: users.email });

    const [uRow] = await db.select().from(users).where(eq(users.email, su.email)).limit(1);
    if (uRow && su.systemRole === 'TENANT_USER') {
      const defaults =
        PRESET_ROLE_DEFAULTS[su.presetRole as keyof typeof PRESET_ROLE_DEFAULTS] ||
        PRESET_ROLE_DEFAULTS.VIEWER;
      for (const [permCode, allowed] of Object.entries(defaults)) {
        await db
          .insert(userPermissions)
          .values({
            userId: uRow.id,
            tenantId: demoTenant.id,
            permissionCode: permCode,
            allowed,
          })
          .onConflictDoNothing();
      }
    }
  }
}

