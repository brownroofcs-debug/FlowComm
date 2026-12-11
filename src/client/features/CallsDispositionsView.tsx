import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns,
  Eye,
  EyeOff,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { SemanticTone, StatusLabel } from '../components/StatusBadge.tsx';
import { formatDateDdMmmYyyy, formatDuration, formatTimeIst } from '../../shared/formatters.ts';

interface CallRow {
  id: number;
  campaignId: number | null;
  campaignName: string;
  agentName: string;
  direction: string;
  leadName: string;
  phoneDisplay: string;
  status: string;
  disposition: string;
  providerDisposition?: string | null;
  dispositionReason?: string | null;
  manualOverride: boolean;
  durationSec: number;
  billableSec: number;
  extractedVarsJson: Record<string, unknown>;
  summary: string;
  tenantChargeInr: string | null;
  gstInr: string | null;
  startedAt: string;
}

interface CallDetail {
  id: number;
  campaignName: string;
  agentName: string;
  direction: string;
  leadName: string;
  phoneDisplay: string;
  status: string;
  disposition: string;
  providerDisposition?: string | null;
  dispositionReason?: string | null;
  summary: string;
  manualOverride: boolean;
  durationSec: number;
  billableSec: number;
  extractedVarsJson: Record<string, unknown>;
  transcript: Array<{ speaker: string; text: string; atSec: number }> | null;
  hasRecordingAccess: boolean;
  startedAt: string;
  tenantChargeInr: string | null;
  gstInr: string | null;
}

interface TenantDispositionStatus {
  id: number;
  name: string;
  tone: SemanticTone;
  sortOrder: number;
  isFallback: boolean;
  isActive: boolean;
}

