import React, { useEffect, useState } from 'react';
import { PhoneCall, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
import { formatDateDdMmmYyyy, formatDuration, formatInr, formatTimeIst } from '../../shared/formatters.ts';

interface DashboardData {
  kpis: {
    totalCalls: number;
    connectedCalls: number;
    connectRatePct: number;
    avgDurationSec: number;
    totalBillableSec: number;
    activeCampaigns: number;
    totalCampaigns: number;
    totalChargeInr: number | null;
    totalGstInr: number | null;
  };
  dispositionBreakdown: Array<{ name: string; count: number }>;
  recentCalls: Array<{
    id: number;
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

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<DashboardData>('/api/dashboard');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [profile?.tenant.id]);

  const tz = profile?.tenant.timezone || 'Asia/Kolkata';

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] animate-pulse" />
          ))}
        </div>
        <div className="h-64 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] animate-pulse" />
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
          className="mt-3 rounded-md px-3.5 py-1.5 text-xs font-medium text-white"
          style={{ backgroundColor: 'var(--brand-primary)' }}
        >
          Retry
        </button>
      </div>
    );
  }

  const maxDisp = Math.max(1, ...data.dispositionBreakdown.map((d) => d.count));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Operations Overview
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Production calls &amp; billing telemetry · Non-billable test calls excluded · Timezone: {tz}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] transition-colors whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* 4 KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="text-xs font-medium text-[var(--text-secondary)]">Total Calls</div>
          <div className="mt-2 text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
            {data.kpis.totalCalls.toLocaleString('en-IN')}
          </div>
          <div className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            {data.kpis.connectRatePct}% connect rate · {data.kpis.connectedCalls} connected
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="text-xs font-medium text-[var(--text-secondary)]">Average Call Duration</div>
          <div className="mt-2 text-2xl font-semibold font-mono tabular-nums text-[var(--text-primary)]">
            {formatDuration(data.kpis.avgDurationSec)}
          </div>
          <div className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            Total billable: {formatDuration(data.kpis.totalBillableSec)}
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
            {data.kpis.totalChargeInr !== null ? formatInr(data.kpis.totalChargeInr, true) : 'Managed'}
          </div>
          <div className="mt-1 text-xs text-[var(--text-secondary)] tabular-nums">
            {data.kpis.totalGstInr !== null ? `GST (18%): ${formatInr(data.kpis.totalGstInr, true)}` : 'Billing hidden by admin'}
          </div>
        </div>
      </div>

      {/* Disposition Breakdown + Recent Calls */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Disposition Breakdown</h2>
            <button
              type="button"
              onClick={() => onNavigate('calls')}
              className="text-xs font-medium hover:underline"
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
                    <span className="font-mono tabular-nums text-[var(--text-secondary)]">{d.count}</span>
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

        <section className="lg:col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Recent Voice Interactions</h2>
            <button
              type="button"
              onClick={() => onNavigate('calls')}
              className="text-xs font-medium hover:underline"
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
                        <div className="font-mono text-[11px] text-[var(--text-secondary)]">{call.phoneDisplay}</div>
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
    </div>
  );
};
