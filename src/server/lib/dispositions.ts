import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  callLogs,
  dispositionReclassJobs,
  dispositionRules,
  tenantDispositions,
} from '../../db/schema.ts';
import { recordAuditLog } from './audit.ts';
import { decryptField } from './crypto.ts';

export interface DispositionRuleRecord {
  id: number;
  name: string;
  priority: number;
  keywordsJson: string[];
  minDurationSec: number;
  maxDurationSec: number | null;
  callStatusMatch: string;
  aiOutcomeMatch: string;
  signalMatch: string;
  extractedFieldKey: string;
  extractedFieldOp: string;
  extractedFieldValue: string;
  targetDisposition: string;
  isFallback: boolean;
  active: boolean;
}

export interface DispositionEvaluationInput {
  transcriptText: string;
  durationSec: number;
  callStatus?: string;
  extractedVars?: Record<string, unknown>;
  providerDisposition?: string | null;
  manualOverride?: boolean;
  existingDisposition?: string;
  dndFlag?: boolean;
}

export interface DispositionEvaluationOutput {
  disposition: string;
  matchedRuleName: string;
  source: 'manual_override' | 'voice_engine_outcome' | 'ordered_rule' | 'fallback';
  explanation: string;
}

const DEFAULT_TENANT_DISPOSITIONS: Array<{
  name: string;
  tone: 'success' | 'warning' | 'danger' | 'info' | 'neutral';
  sortOrder: number;
  isFallback: boolean;
}> = [
  { name: 'Interested', tone: 'success', sortOrder: 1, isFallback: false },
  { name: 'Callback Scheduled', tone: 'info', sortOrder: 2, isFallback: false },
  { name: 'Follow Up', tone: 'warning', sortOrder: 3, isFallback: true },
  { name: 'Not Interested', tone: 'danger', sortOrder: 4, isFallback: false },
  { name: 'DND / Opt-Out', tone: 'danger', sortOrder: 5, isFallback: false },
  { name: 'Busy / No Answer', tone: 'warning', sortOrder: 6, isFallback: false },
  { name: 'Wrong Number', tone: 'neutral', sortOrder: 7, isFallback: false },
];

export async function ensureTenantDispositions(tenantId: number) {
  const existing = await db
    .select()
    .from(tenantDispositions)
    .where(eq(tenantDispositions.tenantId, tenantId))
    .orderBy(asc(tenantDispositions.sortOrder), asc(tenantDispositions.id));

  if (existing.length > 0) return existing;

  const existingRules = await db
    .select()
    .from(dispositionRules)
    .where(eq(dispositionRules.tenantId, tenantId))
    .orderBy(asc(dispositionRules.priority));

  const seenNames = new Set<string>();
  const toInsert: Array<typeof tenantDispositions.$inferInsert> = [];
  let order = 1;

  for (const def of DEFAULT_TENANT_DISPOSITIONS) {
    seenNames.add(def.name.toLowerCase());
    toInsert.push({
      tenantId,
      name: def.name,
      tone: def.tone,
      sortOrder: order++,
      isFallback: def.isFallback,
      isActive: true,
    });
  }

  for (const rule of existingRules) {
    const clean = rule.targetDisposition.trim();
    if (!clean || seenNames.has(clean.toLowerCase())) continue;
    seenNames.add(clean.toLowerCase());
    toInsert.push({
      tenantId,
      name: clean,
      tone: clean.toLowerCase().includes('dnd') || clean.toLowerCase().includes('not')
        ? 'danger'
        : clean.toLowerCase().includes('interest')
        ? 'success'
        : 'neutral',
      sortOrder: order++,
      isFallback: rule.isFallback,
      isActive: true,
    });
  }

  // Ensure exactly one fallback if a rule had isFallback
  const customFallbackIdx = toInsert.findIndex(
    (d, i) => i >= DEFAULT_TENANT_DISPOSITIONS.length && d.isFallback
  );
  if (customFallbackIdx !== -1) {
    toInsert.forEach((d, idx) => {
      d.isFallback = idx === customFallbackIdx;
    });
  }

  for (const item of toInsert) {
    await db
      .insert(tenantDispositions)
      .values(item)
      .onConflictDoNothing({ target: [tenantDispositions.tenantId, tenantDispositions.name] });
  }

  return db
    .select()
    .from(tenantDispositions)
    .where(eq(tenantDispositions.tenantId, tenantId))
    .orderBy(asc(tenantDispositions.sortOrder), asc(tenantDispositions.id));
}

