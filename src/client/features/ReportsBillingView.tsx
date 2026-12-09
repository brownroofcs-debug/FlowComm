import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { formatDateDdMmmYyyy, formatDuration, formatInr } from '../../shared/formatters.ts';

interface BillingSummary {
  ratePerMinuteInr: number;
  ratePerSecondInr: number;
  gstPercent: number;
  totalCalls: number;
  totalBillableSec: number;
  telephonyChargeInr: number;
  gstInr: number;
  messagingChargeInr: number;
  totalPayableInr: number;
  internalCostPerMinuteInr?: number;
  internalCostInr?: number;
  marginInr?: number;
}

interface ReportsData {
  savedReports: Array<{
    id: number;
    name: string;
    scheduleFrequency: string;
    recipientEmailsJson: string[];
    shareToken: string;
    createdAt: string;
  }>;
  exportJobs: Array<{
    id: number;
    format: string;
    filename: string;
    rowCount: number;
    createdAt: string;
  }>;
}

export const ReportsBillingView: React.FC = () => {
  const { apiFetch, profile, activeTenantOverrideId, getAuthToken } = useAuth();
  const canDownload = Boolean(profile?.permissions.download_reports);
  const canViewBilling = Boolean(profile?.permissions.view_billing);

  const [billing, setBilling] = useState<BillingSummary | null>(null);
  const [reports, setReports] = useState<ReportsData | null>(null);
  const [reportName, setReportName] = useState('');
  const [schedule, setSchedule] = useState<'manual' | 'daily' | 'weekly' | 'monthly'>('weekly');
  const [emails, setEmails] = useState('');
  const [exporting, setExporting] = useState<string | null>(null);

  const load = async () => {
    const rRes = await apiFetch<ReportsData>('/api/reports');
    setReports(rRes);
    if (canViewBilling) {
      try {
        const bRes = await apiFetch<BillingSummary>('/api/billing');
        setBilling(bRes);
      } catch {
        setBilling(null);
      }
    }
  };

  useEffect(() => {
    void load();
  }, [profile?.tenant.id]);

  const handleExport = async (format: 'xlsx' | 'csv' | 'pdf') => {
    setExporting(format);
    try {
      const tok = await getAuthToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tok}`,
      };
      if (activeTenantOverrideId) {
        headers['X-Active-Tenant-Id'] = String(activeTenantOverrideId);
      }
      const res = await fetch('/api/reports/export', {
        method: 'POST',
        headers,
        body: JSON.stringify({ format }),
      });
      if (!res.ok) throw new Error('Export failed');
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') || '';
      const match = cd.match(/filename="([^"]+)"/);
      const filename = match ? match[1] : `voice_report.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      await load();
    } finally {
      setExporting(null);
    }
  };

  const handleSaveReport = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/api/reports/save', {
      method: 'POST',
      body: JSON.stringify({
        name: reportName,
        scheduleFrequency: schedule,
        recipientEmails: emails.split(',').map((s) => s.trim()).filter(Boolean),
      }),
    });
    setReportName('');
    setEmails('');
    await load();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Reports, Branded Exports &amp; Billing
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Per-second pulse telephony calculation, GST separation, and white-labeled Excel/CSV/PDF exports
          </p>
        </div>

        {canDownload && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('xlsx')}
              className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>{exporting === 'xlsx' ? 'Exporting...' : 'Export Excel (2 Sheets)'}</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('csv')}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('pdf')}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>PDF</span>
            </button>
          </div>
        )}
      </div>

      {/* Billing Summary */}
      {billing && (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Telephony Pulse &amp; GST Usage Statement
            </h2>
            <span className="font-mono text-xs text-[var(--text-secondary)]">
              Rate: Rs {billing.ratePerMinuteInr.toFixed(2)}/min (Rs {billing.ratePerSecondInr.toFixed(4)}/sec)
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-md bg-[var(--bg-subtle)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Billable Duration</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                {formatDuration(billing.totalBillableSec)} ({billing.totalCalls} calls)
              </div>
            </div>
            <div className="rounded-md bg-[var(--bg-subtle)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Telephony Charges</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                {formatInr(billing.telephonyChargeInr, true)}
              </div>
            </div>
            <div className="rounded-md bg-[var(--bg-subtle)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">GST ({billing.gstPercent}%) + Messaging</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                {formatInr(billing.gstInr + billing.messagingChargeInr, true)}
              </div>
            </div>
            <div className="rounded-md bg-[var(--bg-subtle)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Total Payable (Incl. GST)</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums" style={{ color: 'var(--brand-primary)' }}>
                {formatInr(billing.totalPayableInr, true)}
              </div>
            </div>
          </div>

          {typeof billing.marginInr === 'number' && (
            <div className="border-t border-[var(--border-subtle)] pt-3 flex flex-wrap gap-6 text-xs">
              <span className="text-[var(--text-secondary)]">
                Admin Internal Cost: <strong className="font-mono text-[var(--text-primary)]">{formatInr(billing.internalCostInr || 0, true)}</strong>
              </span>
              <span className="text-[var(--text-secondary)]">
                Net Telephony Margin: <strong className="font-mono text-[var(--status-success-text)]">{formatInr(billing.marginInr, true)}</strong>
              </span>
            </div>
          )}
        </section>
      )}

      {/* Custom Report Builder & Export History */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Scheduled Report Builder</h2>
          {canDownload && (
            <form onSubmit={(e) => void handleSaveReport(e)} className="space-y-3">
              <input
                required
                value={reportName}
                onChange={(e) => setReportName(e.target.value)}
                placeholder="Weekly Executive Voice Summary"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
              <div className="grid grid-cols-2 gap-3">
                <select
                  value={schedule}
                  onChange={(e) => setSchedule(e.target.value as typeof schedule)}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <option value="manual">Manual On-Demand</option>
                  <option value="daily">Daily (08:00 IST)</option>
                  <option value="weekly">Weekly (Monday)</option>
                  <option value="monthly">Monthly (1st)</option>
                </select>
                <input
                  value={emails}
                  onChange={(e) => setEmails(e.target.value)}
                  placeholder="ops@company.in, cfo@company.in"
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
              </div>
              <button
                type="submit"
                className="rounded-md px-3.5 py-2 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                Save Report Schedule
              </button>
            </form>
          )}

          <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] pt-2">
            {(reports?.savedReports || []).map((r) => (
              <div key={r.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <div className="font-medium text-[var(--text-primary)]">{r.name}</div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {r.scheduleFrequency} · {r.recipientEmailsJson.join(', ') || 'No recipients'}
                  </div>
                </div>
                <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                  {formatDateDdMmmYyyy(r.createdAt)}
                </span>
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">Recent Branded Export Jobs</h2>
          <div className="divide-y divide-[var(--border-subtle)]">
            {(reports?.exportJobs || []).length === 0 ? (
              <p className="text-xs text-[var(--text-secondary)]">No exports generated yet.</p>
            ) : (
              reports?.exportJobs.map((j) => (
                <div key={j.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-mono text-[var(--text-primary)]">{j.filename}</div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      {j.format.toUpperCase()} · {j.rowCount} rows
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                    {formatDateDdMmmYyyy(j.createdAt)}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
