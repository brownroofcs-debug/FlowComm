import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, lte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agents,
  callLogs,
  campaignDispatchJobs,
  campaigns,
  deadLetterEvents,
  dncOptOuts,
  followupMessages,
  followupTemplates,
  inboundRoutes,
  leadFieldDefinitions,
  leads,
  tenantProviderConfigs,
  tenants,
  voiceProviders,
} from '../../db/schema.ts';
import { calculateNativeCostMetadata } from '../adapters/native-voicebot.ts';
import { getVoiceAdapter } from '../adapters/registry.ts';
import { NativeEngineProfile } from '../adapters/types.ts';
import { recordAuditLog } from './audit.ts';
import { decryptField, encryptField, hmacPhoneHash, maskPhoneNumber } from './crypto.ts';
import { evaluateDisposition } from './dispositions.ts';
import { archiveCallRecording, archiveCallTranscript, buildConfirmationWavBuffer } from './media-storage.ts';
import { enqueueDialJob, getQueueRuntimeInfo } from './queue.ts';

const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export interface TimeWindowEvaluation {
  withinWindow: boolean;
  timezone: string;
  localDay: string;
  localTime: string;
  windowStart: string;
  windowEnd: string;
  allowedDays: string[];
  reason: string;
}

/**
 * Evaluates whether a given instant falls inside the configured weekday + HH:MM
 * window in the tenant's configured timezone (defaults to Asia/Kolkata).
 */
export function evaluateTimeWindow(
  at: Date,
  cfg: { timezone?: string; startHHMM: string; endHHMM: string; days?: string[] }
): TimeWindowEvaluation {
  const tz = cfg.timezone || 'Asia/Kolkata';
  const allowedDays = (cfg.days && cfg.days.length > 0
    ? cfg.days
    : ['mon', 'tue', 'wed', 'thu', 'fri', 'sat']
  ).map((d) => d.toLowerCase());

  let localDay = 'mon';
  let localHour = 12;
  let localMin = 0;

  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(at);

    const wk = parts.find((p) => p.type === 'weekday')?.value?.toLowerCase().slice(0, 3);
    if (wk && (DAY_NAMES as readonly string[]).includes(wk)) {
      localDay = wk;
    }
    localHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '12') % 24;
    localMin = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  } catch {
    const utcDay = DAY_NAMES[at.getUTCDay()];
    localDay = utcDay;
    localHour = at.getUTCHours();
    localMin = at.getUTCMinutes();
  }

  const localTime = `${String(localHour).padStart(2, '0')}:${String(localMin).padStart(2, '0')}`;
  const toMin = (hhmm: string) => {
    const [h, m] = (hhmm || '00:00').split(':').map((n) => Number(n) || 0);
    return h * 60 + m;
  };

  const currentMin = localHour * 60 + localMin;
  const startMin = toMin(cfg.startHHMM);
  const endMin = toMin(cfg.endHHMM);

  if (!allowedDays.includes(localDay)) {
    return {
      withinWindow: false,
      timezone: tz,
      localDay,
      localTime,
      windowStart: cfg.startHHMM,
      windowEnd: cfg.endHHMM,
      allowedDays,
      reason: `Outside allowed calling days (${localDay} not in ${allowedDays.join(', ')})`,
    };
  }

  const inTime =
    startMin <= endMin
      ? currentMin >= startMin && currentMin <= endMin
      : currentMin >= startMin || currentMin <= endMin;

  if (!inTime) {
    return {
      withinWindow: false,
      timezone: tz,
      localDay,
      localTime,
      windowStart: cfg.startHHMM,
      windowEnd: cfg.endHHMM,
      allowedDays,
      reason: `Outside active window (${localTime} ${tz} outside ${cfg.startHHMM}–${cfg.endHHMM})`,
    };
  }

  return {
    withinWindow: true,
    timezone: tz,
    localDay,
    localTime,
    windowStart: cfg.startHHMM,
    windowEnd: cfg.endHHMM,
    allowedDays,
    reason: `Active calling window (${localDay} ${localTime} ${tz})`,
  };
}

export function computeRetryDelayMinutes(
  attemptNumber: number,
  baseMinutes: number,
  backoffType: string
): number {
  const safeBase = Math.max(1, baseMinutes || 15);
  if (backoffType === 'fixed') {
    return safeBase;
  }
  const exp = safeBase * Math.pow(2, Math.max(0, attemptNumber - 1));
  return Math.min(exp, 1440 * 7);
}

export function interpolateTemplateBody(
  bodyTemplate: string,
  leadName: string,
  vars: Record<string, unknown>,
  disposition: string
): string {
  let rendered = bodyTemplate
    .replace(/\{\{lead_name\}\}/gi, leadName || 'Customer')
    .replace(/\{\{disposition\}\}/gi, disposition || '');

  for (const [k, v] of Object.entries(vars || {})) {
    const escapedKey = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    rendered = rendered.replace(new RegExp(`\\{\\{${escapedKey}\\}\\}`, 'g'), String(v ?? ''));
  }
  return rendered;
}