function detectSignal(
  signal: string,
  transcriptLower: string,
  callStatus: string,
  extracted: Record<string, unknown>,
  dndFlag: boolean
): { matched: boolean; detail: string } {
  if (!signal || signal === 'none') return { matched: true, detail: '' };
  const extText = JSON.stringify(extracted || {}).toLowerCase();

  if (signal === 'dnd_opt_out') {
    const matched =
      dndFlag ||
      extracted.opt_out === true ||
      extracted.dnd === true ||
      ['do not call', 'opt out', 'stop calling', 'remove my number', 'dnd'].some(
        (p) => transcriptLower.includes(p) || extText.includes(p)
      );
    return { matched, detail: 'DND / opt-out signal detected' };
  }

  if (signal === 'wrong_number') {
    const matched =
      extracted.wrong_number === true ||
      ['wrong number', 'not this person', 'nobody by that name', 'no one here'].some(
        (p) => transcriptLower.includes(p) || extText.includes(p)
      );
    return { matched, detail: 'wrong-number signal detected' };
  }

  if (signal === 'busy_no_answer') {
    const matched =
      callStatus === 'busy' ||
      callStatus === 'no_answer' ||
      callStatus === 'failed' ||
      ['busy', 'not reachable', 'switched off', 'voicemail', 'no answer'].some((p) =>
        transcriptLower.includes(p)
      );
    return { matched, detail: `busy or no-answer signal (${callStatus || 'transcript cue'})` };
  }

  return { matched: true, detail: '' };
}

function matchExtractedCondition(
  key: string,
  op: string,
  expected: string,
  extracted: Record<string, unknown>
): { matched: boolean; detail: string } {
  if (!key) return { matched: true, detail: '' };
  const val = extracted?.[key];

  if (op === 'exists') {
    const ok = val !== undefined && val !== null && String(val).trim() !== '';
    return { matched: ok, detail: `extracted field '${key}' is present` };
  }
  if (val === undefined || val === null) {
    return { matched: false, detail: '' };
  }
  const strVal = String(val).trim();
  const exp = expected.trim();

  if (op === 'contains') {
    const ok = strVal.toLowerCase().includes(exp.toLowerCase());
    return { matched: ok, detail: `extracted '${key}' contains '${exp}'` };
  }
  if (op === 'gt') {
    const nVal = Number(strVal);
    const nExp = Number(exp);
    const ok = Number.isFinite(nVal) && Number.isFinite(nExp) && nVal > nExp;
    return { matched: ok, detail: `extracted '${key}' (${nVal}) > ${nExp}` };
  }
  if (op === 'lt') {
    const nVal = Number(strVal);
    const nExp = Number(exp);
    const ok = Number.isFinite(nVal) && Number.isFinite(nExp) && nVal < nExp;
    return { matched: ok, detail: `extracted '${key}' (${nVal}) < ${nExp}` };
  }

  const ok = strVal.toLowerCase() === exp.toLowerCase();
  return { matched: ok, detail: `extracted '${key}' equals '${exp}'` };
}

/**
 * Pure deterministic 4-tier disposition evaluator:
 * 1. Manual Override
 * 2. Partner / Provider Disposition (white-labeled as Voice Engine Outcome)
 * 3. Ordered Rules (sorted by priority)
 * 4. Fallback Disposition
 */
