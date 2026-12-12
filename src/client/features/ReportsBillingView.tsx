import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Edit3,
  FileSpreadsheet,
  FileText,
  Layers,
  Play,
  Send,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
import { EditDrawer } from '../components/EditDrawer.tsx';
import { ConfirmActionModal } from '../components/ConfirmActionModal.tsx';
import {
  formatDateDdMmmYyyy,
  formatDateTimeIst,
  formatDuration,
  formatDurationHuman,
  formatInr,
  formatInrLakhSummary,
} from '../../shared/formatters.ts';

interface MonthlyStatementItem {
  periodMonth: string;
  statementNumber: string;
  totalCalls: number;
  connectedCalls: number;
  totalBillableSec: number;
  ratePerMinuteInr: number;
  billingPulseSec: number;
  telephonyChargeInr: number;
  messagingChargeInr: number;
  gstPercent: number;
  gstInr: number;
  totalPayableInr: number;
  status: string;
  generatedAt: string;
  internalCostInr?: number;
  marginInr?: number;
  marginPct?: number;
}

interface BillingSummary {
  ratePerMinuteInr: number;
  ratePerSecondInr: number;
  billingPulseSec: number;
  gstPercent: number;
  totalCalls: number;
  totalBillableSec: number;
  telephonyChargeInr: number;
  gstInr: number;
  messagingChargeInr: number;
  subtotalExclGstInr: number;
  totalPayableInr: number;
  monthlyStatements: MonthlyStatementItem[];
  internalCostPerMinuteInr?: number;
  internalCostInr?: number;
  marginInr?: number;
  marginPct?: number;
}

interface ReportColumnMeta {
  key: string;
  label: string;
  kind: 'standard' | 'custom_lead_field';
  fieldType?: string;
}

interface SavedReportItem {
  id: number;
  name: string;
  description: string;
  scheduleFrequency: string;
  recipientEmailsJson: string[];
  sharedUserIdsJson: number[];
  configJson: {
    columns?: string[];
    filters?: {
      dateFrom?: string;
      dateTo?: string;
      campaignId?: number | null;
      agentId?: number | null;
      disposition?: string;
    };
    groupBy?: 'none' | 'day' | 'campaign' | 'agent' | 'disposition' | 'hour';
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
  };
  shareToken: string;
  lastDeliveredAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
}

interface ExportJobItem {
  id: number;
  format: string;
  status: string;
  filename: string;
  rowCount: number;
  totalRows: number;
  processedRows: number;
  downloadUrl: string | null;
  errorMessage: string;
  createdAt: string;
  completedAt: string | null;
}

interface DeliveryItem {
  id: number;
  reportId: number;
  frequency: string;
  recipientEmailsJson: string[];
  rowCount: number;
  status: string;
  summaryText: string;
  deliveredAt: string;
}

interface ReportsData {
  savedReports: SavedReportItem[];
  exportJobs: ExportJobItem[];
  deliveries: DeliveryItem[];
  schemaColumns: ReportColumnMeta[];
  filterOptions: {
    campaigns: Array<{ id: number; name: string }>;
    agents: Array<{ id: number; name: string }>;
  };
}

interface ShareTargetUser {
  id: number;
  name: string;
  email: string;
  presetRole: string;
  systemRole: string;
}

interface CustomReportPreview {
  mode: 'flat' | 'grouped';
  groupBy: string;
  columns: ReportColumnMeta[];
  rows: Array<Record<string, unknown>>;
  totalRows: number;
}