interface DispositionRule {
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

interface ReclassJob {
  id: number;
  triggerReason: string;
  status: string;
  totalCalls: number;
  evaluatedCount: number;
  updatedCount: number;
  skippedManualCount: number;
  countsByDispositionJson: Record<string, number>;
  sampleExplanationsJson: Array<{
    callId: number;
    previous: string;
    next: string;
    reason: string;
  }>;
}

interface DispositionsPayload {
  statuses: TenantDispositionStatus[];
  rules: DispositionRule[];
  reclassJobs: ReclassJob[];
  liveCounts: Record<string, number>;
  simulationSummary: {
    totalCalls: number;
    manualLockedCount: number;
    wouldChangeCount: number;
  };
}

interface PreviewResponse {
  disposition: string;
  matchedRuleName: string;
  source: string;
  explanation: string;
  batchPreview?: {
    totalCalls: number;
    manualLockedCount: number;
    wouldChangeCount: number;
    countsByDisposition: Record<string, number>;
  };
}

type CallColumnKey =
  | 'call_id'
  | 'lead'
  | 'campaign'
  | 'agent'
  | 'direction'
  | 'status'
  | 'disposition'
  | 'summary'
  | 'duration'
  | 'charge'
  | 'started_at';

const CALL_COLUMNS: Array<{ key: CallColumnKey; label: string; defaultVisible: boolean }> = [
  { key: 'call_id', label: 'Call ID', defaultVisible: true },
  { key: 'lead', label: 'Lead & Phone', defaultVisible: true },
  { key: 'campaign', label: 'Campaign', defaultVisible: true },
  { key: 'agent', label: 'Agent', defaultVisible: true },
  { key: 'direction', label: 'Direction', defaultVisible: false },
  { key: 'status', label: 'Status', defaultVisible: false },
  { key: 'disposition', label: 'Disposition & Reason', defaultVisible: true },
  { key: 'summary', label: 'Call Summary', defaultVisible: false },
  { key: 'duration', label: 'Duration', defaultVisible: true },
  { key: 'charge', label: 'Charge (INR)', defaultVisible: true },
  { key: 'started_at', label: 'Date & Time', defaultVisible: true },
];

export const CallsDispositionsView: React.FC = () => {
  const { apiFetch, profile, activeTenantOverrideId, getAuthToken } = useAuth();
  const [subTab, setSubTab] = useState<'calls' | 'rules'>('calls');
  const [calls, setCalls] = useState<CallRow[]>([]);
  const [totalCalls, setTotalCalls] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const pageSize = 15;

  // Call filters & column picker
  const [searchQuery, setSearchQuery] = useState('');
  const [campaignFilter, setCampaignFilter] = useState('');
  const [dispositionFilter, setDispositionFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [directionFilter, setDirectionFilter] = useState('');
  const [filterOptions, setFilterOptions] = useState<{
    campaigns: Array<{ id: number; name: string }>;
    dispositions: string[];
  }>({ campaigns: [], dispositions: [] });

  const [colPickerOpen, setColPickerOpen] = useState(false);
  const [visibleCols, setVisibleCols] = useState<Record<CallColumnKey, boolean>>(() => {
    const initial = {} as Record<CallColumnKey, boolean>;
    for (const c of CALL_COLUMNS) initial[c.key] = c.defaultVisible;
    return initial;
  });

  const [statuses, setStatuses] = useState<TenantDispositionStatus[]>([]);
  const [rules, setRules] = useState<DispositionRule[]>([]);
  const [liveCounts, setLiveCounts] = useState<Record<string, number>>({});
  const [activeReclassJob, setActiveReclassJob] = useState<ReclassJob | null>(null);
  const [unmask, setUnmask] = useState(false);

  // Drawer state
  const [selectedCall, setSelectedCall] = useState<CallDetail | null>(null);
  const [showRawVarsJson, setShowRawVarsJson] = useState(false);
  const [overrideVal, setOverrideVal] = useState('');
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null);
  const [recordingExpiresAt, setRecordingExpiresAt] = useState<string | null>(null);
  const [recordingLoading, setRecordingLoading] = useState(false);
  const [recordingError, setRecordingError] = useState<string | null>(null);

  // Status manager state
  const [newStatusName, setNewStatusName] = useState('');
  const [newStatusTone, setNewStatusTone] = useState<SemanticTone>('neutral');
  const [newStatusFallback, setNewStatusFallback] = useState(false);
  const [renamingStatusId, setRenamingStatusId] = useState<number | null>(null);
  const [renamingStatusValue, setRenamingStatusValue] = useState('');

  // Rule builder state
  const [newRule, setNewRule] = useState({
    name: '',
    keywords: '',
    minDurationSec: 0,
    maxDurationSec: '',
    callStatusMatch: 'any',
    aiOutcomeMatch: '',
    signalMatch: 'none',
    extractedFieldKey: '',
    extractedFieldOp: 'equals',
    extractedFieldValue: '',
    targetDisposition: '',
  });

  // Live preview simulator state
  const [previewTranscript, setPreviewTranscript] = useState(
    'Customer said yes I am interested please share the details'
  );
  const [previewDuration, setPreviewDuration] = useState(45);
  const [previewCallStatus, setPreviewCallStatus] = useState('completed');
  const [previewAiOutcome, setPreviewAiOutcome] = useState('');
  const [previewEngineOutcome, setPreviewEngineOutcome] = useState('');
  const [previewManualOverride, setPreviewManualOverride] = useState(false);
  const [previewExtractedJson, setPreviewExtractedJson] = useState('{"intent":"high"}');
  const [previewResult, setPreviewResult] = useState<PreviewResponse | null>(null);
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const canUnmask = Boolean(profile?.permissions.view_unmasked_phone);
  const canEdit = Boolean(profile?.permissions.edit_leads);
  const canControl = Boolean(profile?.permissions.start_pause_stop_campaigns);
  const tz = profile?.tenant.timezone || 'Asia/Kolkata';

  const load = async (targetPage = page) => {
    const qs = new URLSearchParams();
    qs.set('unmask', unmask && canUnmask ? 'true' : 'false');
    qs.set('page', String(targetPage));
    qs.set('pageSize', String(pageSize));
    if (searchQuery.trim()) qs.set('q', searchQuery.trim());
    if (campaignFilter) qs.set('campaignId', campaignFilter);
    if (dispositionFilter) qs.set('disposition', dispositionFilter);
    if (statusFilter) qs.set('status', statusFilter);
    if (directionFilter) qs.set('direction', directionFilter);

    const [cRes, dRes] = await Promise.all([
      apiFetch<{
        calls: CallRow[];
        total: number;
        page: number;
        totalPages: number;
        filterOptions?: { campaigns: Array<{ id: number; name: string }>; dispositions: string[] };
      }>(`/api/calls?${qs.toString()}`),
      apiFetch<DispositionsPayload>('/api/dispositions'),
    ]);
    setCalls(cRes.calls);
    setTotalCalls(cRes.total ?? cRes.calls.length);
    setPage(cRes.page || targetPage);
    setTotalPages(cRes.totalPages || 1);
    if (cRes.filterOptions) setFilterOptions(cRes.filterOptions);

    setStatuses(dRes.statuses);
    setRules(dRes.rules);
    setLiveCounts(dRes.liveCounts || {});
    if (dRes.reclassJobs.length > 0 && !activeReclassJob) {
      setActiveReclassJob(dRes.reclassJobs[0]);
    }
    if (!newRule.targetDisposition && dRes.statuses.length > 0) {
      setNewRule((prev) => ({ ...prev, targetDisposition: dRes.statuses[0].name }));
    }
  };

  useEffect(() => {
    void load(1);
  }, [unmask, profile?.tenant.id, campaignFilter, dispositionFilter, statusFilter, directionFilter]);

  useEffect(() => {
    return () => {
      if (recordingUrl && recordingUrl.startsWith('blob:')) URL.revokeObjectURL(recordingUrl);
      if (pollTimerRef.current) window.clearTimeout(pollTimerRef.current);
    };
  }, [recordingUrl]);

  const pollReclassJob = async (jobId: number) => {
    try {
      const res = await apiFetch<{ reclassJob: ReclassJob }>(`/api/dispositions/reclassify/${jobId}`);
      setActiveReclassJob(res.reclassJob);
      if (res.reclassJob.status === 'queued' || res.reclassJob.status === 'processing') {
        pollTimerRef.current = window.setTimeout(() => void pollReclassJob(jobId), 300);
      } else {
        await load(page);
      }
    } catch {
      // Ignore transient poll errors
    }
  };

  const trackReclassJob = (job?: ReclassJob | null) => {
    if (!job) return;
    setActiveReclassJob(job);
    if (job.status === 'queued' || job.status === 'processing') {
      void pollReclassJob(job.id);
    }
  };

  const closeDrawer = () => {
    if (recordingUrl && recordingUrl.startsWith('blob:')) {
      URL.revokeObjectURL(recordingUrl);
    }
    setRecordingUrl(null);
    setRecordingExpiresAt(null);
    setRecordingError(null);
    setSelectedCall(null);
  };

  const openDrawer = async (id: number) => {
    if (recordingUrl && recordingUrl.startsWith('blob:')) {
      URL.revokeObjectURL(recordingUrl);
    }
    setRecordingUrl(null);
    setRecordingExpiresAt(null);
    setRecordingError(null);
    setShowRawVarsJson(false);
    const res = await apiFetch<{ call: CallDetail }>(`/api/calls/${id}`);
    setSelectedCall(res.call);
    setOverrideVal(res.call.disposition);
  };

  const handleLoadRecording = async () => {
    if (!selectedCall) return;
    setRecordingLoading(true);
    setRecordingError(null);
    try {
      const signed = await apiFetch<{ url: string; expiresAt: string; ttlSeconds: number }>(
        `/api/calls/${selectedCall.id}/recording-url`
      );
      if (recordingUrl && recordingUrl.startsWith('blob:')) {
        URL.revokeObjectURL(recordingUrl);
      }
      setRecordingUrl(signed.url);
      setRecordingExpiresAt(signed.expiresAt);
    } catch (signedErr) {
      try {
        const tok = await getAuthToken();
        const headers: Record<string, string> = { Authorization: `Bearer ${tok}` };
        if (activeTenantOverrideId) {
          headers['X-Active-Tenant-Id'] = String(activeTenantOverrideId);
        }
        const res = await fetch(`/api/calls/${selectedCall.id}/recording`, { headers });
        if (!res.ok) {
          const body = await res.json().catch(() => ({ error: 'Recording unavailable' }));
          throw new Error(body.error || 'Recording unavailable');
        }
        const blob = await res.blob();
        if (recordingUrl && recordingUrl.startsWith('blob:')) URL.revokeObjectURL(recordingUrl);
        setRecordingUrl(URL.createObjectURL(blob));
        setRecordingExpiresAt(null);
      } catch (err) {
        setRecordingError(
          err instanceof Error
            ? err.message
            : signedErr instanceof Error
            ? signedErr.message
            : 'Unable to stream recording'
        );
      }
    } finally {
      setRecordingLoading(false);
    }
  };

  const handleOverrideSave = async (applyManual = true) => {
    if (!selectedCall) return;
    await apiFetch(`/api/calls/${selectedCall.id}/disposition`, {
      method: 'PATCH',
      body: JSON.stringify({ disposition: overrideVal, manualOverride: applyManual }),
    });
    await openDrawer(selectedCall.id);
    await load(page);
  };

  const handleAddStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStatusName.trim()) return;
    const res = await apiFetch<{ reclassJob: ReclassJob }>('/api/dispositions/statuses', {
      method: 'POST',
      body: JSON.stringify({
        name: newStatusName.trim(),
        tone: newStatusTone,
        isFallback: newStatusFallback,
      }),
    });
    setNewStatusName('');
    setNewStatusFallback(false);
    trackReclassJob(res.reclassJob);
    await load(page);
  };

  const handleRenameStatus = async (id: number) => {
    if (!renamingStatusValue.trim()) return;
    const res = await apiFetch<{ reclassJob: ReclassJob }>(`/api/dispositions/statuses/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: renamingStatusValue.trim() }),
    });
    setRenamingStatusId(null);
    setRenamingStatusValue('');
    trackReclassJob(res.reclassJob);
    await load(page);
  };

  const handleSetFallbackStatus = async (id: number) => {
    const res = await apiFetch<{ reclassJob: ReclassJob }>(`/api/dispositions/statuses/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ isFallback: true }),
    });
    trackReclassJob(res.reclassJob);
    await load(page);
  };

  const handleMoveStatus = async (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= statuses.length) return;
    const next = [...statuses];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    setStatuses(next);
    await apiFetch('/api/dispositions/statuses/reorder', {
      method: 'PUT',
      body: JSON.stringify({ orderedIds: next.map((s) => s.id) }),
    });
  };

  const handleDeleteStatus = async (id: number) => {
    try {
      const res = await apiFetch<{ reclassJob: ReclassJob }>(`/api/dispositions/statuses/${id}`, {
        method: 'DELETE',
      });
      trackReclassJob(res.reclassJob);
      await load(page);
    } catch (err) {
      setStatusFeedback(err instanceof Error ? err.message : 'Cannot delete status');
    }
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch<{ reclassJob: ReclassJob }>('/api/dispositions', {
      method: 'POST',
      body: JSON.stringify({
        name: newRule.name.trim(),
        keywords: newRule.keywords
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean),
        minDurationSec: Number(newRule.minDurationSec) || 0,
        maxDurationSec: newRule.maxDurationSec !== '' ? Number(newRule.maxDurationSec) : null,
        callStatusMatch: newRule.callStatusMatch,
        aiOutcomeMatch: newRule.aiOutcomeMatch.trim(),
        signalMatch: newRule.signalMatch,
        extractedFieldKey: newRule.extractedFieldKey.trim(),
        extractedFieldOp: newRule.extractedFieldOp,
        extractedFieldValue: newRule.extractedFieldValue.trim(),
        targetDisposition: newRule.targetDisposition,
      }),
    });
    setNewRule({
      name: '',
      keywords: '',
      minDurationSec: 0,
      maxDurationSec: '',
      callStatusMatch: 'any',
      aiOutcomeMatch: '',
      signalMatch: 'none',
      extractedFieldKey: '',
      extractedFieldOp: 'equals',
      extractedFieldValue: '',
      targetDisposition: statuses[0]?.name || '',
    });
    trackReclassJob(res.reclassJob);
    await load(page);
  };

  const handleMoveRule = async (idx: number, dir: -1 | 1) => {
    const ordered = rules.filter((r) => !r.isFallback);
    const target = idx + dir;
    if (target < 0 || target >= ordered.length) return;
    const next = [...ordered];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    const res = await apiFetch<{ rules: DispositionRule[]; reclassJob: ReclassJob }>('/api/dispositions/reorder', {
      method: 'PUT',
      body: JSON.stringify({ orderedRuleIds: next.map((r) => r.id) }),
    });
    setRules(res.rules);
    trackReclassJob(res.reclassJob);
  };

  const handleToggleRuleActive = async (rule: DispositionRule) => {
    const res = await apiFetch<{ reclassJob: ReclassJob }>(`/api/dispositions/${rule.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: !rule.active }),
    });
    trackReclassJob(res.reclassJob);
    await load(page);
  };

  const handleDeleteRule = async (id: number) => {
    const res = await apiFetch<{ reclassJob: ReclassJob }>(`/api/dispositions/${id}`, {
      method: 'DELETE',
    });
    trackReclassJob(res.reclassJob);
    await load(page);
  };

  const handleReclassifyNow = async () => {
    const res = await apiFetch<{ reclassJob: ReclassJob }>('/api/dispositions/reclassify', {
      method: 'POST',
      body: JSON.stringify({ awaitCompletion: false }),
    });
    trackReclassJob(res.reclassJob);
  };

  const handlePreview = async () => {
    let extractedVars: Record<string, unknown> = {};
    try {
      extractedVars = JSON.parse(previewExtractedJson || '{}');
    } catch {
      setStatusFeedback('Invalid JSON in Extracted Variables simulator box.');
      return;
    }
    const res = await apiFetch<PreviewResponse>('/api/dispositions/preview', {
      method: 'POST',
      body: JSON.stringify({
        transcript: previewTranscript,
        durationSec: previewDuration,
        callStatus: previewCallStatus,
        aiOutcome: previewAiOutcome.trim() || undefined,
        providerDisposition: previewEngineOutcome.trim() || undefined,
        manualOverride: previewManualOverride,
        existingDisposition: previewManualOverride ? statuses[0]?.name || 'Interested' : undefined,
        extractedVars,
        simulateBatch: true,
      }),
    });
    setPreviewResult(res);
  };

  const nonFallbackRules = rules.filter((r) => !r.isFallback);
  const extractedEntries = Object.entries(selectedCall?.extractedVarsJson || {});

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Call Details &amp; Dispositions Engine
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Search calls, customize columns, inspect encrypted transcripts &amp; recordings, and configure disposition rules
          </p>
        </div>
        {canUnmask && subTab === 'calls' && (
          <button
            type="button"
            onClick={() => setUnmask((u) => !u)}
            className="inline-flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap shrink-0"
          >
            {unmask ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            <span>{unmask ? 'Mask Numbers' : 'Unmask Numbers'}</span>
          </button>
        )}
      </div>

      <div className="flex items-center gap-6 border-b border-[var(--border-subtle)] text-xs font-medium">
        {[
          { id: 'calls', label: `Call Log & Transcripts (${totalCalls})` },
          { id: 'rules', label: 'Dispositions & Ordered Rules' },
        ].map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as typeof subTab)}
              className="pb-2.5 transition-colors whitespace-nowrap shrink-0"
              style={{
                color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                borderBottom: active ? '2px solid var(--brand-primary)' : '2px solid transparent',
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {statusFeedback && (
        <div
          className="flex items-center justify-between rounded-md px-4 py-2 text-xs font-medium"
          style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
        >
          <span>{statusFeedback}</span>
          <button type="button" onClick={() => setStatusFeedback(null)}>
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {subTab === 'calls' && (
        <div className="space-y-4">
          {/* Search, Filters & Column Picker */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="flex flex-wrap items-end gap-3">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void load(1);
                }}
                className="flex-1 min-w-[220px] flex items-center gap-2"
              >
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-secondary)]" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search lead, phone, FC-ID, campaign, or disposition..."
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <button
                  type="submit"
                  className="rounded-md px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  Search
                </button>
              </form>

              <select
                value={campaignFilter}
                onChange={(e) => setCampaignFilter(e.target.value)}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              >
                <option value="">All Campaigns</option>
                {filterOptions.campaigns.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </select>

              <select
                value={dispositionFilter}
                onChange={(e) => setDispositionFilter(e.target.value)}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              >
                <option value="">All Dispositions</option>
                {filterOptions.dispositions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              >
                <option value="">All Statuses</option>
                <option value="completed">completed</option>
                <option value="busy">busy</option>
                <option value="no_answer">no_answer</option>
                <option value="failed">failed</option>
              </select>

              <select
                value={directionFilter}
                onChange={(e) => setDirectionFilter(e.target.value)}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
              >
                <option value="">All Directions</option>
                <option value="outbound">outbound</option>
                <option value="inbound">inbound</option>
              </select>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setColPickerOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
                >
                  <Columns className="h-3.5 w-3.5" />
                  <span>Columns</span>
                </button>
                {colPickerOpen && (
                  <div className="absolute right-0 z-20 mt-1.5 w-56 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 shadow-lg space-y-1.5">
                    <div className="text-[11px] font-semibold text-[var(--text-primary)] pb-1 border-b border-[var(--border-subtle)]">
                      Visible Table Columns
                    </div>
                    {CALL_COLUMNS.map((col) => (
                      <label key={col.key} className="flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(visibleCols[col.key])}
                          onChange={(e) =>
                            setVisibleCols((prev) => ({ ...prev, [col.key]: e.target.checked }))
                          }
                        />
                        <span>{col.label}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    {visibleCols.call_id && <th className="px-4 py-2.5 font-medium">Call ID</th>}
                    {visibleCols.lead && <th className="px-4 py-2.5 font-medium">Lead &amp; Phone</th>}
                    {visibleCols.campaign && <th className="px-4 py-2.5 font-medium">Campaign</th>}
                    {visibleCols.agent && <th className="px-4 py-2.5 font-medium">Agent</th>}
                    {visibleCols.direction && <th className="px-4 py-2.5 font-medium">Direction</th>}
                    {visibleCols.status && <th className="px-4 py-2.5 font-medium">Status</th>}
                    {visibleCols.disposition && <th className="px-4 py-2.5 font-medium">Disposition &amp; Reason</th>}
                    {visibleCols.summary && <th className="px-4 py-2.5 font-medium">Summary</th>}
                    {visibleCols.duration && <th className="px-4 py-2.5 font-medium text-right">Duration</th>}
                    {visibleCols.charge && <th className="px-4 py-2.5 font-medium text-right">Charge (INR)</th>}
                    {visibleCols.started_at && <th className="px-4 py-2.5 font-medium text-right">Date &amp; Time</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {calls.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-8 text-center text-xs text-[var(--text-secondary)]">
                        No calls matched the current search or filter criteria.
                      </td>
                    </tr>
                  ) : (
                    calls.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => void openDrawer(c.id)}
                        className="cursor-pointer hover:bg-[var(--bg-subtle)]/60 transition-colors"
                      >
                        {visibleCols.call_id && (
                          <td className="px-4 py-2.5 font-mono text-[var(--text-secondary)] whitespace-nowrap">
                            FC-{c.id}
                          </td>
                        )}
                        {visibleCols.lead && (
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-[var(--text-primary)]">{c.leadName}</div>
                            <div className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                              {c.phoneDisplay}
                            </div>
                          </td>
                        )}
                        {visibleCols.campaign && (
                          <td className="px-4 py-2.5 text-[var(--text-primary)]">{c.campaignName}</td>
                        )}
                        {visibleCols.agent && (
                          <td className="px-4 py-2.5 text-[var(--text-secondary)]">{c.agentName}</td>
                        )}
                        {visibleCols.direction && (
                          <td className="px-4 py-2.5">
                            <StatusLabel label={c.direction} />
                          </td>
                        )}
                        {visibleCols.status && (
                          <td className="px-4 py-2.5">
                            <StatusLabel label={c.status} />
                          </td>
                        )}
                        {visibleCols.disposition && (
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2">
                              <StatusLabel label={c.disposition} />
                              {c.manualOverride && (
                                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                                  Manual Lock
                                </span>
                              )}
                            </div>
                            {c.dispositionReason && (
                              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)] max-w-xs truncate">
                                {c.dispositionReason}
                              </div>
                            )}
                          </td>
                        )}
                        {visibleCols.summary && (
                          <td className="px-4 py-2.5 max-w-xs truncate text-[11px] text-[var(--text-secondary)]">
                            {c.summary}
                          </td>
                        )}
                        {visibleCols.duration && (
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-primary)]">
                            {formatDuration(c.durationSec)}
                          </td>
                        )}
                        {visibleCols.charge && (
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-primary)]">
                            {c.tenantChargeInr !== null ? `Rs ${Number(c.tenantChargeInr).toFixed(2)}` : '—'}
                          </td>
                        )}
                        {visibleCols.started_at && (
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
                            {formatDateDdMmmYyyy(c.startedAt, tz)} · {formatTimeIst(c.startedAt, tz)}
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-4 py-3 text-xs">
              <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                Showing page {page} of {totalPages} · {totalCalls.toLocaleString('en-IN')} total call(s)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => void load(page - 1)}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Prev</span>
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => void load(page + 1)}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'rules' && (
        <div className="space-y-6">
          {/* Priority Banner & Background Job Tracker */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)]">Evaluation Priority Order:</span>{' '}
                1. Manual Override → 2. Voice Engine Outcome → 3. Ordered Rules (Priority 1..N) → 4. Fallback Status
              </div>
              {canControl && (
                <button
                  type="button"
                  onClick={() => void handleReclassifyNow()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Re-classify Existing Calls</span>
                </button>
              )}
            </div>

            {activeReclassJob && (
              <div className="rounded-md bg-[var(--bg-subtle)] p-3 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <StatusLabel label={activeReclassJob.status} />
                    <span className="font-medium text-[var(--text-primary)]">
                      Background Re-classification ({activeReclassJob.triggerReason})
                    </span>
                  </div>
                  <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                    Evaluated {activeReclassJob.evaluatedCount}/{activeReclassJob.totalCalls} · Updated{' '}
                    {activeReclassJob.updatedCount} · Manual Preserved {activeReclassJob.skippedManualCount}
                  </span>
                </div>
                {activeReclassJob.sampleExplanationsJson && activeReclassJob.sampleExplanationsJson.length > 0 && (
                  <div className="text-[11px] text-[var(--text-secondary)] space-y-0.5 pt-1 border-t border-[var(--border-subtle)]">
                    {activeReclassJob.sampleExplanationsJson.slice(0, 3).map((ex) => (
                      <div key={ex.callId}>
                        <span className="font-mono text-[var(--text-primary)]">FC-{ex.callId}</span>: {ex.previous} →{' '}
                        <span className="font-medium text-[var(--text-primary)]">{ex.next}</span> ({ex.reason})
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Disposition Statuses Catalog + Live Counts */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-5 py-3 text-xs font-semibold text-[var(--text-primary)]">
                Tenant Disposition Statuses &amp; Live Call Counts
              </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2 font-medium">Order</th>
                    <th className="px-4 py-2 font-medium">Status Label</th>
                    <th className="px-4 py-2 font-medium text-right">Live Calls</th>
                    <th className="px-4 py-2 font-medium">Fallback</th>
                    {canControl && <th className="px-4 py-2 font-medium text-right">Manage</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {statuses.map((st, idx) => (
                    <tr key={st.id}>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-secondary)]">
                        {idx + 1}
                      </td>
                      <td className="px-4 py-2.5">
                        {renamingStatusId === st.id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              value={renamingStatusValue}
                              onChange={(e) => setRenamingStatusValue(e.target.value)}
                              className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => void handleRenameStatus(st.id)}
                              className="rounded px-2 py-1 text-xs text-white"
                              style={{ backgroundColor: 'var(--brand-primary)' }}
                            >
                              <Check className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRenamingStatusId(null)}
                              className="text-xs text-[var(--text-secondary)]"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <StatusLabel label={st.name} tone={st.tone} />
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-[var(--text-primary)]">
                        {liveCounts[st.name] || 0}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-[var(--text-secondary)]">
                        {st.isFallback ? (
                          <span className="font-semibold text-[var(--text-primary)]">Default Fallback</span>
                        ) : canControl ? (
                          <button
                            type="button"
                            onClick={() => void handleSetFallbackStatus(st.id)}
                            className="hover:underline"
                            style={{ color: 'var(--brand-primary)' }}
                          >
                            Set Fallback
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                      {canControl && (
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => void handleMoveStatus(idx, -1)}
                              className="rounded p-1 hover:bg-[var(--bg-subtle)] disabled:opacity-30"
                              title="Move up"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === statuses.length - 1}
                              onClick={() => void handleMoveStatus(idx, 1)}
                              className="rounded p-1 hover:bg-[var(--bg-subtle)] disabled:opacity-30"
                              title="Move down"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingStatusId(st.id);
                                setRenamingStatusValue(st.name);
                              }}
                              className="text-xs font-medium hover:underline"
                              style={{ color: 'var(--brand-primary)' }}
                            >
                              Rename
                            </button>
                            {!st.isFallback && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteStatus(st.id)}
                                className="text-[var(--status-danger-text)] hover:opacity-80"
                                title="Remove status"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {canControl && (
              <form
                onSubmit={(e) => void handleAddStatus(e)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3"
              >
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">Add Disposition Status</h3>
                <input
                  required
                  value={newStatusName}
                  onChange={(e) => setNewStatusName(e.target.value)}
                  placeholder="e.g. KYC Pending"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
                <select
                  value={newStatusTone}
                  onChange={(e) => setNewStatusTone(e.target.value as SemanticTone)}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <option value="success">Success (Green)</option>
                  <option value="warning">Warning (Amber)</option>
                  <option value="danger">Danger (Red)</option>
                  <option value="info">Info (Blue)</option>
                  <option value="neutral">Neutral (Slate)</option>
                </select>
                <label className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    checked={newStatusFallback}
                    onChange={(e) => setNewStatusFallback(e.target.checked)}
                  />
                  <span>Set as tenant Fallback status</span>
                </label>
                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Status</span>
                </button>
              </form>
            )}
          </div>

          {/* Ordered Rules + Simulator */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2 space-y-4">
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
                <div className="border-b border-[var(--border-subtle)] px-5 py-3 text-xs font-semibold text-[var(--text-primary)]">
                  Ordered Disposition Rules (Auto-reclassifies on every change)
                </div>
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="px-4 py-2 font-medium">Priority</th>
                      <th className="px-4 py-2 font-medium">Rule Name</th>
                      <th className="px-4 py-2 font-medium">Conditions</th>
                      <th className="px-4 py-2 font-medium">Target</th>
                      {canControl && <th className="px-4 py-2 font-medium text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {nonFallbackRules.map((r, idx) => {
                      const conds: string[] = [];
                      if (r.callStatusMatch && r.callStatusMatch !== 'any') conds.push(`Status=${r.callStatusMatch}`);
                      if (r.signalMatch && r.signalMatch !== 'none') conds.push(`Signal=${r.signalMatch}`);
                      if (r.aiOutcomeMatch) conds.push(`AI=${r.aiOutcomeMatch}`);
                      if (r.minDurationSec > 0 || r.maxDurationSec !== null) {
                        conds.push(`Talk ${r.minDurationSec}s..${r.maxDurationSec ?? '∞'}s`);
                      }
                      if (r.extractedFieldKey) {
                        conds.push(`${r.extractedFieldKey} ${r.extractedFieldOp} ${r.extractedFieldValue}`);
                      }
                      if ((r.keywordsJson || []).length > 0) {
                        conds.push(`Keywords: ${r.keywordsJson.join(', ')}`);
                      }
                      return (
                        <tr key={r.id} className={!r.active ? 'opacity-50' : ''}>
                          <td className="px-4 py-2.5 font-mono tabular-nums">{r.priority}</td>
                          <td className="px-4 py-2.5 font-medium text-[var(--text-primary)]">{r.name}</td>
                          <td className="px-4 py-2.5 text-[11px] font-mono text-[var(--text-secondary)]">
                            {conds.join(' · ') || 'Always match'}
                          </td>
                          <td className="px-4 py-2.5">
                            <StatusLabel label={r.targetDisposition} />
                          </td>
                          {canControl && (
                            <td className="px-4 py-2.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => void handleMoveRule(idx, -1)}
                                  className="rounded p-1 hover:bg-[var(--bg-subtle)] disabled:opacity-30"
                                >
                                  <ArrowUp className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === nonFallbackRules.length - 1}
                                  onClick={() => void handleMoveRule(idx, 1)}
                                  className="rounded p-1 hover:bg-[var(--bg-subtle)] disabled:opacity-30"
                                >
                                  <ArrowDown className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleToggleRuleActive(r)}
                                  className="text-xs underline text-[var(--text-secondary)]"
                                >
                                  {r.active ? 'Disable' : 'Enable'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteRule(r.id)}
                                  className="text-[var(--status-danger-text)]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {canControl && (
                <form
                  onSubmit={(e) => void handleAddRule(e)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3"
                >
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">Add Ordered Rule</h3>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <input
                      required
                      value={newRule.name}
                      onChange={(e) => setNewRule({ ...newRule, name: e.target.value })}
                      placeholder="Rule Name"
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    />
                    <select
                      required
                      value={newRule.targetDisposition}
                      onChange={(e) => setNewRule({ ...newRule, targetDisposition: e.target.value })}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    >
                      {statuses.map((st) => (
                        <option key={st.id} value={st.name}>
                          Target: {st.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={newRule.signalMatch}
                      onChange={(e) => setNewRule({ ...newRule, signalMatch: e.target.value })}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    >
                      <option value="none">Signal: None</option>
                      <option value="dnd_opt_out">Signal: DND / Opt-Out</option>
                      <option value="wrong_number">Signal: Wrong Number</option>
                      <option value="busy_no_answer">Signal: Busy / No Answer</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                    <select
                      value={newRule.callStatusMatch}
                      onChange={(e) => setNewRule({ ...newRule, callStatusMatch: e.target.value })}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    >
                      <option value="any">Call Status: Any</option>
                      <option value="completed">Call Status: Completed</option>
                      <option value="busy">Call Status: Busy</option>
                      <option value="no_answer">Call Status: No Answer</option>
                      <option value="failed">Call Status: Failed</option>
                    </select>
                    <input
                      value={newRule.aiOutcomeMatch}
                      onChange={(e) => setNewRule({ ...newRule, aiOutcomeMatch: e.target.value })}
                      placeholder="AI Outcome (optional)"
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    />
                    <input
                      type="number"
                      min={0}
                      value={newRule.minDurationSec}
                      onChange={(e) => setNewRule({ ...newRule, minDurationSec: Number(e.target.value) })}
                      placeholder="Min sec"
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                    />
                    <input
                      type="number"
                      min={0}
                      value={newRule.maxDurationSec}
                      onChange={(e) => setNewRule({ ...newRule, maxDurationSec: e.target.value })}
                      placeholder="Max sec (opt)"
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
                    <input
                      value={newRule.keywords}
                      onChange={(e) => setNewRule({ ...newRule, keywords: e.target.value })}
                      placeholder="Keywords (comma)"
                      className="md:col-span-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    />
                    <input
                      value={newRule.extractedFieldKey}
                      onChange={(e) => setNewRule({ ...newRule, extractedFieldKey: e.target.value })}
                      placeholder="Extracted field key"
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                    />
                    <select
                      value={newRule.extractedFieldOp}
                      onChange={(e) => setNewRule({ ...newRule, extractedFieldOp: e.target.value })}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    >
                      <option value="equals">equals</option>
                      <option value="contains">contains</option>
                      <option value="exists">exists</option>
                      <option value="gt">greater than (&gt;)</option>
                      <option value="lt">less than (&lt;)</option>
                    </select>
                    <input
                      value={newRule.extractedFieldValue}
                      onChange={(e) => setNewRule({ ...newRule, extractedFieldValue: e.target.value })}
                      placeholder="Field value"
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="rounded-md px-4 py-2 text-xs font-medium text-white"
                      style={{ backgroundColor: 'var(--brand-primary)' }}
                    >
                      Save Rule &amp; Re-classify
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Live Rule Simulator & Tenant Impact Preview */}
            <div className="h-fit rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Live Rule &amp; Priority Simulator
              </h3>
              <textarea
                rows={3}
                value={previewTranscript}
                onChange={(e) => setPreviewTranscript(e.target.value)}
                placeholder="Simulated transcript..."
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Talk Time (s)</label>
                  <input
                    type="number"
                    min={0}
                    value={previewDuration}
                    onChange={(e) => setPreviewDuration(Number(e.target.value))}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Call Status</label>
                  <select
                    value={previewCallStatus}
                    onChange={(e) => setPreviewCallStatus(e.target.value)}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
                  >
                    <option value="completed">completed</option>
                    <option value="busy">busy</option>
                    <option value="no_answer">no_answer</option>
                    <option value="failed">failed</option>
                  </select>
                </div>
              </div>
              <input
                value={previewAiOutcome}
                onChange={(e) => setPreviewAiOutcome(e.target.value)}
                placeholder="AI Outcome (optional)"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
              />
              <input
                value={previewEngineOutcome}
                onChange={(e) => setPreviewEngineOutcome(e.target.value)}
                placeholder="Voice Engine Outcome (Tier 2 override)"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
              />
              <input
                value={previewExtractedJson}
                onChange={(e) => setPreviewExtractedJson(e.target.value)}
                placeholder='{"intent":"high"}'
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-xs"
              />
              <label className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={previewManualOverride}
                  onChange={(e) => setPreviewManualOverride(e.target.checked)}
                />
                <span>Simulate Manual Override Lock (Tier 1)</span>
              </label>
              <button
                type="button"
                onClick={() => void handlePreview()}
                className="w-full rounded-md px-3 py-2 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--brand-accent)' }}
              >
                Simulate &amp; Preview Live Counts
              </button>
              {previewResult && (
                <div className="rounded-md bg-[var(--bg-subtle)] p-3 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-secondary)]">Matched Tier:</span>
                    <span className="font-mono font-medium text-[var(--text-primary)]">
                      {previewResult.source} ({previewResult.matchedRuleName})
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-secondary)]">Assigned:</span>
                    <StatusLabel label={previewResult.disposition} />
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    {previewResult.explanation}
                  </div>
                  {previewResult.batchPreview && (
                    <div className="pt-2 border-t border-[var(--border-subtle)] text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                      Tenant Preview: {previewResult.batchPreview.wouldChangeCount} of{' '}
                      {previewResult.batchPreview.totalCalls} calls would update ({previewResult.batchPreview.manualLockedCount} manual locked)
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Slide-Over Call Detail Drawer */}
      {selectedCall && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40">
          <div className="h-full w-full max-w-lg overflow-y-auto border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-5">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-4">
              <div>
                <div className="font-mono text-xs text-[var(--text-secondary)]">
                  FC-{selectedCall.id} · {selectedCall.campaignName} · {selectedCall.agentName}
                </div>
                <h2 className="text-base font-semibold text-[var(--text-primary)]">{selectedCall.leadName}</h2>
                <div className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                  {selectedCall.phoneDisplay} · {formatDateDdMmmYyyy(selectedCall.startedAt, tz)} {formatTimeIst(selectedCall.startedAt, tz)}
                </div>
              </div>
              <button
                type="button"
                onClick={closeDrawer}
                className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Call Summary Box */}
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-3.5 text-xs space-y-1">
              <div className="font-semibold text-[var(--text-primary)]">Call Summary</div>
              <p className="leading-relaxed text-[var(--text-primary)]">{selectedCall.summary}</p>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-md bg-[var(--bg-subtle)] p-3">
                <div className="text-[var(--text-secondary)]">Duration / Billable</div>
                <div className="mt-1 font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                  {formatDuration(selectedCall.durationSec)} ({selectedCall.billableSec}s)
                </div>
              </div>
              <div className="rounded-md bg-[var(--bg-subtle)] p-3">
                <div className="text-[var(--text-secondary)]">Charge (Excl. GST)</div>
                <div className="mt-1 font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                  {selectedCall.tenantChargeInr !== null ? `Rs ${Number(selectedCall.tenantChargeInr).toFixed(2)}` : 'Managed'}
                </div>
              </div>
            </div>

            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3 text-xs space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text-primary)]">Classification Explanation</span>
                <StatusLabel label={selectedCall.disposition} />
              </div>
              <p className="text-[var(--text-secondary)]">
                {selectedCall.dispositionReason || 'Classified automatically via active tenant disposition rules.'}
              </p>
              {selectedCall.providerDisposition && (
                <div className="text-[11px] font-mono text-[var(--text-secondary)]">
                  Voice Engine Signal: {selectedCall.providerDisposition}
                </div>
              )}
            </div>

            {canEdit && (
              <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  Manual Disposition Override {selectedCall.manualOverride ? '(Currently Locked)' : ''}
                </label>
                <div className="flex gap-2">
                  <select
                    value={overrideVal}
                    onChange={(e) => setOverrideVal(e.target.value)}
                    className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
                  >
                    {statuses.map((st) => (
                      <option key={st.id} value={st.name}>
                        {st.name}
                      </option>
                    ))}
                    {!statuses.some((st) => st.name === overrideVal) && overrideVal && (
                      <option value={overrideVal}>{overrideVal}</option>
                    )}
                  </select>
                  <button
                    type="button"
                    onClick={() => void handleOverrideSave(true)}
                    className="rounded-md px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    Override
                  </button>
                  {selectedCall.manualOverride && (
                    <button
                      type="button"
                      onClick={() => void handleOverrideSave(false)}
                      className="rounded-md border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] whitespace-nowrap shrink-0"
                    >
                      Unlock
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-primary)]">Call Recording</span>
                {selectedCall.hasRecordingAccess && !recordingUrl && (
                  <button
                    type="button"
                    disabled={recordingLoading}
                    onClick={() => void handleLoadRecording()}
                    className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60 whitespace-nowrap shrink-0"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    <span>{recordingLoading ? 'Loading Audio...' : 'Stream Recording'}</span>
                  </button>
                )}
              </div>
              {!selectedCall.hasRecordingAccess ? (
                <p className="text-xs text-[var(--text-secondary)]">
                  Recording playback is disabled for your role permissions.
                </p>
              ) : recordingError ? (
                <div
                  className="rounded-md px-3 py-2 text-xs"
                  style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
                >
                  {recordingError}
                </div>
              ) : recordingUrl ? (
                <div className="space-y-1.5">
                  <audio controls autoPlay src={recordingUrl} className="w-full h-9" />
                  {recordingExpiresAt && (
                    <p className="text-[11px] font-mono text-[var(--text-secondary)]">
                      Short-lived signed stream valid until {formatTimeIst(recordingExpiresAt, tz)}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-[var(--text-secondary)]">
                  Streaming access uses a short-lived signed URL and is logged to the tenant audit trail.
                </p>
              )}
            </div>

            {/* Structured Extracted Fields + Raw JSON Toggle */}
            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[var(--text-primary)]">Extracted Fields</span>
                <button
                  type="button"
                  onClick={() => setShowRawVarsJson((v) => !v)}
                  className="text-[11px] font-medium hover:underline"
                  style={{ color: 'var(--brand-primary)' }}
                >
                  {showRawVarsJson ? 'Structured view' : 'Raw JSON'}
                </button>
              </div>
              {showRawVarsJson ? (
                <pre className="rounded-md bg-[var(--bg-subtle)] p-3 font-mono text-[11px] text-[var(--text-primary)] overflow-x-auto">
                  {JSON.stringify(selectedCall.extractedVarsJson || {}, null, 2)}
                </pre>
              ) : extractedEntries.length === 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">No structured variables captured on this call.</p>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {extractedEntries.map(([k, v]) => (
                    <div key={k} className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 py-2">
                      <div className="font-mono text-[10px] text-[var(--text-secondary)] truncate">{k}</div>
                      <div className="mt-0.5 text-xs font-medium text-[var(--text-primary)] break-words">
                        {typeof v === 'object' ? JSON.stringify(v) : String(v ?? '—')}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
              <div className="text-xs font-semibold text-[var(--text-primary)]">Encrypted Transcript</div>
              {selectedCall.transcript === null ? (
                <p className="text-xs text-[var(--text-secondary)]">
                  Transcript viewing is disabled for your role permissions.
                </p>
              ) : (
                <div className="space-y-2">
                  {selectedCall.transcript.map((turn, i) => (
                    <div key={i} className="rounded-md border border-[var(--border-subtle)] p-2.5 text-xs">
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                        <span className="font-semibold capitalize">{turn.speaker}</span>
                        <span className="font-mono">{formatDuration(turn.atSec)}</span>
                      </div>
                      <p className="mt-1 text-[var(--text-primary)]">{turn.text}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