export function evaluateCallDispositionPure(
  input: DispositionEvaluationInput,
  rules: DispositionRuleRecord[],
  fallbackDisposition: string
): DispositionEvaluationOutput {
  // Tier 1: Manual Override
  if (input.manualOverride && input.existingDisposition) {
    return {
      disposition: input.existingDisposition,
      matchedRuleName: 'Manual Override',
      source: 'manual_override',
      explanation: `Locked by operator manual override ('${input.existingDisposition}').`,
    };
  }

  // Tier 2: Voice Engine / Partner Disposition
  if (input.providerDisposition && input.providerDisposition.trim()) {
    const cleanOutcome = input.providerDisposition.trim();
    return {
      disposition: cleanOutcome,
      matchedRuleName: 'Voice Engine Outcome',
      source: 'voice_engine_outcome',
      explanation: `Assigned from normalized Voice Engine call outcome ('${cleanOutcome}').`,
    };
  }

  // Tier 3: Ordered Rules
  const transcriptLower = (input.transcriptText || '').toLowerCase();
  const callStatus = (input.callStatus || 'completed').toLowerCase();
  const extracted = input.extractedVars || {};
  const ordered = [...rules].sort((a, b) => a.priority - b.priority || a.id - b.id);

  for (const rule of ordered) {
    if (!rule.active || rule.isFallback) continue;

    const reasons: string[] = [];

    if (rule.callStatusMatch && rule.callStatusMatch !== 'any') {
      if (callStatus !== rule.callStatusMatch.toLowerCase()) continue;
      reasons.push(`call status is '${callStatus}'`);
    }

    if (input.durationSec < (rule.minDurationSec || 0)) continue;
    if ((rule.minDurationSec || 0) > 0) {
      reasons.push(`talk time ${input.durationSec}s (>= ${rule.minDurationSec}s)`);
    }

    if (rule.maxDurationSec !== null && rule.maxDurationSec !== undefined) {
      if (input.durationSec > rule.maxDurationSec) continue;
      reasons.push(`talk time ${input.durationSec}s (<= ${rule.maxDurationSec}s)`);
    }

    if (rule.aiOutcomeMatch && rule.aiOutcomeMatch.trim()) {
      const outcomeCandidate = String(
        extracted.ai_outcome || extracted.outcome || extracted.intent || ''
      ).toLowerCase();
      if (!outcomeCandidate.includes(rule.aiOutcomeMatch.trim().toLowerCase())) continue;
      reasons.push(`AI outcome matches '${rule.aiOutcomeMatch.trim()}'`);
    }

    const sigCheck = detectSignal(
      rule.signalMatch || 'none',
      transcriptLower,
      callStatus,
      extracted,
      Boolean(input.dndFlag)
    );
    if (!sigCheck.matched) continue;
    if (sigCheck.detail) reasons.push(sigCheck.detail);

    const extCheck = matchExtractedCondition(
      rule.extractedFieldKey || '',
      rule.extractedFieldOp || 'equals',
      rule.extractedFieldValue || '',
      extracted
    );
    if (!extCheck.matched) continue;
    if (extCheck.detail) reasons.push(extCheck.detail);

    const keywords = (rule.keywordsJson || []).map((k) => k.trim()).filter(Boolean);
    if (keywords.length > 0) {
      const matchedKw = keywords.find((kw) => transcriptLower.includes(kw.toLowerCase()));
      if (!matchedKw) continue;
      reasons.push(`transcript contains '${matchedKw}'`);
    }

    const summary =
      reasons.length > 0
        ? `Matched rule '${rule.name}' (#${rule.priority}): ${reasons.join(', ')}.`
        : `Matched rule '${rule.name}' (#${rule.priority}).`;

    return {
      disposition: rule.targetDisposition,
      matchedRuleName: rule.name,
      source: 'ordered_rule',
      explanation: summary,
    };
  }

  // Tier 4: Fallback Disposition
  const fallbackRule = ordered.find((r) => r.active && r.isFallback);
  const finalFallback = fallbackDisposition || fallbackRule?.targetDisposition || 'Follow Up';

  return {
    disposition: finalFallback,
    matchedRuleName: fallbackRule?.name || 'Tenant Fallback',
    source: 'fallback',
    explanation: `No higher-priority rule matched; assigned fallback status '${finalFallback}'.`,
  };
}

export async function evaluateDisposition(
  tenantId: number,
  transcriptOrInput: string | DispositionEvaluationInput,
  durationSecArg = 0
): Promise<DispositionEvaluationOutput> {
  const input: DispositionEvaluationInput =
    typeof transcriptOrInput === 'string'
      ? { transcriptText: transcriptOrInput, durationSec: durationSecArg }
      : transcriptOrInput;

  const [rules, catalog] = await Promise.all([
    db
      .select()
      .from(dispositionRules)
      .where(eq(dispositionRules.tenantId, tenantId))
      .orderBy(asc(dispositionRules.priority), asc(dispositionRules.id)),
    ensureTenantDispositions(tenantId),
  ]);

  const fallbackDisp =
    catalog.find((d) => d.isActive && d.isFallback)?.name ||
    rules.find((r) => r.active && r.isFallback)?.targetDisposition ||
    'Follow Up';

  return evaluateCallDispositionPure(input, rules, fallbackDisp);
}