export const ReportsBillingView: React.FC = () => {
  const { apiFetch, profile, activeTenantOverrideId, getAuthToken } = useAuth();
  const canDownload = Boolean(profile?.permissions.download_reports);
  const canViewBilling = Boolean(profile?.permissions.view_billing);
  const tz = profile?.tenant.timezone || 'Asia/Kolkata';

  const [billing, setBilling] = useState<BillingSummary | null>(null);
  const [billingHiddenMsg, setBillingHiddenMsg] = useState<string | null>(null);
  const [reports, setReports] = useState<ReportsData | null>(null);
  const [shareTargets, setShareTargets] = useState<ShareTargetUser[]>([]);

  // Custom Report Builder State
  const [selectedColumns, setSelectedColumns] = useState<string[]>([
    'call_id',
    'started_at',
    'lead_name',
    'phone',
    'campaign_name',
    'agent_name',
    'disposition',
    'duration_sec',
    'tenant_charge_inr',
  ]);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [filterCampaignId, setFilterCampaignId] = useState('');
  const [filterAgentId, setFilterAgentId] = useState('');
  const [filterDisposition, setFilterDisposition] = useState('');
  const [groupBy, setGroupBy] = useState<'none' | 'day' | 'campaign' | 'agent' | 'disposition' | 'hour'>('none');
  const [sortBy, setSortBy] = useState('started_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [preview, setPreview] = useState<CustomReportPreview | null>(null);
  const [runningPreview, setRunningPreview] = useState(false);

  // Save & Share Schedule Form
  const [reportName, setReportName] = useState('');
  const [reportDescription, setReportDescription] = useState('');
  const [schedule, setSchedule] = useState<'manual' | 'daily' | 'weekly' | 'monthly'>('weekly');
  const [emails, setEmails] = useState('');
  const [sharedUserIds, setSharedUserIds] = useState<number[]>([]);

  const [exporting, setExporting] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const [editReportDrawer, setEditReportDrawer] = useState<{
    id: number;
    name: string;
    description: string;
    scheduleFrequency: 'manual' | 'daily' | 'weekly' | 'monthly';
    recipientEmailsCsv: string;
    sharedUserIds: number[];
    syncBuilderConfig: boolean;
  } | null>(null);
  const [savingReportEdit, setSavingReportEdit] = useState(false);
  const [reportEditErr, setReportEditErr] = useState<string | null>(null);

  const [confirmReportDelete, setConfirmReportDelete] = useState<{
    report: SavedReportItem;
    busy: 'archive' | 'delete' | null;
    error: string | null;
  } | null>(null);

  const load = async () => {
    const [rRes, uRes] = await Promise.all([
      apiFetch<ReportsData>('/api/reports'),
      apiFetch<{ users: ShareTargetUser[] }>('/api/reports/share-targets').catch(() => ({ users: [] })),
    ]);
    setReports(rRes);
    setShareTargets(uRes.users || []);

    if (canViewBilling) {
      try {
        const bRes = await apiFetch<BillingSummary>('/api/billing');
        setBilling(bRes);
        setBillingHiddenMsg(null);
      } catch (err) {
        setBilling(null);
        setBillingHiddenMsg(
          err instanceof Error ? err.message : 'Usage visibility disabled by platform administrator.'
        );
      }
    }
  };

  useEffect(() => {
    void load();
    return () => {
      if (pollTimerRef.current) window.clearTimeout(pollTimerRef.current);
    };
  }, [profile?.tenant.id]);

  const currentFiltersPayload = () => ({
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {}),
    ...(filterCampaignId ? { campaignId: Number(filterCampaignId) } : {}),
    ...(filterAgentId ? { agentId: Number(filterAgentId) } : {}),
    ...(filterDisposition.trim() ? { disposition: filterDisposition.trim() } : {}),
  });

  const handleRunPreview = async () => {
    setRunningPreview(true);
    try {
      const res = await apiFetch<CustomReportPreview>('/api/reports/run', {
        method: 'POST',
        body: JSON.stringify({
          columns: selectedColumns,
          filters: currentFiltersPayload(),
          groupBy,
          sortBy: groupBy === 'none' ? sortBy : 'total_calls',
          sortDir,
        }),
      });
      setPreview(res);
    } finally {
      setRunningPreview(false);
    }
  };

  const pollExportJob = async (jobId: number) => {
    try {
      const res = await apiFetch<{ job: ExportJobItem }>(`/api/reports/exports/${jobId}`);
      if (res.job.status === 'queued' || res.job.status === 'processing') {
        pollTimerRef.current = window.setTimeout(() => void pollExportJob(jobId), 350);
      } else {
        setNotice(
          res.job.status === 'completed'
            ? `Background export ready (${res.job.rowCount} rows): ${res.job.filename}`
            : `Export job failed: ${res.job.errorMessage}`
        );
      }
      await load();
    } catch {
      // ignore transient error
    }
  };

  const handleExport = async (format: 'xlsx' | 'csv' | 'pdf', mode: 'sync' | 'async' = 'sync') => {
    setExporting(`${format}-${mode}`);
    try {
      const filters = currentFiltersPayload();
      if (mode === 'async') {
        const res = await apiFetch<{ job: ExportJobItem }>('/api/reports/export', {
          method: 'POST',
          body: JSON.stringify({
            format,
            mode: 'async',
            filters,
            columns: selectedColumns,
          }),
        });
        setNotice(`Background export job #${res.job.id} queued for streaming archival.`);
        await load();
        void pollExportJob(res.job.id);
        return;
      }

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
        body: JSON.stringify({
          format,
          mode: 'sync',
          filters,
          columns: selectedColumns,
        }),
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
        description: reportDescription,
        scheduleFrequency: schedule,
        recipientEmails: emails.split(',').map((s) => s.trim()).filter(Boolean),
        sharedUserIds,
        config: {
          columns: selectedColumns,
          filters: currentFiltersPayload(),
          groupBy,
          sortBy,
          sortDir,
        },
      }),
    });
    setReportName('');
    setReportDescription('');
    setEmails('');
    setSharedUserIds([]);
    setNotice('Custom report configuration and schedule saved.');
    await load();
  };

  const handleLoadSavedReport = async (r: SavedReportItem) => {
    const cfg = r.configJson || {};
    const nextCols = cfg.columns && cfg.columns.length > 0 ? cfg.columns : selectedColumns;
    const nextGroup = cfg.groupBy || 'none';
    const nextSortBy = cfg.sortBy || 'started_at';
    const nextSortDir = cfg.sortDir || 'desc';
    setSelectedColumns(nextCols);
    setDateFrom(cfg.filters?.dateFrom || '');
    setDateTo(cfg.filters?.dateTo || '');
    setFilterCampaignId(cfg.filters?.campaignId ? String(cfg.filters.campaignId) : '');
    setFilterAgentId(cfg.filters?.agentId ? String(cfg.filters.agentId) : '');
    setFilterDisposition(cfg.filters?.disposition || '');
    setGroupBy(nextGroup);
    setSortBy(nextSortBy);
    setSortDir(nextSortDir);

    const res = await apiFetch<CustomReportPreview>('/api/reports/run', {
      method: 'POST',
      body: JSON.stringify({
        columns: nextCols,
        filters: cfg.filters || {},
        groupBy: nextGroup,
        sortBy: nextGroup === 'none' ? nextSortBy : 'total_calls',
        sortDir: nextSortDir,
      }),
    });
    setPreview(res);
    setNotice(`Loaded saved report "${r.name}".`);
  };

  const handleDeliverNow = async (reportId: number) => {
    const res = await apiFetch<{ delivery: DeliveryItem }>(`/api/reports/${reportId}/deliver-now`, {
      method: 'POST',
    });
    setNotice(res.delivery.summaryText);
    await load();
  };

  const openEditReportDrawer = (r: SavedReportItem) => {
    setReportEditErr(null);
    const freq: 'manual' | 'daily' | 'weekly' | 'monthly' =
      r.scheduleFrequency === 'daily' || r.scheduleFrequency === 'weekly' || r.scheduleFrequency === 'monthly'
        ? r.scheduleFrequency
        : 'manual';
    setEditReportDrawer({
      id: r.id,
      name: r.name,
      description: r.description || '',
      scheduleFrequency: freq,
      recipientEmailsCsv: (r.recipientEmailsJson || []).join(', '),
      sharedUserIds: [...(r.sharedUserIdsJson || [])],
      syncBuilderConfig: false,
    });
  };

  const handleSaveReportEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editReportDrawer) return;
    setSavingReportEdit(true);
    setReportEditErr(null);
    try {
      const payload: Record<string, unknown> = {
        name: editReportDrawer.name.trim(),
        description: editReportDrawer.description.trim(),
        scheduleFrequency: editReportDrawer.scheduleFrequency,
        recipientEmails: editReportDrawer.recipientEmailsCsv
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        sharedUserIds: editReportDrawer.sharedUserIds,
      };
      if (editReportDrawer.syncBuilderConfig) {
        payload.config = {
          columns: selectedColumns,
          filters: currentFiltersPayload(),
          groupBy,
          sortBy,
          sortDir,
        };
      }
      await apiFetch(`/api/reports/${editReportDrawer.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setNotice(`Saved report "${editReportDrawer.name.trim()}" updated.`);
      setEditReportDrawer(null);
      await load();
    } catch (err) {
      setReportEditErr(err instanceof Error ? err.message : 'Unable to save report settings.');
    } finally {
      setSavingReportEdit(false);
    }
  };

  const handleConfirmDeleteSavedReport = async () => {
    if (!confirmReportDelete) return;
    setConfirmReportDelete((prev) => (prev ? { ...prev, busy: 'delete', error: null } : null));
    try {
      await apiFetch(`/api/reports/${confirmReportDelete.report.id}`, { method: 'DELETE' });
      setNotice(`Deleted saved report "${confirmReportDelete.report.name}".`);
      setConfirmReportDelete(null);
      await load();
    } catch (err) {
      setConfirmReportDelete((prev) =>
        prev ? { ...prev, busy: null, error: err instanceof Error ? err.message : 'Unable to delete saved report.' } : null
      );
    }
  };

  const toggleCol = (key: string) => {
    setSelectedColumns((prev) =>
      prev.includes(key) ? (prev.length > 1 ? prev.filter((k) => k !== key) : prev) : [...prev, key]
    );
  };

  const toggleSharedUser = (uid: number) => {
    setSharedUserIds((prev) => (prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Custom Reports, Streamed Exports &amp; Billing
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Build reports with custom lead fields, stream 1L+ branded XLSX/CSV/PDF exports, and review GST statements
          </p>
        </div>

        {canDownload && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('xlsx', 'sync')}
              className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              <span>{exporting === 'xlsx-sync' ? 'Streaming...' : 'Export Excel (2 Sheets)'}</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('xlsx', 'async')}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              <Layers className="h-3.5 w-3.5" />
              <span>{exporting === 'xlsx-async' ? 'Queueing...' : 'Queue Background XLSX (1L+)'}</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('csv', 'sync')}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('pdf', 'sync')}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap shrink-0"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>PDF</span>
            </button>
          </div>
        )}
      </div>

      {notice && (
        <div
          className="rounded-md px-4 py-2.5 text-xs font-medium"
          style={{ backgroundColor: 'var(--status-info-bg)', color: 'var(--status-info-text)' }}
        >
          {notice}
        </div>
      )}

      {/* Billing Summary & Monthly Statements */}
      {canViewBilling && billingHiddenMsg && (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 text-xs text-[var(--text-secondary)]">
          {billingHiddenMsg}
        </section>
      )}

      {billing && (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Telephony Pulse &amp; GST Usage Statement
            </h2>
            <span className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
              Rate: Rs {billing.ratePerMinuteInr.toFixed(2)}/min (Rs {billing.ratePerSecondInr.toFixed(4)}/sec) ·{' '}
              {billing.billingPulseSec}s pulse
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-md bg-[var(--bg-subtle)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Billable Duration</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                {formatDurationHuman(billing.totalBillableSec)}
              </div>
              <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                {billing.totalCalls.toLocaleString('en-IN')} billable calls
              </div>
            </div>
            <div className="rounded-md bg-[var(--bg-subtle)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Telephony + Messaging (Excl. GST)</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                {formatInrLakhSummary(billing.subtotalExclGstInr)}
              </div>
              <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                Tel {formatInr(billing.telephonyChargeInr, true)} · Msg {formatInr(billing.messagingChargeInr, true)}
              </div>
            </div>
            <div className="rounded-md bg-[var(--bg-subtle)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">GST ({billing.gstPercent}%) Itemized</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                {formatInr(billing.gstInr, true)}
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                Calculated separately from voice rate
              </div>
            </div>
            <div className="rounded-md bg-[var(--bg-subtle)] p-4">
              <div className="text-xs text-[var(--text-secondary)]">Total Payable (Incl. GST)</div>
              <div className="mt-1 font-mono text-lg font-semibold tabular-nums" style={{ color: 'var(--brand-primary)' }}>
                {formatInrLakhSummary(billing.totalPayableInr)}
              </div>
              <div className="mt-0.5 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                Exact: {formatInr(billing.totalPayableInr, true)}
              </div>
            </div>
          </div>

          {typeof billing.marginInr === 'number' && (
            <div className="border-t border-[var(--border-subtle)] pt-3 flex flex-wrap gap-6 text-xs">
              <span className="text-[var(--text-secondary)]">
                Admin Internal Cost:{' '}
                <strong className="font-mono tabular-nums text-[var(--text-primary)]">
                  {formatInr(billing.internalCostInr || 0, true)}
                </strong>
              </span>
              <span className="text-[var(--text-secondary)]">
                Net Telephony Margin:{' '}
                <strong className="font-mono tabular-nums text-[var(--status-success-text)]">
                  {formatInr(billing.marginInr, true)} ({billing.marginPct ?? 0}%)
                </strong>
              </span>
            </div>
          )}

          {/* Monthly Statements Ledger */}
          {billing.monthlyStatements && billing.monthlyStatements.length > 0 && (
            <div className="border-t border-[var(--border-subtle)] pt-4">
              <h3 className="text-xs font-semibold text-[var(--text-primary)] mb-2.5">
                Monthly Billing Statements
              </h3>
              <div className="overflow-x-auto rounded-md border border-[var(--border-subtle)]">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="px-3.5 py-2 font-medium">Statement #</th>
                      <th className="px-3.5 py-2 font-medium">Month</th>
                      <th className="px-3.5 py-2 font-medium text-right">Calls</th>
                      <th className="px-3.5 py-2 font-medium text-right">Billable Sec</th>
                      <th className="px-3.5 py-2 font-medium text-right">Telephony</th>
                      <th className="px-3.5 py-2 font-medium text-right">GST</th>
                      <th className="px-3.5 py-2 font-medium text-right">Total Payable</th>
                      <th className="px-3.5 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {billing.monthlyStatements.map((st) => (
                      <tr key={st.statementNumber}>
                        <td className="px-3.5 py-2 font-mono text-[var(--text-primary)]">{st.statementNumber}</td>
                        <td className="px-3.5 py-2 font-mono text-[var(--text-secondary)]">{st.periodMonth}</td>
                        <td className="px-3.5 py-2 text-right font-mono tabular-nums">{st.totalCalls}</td>
                        <td className="px-3.5 py-2 text-right font-mono tabular-nums">{st.totalBillableSec}s</td>
                        <td className="px-3.5 py-2 text-right font-mono tabular-nums">
                          {formatInr(st.telephonyChargeInr, true)}
                        </td>
                        <td className="px-3.5 py-2 text-right font-mono tabular-nums">
                          {formatInr(st.gstInr, true)}
                        </td>
                        <td className="px-3.5 py-2 text-right font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                          {formatInr(st.totalPayableInr, true)}
                        </td>
                        <td className="px-3.5 py-2">
                          <StatusLabel label={st.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Interactive Custom Report Builder */}
      <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Custom Report Builder</h2>
            <p className="text-[11px] text-[var(--text-secondary)]">
              Choose standard &amp; custom lead columns, apply filters, group metrics, preview rows, and save or schedule
            </p>
          </div>
          <button
            type="button"
            disabled={runningPreview}
            onClick={() => void handleRunPreview()}
            className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0"
            style={{ backgroundColor: 'var(--brand-accent)' }}
          >
            <Play className="h-3.5 w-3.5" />
            <span>{runningPreview ? 'Running...' : 'Run Report Preview'}</span>
          </button>
        </div>

        {/* Column Checklist */}
        <div className="space-y-2">
          <div className="text-xs font-medium text-[var(--text-secondary)]">
            Report Columns (Includes Tenant Custom Lead Fields)
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
            {(reports?.schemaColumns || []).map((col) => {
              const checked = selectedColumns.includes(col.key);
              return (
                <label
                  key={col.key}
                  className="flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-2.5 py-1.5 text-xs cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleCol(col.key)}
                  />
                  <span className="truncate text-[var(--text-primary)]">
                    {col.label}
                    {col.kind === 'custom_lead_field' ? ' *' : ''}
                  </span>
                </label>
              );
            })}
          </div>
        </div>

        {/* Filters, Grouping & Sorting */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">From Date (IST)</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">To Date (IST)</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Campaign Filter</label>
            <select
              value={filterCampaignId}
              onChange={(e) => setFilterCampaignId(e.target.value)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
            >
              <option value="">All Campaigns</option>
              {(reports?.filterOptions.campaigns || []).map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Voice Agent Filter</label>
            <select
              value={filterAgentId}
              onChange={(e) => setFilterAgentId(e.target.value)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
            >
              <option value="">All Agents</option>
              {(reports?.filterOptions.agents || []).map((a) => (
                <option key={a.id} value={String(a.id)}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Disposition Filter</label>
            <input
              value={filterDisposition}
              onChange={(e) => setFilterDisposition(e.target.value)}
              placeholder="e.g. Interested"
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Group By</label>
            <select
              value={groupBy}
              onChange={(e) => setGroupBy(e.target.value as typeof groupBy)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
            >
              <option value="none">None (Call Detail Rows)</option>
              <option value="day">Day (IST)</option>
              <option value="campaign">Campaign</option>
              <option value="agent">Voice Agent</option>
              <option value="disposition">Disposition</option>
              <option value="hour">Calling Hour (IST)</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Sort Column</label>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
            >
              <option value="started_at">Date &amp; Time</option>
              <option value="duration_sec">Talk Time (s)</option>
              <option value="tenant_charge_inr">Charge (INR)</option>
              <option value="disposition">Disposition</option>
              <option value="lead_name">Lead Name</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Sort Order</label>
            <select
              value={sortDir}
              onChange={(e) => setSortDir(e.target.value as 'asc' | 'desc')}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
            >
              <option value="desc">Descending</option>
              <option value="asc">Ascending</option>
            </select>
          </div>
        </div>

        {/* Live Preview Table */}
        {preview && (
          <div className="rounded-md border border-[var(--border-subtle)] overflow-hidden">
            <div className="flex items-center justify-between bg-[var(--bg-subtle)] px-4 py-2 text-xs">
              <span className="font-semibold text-[var(--text-primary)]">
                Report Preview ({preview.mode === 'grouped' ? `Grouped by ${preview.groupBy}` : 'Flat Rows'})
              </span>
              <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                {preview.totalRows.toLocaleString('en-IN')} row(s)
              </span>
            </div>
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)]/60 text-[var(--text-secondary)]">
                  <tr>
                    {preview.columns.map((col) => (
                      <th key={col.key} className="px-3 py-2 font-medium whitespace-nowrap">
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {preview.rows.slice(0, 50).map((row, idx) => (
                    <tr key={idx}>
                      {preview.columns.map((col) => (
                        <td key={col.key} className="px-3 py-2 font-mono text-[11px] tabular-nums text-[var(--text-primary)] whitespace-nowrap">
                          {col.key === 'started_at' && row[col.key]
                            ? formatDateTimeIst(String(row[col.key]), tz)
                            : col.key === 'duration_sec' || col.key === 'total_talk_sec' || col.key === 'avg_talk_sec'
                            ? formatDuration(Number(row[col.key] || 0))
                            : String(row[col.key] ?? '—')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Save/Share/Schedule Report + Branded Export Jobs & Deliveries */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Save, Share &amp; Schedule Recurring Delivery
          </h2>
          {canDownload && (
            <form onSubmit={(e) => void handleSaveReport(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  required
                  value={reportName}
                  onChange={(e) => setReportName(e.target.value)}
                  placeholder="Report Name (e.g. Weekly Lead Conversion)"
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
                <input
                  value={reportDescription}
                  onChange={(e) => setReportDescription(e.target.value)}
                  placeholder="Optional summary note"
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <select
                  value={schedule}
                  onChange={(e) => setSchedule(e.target.value as typeof schedule)}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <option value="manual">Manual On-Demand</option>
                  <option value="daily">Daily Email Delivery (08:00 IST)</option>
                  <option value="weekly">Weekly Email Delivery (Monday)</option>
                  <option value="monthly">Monthly Email Delivery (1st)</option>
                </select>
                <input
                  value={emails}
                  onChange={(e) => setEmails(e.target.value)}
                  placeholder="ops@company.in, cfo@company.in"
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
              </div>

              {shareTargets.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    Share With Selected Tenant Users
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {shareTargets.map((u) => (
                      <label
                        key={u.id}
                        className="inline-flex items-center gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2 py-1 text-[11px] cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={sharedUserIds.includes(u.id)}
                          onChange={() => toggleSharedUser(u.id)}
                        />
                        <span>{u.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <button
                type="submit"
                className="rounded-md px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                Save &amp; Schedule Current Report
              </button>
            </form>
          )}

          <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] pt-2">
            {(reports?.savedReports || []).length === 0 ? (
              <p className="py-3 text-xs text-[var(--text-secondary)]">No saved reports visible for your account yet.</p>
            ) : (
              reports?.savedReports.map((r) => (
                <div key={r.id} className="py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-medium text-[var(--text-primary)]">{r.name}</div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      {r.scheduleFrequency} · {r.recipientEmailsJson.join(', ') || 'No external emails'} · Shared with{' '}
                      {(r.sharedUserIdsJson || []).length} user(s)
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleLoadSavedReport(r)}
                      className="rounded border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
                    >
                      Run
                    </button>
                    {canDownload && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditReportDrawer(r)}
                          className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--brand-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
                        >
                          <Edit3 className="h-3 w-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeliverNow(r.id)}
                          className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
                        >
                          <Send className="h-3 w-3" />
                          <span>Send Now</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setConfirmReportDelete({
                              report: r,
                              busy: null,
                              error: null,
                            })
                          }
                          className="rounded p-1 text-[var(--status-danger-text)] hover:bg-[var(--bg-subtle)]"
                          title="Delete saved report"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        <div className="space-y-6">
          <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Branded Export Jobs &amp; Download Links
            </h2>
            <div className="divide-y divide-[var(--border-subtle)]">
              {(reports?.exportJobs || []).length === 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">No exports generated yet.</p>
              ) : (
                reports?.exportJobs.map((j) => (
                  <div key={j.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-mono text-[var(--text-primary)] truncate">{j.filename}</div>
                      <div className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                        {j.format.toUpperCase()} · {j.processedRows || j.rowCount}/{j.totalRows || j.rowCount} rows ·{' '}
                        {formatDateDdMmmYyyy(j.createdAt, tz)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <StatusLabel label={j.status} />
                      {j.downloadUrl && (
                        <a
                          href={j.downloadUrl}
                          download={j.filename}
                          className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium text-white whitespace-nowrap"
                          style={{ backgroundColor: 'var(--brand-primary)' }}
                        >
                          <Download className="h-3 w-3" />
                          <span>Download</span>
                        </a>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              Scheduled Delivery Log
            </h2>
            <div className="divide-y divide-[var(--border-subtle)]">
              {(reports?.deliveries || []).length === 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">No scheduled deliveries dispatched yet.</p>
              ) : (
                reports?.deliveries.map((d) => (
                  <div key={d.id} className="py-2.5 text-xs space-y-0.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[var(--text-primary)]">{d.summaryText}</span>
                      <StatusLabel label={d.status} />
                    </div>
                    <div className="text-[11px] font-mono text-[var(--text-secondary)]">
                      {formatDateTimeIst(d.deliveredAt, tz)} · {d.recipientEmailsJson.join(', ') || 'Workspace Owner'}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      </div>

      <EditDrawer
        open={Boolean(editReportDrawer)}
        onClose={() => setEditReportDrawer(null)}
        title={editReportDrawer ? `Edit Report — ${editReportDrawer.name}` : 'Edit Saved Report'}
        subtitle="Update report metadata, scheduled email cadence, shared team access, or builder query."
        submitLabel="Save Report Changes"
        onSubmit={(e) => void handleSaveReportEdit(e)}
        saving={savingReportEdit}
        error={reportEditErr}
      >
        {editReportDrawer && (
          <div className="space-y-4 text-xs">
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Report Name</label>
              <input
                required
                value={editReportDrawer.name}
                onChange={(e) => setEditReportDrawer({ ...editReportDrawer, name: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Description / Note</label>
              <input
                value={editReportDrawer.description}
                onChange={(e) => setEditReportDrawer({ ...editReportDrawer, description: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Delivery Cadence</label>
                <select
                  value={editReportDrawer.scheduleFrequency}
                  onChange={(e) =>
                    setEditReportDrawer({
                      ...editReportDrawer,
                      scheduleFrequency: e.target.value as 'manual' | 'daily' | 'weekly' | 'monthly',
                    })
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <option value="manual">Manual On-Demand</option>
                  <option value="daily">Daily (08:00 IST)</option>
                  <option value="weekly">Weekly (Monday)</option>
                  <option value="monthly">Monthly (1st)</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Recipient Emails</label>
                <input
                  value={editReportDrawer.recipientEmailsCsv}
                  onChange={(e) =>
                    setEditReportDrawer({ ...editReportDrawer, recipientEmailsCsv: e.target.value })
                  }
                  placeholder="ops@company.in, cfo@company.in"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
              </div>
            </div>

            {shareTargets.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-medium text-[var(--text-secondary)]">Shared Team Members</div>
                <div className="flex flex-wrap gap-2">
                  {shareTargets.map((u) => {
                    const checked = editReportDrawer.sharedUserIds.includes(u.id);
                    return (
                      <label
                        key={u.id}
                        className="inline-flex items-center gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2 py-1 text-[11px] cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setEditReportDrawer({
                              ...editReportDrawer,
                              sharedUserIds: checked
                                ? editReportDrawer.sharedUserIds.filter((id) => id !== u.id)
                                : [...editReportDrawer.sharedUserIds, u.id],
                            })
                          }
                        />
                        <span>{u.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <label className="inline-flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 p-3 cursor-pointer w-full">
              <input
                type="checkbox"
                checked={editReportDrawer.syncBuilderConfig}
                onChange={(e) =>
                  setEditReportDrawer({ ...editReportDrawer, syncBuilderConfig: e.target.checked })
                }
              />
              <span>Overwrite saved columns, filters, and grouping from current Custom Report Builder</span>
            </label>
          </div>
        )}
      </EditDrawer>

      <ConfirmActionModal
        open={Boolean(confirmReportDelete)}
        onClose={() => setConfirmReportDelete(null)}
        title={confirmReportDelete ? `Delete Report "${confirmReportDelete.report.name}"` : 'Delete Saved Report'}
        description="This permanently removes the saved report template and stops future scheduled email deliveries."
        canArchive={false}
        confirmDeleteLabel="Delete Report"
        busyAction={confirmReportDelete?.busy || null}
        error={confirmReportDelete?.error || null}
        onConfirmDelete={() => void handleConfirmDeleteSavedReport()}
      />
    </div>
  );
};