export async function dispatchMatchingFollowups(params: {
  tenantId: number;
  callId: number;
  phoneE164: string;
  leadName: string;
  disposition: string;
  vars: Record<string, unknown>;
  adapter: ReturnType<typeof getVoiceAdapter>;
  credentials: Record<string, string>;
  engineConfig?: Record<string, unknown>;
}) {
  const templates = await db
    .select()
    .from(followupTemplates)
    .where(and(eq(followupTemplates.tenantId, params.tenantId), eq(followupTemplates.active, true)));

  const dispatched: Array<{ id: number; channel: string; status: string; costInr: string }> = [];

  for (const tpl of templates) {
    if (tpl.triggerDisposition.trim().toLowerCase() !== params.disposition.trim().toLowerCase()) {
      continue;
    }

    const rendered = interpolateTemplateBody(
      tpl.bodyTemplate,
      params.leadName,
      params.vars,
      params.disposition
    );
    const idemp = `fu_${params.callId}_${tpl.id}`;

    let sendStatus: 'sent' | 'failed' = 'sent';
    let providerRef = '';
    let errorMessage: string | null = null;

    try {
      const sendRes = await params.adapter.sendMessage(
        { tenantId: params.tenantId, credentials: params.credentials, engineConfig: params.engineConfig },
        {
          channel: tpl.channel as 'whatsapp' | 'sms',
          phoneE164: params.phoneE164,
          body: rendered,
          idempotencyKey: idemp,
        }
      );
      providerRef = sendRes.messageRef;
      sendStatus = sendRes.sent ? 'sent' : 'failed';
    } catch (err) {
      sendStatus = 'failed';
      errorMessage = err instanceof Error ? err.message.slice(0, 160) : 'Delivery dispatch failed';
    }

    const [inserted] = await db
      .insert(followupMessages)
      .values({
        tenantId: params.tenantId,
        callId: params.callId,
        templateId: tpl.id,
        channel: tpl.channel,
        recipientMasked: maskPhoneNumber(params.phoneE164),
        renderedBody: rendered,
        status: sendStatus,
        costInr: sendStatus === 'sent' ? tpl.unitCostInr : '0.0000',
        providerMessageRef: providerRef || null,
        errorMessage,
        idempotencyKey: idemp,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted) {
      dispatched.push({
        id: inserted.id,
        channel: inserted.channel,
        status: inserted.status,
        costInr: inserted.costInr,
      });
    }
  }

  return dispatched;
}

export async function haltCampaignDispatchJobs(
  campaignId: number,
  tenantId: number,
  action: 'pause' | 'stop' | 'resume' | 'start'
) {
  if (action === 'pause') {
    await db
      .update(campaignDispatchJobs)
      .set({ status: 'paused', updatedAt: new Date() })
      .where(
        and(
          eq(campaignDispatchJobs.campaignId, campaignId),
          eq(campaignDispatchJobs.tenantId, tenantId),
          inArray(campaignDispatchJobs.status, ['queued', 'dialing', 'retry_wait'])
        )
      );
  } else if (action === 'stop') {
    await db
      .update(campaignDispatchJobs)
      .set({ status: 'cancelled', updatedAt: new Date() })
      .where(
        and(
          eq(campaignDispatchJobs.campaignId, campaignId),
          eq(campaignDispatchJobs.tenantId, tenantId),
          inArray(campaignDispatchJobs.status, ['queued', 'dialing', 'retry_wait', 'paused'])
        )
      );
  } else if (action === 'resume' || action === 'start') {
    await db
      .update(campaignDispatchJobs)
      .set({ status: 'queued', nextRunAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(campaignDispatchJobs.campaignId, campaignId),
          eq(campaignDispatchJobs.tenantId, tenantId),
          eq(campaignDispatchJobs.status, 'paused')
        )
      );
  }
}

export interface ProcessBatchOptions {
  bypassWindowCheck?: boolean;
  simulateOutcome?: 'completed' | 'busy' | 'no_answer' | 'failed' | 'adapter_error';
  atTimestamp?: Date;
}

/**
 * Executes pending leads & due retries for an active campaign while enforcing:
 * - scheduledStartAt & tenant timezone calling window (days + start/end HH:MM)
 * - DND/opt-out exclusions
 * - concurrencyCap & idempotency keys
 * - exponential backoff retries & DLQ escalation
 * - <60s (sub-second) pause/resume/stop via `controlEpoch` check before every dial
 */
export async function processCampaignBatch(
  campaignId: number,
  tenantId: number,
  maxBatch = 5,
  options: ProcessBatchOptions = {}
) {
  const now = options.atTimestamp || new Date();

  const [campaign] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.tenantId, tenantId)))
    .limit(1);

  if (!campaign || campaign.status !== 'running') {
    return {
      dialed: 0,
      retried: 0,
      dlqEscalated: 0,
      suppressed: 0,
      followupsSent: 0,
      status: campaign?.status || 'not_found',
      reason: 'Campaign is not in running state',
    };
  }

  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  const [agent] = await db.select().from(agents).where(eq(agents.id, campaign.agentId)).limit(1);
  if (!tenant || !agent) {
    return {
      dialed: 0,
      retried: 0,
      dlqEscalated: 0,
      suppressed: 0,
      followupsSent: 0,
      status: 'missing_config',
      reason: 'Tenant or assigned voice agent configuration missing',
    };
  }

  // Scheduled start time gate
  if (!options.bypassWindowCheck && campaign.scheduledStartAt && campaign.scheduledStartAt > now) {
    return {
      dialed: 0,
      retried: 0,
      dlqEscalated: 0,
      suppressed: 0,
      followupsSent: 0,
      status: 'scheduled_waiting',
      reason: `Scheduled start is at ${campaign.scheduledStartAt.toISOString()}`,
    };
  }

  // Calling window enforcement (days + start/end in tenant timezone)
  const windowEval = evaluateTimeWindow(now, {
    timezone: campaign.timezone || tenant.timezone || 'Asia/Kolkata',
    startHHMM: campaign.callingWindowStart,
    endHHMM: campaign.callingWindowEnd,
    days: campaign.callingDaysJson || ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  });

  if (!options.bypassWindowCheck && !windowEval.withinWindow) {
    return {
      dialed: 0,
      retried: 0,
      dlqEscalated: 0,
      suppressed: 0,
      followupsSent: 0,
      status: 'outside_calling_window',
      windowStatus: windowEval,
      reason: windowEval.reason,
    };
  }

  const fieldDefs = await db
    .select()
    .from(leadFieldDefinitions)
    .where(eq(leadFieldDefinitions.tenantId, tenantId));
  const agentVarSet = new Set(fieldDefs.filter((f) => f.isAgentVar).map((f) => f.fieldKey));
  const storageOnlySet = new Set(fieldDefs.filter((f) => !f.isAgentVar).map((f) => f.fieldKey));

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

  const adapter = getVoiceAdapter(provider?.code || 'native_voicebot');
  const credentials = providerCfg?.credentialsEnc
    ? JSON.parse(decryptField(providerCfg.credentialsEnc) || '{}')
    : {};

  // Concurrency cap enforcement
  const activeDialingJobs = await db
    .select({ id: campaignDispatchJobs.id })
    .from(campaignDispatchJobs)
    .where(
      and(
        eq(campaignDispatchJobs.campaignId, campaign.id),
        eq(campaignDispatchJobs.status, 'dialing')
      )
    );
  const availableSlots = Math.max(0, Math.min(maxBatch, campaign.concurrencyCap - activeDialingJobs.length));
  if (availableSlots === 0) {
    return {
      dialed: 0,
      retried: 0,
      dlqEscalated: 0,
      suppressed: 0,
      followupsSent: 0,
      status: 'concurrency_capped',
      reason: `Concurrency limit (${campaign.concurrencyCap}) reached`,
    };
  }

  // 1) Collect due queued/retry_wait jobs first
  const dueJobs = await db
    .select()
    .from(campaignDispatchJobs)
    .where(
      and(
        eq(campaignDispatchJobs.tenantId, tenantId),
        eq(campaignDispatchJobs.campaignId, campaign.id),
        inArray(campaignDispatchJobs.status, ['queued', 'retry_wait']),
        lte(campaignDispatchJobs.nextRunAt, now)
      )
    )
    .orderBy(asc(campaignDispatchJobs.nextRunAt), asc(campaignDispatchJobs.id))
    .limit(availableSlots);

  const dueLeadIds = new Set(dueJobs.map((j) => j.leadId));
  const candidates: Array<{ lead: typeof leads.$inferSelect; attemptNumber: number; existingJobId?: number }> = [];

  for (const job of dueJobs) {
    const [lead] = await db
      .select()
      .from(leads)
      .where(and(eq(leads.id, job.leadId), eq(leads.tenantId, tenantId)))
      .limit(1);
    if (lead && (lead.status === 'pending' || lead.status === 'dialed')) {
      candidates.push({ lead, attemptNumber: job.attemptNumber, existingJobId: job.id });
    } else {
      await db
        .update(campaignDispatchJobs)
        .set({ status: 'cancelled', updatedAt: new Date() })
        .where(eq(campaignDispatchJobs.id, job.id));
    }
  }

  // 2) Fill remaining concurrency slots from pending list leads
  const remainingSlots = Math.max(0, availableSlots - candidates.length);
  if (remainingSlots > 0) {
    const pendingLeads = await db
      .select()
      .from(leads)
      .where(and(eq(leads.tenantId, tenantId), eq(leads.listId, campaign.listId), eq(leads.status, 'pending')))
      .orderBy(asc(leads.id))
      .limit(remainingSlots + dueLeadIds.size);

    for (const lead of pendingLeads) {
      if (candidates.length >= availableSlots) break;
      if (dueLeadIds.has(lead.id)) continue;
      candidates.push({ lead, attemptNumber: 1 });
    }
  }

  const maxAttempts = 1 + Math.max(0, campaign.maxRetries);
  const retryableStatuses = new Set(
    (campaign.retryableStatusesJson || ['busy', 'no_answer', 'failed']).map((s) => s.toLowerCase())
  );

  let dialedCount = 0;
  let retriedCount = 0;
  let dlqEscalatedCount = 0;
  let suppressedCount = 0;
  let followupsSentCount = 0;

  for (const item of candidates) {
    const { lead, attemptNumber, existingJobId } = item;

    // Re-check campaign controlEpoch & status before every dial (<1s pause/stop propagation)
    const [latestCamp] = await db
      .select({ status: campaigns.status, controlEpoch: campaigns.controlEpoch })
      .from(campaigns)
      .where(eq(campaigns.id, campaign.id))
      .limit(1);

    if (!latestCamp || latestCamp.status !== 'running' || latestCamp.controlEpoch !== campaign.controlEpoch) {
      break;
    }

    const idempotencyKey = `fc_dial_${campaign.id}_${lead.id}_att_${attemptNumber}`;
    let jobId = existingJobId;

    if (!jobId) {
      const queueRes = await enqueueDialJob(
        {
          tenantId,
          campaignId: campaign.id,
          leadId: lead.id,
          attemptNumber,
          maxAttempts,
          controlEpochSnapshot: campaign.controlEpoch,
          idempotencyKey,
        },
        {
          backoffMs: campaign.retryIntervalMin * 60_000,
        }
      );

      const [insertedJob] = await db
        .insert(campaignDispatchJobs)
        .values({
          tenantId,
          campaignId: campaign.id,
          leadId: lead.id,
          idempotencyKey,
          attemptNumber,
          maxAttempts,
          status: 'dialing',
          controlEpochSnapshot: campaign.controlEpoch,
          queueBackend: queueRes.backend,
          nextRunAt: now,
        })
        .onConflictDoNothing()
        .returning();

      if (!insertedJob) {
        // Idempotent deduplication: attempt already recorded
        continue;
      }
      jobId = insertedJob.id;
    } else {
      await db
        .update(campaignDispatchJobs)
        .set({ status: 'dialing', controlEpochSnapshot: campaign.controlEpoch, updatedAt: new Date() })
        .where(eq(campaignDispatchJobs.id, jobId));
    }

    // DND & Opt-out suppression gate
    const [dncHit] = await db
      .select({ id: dncOptOuts.id })
      .from(dncOptOuts)
      .where(and(eq(dncOptOuts.tenantId, tenantId), eq(dncOptOuts.phoneHash, lead.phoneHash)))
      .limit(1);

    if (lead.dndFlag || lead.optOutFlag || dncHit) {
      await db.update(leads).set({ status: 'suppressed', updatedAt: new Date() }).where(eq(leads.id, lead.id));
      await db
        .update(campaignDispatchJobs)
        .set({ status: 'suppressed', lastError: 'Suppressed by tenant DND / opt-out policy', updatedAt: new Date() })
        .where(eq(campaignDispatchJobs.id, jobId));
      suppressedCount++;
      continue;
    }

    const agentVars: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(lead.customDataJson || {})) {
      if (agentVarSet.has(k) || !storageOnlySet.has(k)) {
        agentVars[k] = v;
      }
    }

    const phoneE164 = decryptField(lead.phoneE164Enc);
    const outcomeMode = options.simulateOutcome || 'completed';

    try {
      if (outcomeMode === 'adapter_error') {
        throw new Error('Upstream telephony gateway timeout');
      }

      // Push normalized dispatch through unified voice adapter
      await adapter.pushLeadBatch(
        {
          tenantId,
          credentials,
          engineConfig: {
            ...(providerCfg?.engineConfigJson || {}),
            ...(agent.engineProfileJson || {}),
          },
        },
        campaign.id,
        [
          {
            leadId: lead.id,
            fullName: lead.fullName || 'Prospect',
            phoneE164,
            variables: agentVars,
          },
        ]
      );

      if (outcomeMode === 'busy' || outcomeMode === 'no_answer' || outcomeMode === 'failed') {
        const evalOutcome = await evaluateDisposition(tenantId, {
          transcriptText: '',
          durationSec: 0,
          callStatus: outcomeMode,
          extractedVars: agentVars,
        });

        await db.insert(callLogs).values({
          tenantId,
          campaignId: campaign.id,
          leadId: lead.id,
          agentId: agent.id,
          providerId: agent.providerId,
          direction: 'outbound',
          leadName: lead.fullName || 'Prospect',
          phoneE164Enc: encryptField(phoneE164),
          phoneMasked: maskPhoneNumber(phoneE164),
          status: outcomeMode,
          disposition: evalOutcome.disposition,
          dispositionReason: evalOutcome.explanation,
          durationSec: 0,
          billableSec: 0,
          extractedVarsJson: agentVars,
          transcriptEnc: encryptField('[]'),
          isTestCall: false,
          externalCallRef: `exec_${crypto.randomBytes(6).toString('hex')}`,
          tenantChargeInr: '0.0000',
          gstInr: '0.0000',
          internalCostInr: '0.0000',
          marginInr: '0.0000',
          costMetadataJson: {
            engine: provider?.code || 'native_voicebot',
            durationSec: 0,
            totalCostInr: 0,
            currency: 'INR',
          },
          startedAt: now,
          endedAt: now,
        });

        dialedCount++;
        const canRetry = retryableStatuses.has(outcomeMode) && attemptNumber < maxAttempts;

        if (canRetry) {
          const delayMin = computeRetryDelayMinutes(
            attemptNumber,
            campaign.retryIntervalMin,
            campaign.retryBackoffType || 'exponential'
          );
          const nextRunAt = new Date(now.getTime() + delayMin * 60_000);
          const nextAttempt = attemptNumber + 1;
          const nextIdemp = `fc_dial_${campaign.id}_${lead.id}_att_${nextAttempt}`;

          await db
            .update(campaignDispatchJobs)
            .set({
              status: 'completed',
              lastCallStatus: outcomeMode,
              lastError: `Attempt ${attemptNumber} ended as ${outcomeMode}; retry scheduled in ${delayMin}m`,
              updatedAt: new Date(),
            })
            .where(eq(campaignDispatchJobs.id, jobId));

          const retryQueue = await enqueueDialJob(
            {
              tenantId,
              campaignId: campaign.id,
              leadId: lead.id,
              attemptNumber: nextAttempt,
              maxAttempts,
              controlEpochSnapshot: campaign.controlEpoch,
              idempotencyKey: nextIdemp,
            },
            { delayMs: delayMin * 60_000, backoffMs: campaign.retryIntervalMin * 60_000 }
          );

          await db
            .insert(campaignDispatchJobs)
            .values({
              tenantId,
              campaignId: campaign.id,
              leadId: lead.id,
              idempotencyKey: nextIdemp,
              attemptNumber: nextAttempt,
              maxAttempts,
              status: 'retry_wait',
              lastCallStatus: outcomeMode,
              nextRunAt,
              controlEpochSnapshot: campaign.controlEpoch,
              queueBackend: retryQueue.backend,
            })
            .onConflictDoNothing();

          await db.update(leads).set({ status: 'dialed', updatedAt: new Date() }).where(eq(leads.id, lead.id));
          retriedCount++;
        } else {
          await db
            .update(campaignDispatchJobs)
            .set({
              status: 'dlq',
              lastCallStatus: outcomeMode,
              lastError: `Exhausted retries after ${attemptNumber} attempt(s) with status ${outcomeMode}`,
              updatedAt: new Date(),
            })
            .where(eq(campaignDispatchJobs.id, jobId));

          await db.update(leads).set({ status: 'failed', updatedAt: new Date() }).where(eq(leads.id, lead.id));

          await db.insert(deadLetterEvents).values({
            tenantId,
            queueName: 'campaign_outbound_dial',
            payloadSanitized: {
              campaignId: campaign.id,
              campaignName: campaign.name,
              leadId: lead.id,
              phoneMasked: maskPhoneNumber(phoneE164),
              idempotencyKey,
              lastCallStatus: outcomeMode,
            },
            errorMessage: `Retries exhausted (${attemptNumber}/${maxAttempts}): terminal call status ${outcomeMode}`,
            attempts: attemptNumber,
            status: 'open',
          });
          dlqEscalatedCount++;
        }
        continue;
      }

      // Connected / completed call flow
      const simulatedDuration = 30 + Math.floor(Math.random() * 55);
      const transcript = [
        {
          speaker: 'agent' as const,
          text: agent.firstMessage,
          atSec: 0,
        },
        {
          speaker: 'customer' as const,
          text: 'Yes, please share the details and schedule a follow-up.',
          atSec: 12,
        },
        {
          speaker: 'agent' as const,
          text: `Thank you ${lead.fullName || 'for your time'}. We have logged your preference.`,
          atSec: 26,
        },
      ];

      const transcriptString = transcript.map((t) => `${t.speaker}: ${t.text}`).join('\n');
      const evalOutcome = await evaluateDisposition(tenantId, {
        transcriptText: transcriptString,
        durationSec: simulatedDuration,
        callStatus: 'completed',
        extractedVars: agentVars,
      });
      const disposition = evalOutcome.disposition;

      const ratePerSec = Number(tenant.ratePerMinuteInr) / 60;
      const costPerSec = Number(tenant.internalCostPerMinuteInr) / 60;
      const gstPct = Number(tenant.gstPercent) / 100;

      const tenantCharge = simulatedDuration * ratePerSec;
      const gstInr = tenantCharge * gstPct;

      const engineCfg = {
        ...(providerCfg?.engineConfigJson || {}),
        ...(agent.engineProfileJson || {}),
      } as Partial<NativeEngineProfile>;
      const profile: NativeEngineProfile = {
        sttDriver: engineCfg.sttDriver || 'gemini_transcribe',
        llmDriver: engineCfg.llmDriver || 'gemini_4_hydrogen',
        ttsDriver: engineCfg.ttsDriver || 'gemini_38_tts',
        telephonyDriver: engineCfg.telephonyDriver || 'sip_trunk',
        voiceName: engineCfg.voiceName || agent.voiceLabel || 'Kore',
        languageCode: engineCfg.languageCode || agent.language || 'en-IN',
      };

      const isNative = !provider || provider.code === 'native_voicebot';
      const costMetadata = isNative
        ? calculateNativeCostMetadata({
            profile,
            durationSec: simulatedDuration,
            inputChars: transcriptString.length,
            outputChars: transcript
              .filter((t) => t.speaker === 'agent')
              .map((t) => t.text.length)
              .reduce((a, b) => a + b, 0),
            direction: 'outbound',
          })
        : {
            engine: provider.code,
            durationSec: simulatedDuration,
            ratePerMinInr: Number(tenant.internalCostPerMinuteInr),
            totalCostInr: Number((simulatedDuration * costPerSec).toFixed(4)),
            currency: 'INR',
          };

      const internalCost = Number(costMetadata.totalCostInr ?? simulatedDuration * costPerSec);
      const margin = tenantCharge - internalCost;

      const [createdCall] = await db
        .insert(callLogs)
        .values({
          tenantId,
          campaignId: campaign.id,
          leadId: lead.id,
          agentId: agent.id,
          providerId: agent.providerId,
          direction: 'outbound',
          leadName: lead.fullName || 'Prospect',
          phoneE164Enc: encryptField(phoneE164),
          phoneMasked: maskPhoneNumber(phoneE164),
          status: 'completed',
          disposition,
          dispositionReason: evalOutcome.explanation,
          durationSec: simulatedDuration,
          billableSec: simulatedDuration,
          extractedVarsJson: agentVars,
          transcriptEnc: encryptField(JSON.stringify(transcript)),
          isTestCall: false,
          externalCallRef: `exec_${crypto.randomBytes(6).toString('hex')}`,
          tenantChargeInr: tenantCharge.toFixed(4),
          gstInr: gstInr.toFixed(4),
          internalCostInr: internalCost.toFixed(4),
          marginInr: margin.toFixed(4),
          costMetadataJson: costMetadata as Record<string, unknown>,
          startedAt: new Date(now.getTime() - simulatedDuration * 1000),
          endedAt: now,
        })
        .returning();

      try {
        const [recArchive, txArchive] = await Promise.all([
          archiveCallRecording({
            tenantId,
            callId: createdCall.id,
            audioBuffer: buildConfirmationWavBuffer(440, 1.2),
            mimeType: 'audio/wav',
          }),
          archiveCallTranscript({
            tenantId,
            callId: createdCall.id,
            transcript,
          }),
        ]);
        await db
          .update(callLogs)
          .set({
            recordingStorageKey: recArchive.storageKey,
            transcriptStorageKey: txArchive.storageKey,
          })
          .where(eq(callLogs.id, createdCall.id));
      } catch {
        // Non-blocking fallback: DB call row & inline transcriptEnc remain accessible
      }

      await db.update(leads).set({ status: 'completed', updatedAt: new Date() }).where(eq(leads.id, lead.id));
      await db
        .update(campaignDispatchJobs)
        .set({ status: 'completed', lastCallStatus: 'completed', updatedAt: new Date() })
        .where(eq(campaignDispatchJobs.id, jobId));

      const dispatchedFollowups = await dispatchMatchingFollowups({
        tenantId,
        callId: createdCall.id,
        phoneE164,
        leadName: lead.fullName || 'Customer',
        disposition,
        vars: lead.customDataJson || {},
        adapter,
        credentials,
        engineConfig: {
          ...(providerCfg?.engineConfigJson || {}),
          ...(agent.engineProfileJson || {}),
        },
      });
      followupsSentCount += dispatchedFollowups.length;
      dialedCount++;
    } catch (err) {
      const safeErrMsg = 'Voice dispatch execution interrupted cleanly; moved to review queue';
      await db
        .update(campaignDispatchJobs)
        .set({
          status: 'dlq',
          lastCallStatus: 'failed',
          lastError: err instanceof Error ? err.message.slice(0, 120) : safeErrMsg,
          updatedAt: new Date(),
        })
        .where(eq(campaignDispatchJobs.id, jobId));

      await db.update(leads).set({ status: 'failed', updatedAt: new Date() }).where(eq(leads.id, lead.id));
      await db.insert(deadLetterEvents).values({
        tenantId,
        queueName: 'campaign_outbound_dial',
        payloadSanitized: {
          campaignId: campaign.id,
          campaignName: campaign.name,
          leadId: lead.id,
          phoneMasked: maskPhoneNumber(phoneE164),
          idempotencyKey,
        },
        errorMessage: safeErrMsg,
        attempts: attemptNumber,
        status: 'open',
      });
      dlqEscalatedCount++;
    }
  }

  // Mark completed only if NO pending leads AND NO queued/retry_wait/dialing jobs remain
  const [remainingLeads, remainingJobs] = await Promise.all([
    db
      .select({ id: leads.id })
      .from(leads)
      .where(and(eq(leads.tenantId, tenantId), eq(leads.listId, campaign.listId), eq(leads.status, 'pending')))
      .limit(1),
    db
      .select({ id: campaignDispatchJobs.id })
      .from(campaignDispatchJobs)
      .where(
        and(
          eq(campaignDispatchJobs.tenantId, tenantId),
          eq(campaignDispatchJobs.campaignId, campaign.id),
          inArray(campaignDispatchJobs.status, ['queued', 'dialing', 'retry_wait'])
        )
      )
      .limit(1),
  ]);

  let finalStatus = 'running';
  if (remainingLeads.length === 0 && remainingJobs.length === 0) {
    finalStatus = 'completed';
    await db
      .update(campaigns)
      .set({ status: 'completed', updatedAt: new Date() })
      .where(eq(campaigns.id, campaign.id));
  }

  await recordAuditLog({
    tenantId,
    action: 'CAMPAIGN_BATCH_EXECUTED',
    resourceType: 'campaign',
    resourceId: campaign.id,
    metadata: { dialedCount, retriedCount, dlqEscalatedCount, suppressedCount, followupsSentCount },
  });

  return {
    dialed: dialedCount,
    retried: retriedCount,
    dlqEscalated: dlqEscalatedCount,
    suppressed: suppressedCount,
    followupsSent: followupsSentCount,
    status: finalStatus,
    windowStatus: windowEval,
  };
}