export async function simulateDispositionsAcrossTenant(
  tenantId: number,
  overrideRules?: DispositionRuleRecord[],
  overrideFallback?: string
) {
  const [dbRules, catalog, calls] = await Promise.all([
    overrideRules
      ? Promise.resolve(overrideRules)
      : db
          .select()
          .from(dispositionRules)
          .where(eq(dispositionRules.tenantId, tenantId))
          .orderBy(asc(dispositionRules.priority), asc(dispositionRules.id)),
    ensureTenantDispositions(tenantId),
    db
      .select()
      .from(callLogs)
      .where(and(eq(callLogs.tenantId, tenantId), eq(callLogs.isTestCall, false)))
      .orderBy(desc(callLogs.startedAt))
      .limit(2000),
  ]);

  const fallbackDisp =
    overrideFallback ||
    catalog.find((d) => d.isActive && d.isFallback)?.name ||
    dbRules.find((r) => r.active && r.isFallback)?.targetDisposition ||
    'Follow Up';

  const counts: Record<string, number> = {};
  for (const d of catalog) {
    if (d.isActive) counts[d.name] = 0;
  }

  let wouldChangeCount = 0;
  let manualLockedCount = 0;
  const explanations: Array<{
    callId: number;
    leadName: string;
    currentDisposition: string;
    projectedDisposition: string;
    source: string;
    explanation: string;
    changed: boolean;
  }> = [];

  for (const c of calls) {
    const transcriptRaw = c.transcriptEnc ? decryptField(c.transcriptEnc) : '[]';
    const evaluated = evaluateCallDispositionPure(
      {
        transcriptText: transcriptRaw,
        durationSec: c.durationSec,
        callStatus: c.status,
        extractedVars: c.extractedVarsJson || {},
        providerDisposition: c.providerDisposition,
        manualOverride: c.manualOverride,
        existingDisposition: c.disposition,
      },
      dbRules,
      fallbackDisp
    );

    counts[evaluated.disposition] = (counts[evaluated.disposition] || 0) + 1;
    if (c.manualOverride) manualLockedCount++;
    const changed = evaluated.disposition !== c.disposition;
    if (changed) wouldChangeCount++;

    if (explanations.length < 15) {
      explanations.push({
        callId: c.id,
        leadName: c.leadName,
        currentDisposition: c.disposition,
        projectedDisposition: evaluated.disposition,
        source: evaluated.source,
        explanation: evaluated.explanation,
        changed,
      });
    }
  }

  return {
    totalCalls: calls.length,
    manualLockedCount,
    wouldChangeCount,
    countsByDisposition: counts,
    explanations,
  };
}

const activeReclassPromises = new Map<number, Promise<void>>();

export async function waitForReclassJob(jobId: number): Promise<void> {
  const p = activeReclassPromises.get(jobId);
  if (p) await p;
}

export async function enqueueDispositionReclassJob(params: {
  tenantId: number;
  actorUserId: number;
  actorRole: string;
  impersonatorUserId: number | null;
  triggerReason: string;
  ipAddress: string;
  userAgent: string;
}) {
  const tenantCalls = await db
    .select({ id: callLogs.id })
    .from(callLogs)
    .where(and(eq(callLogs.tenantId, params.tenantId), eq(callLogs.isTestCall, false)));

  const [job] = await db
    .insert(dispositionReclassJobs)
    .values({
      tenantId: params.tenantId,
      triggeredByUserId: params.actorUserId,
      triggerReason: params.triggerReason,
      status: 'queued',
      totalCalls: tenantCalls.length,
    })
    .returning();

  const promise = runDispositionReclassWorker(job.id, params);
  activeReclassPromises.set(job.id, promise);
  promise.finally(() => activeReclassPromises.delete(job.id));

  return job;
}

