import { and, desc, eq, gte, lte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  agents,
  callLogs,
  campaigns,
  followupMessages,
  leadFieldDefinitions,
  leadLists,
  leads,
  tenantDispositions,
  tenantThemes,
} from '../../db/schema.ts';
import { sanitizeStringForWhiteLabel } from '../../shared/error-codes.ts';
import { formatDateDdMmmYyyy, formatDuration } from '../../shared/formatters.ts';
import { decryptField } from './crypto.ts';

function scrub(val: unknown): string {
  return sanitizeStringForWhiteLabel(String(val ?? ''));
}

export function getDateKeyInTimezone(date: Date, timeZone = 'Asia/Kolkata'): string {
  // Returns YYYY-MM-DD in tenant timezone
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

export function getHourInTimezone(date: Date, timeZone = 'Asia/Kolkata'): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    hour12: false,
    timeZone,
  }).formatToParts(date);
  const raw = parts.find((p) => p.type === 'hour')?.value || '0';
  const num = parseInt(raw, 10);
  if (!Number.isFinite(num)) return 0;
  return num === 24 ? 0 : num;
}

export function getMonthKeyInTimezone(date: Date, timeZone = 'Asia/Kolkata'): string {
  return getDateKeyInTimezone(date, timeZone).slice(0, 7);
}

export interface ReportFilterConfig {
  dateFrom?: string;
  dateTo?: string;
  campaignId?: number | null;
  agentId?: number | null;
  disposition?: string;
  status?: string;
  direction?: string;
  includeTests?: boolean;
}

export interface CustomReportConfig {
  columns: string[];
  filters: ReportFilterConfig;
  groupBy: 'none' | 'day' | 'campaign' | 'agent' | 'disposition' | 'hour';
  sortBy: string;
  sortDir: 'asc' | 'desc';
}

export interface ReportColumnMeta {
  key: string;
  label: string;
  kind: 'standard' | 'custom_lead_field';
  fieldType?: string;
}

export const STANDARD_CALL_REPORT_COLUMNS: ReportColumnMeta[] = [
  { key: 'call_id', label: 'Call ID', kind: 'standard' },
  { key: 'started_at', label: 'Date & Time (IST)', kind: 'standard' },
  { key: 'direction', label: 'Direction', kind: 'standard' },
  { key: 'lead_name', label: 'Lead Name', kind: 'standard' },
  { key: 'phone', label: 'Phone', kind: 'standard' },
  { key: 'campaign_name', label: 'Campaign', kind: 'standard' },
  { key: 'agent_name', label: 'Voice Agent', kind: 'standard' },
  { key: 'status', label: 'Call Status', kind: 'standard' },
  { key: 'disposition', label: 'Disposition', kind: 'standard' },
  { key: 'disposition_reason', label: 'Classification Reason', kind: 'standard' },
  { key: 'duration_sec', label: 'Talk Time (s)', kind: 'standard' },
  { key: 'billable_sec', label: 'Billable (s)', kind: 'standard' },
  { key: 'tenant_charge_inr', label: 'Charge (INR)', kind: 'standard' },
  { key: 'gst_inr', label: 'GST (INR)', kind: 'standard' },
  { key: 'extracted_summary', label: 'Extracted Fields', kind: 'standard' },
];

export function buildCallSummary(params: {
  leadName: string;
  direction: string;
  status: string;
  disposition: string;
  dispositionReason?: string | null;
  durationSec: number;
  extractedVars?: Record<string, unknown>;
  transcript?: Array<{ speaker: string; text: string; atSec: number }> | null;
}): string {
  const lead = scrub(params.leadName || 'Prospect');
  const disp = scrub(params.disposition || 'Follow Up');
  const dur = formatDuration(params.durationSec);
  const extractedEntries = Object.entries(params.extractedVars || {})
    .filter(([k]) => !k.toLowerCase().includes('vendor') && !k.toLowerCase().includes('provider'))
    .slice(0, 3)
    .map(([k, v]) => `${scrub(k)}: ${scrub(v)}`);

  const lastCustomerTurn = (params.transcript || [])
    .filter((t) => t.speaker === 'customer' || t.speaker === 'user')
    .slice(-1)[0];

  const parts = [
    `${params.direction === 'inbound' ? 'Inbound' : 'Outbound'} call with ${lead} (${params.status}, ${dur}) classified as ${disp}.`,
  ];
  if (params.dispositionReason) {
    parts.push(scrub(params.dispositionReason));
  }
  if (lastCustomerTurn?.text) {
    parts.push(`Prospect noted: "${scrub(lastCustomerTurn.text.slice(0, 110))}".`);
  } else if (extractedEntries.length > 0) {
    parts.push(`Captured ${extractedEntries.join(', ')}.`);
  }
  return scrub(parts.join(' '));
}

