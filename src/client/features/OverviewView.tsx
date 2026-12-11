import React, { useEffect, useState } from 'react';
import { PhoneCall, RefreshCw, RotateCcw } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
import {
  formatDateDdMmmYyyy,
  formatDuration,
  formatDurationHuman,
  formatInr,
  formatInrLakhSummary,
  formatTimeIst,
} from '../../shared/formatters.ts';

interface DashboardData {
  kpis: {
    totalCalls: number;
    connectedCalls: number;
    connectRatePct: number;
    avgDurationSec: number;
    totalTalkSec: number;
    totalBillableSec: number;
    activeCampaigns: number;
    totalCampaigns: number;
    totalChargeInr: number | null;
    totalGstInr: number | null;
    totalPayableInr: number | null;
  };
  dispositionBreakdown: Array<{ name: string; count: number; pct: number }>;
  callsPerDay: Array<{
    date: string;
    label: string;
    total: number;
    connected: number;
    talkSec: number;
    chargeInr: number | null;
  }>;
  perCampaignMetrics: Array<{
    campaignId: number | null;
    campaignName: string;
    totalCalls: number;
    connectedCalls: number;
    connectRatePct: number;
    totalTalkSec: number;
    chargeInr: number | null;
  }>;
  perAgentMetrics: Array<{
    agentId: number;
    agentName: string;
    totalCalls: number;
    connectedCalls: number;
    connectRatePct: number;
    avgDurationSec: number;
    totalTalkSec: number;
    chargeInr: number | null;
  }>;
  bestCallingHours: Array<{
    hour: number;
    label: string;
    totalCalls: number;
    connectedCalls: number;
    connectRatePct: number;
    isPeak: boolean;
  }>;
  leadFunnel: Array<{
    stage: string;
    count: number;
    pctOfTotal: number;
  }>;
  filterOptions: {
    campaigns: Array<{ id: number; name: string }>;
    dispositions: string[];
  };
  recentCalls: Array<{
    id: number;
    campaignName: string;
    agentName: string;
    leadName: string;
    phoneDisplay: string;
    direction: string;
    status: string;
    disposition: string;
    durationSec: number;
    startedAt: string;
  }>;
}