async function runDispositionReclassWorker(
  jobId: number,
  params: {
    tenantId: number;
    actorUserId: number;
    actorRole: string;
    impersonatorUserId: number | null;
    triggerReason: string;
    ipAddress: string;
    userAgent: string;
  }
) {
  try {
    await db
      .update(dispositionReclassJobs)
      .set({ status: 'processing', startedAt: new Date() })
      .where(eq(dispositionReclassJobs.id, jobId));

    const [rules, catalog, calls] = await Promise.all([
      db
        .select()
        .from(dispositionRules)
        .where(eq(dispositionRules.tenantId, params.tenantId))
        .orderBy(asc(dispositionRules.priority), asc(dispositionRules.id)),
      ensureTenantDispositions(params.tenantId),
      db
        .select()
        .from(callLogs)
        .where(and(eq(callLogs.tenantId, params.tenantId), eq(callLogs.isTestCall, false)))
        .orderBy(desc(callLogs.startedAt)),
    ]);

    const fallbackDisp =
      catalog.find((d) => d.isActive && d.isFallback)?.name ||
      rules.find((r) => r.active && r.isFallback)?.targetDisposition ||
      'Follow Up';

    const countsByDisposition: Record<string, number> = {};
    for (const d of catalog) {
      if (d.isActive) countsByDisposition[d.name] = 0;
    }

    let evaluatedCount = 0;
    let updatedCount = 0;
    let skippedManualCount = 0;
    const samples: Array<{
      callId: number;
      leadName: string;
      disposition: string;
      reason: string;
      changed: boolean;
    }> = [];

    for (let i = 0; i < calls.length; i++) {
      const c = calls[i];
      evaluatedCount++;

      const transcriptRaw = c.transcriptEnc ? decryptField(c.transcriptEnc) : '[]';
      const evaluated = evaluateCallDispositionPure(
        {
          transcriptText: transcriptRaw,
          durationSec: c.durationSec,
          callStatus: c.status,
          extractedVars: c.extractedVarsJson || {},
          providerDisposition: c.providerDisposition,
          manualOverride: c.manualOverride,
          existingDisposition: c.disposition,
        },
        rules,
        fallbackDisp
      );

      countsByDisposition[evaluated.disposition] = (countsByDisposition[evaluated.disposition] || 0) + 1;

      if (c.manualOverride) {
        skippedManualCount++;
        if (c.dispositionReason !== evaluated.explanation) {
          await db
            .update(callLogs)
            .set({ dispositionReason: evaluated.explanation })
            .where(eq(callLogs.id, c.id));
        }
      } else {
        const changed = evaluated.disposition !== c.disposition;
        if (changed || c.dispositionReason !== evaluated.explanation) {
          await db
            .update(callLogs)
            .set({
              disposition: evaluated.disposition,
              dispositionReason: evaluated.explanation,
            })
            .where(eq(callLogs.id, c.id));
          if (changed) updatedCount++;
        }
        if (samples.length < 15) {
          samples.push({
            callId: c.id,
            leadName: c.leadName,
            disposition: evaluated.disposition,
            reason: evaluated.explanation,
            changed,
          });
        }
      }

      if (evaluatedCount % 100 === 0) {
        await db
          .update(dispositionReclassJobs)
          .set({
            evaluatedCount,
            updatedCount,
            skippedManualCount,
            countsByDispositionJson: countsByDisposition,
          })
          .where(eq(dispositionReclassJobs.id, jobId));
        await new Promise<void>((r) => setImmediate(r));
      }
    }

    await db
      .update(dispositionReclassJobs)
      .set({
        status: 'completed',
        totalCalls: calls.length,
        evaluatedCount,
        updatedCount,
        skippedManualCount,
        countsByDispositionJson: countsByDisposition,
        sampleExplanationsJson: samples,
        completedAt: new Date(),
      })
      .where(eq(dispositionReclassJobs.id, jobId));

    await recordAuditLog({
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      impersonatorUserId: params.impersonatorUserId,
      tenantId: params.tenantId,
      action: 'DISPOSITIONS_RECLASSIFIED',
      resourceType: 'disposition_reclass_job',
      resourceId: jobId,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      after: {
        triggerReason: params.triggerReason,
        evaluatedCount,
        updatedCount,
        skippedManualCount,
        countsByDisposition,
      },
    });
  } catch (err) {
    console.error('Disposition reclassification worker error:', err);
    await db
      .update(dispositionReclassJobs)
      .set({ status: 'failed', completedAt: new Date() })
      .where(eq(dispositionReclassJobs.id, jobId));
  }
}