function buildDateConditions(filters: ReportFilterConfig, tenantId: number) {
  const conds = [eq(callLogs.tenantId, tenantId)];
  if (!filters.includeTests) {
    conds.push(eq(callLogs.isTestCall, false));
  }
  if (filters.dateFrom) {
    const dFrom = new Date(`${filters.dateFrom}T00:00:00.000+05:30`);
    if (!Number.isNaN(dFrom.getTime())) conds.push(gte(callLogs.startedAt, dFrom));
  }
  if (filters.dateTo) {
    const dTo = new Date(`${filters.dateTo}T23:59:59.999+05:30`);
    if (!Number.isNaN(dTo.getTime())) conds.push(lte(callLogs.startedAt, dTo));
  }
  if (filters.campaignId) {
    conds.push(eq(callLogs.campaignId, filters.campaignId));
  }
  if (filters.agentId) {
    conds.push(eq(callLogs.agentId, filters.agentId));
  }
  if (filters.disposition) {
    conds.push(eq(callLogs.disposition, filters.disposition));
  }
  if (filters.status) {
    conds.push(eq(callLogs.status, filters.status));
  }
  if (filters.direction) {
    conds.push(eq(callLogs.direction, filters.direction));
  }
  return and(...conds);
}

export async function buildTenantDashboardData(params: {
  tenantId: number;
  timezone: string;
  showUsageToTenant: boolean;
  filters?: ReportFilterConfig;
}) {
  const filters = params.filters || {};
  const whereExpr = buildDateConditions(filters, params.tenantId);

  const [rows, tenantCampaigns, tenantAgents, tenantLeadLists, tenantLeads, followups, tenantDisps] =
    await Promise.all([
      db.select().from(callLogs).where(whereExpr).orderBy(desc(callLogs.startedAt)).limit(5000),
      db.select().from(campaigns).where(eq(campaigns.tenantId, params.tenantId)),
      db.select().from(agents).where(eq(agents.tenantId, params.tenantId)),
      db.select().from(leadLists).where(eq(leadLists.tenantId, params.tenantId)),
      db.select().from(leads).where(eq(leads.tenantId, params.tenantId)).limit(10000),
      db.select().from(followupMessages).where(eq(followupMessages.tenantId, params.tenantId)),
      db
        .select()
        .from(tenantDispositions)
        .where(eq(tenantDispositions.tenantId, params.tenantId)),
    ]);

  const campaignNameMap = new Map(tenantCampaigns.map((c) => [c.id, c.name]));
  const agentNameMap = new Map(tenantAgents.map((a) => [a.id, a.name]));

  const totalCalls = rows.length;
  const connectedCalls = rows.filter((r) => r.status === 'completed').length;
  const totalTalkSec = rows.reduce((a, b) => a + b.durationSec, 0);
  const totalBillableSec = rows.reduce((a, b) => a + b.billableSec, 0);
  const avgDurationSec = totalCalls > 0 ? Math.round(totalTalkSec / totalCalls) : 0;
  const totalChargeInr = rows.reduce((a, b) => a + Number(b.tenantChargeInr || 0), 0);
  const totalGstInr = rows.reduce((a, b) => a + Number(b.gstInr || 0), 0);

  // Disposition breakdown
  const dispMap = new Map<string, number>();
  for (const r of rows) {
    dispMap.set(r.disposition, (dispMap.get(r.disposition) || 0) + 1);
  }
  const dispositionBreakdown = Array.from(dispMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({
      name: scrub(name),
      count,
      pct: totalCalls > 0 ? Math.round((count / totalCalls) * 1000) / 10 : 0,
    }));

  // Calls per day
  const dayMap = new Map<
    string,
    { date: string; label: string; total: number; connected: number; talkSec: number; chargeInr: number }
  >();
  for (const r of rows) {
    const key = getDateKeyInTimezone(r.startedAt, params.timezone);
    const cur = dayMap.get(key) || {
      date: key,
      label: formatDateDdMmmYyyy(r.startedAt, params.timezone),
      total: 0,
      connected: 0,
      talkSec: 0,
      chargeInr: 0,
    };
    cur.total += 1;
    if (r.status === 'completed') cur.connected += 1;
    cur.talkSec += r.durationSec;
    cur.chargeInr += Number(r.tenantChargeInr || 0);
    dayMap.set(key, cur);
  }
  const callsPerDay = Array.from(dayMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      date: d.date,
      label: d.label,
      total: d.total,
      connected: d.connected,
      talkSec: d.talkSec,
      chargeInr: params.showUsageToTenant ? Math.round(d.chargeInr * 100) / 100 : null,
    }));

  // Per-campaign metrics
  const campAgg = new Map<
    string,
    {
      campaignId: number | null;
      campaignName: string;
      totalCalls: number;
      connectedCalls: number;
      totalTalkSec: number;
      chargeInr: number;
    }
  >();
  for (const r of rows) {
    const cKey = r.campaignId ? String(r.campaignId) : 'inbound_direct';
    const cur = campAgg.get(cKey) || {
      campaignId: r.campaignId ?? null,
      campaignName: r.campaignId
        ? scrub(campaignNameMap.get(r.campaignId) || `Campaign #${r.campaignId}`)
        : 'Inbound / Direct Routing',
      totalCalls: 0,
      connectedCalls: 0,
      totalTalkSec: 0,
      chargeInr: 0,
    };
    cur.totalCalls += 1;
    if (r.status === 'completed') cur.connectedCalls += 1;
    cur.totalTalkSec += r.durationSec;
    cur.chargeInr += Number(r.tenantChargeInr || 0);
    campAgg.set(cKey, cur);
  }
  const perCampaignMetrics = Array.from(campAgg.values())
    .sort((a, b) => b.totalCalls - a.totalCalls)
    .map((c) => ({
      campaignId: c.campaignId,
      campaignName: c.campaignName,
      totalCalls: c.totalCalls,
      connectedCalls: c.connectedCalls,
      connectRatePct: c.totalCalls > 0 ? Math.round((c.connectedCalls / c.totalCalls) * 100) : 0,
      totalTalkSec: c.totalTalkSec,
      chargeInr: params.showUsageToTenant ? Math.round(c.chargeInr * 100) / 100 : null,
    }));

  // Per-agent metrics
  const agentAgg = new Map<
    number,
    {
      agentId: number;
      agentName: string;
      totalCalls: number;
      connectedCalls: number;
      totalTalkSec: number;
      chargeInr: number;
    }
  >();
  for (const r of rows) {
    const cur = agentAgg.get(r.agentId) || {
      agentId: r.agentId,
      agentName: scrub(agentNameMap.get(r.agentId) || 'Voice Agent'),
      totalCalls: 0,
      connectedCalls: 0,
      totalTalkSec: 0,
      chargeInr: 0,
    };
    cur.totalCalls += 1;
    if (r.status === 'completed') cur.connectedCalls += 1;
    cur.totalTalkSec += r.durationSec;
    cur.chargeInr += Number(r.tenantChargeInr || 0);
    agentAgg.set(r.agentId, cur);
  }
  const perAgentMetrics = Array.from(agentAgg.values())
    .sort((a, b) => b.totalCalls - a.totalCalls)
    .map((a) => ({
      agentId: a.agentId,
      agentName: a.agentName,
      totalCalls: a.totalCalls,
      connectedCalls: a.connectedCalls,
      connectRatePct: a.totalCalls > 0 ? Math.round((a.connectedCalls / a.totalCalls) * 100) : 0,
      avgDurationSec: a.totalCalls > 0 ? Math.round(a.totalTalkSec / a.totalCalls) : 0,
      totalTalkSec: a.totalTalkSec,
      chargeInr: params.showUsageToTenant ? Math.round(a.chargeInr * 100) / 100 : null,
    }));

  // Best calling hours (in tenant timezone)
  const hourBuckets = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    totalCalls: 0,
    connectedCalls: 0,
  }));
  for (const r of rows) {
    const hr = getHourInTimezone(r.startedAt, params.timezone);
    const bucket = hourBuckets[hr];
    if (bucket) {
      bucket.totalCalls += 1;
      if (r.status === 'completed') bucket.connectedCalls += 1;
    }
  }
  const activeHours = hourBuckets
    .filter((h) => h.totalCalls > 0)
    .map((h) => ({
      ...h,
      connectRatePct: Math.round((h.connectedCalls / h.totalCalls) * 100),
    }));
  const maxConnectScore = Math.max(0, ...activeHours.map((h) => h.connectedCalls * 100 + h.connectRatePct));
  const bestCallingHours = activeHours.map((h) => ({
    ...h,
    isPeak: maxConnectScore > 0 && h.connectedCalls * 100 + h.connectRatePct >= maxConnectScore * 0.8,
  }));

  // Lead funnel
  const listRowSum = tenantLeadLists.reduce((a, l) => a + (l.validRows || 0), 0);
  const totalCohortLeads = Math.max(listRowSum, tenantLeads.length, totalCalls);
  const contactedLeads = new Set(rows.map((r) => r.leadId || r.phoneMasked)).size;
  const connectedLeadCalls = rows.filter((r) => r.status === 'completed').length;
  const positiveOutcomes = rows.filter((r) =>
    /interest|qualified|booked|schedule|callback|approved/i.test(r.disposition)
  ).length;
  const deliveredFollowups = followups.filter((m) => m.status === 'delivered' || m.status === 'sent').length;

  const baseTotal = Math.max(1, totalCohortLeads);
  const leadFunnel = [
    { stage: 'Total Cohort Leads', count: totalCohortLeads, pctOfTotal: 100 },
    {
      stage: 'Dialed / Reached',
      count: contactedLeads,
      pctOfTotal: Math.min(100, Math.round((contactedLeads / baseTotal) * 100)),
    },
    {
      stage: 'Connected Conversations',
      count: connectedLeadCalls,
      pctOfTotal: Math.min(100, Math.round((connectedLeadCalls / baseTotal) * 100)),
    },
    {
      stage: 'Qualified / Positive Outcome',
      count: positiveOutcomes,
      pctOfTotal: Math.min(100, Math.round((positiveOutcomes / baseTotal) * 100)),
    },
    {
      stage: 'Follow-Ups Dispatched',
      count: deliveredFollowups,
      pctOfTotal: Math.min(100, Math.round((deliveredFollowups / baseTotal) * 100)),
    },
  ];

  const allDispositions = Array.from(
    new Set([
      ...tenantDisps.map((d) => scrub(d.name)),
      ...rows.map((r) => scrub(r.disposition)),
    ])
  ).filter(Boolean);

  return {
    kpis: {
      totalCalls,
      connectedCalls,
      connectRatePct: totalCalls > 0 ? Math.round((connectedCalls / totalCalls) * 100) : 0,
      avgDurationSec,
      totalTalkSec,
      totalBillableSec,
      activeCampaigns: tenantCampaigns.filter((c) => c.status === 'running').length,
      totalCampaigns: tenantCampaigns.length,
      totalChargeInr: params.showUsageToTenant ? Math.round(totalChargeInr * 100) / 100 : null,
      totalGstInr: params.showUsageToTenant ? Math.round(totalGstInr * 100) / 100 : null,
      totalPayableInr: params.showUsageToTenant
        ? Math.round((totalChargeInr + totalGstInr) * 100) / 100
        : null,
    },
    dispositionBreakdown,
    callsPerDay,
    perCampaignMetrics,
    perAgentMetrics,
    bestCallingHours,
    leadFunnel,
    filterOptions: {
      campaigns: tenantCampaigns.map((c) => ({ id: c.id, name: scrub(c.name) })),
      dispositions: allDispositions,
    },
    recentCalls: rows.slice(0, 8).map((c) => ({
      id: c.id,
      campaignName: c.campaignId ? scrub(campaignNameMap.get(c.campaignId) || 'Campaign') : 'Inbound / Direct',
      agentName: scrub(agentNameMap.get(c.agentId) || 'Voice Agent'),
      leadName: scrub(c.leadName),
      phoneDisplay: c.phoneMasked,
      direction: c.direction,
      status: c.status,
      disposition: scrub(c.disposition),
      durationSec: c.durationSec,
      startedAt: c.startedAt,
    })),
  };
}