export const OverviewView: React.FC<{ onNavigate: (tab: string) => void }> = ({ onNavigate }) => {
  const { apiFetch, profile } = useAuth();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [campaignId, setCampaignId] = useState('');
  const [disposition, setDisposition] = useState('');

  const load = async (overrides?: {
    dateFrom?: string;
    dateTo?: string;
    campaignId?: string;
    disposition?: string;
  }) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      const df = overrides?.dateFrom ?? dateFrom;
      const dt = overrides?.dateTo ?? dateTo;
      const cid = overrides?.campaignId ?? campaignId;
      const disp = overrides?.disposition ?? disposition;
      if (df) params.set('dateFrom', df);
      if (dt) params.set('dateTo', dt);
      if (cid) params.set('campaignId', cid);
      if (disp) params.set('disposition', disp);
      const qs = params.toString();
      const res = await apiFetch<DashboardData>(`/api/dashboard${qs ? `?${qs}` : ''}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [profile?.tenant.id, dateFrom, dateTo, campaignId, disposition]);

  const handleResetFilters = () => {
    setDateFrom('');
    setDateTo('');
    setCampaignId('');
    setDisposition('');
  };

  const tz = profile?.tenant.timezone || 'Asia/Kolkata';

  if (loading && !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
          ))}
        </div>
        <div className="h-64 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
        <p className="text-sm font-medium text-[var(--status-danger-text)]">{error || 'No metrics available'}</p>
        <button
          type="button"
          onClick={() => void load()}
          className="mt-3 rounded-md px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0"
          style={{ backgroundColor: 'var(--brand-primary)' }}
        >
          Retry
        </button>
      </div>
    );
  }

  const maxDisp = Math.max(1, ...data.dispositionBreakdown.map((d) => d.count));
  const maxDailyCalls = Math.max(1, ...data.callsPerDay.map((d) => d.total));
  const maxHourCalls = Math.max(1, ...data.bestCallingHours.map((h) => h.totalCalls));
  const hasFilters = Boolean(dateFrom || dateTo || campaignId || disposition);

  return (
    <div className="space-y-6">
      {/* Header + Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Operations Overview
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Production calls &amp; billing telemetry · Non-billable test calls excluded · Timezone: {tz}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors whitespace-nowrap shrink-0"
          >
            <span>Custom Reports &amp; Exports</span>
          </button>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Dashboard Filters */}
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">From Date (IST)</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-mono text-[var(--text-primary)]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">To Date (IST)</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-mono text-[var(--text-primary)]"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">Campaign</label>
            <select
              value={campaignId}
              onChange={(e) => setCampaignId(e.target.value)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="">All Campaigns</option>
              {data.filterOptions.campaigns.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">Disposition</label>
            <select
              value={disposition}
              onChange={(e) => setDisposition(e.target.value)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="">All Dispositions</option>
              {data.filterOptions.dispositions.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>
          <div className="flex items-end">
            <button
              type="button"
              disabled={!hasFilters}
              onClick={handleResetFilters}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Filters</span>
            </button>
          </div>
        </div>
      </div>

      {/* 4 KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="text-xs font-medium text-[var(--text-secondary)]">Total Calls</div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {data.kpis.totalCalls.toLocaleString('en-IN')}
          </div>
          <div className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            {data.kpis.connectRatePct}% connect rate · {data.kpis.connectedCalls.toLocaleString('en-IN')} connected
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="text-xs font-medium text-[var(--text-secondary)]">Talk Time &amp; Avg Duration</div>
          <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
            {formatDurationHuman(data.kpis.totalTalkSec)}
          </div>
          <div className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            Avg {formatDuration(data.kpis.avgDurationSec)} · Billable {formatDurationHuman(data.kpis.totalBillableSec)}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="text-xs font-medium text-[var(--text-secondary)]">Campaigns</div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {data.kpis.activeCampaigns} / {data.kpis.totalCampaigns}
          </div>
          <div className="mt-1 text-xs text-[var(--text-secondary)]">
            Active running vs configured
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="text-xs font-medium text-[var(--text-secondary)]">Telephony Spend (Excl. GST)</div>
          <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
            {data.kpis.totalChargeInr !== null ? formatInrLakhSummary(data.kpis.totalChargeInr) : 'Managed'}
          </div>
          <div className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            {data.kpis.totalGstInr !== null
              ? `Exact ${formatInr(data.kpis.totalChargeInr || 0, true)} + GST ${formatInr(data.kpis.totalGstInr, true)}`
              : 'Billing visibility managed by admin'}
          </div>
        </div>
      </div>

      {/* Calls per Day + Disposition Breakdown */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="lg:col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">Calls Per Day (IST)</h2>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Daily call volume compared against connected outcomes
              </p>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
              {data.callsPerDay.length} active day(s)
            </span>
          </div>

          {data.callsPerDay.length === 0 ? (
            <p className="mt-6 text-xs text-[var(--text-secondary)]">No calls match the selected filter criteria.</p>
          ) : (
            <div className="mt-4 space-y-2.5">
              {data.callsPerDay.slice(-10).map((day) => {
                const totalW = Math.max(4, Math.round((day.total / maxDailyCalls) * 100));
                const connW = day.total > 0 ? Math.round((day.connected / day.total) * 100) : 0;
                return (
                  <div key={day.date} className="grid grid-cols-12 items-center gap-3 text-xs">
                    <div className="col-span-3 font-mono text-[11px] text-[var(--text-secondary)] truncate">
                      {day.label}
                    </div>
                    <div className="col-span-6">
                      <div className="h-3 w-full rounded-sm bg-[var(--bg-subtle)] overflow-hidden">
                        <div
                          className="h-full rounded-sm relative overflow-hidden"
                          style={{ width: `${totalW}%`, backgroundColor: 'var(--brand-primary)' }}
                        >
                          <div
                            className="h-full"
                            style={{ width: `${connW}%`, backgroundColor: 'var(--brand-accent)' }}
                          />
                        </div>
                      </div>
                    </div>
                    <div className="col-span-3 text-right font-mono text-[11px] tabular-nums text-[var(--text-primary)]">
                      {day.connected}/{day.total} conn
                    </div>
                  </div>
                );
              })}
              <div className="pt-2 flex items-center gap-4 text-[11px] text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs" style={{ backgroundColor: 'var(--brand-accent)' }} />
                  Connected
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-xs" style={{ backgroundColor: 'var(--brand-primary)' }} />
                  Total Attempted
                </span>
              </div>
            </div>
          )}
        </section>

        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Disposition Breakdown</h2>
            <button
              type="button"
              onClick={() => onNavigate('calls')}
              className="text-xs font-medium hover:underline whitespace-nowrap shrink-0"
              style={{ color: 'var(--brand-primary)' }}
            >
              View rules
            </button>
          </div>
          <div className="mt-4 space-y-3">
            {data.dispositionBreakdown.length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)]">No calls recorded yet.</p>
            ) : (
              data.dispositionBreakdown.map((d) => (
                <div key={d.name}>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[var(--text-primary)]">{d.name}</span>
                    <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                      {d.count} ({d.pct}%)
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 w-full overflow-hidden rounded-sm bg-[var(--bg-subtle)]">
                    <div
                      className="h-full rounded-sm transition-all"
                      style={{
                        width: `${Math.round((d.count / maxDisp) * 100)}%`,
                        backgroundColor: 'var(--brand-accent)',
                      }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Lead Funnel + Best Calling Hours */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Lead Conversion Funnel</h2>
          <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
            Progression from imported lead cohort to connected voice calls and follow-ups
          </p>
          <div className="mt-4 space-y-3">
            {data.leadFunnel.map((step) => (
              <div key={step.stage}>
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[var(--text-primary)]">{step.stage}</span>
                  <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                    {step.count.toLocaleString('en-IN')} · {step.pctOfTotal}%
                  </span>
                </div>
                <div className="mt-1.5 h-2.5 w-full overflow-hidden rounded-sm bg-[var(--bg-subtle)]">
                  <div
                    className="h-full rounded-sm"
                    style={{
                      width: `${Math.max(2, step.pctOfTotal)}%`,
                      backgroundColor: 'var(--brand-primary)',
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">Best Calling Hours ({tz})</h2>
              <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                Hourly connect rate and volume efficiency across active dialing windows
              </p>
            </div>
          </div>

          {data.bestCallingHours.length === 0 ? (
            <p className="mt-6 text-xs text-[var(--text-secondary)]">Insufficient hourly telemetry yet.</p>
          ) : (
            <div className="mt-4 space-y-2.5">
              {data.bestCallingHours.map((h) => (
                <div key={h.hour} className="grid grid-cols-12 items-center gap-3 text-xs">
                  <div className="col-span-3 font-mono tabular-nums text-[var(--text-primary)]">
                    {h.label}
                    {h.isPeak && (
                      <span className="ml-1.5 font-sans text-[10px] font-semibold" style={{ color: 'var(--brand-accent)' }}>
                        Peak
                      </span>
                    )}
                  </div>
                  <div className="col-span-5">
                    <div className="h-2.5 w-full rounded-sm bg-[var(--bg-subtle)] overflow-hidden">
                      <div
                        className="h-full rounded-sm"
                        style={{
                          width: `${Math.max(6, Math.round((h.totalCalls / maxHourCalls) * 100))}%`,
                          backgroundColor: h.isPeak ? 'var(--brand-accent)' : 'var(--brand-primary)',
                        }}
                      />
                    </div>
                  </div>
                  <div className="col-span-4 text-right font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                    {h.connectedCalls}/{h.totalCalls} ({h.connectRatePct}%)
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Per-Campaign & Per-Agent Metrics */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Per-Campaign Performance</h2>
            <button
              type="button"
              onClick={() => onNavigate('campaigns')}
              className="text-xs font-medium hover:underline whitespace-nowrap shrink-0"
              style={{ color: 'var(--brand-primary)' }}
            >
              Manage campaigns
            </button>
          </div>
          {data.perCampaignMetrics.length === 0 ? (
            <p className="p-5 text-xs text-[var(--text-secondary)]">No campaign call metrics recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Campaign</th>
                    <th className="px-4 py-2.5 font-medium text-right">Calls</th>
                    <th className="px-4 py-2.5 font-medium text-right">Connect %</th>
                    <th className="px-4 py-2.5 font-medium text-right">Talk Time</th>
                    <th className="px-4 py-2.5 font-medium text-right">Spend</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {data.perCampaignMetrics.map((c, idx) => (
                    <tr key={`${c.campaignId ?? 'dir'}-${idx}`}>
                      <td className="px-4 py-2.5 font-medium text-[var(--text-primary)]">{c.campaignName}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-primary)]">
                        {c.connectedCalls}/{c.totalCalls}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                        {c.connectRatePct}%
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                        {formatDurationHuman(c.totalTalkSec)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-primary)]">
                        {c.chargeInr !== null ? formatInr(c.chargeInr, true) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Per-Agent Metrics</h2>
            <button
              type="button"
              onClick={() => onNavigate('agents')}
              className="text-xs font-medium hover:underline whitespace-nowrap shrink-0"
              style={{ color: 'var(--brand-primary)' }}
            >
              View agents
            </button>
          </div>
          {data.perAgentMetrics.length === 0 ? (
            <p className="p-5 text-xs text-[var(--text-secondary)]">No voice agent metrics recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Voice Agent</th>
                    <th className="px-4 py-2.5 font-medium text-right">Calls</th>
                    <th className="px-4 py-2.5 font-medium text-right">Connect %</th>
                    <th className="px-4 py-2.5 font-medium text-right">Avg Talk</th>
                    <th className="px-4 py-2.5 font-medium text-right">Spend</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {data.perAgentMetrics.map((a) => (
                    <tr key={a.agentId}>
                      <td className="px-4 py-2.5 font-medium text-[var(--text-primary)]">{a.agentName}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-primary)]">
                        {a.connectedCalls}/{a.totalCalls}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                        {a.connectRatePct}%
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                        {formatDuration(a.avgDurationSec)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-primary)]">
                        {a.chargeInr !== null ? formatInr(a.chargeInr, true) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Recent Interactions */}
      <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Recent Voice Interactions</h2>
          <button
            type="button"
            onClick={() => onNavigate('calls')}
            className="text-xs font-medium hover:underline whitespace-nowrap shrink-0"
            style={{ color: 'var(--brand-primary)' }}
          >
            Open call log
          </button>
        </div>

        {data.recentCalls.length === 0 ? (
          <div className="p-8 text-center">
            <PhoneCall className="mx-auto h-7 w-7 text-[var(--text-secondary)]" />
            <p className="mt-2 text-sm font-medium text-[var(--text-primary)]">No production calls yet</p>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Launch a campaign or test your voice agent in the browser.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Lead</th>
                  <th className="px-4 py-2.5 font-medium">Campaign &amp; Agent</th>
                  <th className="px-4 py-2.5 font-medium">Direction</th>
                  <th className="px-4 py-2.5 font-medium">Disposition</th>
                  <th className="px-4 py-2.5 font-medium text-right">Duration</th>
                  <th className="px-4 py-2.5 font-medium text-right">Timestamp (IST)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {data.recentCalls.map((call) => (
                  <tr key={call.id} className="hover:bg-[var(--bg-subtle)]/60 transition-colors">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-[var(--text-primary)]">{call.leadName}</div>
                      <div className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                        {call.phoneDisplay}
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="text-[var(--text-primary)]">{call.campaignName}</div>
                      <div className="text-[11px] text-[var(--text-secondary)]">{call.agentName}</div>
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusLabel label={call.direction} />
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusLabel label={call.disposition} />
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-primary)]">
                      {formatDuration(call.durationSec)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                      {formatDateDdMmmYyyy(call.startedAt, tz)} · {formatTimeIst(call.startedAt, tz)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