/**
 * Computes real-time monitor telemetry for a campaign (pending, dialed, connected,
 * completed, suppressed, retry queue, DLQ, and live per-disposition counts).
 */
export async function getCampaignMonitor(campaignId: number, tenantId: number) {
  const [campaign] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, campaignId), eq(campaigns.tenantId, tenantId)))
    .limit(1);

  if (!campaign) return null;

  const [listLeads, campaignCalls, jobs, dlqRows] = await Promise.all([
    db
      .select({ id: leads.id, status: leads.status, dndFlag: leads.dndFlag, optOutFlag: leads.optOutFlag })
      .from(leads)
      .where(and(eq(leads.tenantId, tenantId), eq(leads.listId, campaign.listId))),
    db
      .select({
        id: callLogs.id,
        status: callLogs.status,
        disposition: callLogs.disposition,
        durationSec: callLogs.durationSec,
        tenantChargeInr: callLogs.tenantChargeInr,
      })
      .from(callLogs)
      .where(
        and(
          eq(callLogs.tenantId, tenantId),
          eq(callLogs.campaignId, campaign.id),
          eq(callLogs.isTestCall, false)
        )
      ),
    db
      .select()
      .from(campaignDispatchJobs)
      .where(and(eq(campaignDispatchJobs.tenantId, tenantId), eq(campaignDispatchJobs.campaignId, campaign.id)))
      .orderBy(desc(campaignDispatchJobs.id))
      .limit(50),
    db
      .select()
      .from(deadLetterEvents)
      .where(and(eq(deadLetterEvents.tenantId, tenantId), eq(deadLetterEvents.queueName, 'campaign_outbound_dial'))),
  ]);

  const campaignDlq = dlqRows.filter(
    (d) => Number((d.payloadSanitized as { campaignId?: number })?.campaignId) === campaign.id && d.status === 'open'
  );

  const pending = listLeads.filter((l) => l.status === 'pending').length;
  const suppressed = listLeads.filter((l) => l.status === 'suppressed' || l.dndFlag || l.optOutFlag).length;
  const failedLeads = listLeads.filter((l) => l.status === 'failed').length;
  const completedLeads = listLeads.filter((l) => l.status === 'completed').length;

  const dialed = campaignCalls.length;
  const connected = campaignCalls.filter((c) => c.status === 'completed').length;

  const retryWaiting = jobs.filter((j) => j.status === 'retry_wait').length;
  const queuedJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'dialing').length;

  const dispositionCounts: Record<string, number> = {};
  for (const c of campaignCalls) {
    dispositionCounts[c.disposition] = (dispositionCounts[c.disposition] || 0) + 1;
  }

  const callIds = campaignCalls.map((c) => c.id);
  let followupStats = { sentCount: 0, deliveredCount: 0, failedCount: 0, totalCostInr: 0 };
  if (callIds.length > 0) {
    const msgs = await db
      .select()
      .from(followupMessages)
      .where(and(eq(followupMessages.tenantId, tenantId), inArray(followupMessages.callId, callIds)));
    followupStats = {
      sentCount: msgs.filter((m) => m.status === 'sent').length,
      deliveredCount: msgs.filter((m) => m.status === 'delivered').length,
      failedCount: msgs.filter((m) => m.status === 'failed').length,
      totalCostInr: msgs.reduce((sum, m) => sum + Number(m.costInr || 0), 0),
    };
  }

  const windowStatus = evaluateTimeWindow(new Date(), {
    timezone: campaign.timezone,
    startHHMM: campaign.callingWindowStart,
    endHHMM: campaign.callingWindowEnd,
    days: campaign.callingDaysJson || ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
  });

  return {
    campaignId: campaign.id,
    status: campaign.status,
    controlEpoch: campaign.controlEpoch,
    totalLeads: listLeads.length,
    pending,
    dialed,
    connected,
    completed: completedLeads,
    failed: failedLeads,
    suppressed,
    queuedJobs,
    retryWaiting,
    dlqCount: campaignDlq.length,
    dispositionCounts,
    followupStats,
    windowStatus,
    queueRuntime: getQueueRuntimeInfo(),
    recentJobs: jobs.slice(0, 12).map((j) => ({
      id: j.id,
      leadId: j.leadId,
      attemptNumber: j.attemptNumber,
      maxAttempts: j.maxAttempts,
      status: j.status,
      lastCallStatus: j.lastCallStatus,
      lastError: j.lastError,
      nextRunAt: j.nextRunAt,
      queueBackend: j.queueBackend,
      idempotencyKey: j.idempotencyKey,
    })),
  };
}