export async function getReportSchemaColumns(tenantId: number): Promise<ReportColumnMeta[]> {
  const customFields = await db
    .select()
    .from(leadFieldDefinitions)
    .where(eq(leadFieldDefinitions.tenantId, tenantId))
    .orderBy(leadFieldDefinitions.sortOrder);

  return [
    ...STANDARD_CALL_REPORT_COLUMNS,
    ...customFields.map((cf) => ({
      key: `cf_${cf.fieldKey}`,
      label: scrub(cf.label),
      kind: 'custom_lead_field' as const,
      fieldType: cf.fieldType,
    })),
  ];
}

export async function executeCustomReportQuery(params: {
  tenantId: number;
  timezone: string;
  showUsageToTenant: boolean;
  canUnmask: boolean;
  config: Partial<CustomReportConfig>;
  limitRows?: number;
}) {
  const filters = params.config.filters || {};
  const groupBy = params.config.groupBy || 'none';
  const sortBy = params.config.sortBy || 'started_at';
  const sortDir = params.config.sortDir === 'asc' ? 'asc' : 'desc';
  const allCols = await getReportSchemaColumns(params.tenantId);

  const selectedColKeys =
    params.config.columns && params.config.columns.length > 0
      ? params.config.columns
      : ['call_id', 'started_at', 'lead_name', 'phone', 'campaign_name', 'agent_name', 'disposition', 'duration_sec', 'tenant_charge_inr'];

  const colMetaMap = new Map(allCols.map((c) => [c.key, c]));
  const columns = selectedColKeys
    .map((key) => colMetaMap.get(key) || { key, label: key, kind: 'standard' as const })
    .filter((c) => c);

  const whereExpr = buildDateConditions(filters, params.tenantId);
  const [calls, tenantCampaigns, tenantAgents, tenantLeads] = await Promise.all([
    db
      .select()
      .from(callLogs)
      .where(whereExpr)
      .orderBy(desc(callLogs.startedAt))
      .limit(params.limitRows || 5000),
    db.select().from(campaigns).where(eq(campaigns.tenantId, params.tenantId)),
    db.select().from(agents).where(eq(agents.tenantId, params.tenantId)),
    db.select().from(leads).where(eq(leads.tenantId, params.tenantId)).limit(10000),
  ]);

  const campMap = new Map(tenantCampaigns.map((c) => [c.id, scrub(c.name)]));
  const agentMap = new Map(tenantAgents.map((a) => [a.id, scrub(a.name)]));
  const leadCustomMap = new Map(tenantLeads.map((l) => [l.id, l.customDataJson || {}]));

  if (groupBy !== 'none') {
    const groups = new Map<
      string,
      {
        groupKey: string;
        totalCalls: number;
        connectedCalls: number;
        totalDurationSec: number;
        totalBillableSec: number;
        totalChargeInr: number;
        totalGstInr: number;
      }
    >();

    for (const c of calls) {
      let gKey = 'Unknown';
      if (groupBy === 'day') gKey = getDateKeyInTimezone(c.startedAt, params.timezone);
      else if (groupBy === 'campaign') gKey = c.campaignId ? campMap.get(c.campaignId) || `Campaign #${c.campaignId}` : 'Inbound / Direct';
      else if (groupBy === 'agent') gKey = agentMap.get(c.agentId) || `Agent #${c.agentId}`;
      else if (groupBy === 'disposition') gKey = scrub(c.disposition);
      else if (groupBy === 'hour') {
        const h = getHourInTimezone(c.startedAt, params.timezone);
        gKey = `${String(h).padStart(2, '0')}:00 IST`;
      }

      const cur = groups.get(gKey) || {
        groupKey: gKey,
        totalCalls: 0,
        connectedCalls: 0,
        totalDurationSec: 0,
        totalBillableSec: 0,
        totalChargeInr: 0,
        totalGstInr: 0,
      };
      cur.totalCalls += 1;
      if (c.status === 'completed') cur.connectedCalls += 1;
      cur.totalDurationSec += c.durationSec;
      cur.totalBillableSec += c.billableSec;
      cur.totalChargeInr += Number(c.tenantChargeInr || 0);
      cur.totalGstInr += Number(c.gstInr || 0);
      groups.set(gKey, cur);
    }

    const groupedRows = Array.from(groups.values()).map((g) => ({
      group: g.groupKey,
      total_calls: g.totalCalls,
      connected_calls: g.connectedCalls,
      connect_rate_pct: g.totalCalls > 0 ? Math.round((g.connectedCalls / g.totalCalls) * 100) : 0,
      total_talk_sec: g.totalDurationSec,
      avg_talk_sec: g.totalCalls > 0 ? Math.round(g.totalDurationSec / g.totalCalls) : 0,
      total_charge_inr: params.showUsageToTenant ? Number(g.totalChargeInr.toFixed(2)) : 0,
      total_gst_inr: params.showUsageToTenant ? Number(g.totalGstInr.toFixed(2)) : 0,
    }));

    groupedRows.sort((a, b) => {
      const av = (a as Record<string, unknown>)[sortBy];
      const bv = (b as Record<string, unknown>)[sortBy];
      const cmp =
        typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av ?? '').localeCompare(String(bv ?? ''));
      return sortDir === 'asc' ? cmp : -cmp;
    });

    return {
      mode: 'grouped' as const,
      groupBy,
      columns: [
        { key: 'group', label: `Group (${groupBy})`, kind: 'standard' as const },
        { key: 'total_calls', label: 'Calls', kind: 'standard' as const },
        { key: 'connected_calls', label: 'Connected', kind: 'standard' as const },
        { key: 'connect_rate_pct', label: 'Connect %', kind: 'standard' as const },
        { key: 'total_talk_sec', label: 'Total Talk (s)', kind: 'standard' as const },
        { key: 'avg_talk_sec', label: 'Avg Talk (s)', kind: 'standard' as const },
        ...(params.showUsageToTenant
          ? [
              { key: 'total_charge_inr', label: 'Charge (INR)', kind: 'standard' as const },
              { key: 'total_gst_inr', label: 'GST (INR)', kind: 'standard' as const },
            ]
          : []),
      ],
      rows: groupedRows,
      totalRows: groupedRows.length,
    };
  }

  // Flat detail rows with custom lead field resolution
  const detailRows = calls.map((c) => {
    const leadCustom = (c.leadId ? leadCustomMap.get(c.leadId) : undefined) || {};
    const mergedVars: Record<string, unknown> = {
      ...leadCustom,
      ...(c.extractedVarsJson || {}),
    };
    const row: Record<string, unknown> = {
      id: c.id,
      call_id: `FC-${c.id}`,
      started_at: c.startedAt.toISOString(),
      direction: scrub(c.direction),
      lead_name: scrub(c.leadName),
      phone: params.canUnmask ? decryptField(c.phoneE164Enc) : c.phoneMasked,
      campaign_name: c.campaignId ? campMap.get(c.campaignId) || `Campaign #${c.campaignId}` : 'Inbound / Direct',
      agent_name: agentMap.get(c.agentId) || 'Voice Agent',
      status: scrub(c.status),
      disposition: scrub(c.disposition),
      disposition_reason: scrub(c.dispositionReason || ''),
      duration_sec: c.durationSec,
      billable_sec: c.billableSec,
      tenant_charge_inr: params.showUsageToTenant ? Number(Number(c.tenantChargeInr || 0).toFixed(2)) : 0,
      gst_inr: params.showUsageToTenant ? Number(Number(c.gstInr || 0).toFixed(2)) : 0,
      extracted_summary: Object.entries(mergedVars)
        .filter(([k]) => !k.toLowerCase().includes('vendor') && !k.toLowerCase().includes('provider'))
        .map(([k, v]) => `${scrub(k)}=${scrub(v)}`)
        .join('; '),
    };
    for (const col of columns) {
      if (col.key.startsWith('cf_')) {
        const cfKey = col.key.slice(3);
        const val = mergedVars[cfKey];
        row[col.key] = val !== undefined && val !== null ? scrub(val) : '';
      }
    }
    return row;
  });

  detailRows.sort((a, b) => {
    const av = a[sortBy];
    const bv = b[sortBy];
    const cmp =
      typeof av === 'number' && typeof bv === 'number'
        ? av - bv
        : String(av ?? '').localeCompare(String(bv ?? ''));
    return sortDir === 'asc' ? cmp : -cmp;
  });

  return {
    mode: 'flat' as const,
    groupBy: 'none' as const,
    columns,
    rows: detailRows,
    totalRows: detailRows.length,
  };
}

export async function getTenantThemeColors(tenantId: number): Promise<{
  primaryColor: string;
  accentColor: string;
  productName: string;
}> {
  const [theme] = await db
    .select()
    .from(tenantThemes)
    .where(eq(tenantThemes.tenantId, tenantId))
    .limit(1);
  return {
    primaryColor: theme?.primaryColor || '#3730A3',
    accentColor: theme?.accentColor || '#0D9488',
    productName: scrub(theme?.productName || 'Flow Comm'),
  };
}