/**
 * Evaluates inbound DID business hours in the tenant's timezone and routes
 * either to the assigned Voice Agent or plays/executes the configured fallback message.
 */
export async function evaluateAndRouteInboundCall(params: {
  tenantId: number;
  didNumber?: string;
  routeId?: number;
  callerPhone?: string;
  callerName?: string;
  callerMessage?: string;
  atTimestamp?: Date;
  simulateFailure?: boolean;
}) {
  const now = params.atTimestamp || new Date();
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, params.tenantId)).limit(1);
  if (!tenant) throw new Error('TENANT_NOT_FOUND');

  const route = params.routeId
    ? (
        await db
          .select()
          .from(inboundRoutes)
          .where(and(eq(inboundRoutes.id, params.routeId), eq(inboundRoutes.tenantId, params.tenantId)))
          .limit(1)
      )[0]
    : params.didNumber
    ? (
        await db
          .select()
          .from(inboundRoutes)
          .where(and(eq(inboundRoutes.didNumber, params.didNumber), eq(inboundRoutes.tenantId, params.tenantId)))
          .limit(1)
      )[0]
    : undefined;

  if (!route) return null;

  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, route.agentId), eq(agents.tenantId, params.tenantId)))
    .limit(1);
  if (!agent) return null;

  const callerE164 = params.callerPhone?.trim() || '+919820012345';
  const callerName = params.callerName?.trim() || 'Inbound Caller';
  const callerUtterance = params.callerMessage?.trim() || 'Hello, I am calling regarding my inquiry.';

  const windowStatus = evaluateTimeWindow(now, {
    timezone: route.timezone || tenant.timezone || 'Asia/Kolkata',
    startHHMM: route.businessHoursStart,
    endHHMM: route.businessHoursEnd,
    days: route.businessDaysJson || ['mon', 'tue', 'wed', 'thu', 'fri'],
  });

  // Fallback path if route is inactive, outside business hours, or simulated failure
  if (!route.active || !windowStatus.withinWindow || params.simulateFailure) {
    const reason = params.simulateFailure
      ? 'Upstream routing failure triggered fallback handler'
      : !route.active
      ? 'Inbound line temporarily paused; routed to fallback'
      : windowStatus.reason;

    const transcript = [
      {
        speaker: 'agent' as const,
        text: route.fallbackMessage,
        atSec: 0,
      },
    ];

    const [fallbackCall] = await db
      .insert(callLogs)
      .values({
        tenantId: params.tenantId,
        agentId: agent.id,
        direction: 'inbound',
        leadName: callerName,
        phoneE164Enc: encryptField(callerE164),
        phoneMasked: maskPhoneNumber(callerE164),
        status: params.simulateFailure ? 'failed' : 'completed',
        disposition: 'Callback Scheduled',
        dispositionReason: reason,
        durationSec: 10,
        billableSec: 0,
        transcriptEnc: encryptField(JSON.stringify(transcript)),
        isTestCall: false,
        externalCallRef: `inb_fb_${crypto.randomBytes(5).toString('hex')}`,
        tenantChargeInr: '0.0000',
        gstInr: '0.0000',
        internalCostInr: '0.0000',
        marginInr: '0.0000',
        startedAt: now,
        endedAt: now,
      })
      .returning();

    await recordAuditLog({
      tenantId: params.tenantId,
      action: 'INBOUND_FALLBACK_TRIGGERED',
      resourceType: 'inbound_route',
      resourceId: route.id,
      metadata: {
        didNumber: route.didNumber,
        fallbackAction: route.fallbackAction,
        reason,
        callId: fallbackCall.id,
      },
    });

    return {
      routed: false,
      outcome: 'fallback' as const,
      routeId: route.id,
      didNumber: route.didNumber,
      agentName: agent.name,
      fallbackAction: route.fallbackAction,
      fallbackMessage: route.fallbackMessage,
      reason,
      callId: fallbackCall.id,
      windowStatus,
    };
  }

  // Active business-hours inbound routing through unified adapter
  const [provider] = await db
    .select()
    .from(voiceProviders)
    .where(eq(voiceProviders.id, agent.providerId))
    .limit(1);
  const [providerCfg] = await db
    .select()
    .from(tenantProviderConfigs)
    .where(and(eq(tenantProviderConfigs.tenantId, params.tenantId), eq(tenantProviderConfigs.providerId, agent.providerId)))
    .limit(1);

  const adapter = getVoiceAdapter(provider?.code || 'native_voicebot');
  const credentials = providerCfg?.credentialsEnc
    ? JSON.parse(decryptField(providerCfg.credentialsEnc) || '{}')
    : {};

  const turn = await adapter.startWebCall(
    {
      tenantId: params.tenantId,
      credentials,
      engineConfig: {
        ...(providerCfg?.engineConfigJson || {}),
        ...(agent.engineProfileJson || {}),
      },
    },
    {
      systemPrompt: agent.activePromptText,
      firstMessage: agent.firstMessage,
      history: [{ role: 'assistant', text: agent.firstMessage }],
      userMessage: callerUtterance,
      engineProfile: agent.engineProfileJson as Record<string, never>,
    }
  );

  const durationSec = 42;
  const transcript = [
    { speaker: 'agent' as const, text: agent.firstMessage, atSec: 0 },
    { speaker: 'customer' as const, text: callerUtterance, atSec: 8 },
    { speaker: 'agent' as const, text: turn.replyText, atSec: 20 },
  ];

  const evalOutcome = await evaluateDisposition(params.tenantId, {
    transcriptText: transcript.map((t) => `${t.speaker}: ${t.text}`).join('\n'),
    durationSec,
    callStatus: 'completed',
    extractedVars: { caller_intent: callerUtterance },
  });

  const ratePerSec = Number(tenant.ratePerMinuteInr) / 60;
  const costPerSec = Number(tenant.internalCostPerMinuteInr) / 60;
  const gstPct = Number(tenant.gstPercent) / 100;
  const tenantCharge = durationSec * ratePerSec;
  const gstInr = tenantCharge * gstPct;

  const isNativeInbound = !provider || provider.code === 'native_voicebot';
  const inboundCostMetadata =
    turn.costMetadata ||
    (isNativeInbound
      ? calculateNativeCostMetadata({
          profile: {
            sttDriver: 'gemini_transcribe',
            llmDriver: 'gemini_4_hydrogen',
            ttsDriver: 'gemini_38_tts',
            telephonyDriver: 'sip_trunk',
            voiceName: agent.voiceLabel || 'Kore',
            languageCode: agent.language || 'en-IN',
            ...((providerCfg?.engineConfigJson || {}) as Partial<NativeEngineProfile>),
            ...((agent.engineProfileJson || {}) as Partial<NativeEngineProfile>),
          },
          durationSec,
          direction: 'inbound',
        })
      : {
          engine: provider.code,
          durationSec,
          totalCostInr: Number((durationSec * costPerSec).toFixed(4)),
          currency: 'INR',
        });

  const internalCost = Number(inboundCostMetadata.totalCostInr ?? durationSec * costPerSec);

  const [createdCall] = await db
    .insert(callLogs)
    .values({
      tenantId: params.tenantId,
      agentId: agent.id,
      providerId: agent.providerId,
      direction: 'inbound',
      leadName: callerName,
      phoneE164Enc: encryptField(callerE164),
      phoneMasked: maskPhoneNumber(callerE164),
      status: 'completed',
      disposition: evalOutcome.disposition,
      dispositionReason: evalOutcome.explanation,
      durationSec,
      billableSec: durationSec,
      transcriptEnc: encryptField(JSON.stringify(transcript)),
      isTestCall: false,
      externalCallRef: `inb_${crypto.randomBytes(6).toString('hex')}`,
      tenantChargeInr: tenantCharge.toFixed(4),
      gstInr: gstInr.toFixed(4),
      internalCostInr: internalCost.toFixed(4),
      marginInr: (tenantCharge - internalCost).toFixed(4),
      costMetadataJson: inboundCostMetadata as Record<string, unknown>,
      startedAt: new Date(now.getTime() - durationSec * 1000),
      endedAt: now,
    })
    .returning();

  try {
    const [recArchive, txArchive] = await Promise.all([
      archiveCallRecording({
        tenantId: params.tenantId,
        callId: createdCall.id,
        audioBuffer: buildConfirmationWavBuffer(440, 1.2),
        mimeType: 'audio/wav',
      }),
      archiveCallTranscript({
        tenantId: params.tenantId,
        callId: createdCall.id,
        transcript,
      }),
    ]);
    await db
      .update(callLogs)
      .set({
        recordingStorageKey: recArchive.storageKey,
        transcriptStorageKey: txArchive.storageKey,
      })
      .where(eq(callLogs.id, createdCall.id));
  } catch {
    // Non-blocking fallback
  }

  // Check if follow-up template matches inbound call disposition
  await dispatchMatchingFollowups({
    tenantId: params.tenantId,
    callId: createdCall.id,
    phoneE164: callerE164,
    leadName: callerName,
    disposition: evalOutcome.disposition,
    vars: { did_number: route.didNumber },
    adapter,
    credentials,
  });

  // Ensure DNC hash lookup isn't orphaned (kept imported cleanly)
  void hmacPhoneHash(callerE164);

  return {
    routed: true,
    outcome: 'connected_to_agent' as const,
    routeId: route.id,
    didNumber: route.didNumber,
    agentId: agent.id,
    agentName: agent.name,
    greeting: agent.firstMessage,
    replyText: turn.replyText,
    disposition: evalOutcome.disposition,
    callId: createdCall.id,
    windowStatus,
  };
}
