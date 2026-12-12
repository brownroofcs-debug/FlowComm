import React, { useEffect, useState } from 'react';
import { Activity, Edit3, Pause, Play, Plus, RefreshCw, Square, Trash2, Zap } from 'lucide-react';
import { ApiError, useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
import { EditDrawer } from '../components/EditDrawer.tsx';
import { ConfirmActionModal, DependencyConflictState } from '../components/ConfirmActionModal.tsx';

interface CampaignMonitor {
  campaignId: number;
  status: string;
  controlEpoch: number;
  totalLeads: number;
  pending: number;
  dialed: number;
  connected: number;
  completed: number;
  failed: number;
  suppressed: number;
  queuedJobs: number;
  retryWaiting: number;
  dlqCount: number;
  dispositionCounts: Record<string, number>;
  followupStats: {
    sentCount: number;
    deliveredCount: number;
    failedCount: number;
    totalCostInr: number;
  };
  windowStatus: {
    withinWindow: boolean;
    timezone: string;
    localDay: string;
    localTime: string;
    reason: string;
  };
  queueRuntime: {
    backend: 'bullmq' | 'postgresql_fallback';
    redisConfigured: boolean;
  };
  recentJobs: Array<{
    id: number;
    leadId: number;
    attemptNumber: number;
    maxAttempts: number;
    status: string;
    lastCallStatus: string | null;
    lastError: string | null;
    nextRunAt: string;
    queueBackend: string;
  }>;
}

interface Campaign {
  id: number;
  name: string;
  agentId: number;
  listId: number;
  status: string;
  callingWindowStart: string;
  callingWindowEnd: string;
  callingDaysJson?: string[];
  timezone: string;
  maxRetries: number;
  retryIntervalMin: number;
  retryableStatusesJson?: string[];
  retryBackoffType?: string;
  concurrencyCap: number;
  callerId: string;
  controlEpoch: number;
  scheduledStartAt?: string | null;
  monitor?: CampaignMonitor | null;
}

interface AgentOpt {
  id: number;
  name: string;
}

interface LeadListOpt {
  id: number;
  name: string;
  validRows: number;
}

const ALL_DAYS = [
  { key: 'mon', label: 'Mon' },
  { key: 'tue', label: 'Tue' },
  { key: 'wed', label: 'Wed' },
  { key: 'thu', label: 'Thu' },
  { key: 'fri', label: 'Fri' },
  { key: 'sat', label: 'Sat' },
  { key: 'sun', label: 'Sun' },
] as const;

const RETRY_STATUS_OPTS = [
  { key: 'busy', label: 'Busy' },
  { key: 'no_answer', label: 'No Answer' },
  { key: 'failed', label: 'Failed' },
] as const;

export const CampaignsView: React.FC = () => {
  const { apiFetch, profile } = useAuth();
  const canControl = Boolean(profile?.permissions.start_pause_stop_campaigns);

  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [agents, setAgents] = useState<AgentOpt[]>([]);
  const [lists, setLists] = useState<LeadListOpt[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [selectedCampaignId, setSelectedCampaignId] = useState<number | null>(null);
  const [activeMonitor, setActiveMonitor] = useState<CampaignMonitor | null>(null);
  const [bypassWindowOnManualBatch, setBypassWindowOnManualBatch] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [banner, setBanner] = useState<string | null>(null);

  const [editDrawer, setEditDrawer] = useState<{
    id: number;
    wasRunning: boolean;
    name: string;
    agentId: number;
    listId: number;
    status: 'draft' | 'paused' | 'stopped' | 'archived';
    callingWindowStart: string;
    callingWindowEnd: string;
    callingDays: string[];
    maxRetries: number;
    retryIntervalMin: number;
    retryableStatuses: string[];
    retryBackoffType: 'exponential' | 'fixed';
    concurrencyCap: number;
    callerId: string;
    scheduledStartLocal: string;
  } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [confirmCampaign, setConfirmCampaign] = useState<{
    campaign: Campaign;
    conflict: DependencyConflictState | null;
    busy: 'archive' | 'delete' | null;
    error: string | null;
  } | null>(null);

  const [form, setForm] = useState({
    name: '',
    agentId: 0,
    listId: 0,
    callingWindowStart: '09:30',
    callingWindowEnd: '20:00',
    callingDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as string[],
    maxRetries: 2,
    retryIntervalMin: 30,
    retryableStatuses: ['busy', 'no_answer', 'failed'] as string[],
    retryBackoffType: 'exponential' as 'exponential' | 'fixed',
    concurrencyCap: 10,
    callerId: '+918045681100',
    scheduledStartLocal: '',
  });

  const load = async () => {
    setLoading(true);
    try {
      const [cRes, aRes, lRes] = await Promise.all([
        apiFetch<{ campaigns: Campaign[] }>('/api/campaigns'),
        apiFetch<{ agents: AgentOpt[] }>('/api/agents'),
        apiFetch<{ lists: LeadListOpt[] }>('/api/leads/overview'),
      ]);
      setCampaigns(cRes.campaigns);
      setAgents(aRes.agents);
      setLists(lRes.lists);
      setForm((prev) => ({
        ...prev,
        agentId: prev.agentId || aRes.agents[0]?.id || 0,
        listId: prev.listId || lRes.lists[0]?.id || 0,
      }));
      const targetId = selectedCampaignId || cRes.campaigns[0]?.id || null;
      setSelectedCampaignId(targetId);
      const found = cRes.campaigns.find((c) => c.id === targetId);
      setActiveMonitor(found?.monitor || null);
    } finally {
      setLoading(false);
    }
  };

  const refreshMonitor = async (id: number) => {
    try {
      const res = await apiFetch<{ monitor: CampaignMonitor }>(`/api/campaigns/${id}/monitor`);
      setActiveMonitor(res.monitor);
      setCampaigns((prev) =>
        prev.map((c) => (c.id === id ? { ...c, status: res.monitor.status, controlEpoch: res.monitor.controlEpoch, monitor: res.monitor } : c))
      );
    } catch {
      // Ignore transient poll errors
    }
  };

  useEffect(() => {
    void load();
  }, [profile?.tenant.id]);

  // Near-real-time campaign monitor polling while running
  useEffect(() => {
    if (!selectedCampaignId) return;
    const selected = campaigns.find((c) => c.id === selectedCampaignId);
    if (!selected || selected.status !== 'running') return;
    const timer = setInterval(() => {
      void refreshMonitor(selectedCampaignId);
    }, 2500);
    return () => clearInterval(timer);
  }, [selectedCampaignId, campaigns]);

  const toggleDay = (day: string) => {
    setForm((prev) => {
      const exists = prev.callingDays.includes(day);
      if (exists && prev.callingDays.length === 1) return prev;
      return {
        ...prev,
        callingDays: exists ? prev.callingDays.filter((d) => d !== day) : [...prev.callingDays, day],
      };
    });
  };

  const toggleRetryStatus = (st: string) => {
    setForm((prev) => {
      const exists = prev.retryableStatuses.includes(st);
      return {
        ...prev,
        retryableStatuses: exists
          ? prev.retryableStatuses.filter((s) => s !== st)
          : [...prev.retryableStatuses, st],
      };
    });
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const created = await apiFetch<{ campaign: Campaign }>('/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({
        name: form.name,
        agentId: form.agentId,
        listId: form.listId,
        callingWindowStart: form.callingWindowStart,
        callingWindowEnd: form.callingWindowEnd,
        callingDays: form.callingDays,
        maxRetries: form.maxRetries,
        retryIntervalMin: form.retryIntervalMin,
        retryableStatuses: form.retryableStatuses,
        retryBackoffType: form.retryBackoffType,
        concurrencyCap: form.concurrencyCap,
        callerId: form.callerId,
        scheduledStartAt: form.scheduledStartLocal ? new Date(form.scheduledStartLocal).toISOString() : null,
      }),
    });
    setShowCreate(false);
    setForm((f) => ({ ...f, name: '', scheduledStartLocal: '' }));
    setSelectedCampaignId(created.campaign.id);
    setBanner('Campaign created with timezone calling window, retry backoff, and concurrency guardrails.');
    await load();
  };

  const handleControl = async (
    id: number,
    action: 'start' | 'resume' | 'pause' | 'stop' | 'run_batch',
    bypassWindow = false
  ) => {
    setBusyId(id);
    setBanner(null);
    try {
      const res = await apiFetch<{
        campaign: Campaign;
        batchResult: {
          dialed: number;
          retried?: number;
          dlqEscalated?: number;
          suppressed?: number;
          status: string;
          reason?: string;
        } | null;
        monitor?: CampaignMonitor;
      }>(`/api/campaigns/${id}/control`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          ...(bypassWindow ? { bypassWindowCheck: true } : {}),
        }),
      });
      setSelectedCampaignId(id);
      if (res.monitor) setActiveMonitor(res.monitor);
      if (res.batchResult) {
        if (res.batchResult.status === 'outside_calling_window' || res.batchResult.status === 'scheduled_waiting') {
          setBanner(
            `Campaign running (epoch ${res.campaign.controlEpoch}), awaiting calling window: ${res.batchResult.reason}.`
          );
        } else {
          setBanner(
            `Epoch ${res.campaign.controlEpoch}: Dialled ${res.batchResult.dialed}, Retries queued ${res.batchResult.retried ?? 0}, Suppressed ${res.batchResult.suppressed ?? 0}. Status: ${res.campaign.status}.`
          );
        }
      } else {
        setBanner(
          `Campaign status changed to ${res.campaign.status} (epoch ${res.campaign.controlEpoch} propagated immediately).`
        );
      }
      await load();
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Unable to update campaign');
    } finally {
      setBusyId(null);
    }
  };

  const toLocalDateTimeInput = (iso?: string | null) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const openEditCampaign = (c: Campaign) => {
    setEditError(null);
    const editableStatus: 'draft' | 'paused' | 'stopped' | 'archived' =
      c.status === 'draft' || c.status === 'paused' || c.status === 'stopped' || c.status === 'archived'
        ? c.status
        : 'paused';
    setEditDrawer({
      id: c.id,
      wasRunning: c.status === 'running',
      name: c.name,
      agentId: c.agentId,
      listId: c.listId,
      status: editableStatus,
      callingWindowStart: c.callingWindowStart,
      callingWindowEnd: c.callingWindowEnd,
      callingDays: c.callingDaysJson && c.callingDaysJson.length > 0 ? [...c.callingDaysJson] : ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
      maxRetries: c.maxRetries,
      retryIntervalMin: c.retryIntervalMin,
      retryableStatuses:
        c.retryableStatusesJson && c.retryableStatusesJson.length > 0
          ? [...c.retryableStatusesJson]
          : ['busy', 'no_answer', 'failed'],
      retryBackoffType: c.retryBackoffType === 'fixed' ? 'fixed' : 'exponential',
      concurrencyCap: c.concurrencyCap,
      callerId: c.callerId,
      scheduledStartLocal: toLocalDateTimeInput(c.scheduledStartAt),
    });
  };

  const handleSaveCampaignEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editDrawer) return;
    setSavingEdit(true);
    setEditError(null);
    try {
      const payload: Record<string, unknown> = {
        name: editDrawer.name.trim(),
        agentId: editDrawer.agentId,
        listId: editDrawer.listId,
        callingWindowStart: editDrawer.callingWindowStart,
        callingWindowEnd: editDrawer.callingWindowEnd,
        callingDays: editDrawer.callingDays,
        maxRetries: Number(editDrawer.maxRetries),
        retryIntervalMin: Number(editDrawer.retryIntervalMin),
        retryableStatuses: editDrawer.retryableStatuses,
        retryBackoffType: editDrawer.retryBackoffType,
        concurrencyCap: Number(editDrawer.concurrencyCap),
        callerId: editDrawer.callerId.trim(),
        scheduledStartAt: editDrawer.scheduledStartLocal ? new Date(editDrawer.scheduledStartLocal).toISOString() : null,
      };
      if (!editDrawer.wasRunning) {
        payload.status = editDrawer.status;
      }
      await apiFetch(`/api/campaigns/${editDrawer.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setBanner(`Campaign "${editDrawer.name.trim()}" updated and propagated to dialing workers.`);
      setEditDrawer(null);
      await load();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Unable to save campaign changes.');
    } finally {
      setSavingEdit(false);
    }
  };

  const executeCampaignArchiveOrDelete = async (mode: 'archive' | 'delete') => {
    if (!confirmCampaign) return;
    setConfirmCampaign((prev) => (prev ? { ...prev, busy: mode, error: null } : null));
    try {
      const isForce = mode === 'delete' && confirmCampaign.conflict !== null;
      const qs = mode === 'archive' ? '?mode=archive' : isForce ? '?force=true' : '';
      await apiFetch(`/api/campaigns/${confirmCampaign.campaign.id}${qs}`, { method: 'DELETE' });
      setBanner(
        mode === 'archive'
          ? `Campaign "${confirmCampaign.campaign.name}" archived and pending jobs halted.`
          : `Campaign "${confirmCampaign.campaign.name}" permanently deleted.`
      );
      setConfirmCampaign(null);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'FC_HAS_DEPENDENCIES') {
        const body = err.data || {};
        setConfirmCampaign((prev) =>
          prev
            ? {
                ...prev,
                busy: null,
                conflict: {
                  message: err.message,
                  canArchive: Boolean(body.canArchive ?? true),
                  allowForceDelete: Boolean(body.allowForceDelete),
                  dependencyCount: typeof body.dependencyCount === 'number' ? body.dependencyCount : undefined,
                },
              }
            : null
        );
        return;
      }
      setConfirmCampaign((prev) =>
        prev ? { ...prev, busy: null, error: err instanceof Error ? err.message : 'Unable to update campaign.' } : null
      );
    }
  };

  const agentName = (id: number) => agents.find((a) => a.id === id)?.name || `Agent #${id}`;
  const listName = (id: number) => lists.find((l) => l.id === id)?.name || `List #${id}`;
  const visibleCampaigns = showArchived ? campaigns : campaigns.filter((c) => c.status !== 'archived');
  const archivedCount = campaigns.filter((c) => c.status === 'archived').length;
  const selectedCampaign = campaigns.find((c) => c.id === selectedCampaignId) || null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Outbound Campaigns &amp; Calling Engine
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Timezone-governed calling windows, exponential retries, DND gating, and &lt;60s pause/resume/stop control
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {archivedCount > 0 && (
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
            >
              {showArchived ? 'Hide Archived' : `Show Archived (${archivedCount})`}
            </button>
          )}
          {canControl && (
            <button
              type="button"
              onClick={() => setShowCreate((s) => !s)}
              className="inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{showCreate ? 'Close Builder' : 'New Campaign'}</span>
            </button>
          )}
        </div>
      </div>

      {banner && (
        <div
          className="rounded-md px-4 py-2.5 text-xs font-medium"
          style={{ backgroundColor: 'var(--status-info-bg)', color: 'var(--status-info-text)' }}
        >
          {banner}
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">Campaign Builder</h2>
            <span className="text-[11px] text-[var(--text-secondary)]">
              Timezone: {profile?.tenant.timezone || 'Asia/Kolkata'}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Campaign Name
              </label>
              <input
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Q2 Renewal Outreach"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Voice Agent
              </label>
              <select
                value={form.agentId}
                onChange={(e) => setForm({ ...form, agentId: Number(e.target.value) })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Lead List
              </label>
              <select
                value={form.listId}
                onChange={(e) => setForm({ ...form, listId: Number(e.target.value) })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({l.validRows} leads)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Calling Window Start ({profile?.tenant.timezone || 'IST'})
              </label>
              <input
                type="time"
                value={form.callingWindowStart}
                onChange={(e) => setForm({ ...form, callingWindowStart: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Calling Window End ({profile?.tenant.timezone || 'IST'})
              </label>
              <input
                type="time"
                value={form.callingWindowEnd}
                onChange={(e) => setForm({ ...form, callingWindowEnd: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Scheduled Start (Optional)
              </label>
              <input
                type="datetime-local"
                value={form.scheduledStartLocal}
                onChange={(e) => setForm({ ...form, scheduledStartLocal: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Max Retries &amp; Backoff Gap (min)
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={0}
                  max={5}
                  value={form.maxRetries}
                  onChange={(e) => setForm({ ...form, maxRetries: Number(e.target.value) })}
                  className="w-20 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-mono text-[var(--text-primary)]"
                  title="Max retry attempts"
                />
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={form.retryIntervalMin}
                  onChange={(e) => setForm({ ...form, retryIntervalMin: Number(e.target.value) })}
                  className="w-24 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-mono text-[var(--text-primary)]"
                  title="Base retry backoff in minutes"
                />
                <select
                  value={form.retryBackoffType}
                  onChange={(e) => setForm({ ...form, retryBackoffType: e.target.value as 'exponential' | 'fixed' })}
                  className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
                >
                  <option value="exponential">Exponential</option>
                  <option value="fixed">Fixed Interval</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Concurrency Cap &amp; Caller ID
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={form.concurrencyCap}
                  onChange={(e) => setForm({ ...form, concurrencyCap: Number(e.target.value) })}
                  className="w-20 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs font-mono text-[var(--text-primary)]"
                />
                <input
                  value={form.callerId}
                  onChange={(e) => setForm({ ...form, callerId: e.target.value })}
                  className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Retryable Call Outcomes
              </label>
              <div className="flex flex-wrap gap-3 pt-1.5">
                {RETRY_STATUS_OPTS.map((st) => (
                  <label key={st.key} className="inline-flex items-center gap-1.5 text-xs text-[var(--text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.retryableStatuses.includes(st.key)}
                      onChange={() => toggleRetryStatus(st.key)}
                    />
                    <span>{st.label}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              Allowed Calling Days
            </label>
            <div className="flex flex-wrap gap-1.5">
              {ALL_DAYS.map((d) => {
                const active = form.callingDays.includes(d.key);
                return (
                  <button
                    key={d.key}
                    type="button"
                    onClick={() => toggleDay(d.key)}
                    className="rounded px-3 py-1.5 text-xs font-medium border transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--brand-primary)' : 'var(--bg-subtle)',
                      color: active ? '#FFFFFF' : 'var(--text-secondary)',
                      borderColor: active ? 'var(--brand-primary)' : 'var(--border-subtle)',
                    }}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-md border border-[var(--border-subtle)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-md px-4 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              Create Campaign
            </button>
          </div>
        </form>
      )}

      {/* Campaign List Table */}
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
        {loading ? (
          <div className="p-8 text-xs text-[var(--text-secondary)]">Loading campaigns...</div>
        ) : visibleCampaigns.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--text-secondary)]">
            No active campaigns found. Click New Campaign to begin{archivedCount > 0 ? ' or show archived campaigns.' : '.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Campaign</th>
                  <th className="px-4 py-2.5 font-medium">Agent &amp; List</th>
                  <th className="px-4 py-2.5 font-medium">Window, Days &amp; Retries</th>
                  <th className="px-4 py-2.5 font-medium">Progress</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium text-right">Controls</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {visibleCampaigns.map((c) => {
                  const isSel = selectedCampaignId === c.id;
                  const m = c.monitor;
                  return (
                    <tr
                      key={c.id}
                      onClick={() => {
                        setSelectedCampaignId(c.id);
                        setActiveMonitor(m || null);
                      }}
                      className={`cursor-pointer transition-colors ${
                        isSel ? 'bg-[var(--bg-subtle)]/80' : 'hover:bg-[var(--bg-subtle)]/40'
                      }`}
                    >
                      <td className="px-4 py-3">
                        <div className="font-medium text-[var(--text-primary)]">{c.name}</div>
                        <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                          Caller ID {c.callerId} · Epoch {c.controlEpoch}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-[var(--text-primary)]">{agentName(c.agentId)}</div>
                        <div className="text-[11px] text-[var(--text-secondary)]">{listName(c.listId)}</div>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                        <div>
                          {c.callingWindowStart}–{c.callingWindowEnd} · {(c.callingDaysJson || ['mon', 'tue', 'wed', 'thu', 'fri', 'sat']).join(',').toUpperCase()}
                        </div>
                        <div>
                          Cap {c.concurrencyCap} · {c.maxRetries} retries ({c.retryBackoffType || 'exponential'} {c.retryIntervalMin}m)
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums text-[11px] text-[var(--text-primary)]">
                        {m ? `${m.completed}/${m.totalLeads} done · ${m.dialed} dialled` : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <StatusLabel label={c.status} />
                      </td>
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        {canControl ? (
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={busyId === c.id}
                              onClick={() => void handleControl(c.id, c.status === 'paused' ? 'resume' : 'start', bypassWindowOnManualBatch)}
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
                            >
                              <Play className="h-3 w-3" />
                              <span>{c.status === 'paused' ? 'Resume' : 'Start'}</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyId === c.id}
                              onClick={() => void handleControl(c.id, 'pause')}
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
                            >
                              <Pause className="h-3 w-3" />
                              <span>Pause</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyId === c.id}
                              onClick={() => void handleControl(c.id, 'stop')}
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--status-danger-text)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
                            >
                              <Square className="h-3 w-3" />
                              <span>Stop</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyId === c.id}
                              onClick={() => void handleControl(c.id, 'run_batch', bypassWindowOnManualBatch)}
                              className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium text-white whitespace-nowrap"
                              style={{ backgroundColor: 'var(--brand-accent)' }}
                            >
                              <Zap className="h-3 w-3" />
                              <span>Dispatch Batch</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditCampaign(c)}
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--brand-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
                              title="Edit campaign configuration"
                            >
                              <Edit3 className="h-3 w-3" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmCampaign({
                                  campaign: c,
                                  conflict: null,
                                  busy: null,
                                  error: null,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-[var(--status-danger-text)] hover:bg-[var(--bg-subtle)]"
                              title="Archive or delete campaign"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-[var(--text-secondary)]">View only</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Live Campaign Monitor Workspace */}
      {selectedCampaign && activeMonitor && (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  Live Campaign Monitor — {selectedCampaign.name}
                </h2>
                <p className="text-[11px] text-[var(--text-secondary)]">
                  {activeMonitor.windowStatus.reason} · Queue Driver: {activeMonitor.queueRuntime.backend === 'bullmq' ? 'Redis BullMQ' : 'PostgreSQL Hybrid Queue'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              {canControl && (
                <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={bypassWindowOnManualBatch}
                    onChange={(e) => setBypassWindowOnManualBatch(e.target.checked)}
                  />
                  <span>Allow manual QA dispatch outside window</span>
                </label>
              )}
              <button
                type="button"
                onClick={() => void refreshMonitor(selectedCampaign.id)}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {[
              { label: 'Pending Leads', value: activeMonitor.pending },
              { label: 'Total Dialled', value: activeMonitor.dialed },
              { label: 'Connected', value: activeMonitor.connected },
              { label: 'Completed', value: activeMonitor.completed },
              { label: 'Retry Queue', value: activeMonitor.retryWaiting },
              { label: 'DLQ / Suppressed', value: `${activeMonitor.dlqCount} / ${activeMonitor.suppressed}` },
            ].map((kpi) => (
              <div key={kpi.label} className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5">
                <div className="text-[11px] text-[var(--text-secondary)]">{kpi.label}</div>
                <div className="mt-1 text-lg font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Disposition Live Counts */}
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 space-y-3">
              <div className="flex items-center justify-between text-xs font-semibold text-[var(--text-primary)]">
                <span>Live Disposition Breakdown</span>
                <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                  Follow-ups: {activeMonitor.followupStats.sentCount + activeMonitor.followupStats.deliveredCount} (Rs {activeMonitor.followupStats.totalCostInr.toFixed(2)})
                </span>
              </div>
              {Object.keys(activeMonitor.dispositionCounts).length === 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">No completed calls logged yet for this campaign.</p>
              ) : (
                <div className="space-y-2">
                  {Object.entries(activeMonitor.dispositionCounts).map(([disp, cnt]) => {
                    const pct = activeMonitor.dialed > 0 ? Math.round((cnt / activeMonitor.dialed) * 100) : 0;
                    return (
                      <div key={disp} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[var(--text-primary)] font-medium">{disp}</span>
                          <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                            {cnt} ({pct}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${pct}%`, backgroundColor: 'var(--brand-primary)' }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Dispatch Job Queue Trace */}
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 space-y-3">
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                Recent Queue Dispatch Attempts
              </div>
              {activeMonitor.recentJobs.length === 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">No queue attempts dispatched yet.</p>
              ) : (
                <div className="max-h-48 overflow-y-auto divide-y divide-[var(--border-subtle)] text-xs">
                  {activeMonitor.recentJobs.map((j) => (
                    <div key={j.id} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-mono text-[var(--text-primary)]">
                          Lead #{j.leadId} · Attempt {j.attemptNumber}/{j.maxAttempts}
                        </span>
                        {j.lastError && (
                          <div className="text-[11px] text-[var(--text-secondary)] truncate max-w-xs">
                            {j.lastError}
                          </div>
                        )}
                      </div>
                      <StatusLabel label={j.status} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      <EditDrawer
        open={Boolean(editDrawer)}
        onClose={() => setEditDrawer(null)}
        title={editDrawer ? `Edit Campaign — ${editDrawer.name}` : 'Edit Campaign'}
        subtitle="Update agent assignment, lead list, calling hours, retry policy, and concurrency limits."
        submitLabel="Save Campaign Changes"
        onSubmit={(e) => void handleSaveCampaignEdit(e)}
        saving={savingEdit}
        error={editError}
      >
        {editDrawer && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Campaign Name</label>
                <input
                  required
                  value={editDrawer.name}
                  onChange={(e) => setEditDrawer({ ...editDrawer, name: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Voice Agent</label>
                <select
                  value={editDrawer.agentId}
                  onChange={(e) => setEditDrawer({ ...editDrawer, agentId: Number(e.target.value) })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Lead List</label>
                <select
                  value={editDrawer.listId}
                  onChange={(e) => setEditDrawer({ ...editDrawer, listId: Number(e.target.value) })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
                >
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.validRows} leads)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Campaign Status</label>
                {editDrawer.wasRunning ? (
                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                    Currently running — use Pause or Stop controls to change status.
                  </div>
                ) : (
                  <select
                    value={editDrawer.status}
                    onChange={(e) =>
                      setEditDrawer({ ...editDrawer, status: e.target.value as 'draft' | 'paused' | 'stopped' | 'archived' })
                    }
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  >
                    <option value="draft">Draft</option>
                    <option value="paused">Paused</option>
                    <option value="stopped">Stopped</option>
                    <option value="archived">Archived</option>
                  </select>
                )}
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Caller ID</label>
                <input
                  required
                  value={editDrawer.callerId}
                  onChange={(e) => setEditDrawer({ ...editDrawer, callerId: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Window Start</label>
                <input
                  type="time"
                  value={editDrawer.callingWindowStart}
                  onChange={(e) => setEditDrawer({ ...editDrawer, callingWindowStart: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Window End</label>
                <input
                  type="time"
                  value={editDrawer.callingWindowEnd}
                  onChange={(e) => setEditDrawer({ ...editDrawer, callingWindowEnd: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Concurrency Cap</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={editDrawer.concurrencyCap}
                  onChange={(e) => setEditDrawer({ ...editDrawer, concurrencyCap: Number(e.target.value) })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Scheduled Start (Optional)</label>
                <input
                  type="datetime-local"
                  value={editDrawer.scheduledStartLocal}
                  onChange={(e) => setEditDrawer({ ...editDrawer, scheduledStartLocal: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Max Retries</label>
                <input
                  type="number"
                  min={0}
                  max={5}
                  value={editDrawer.maxRetries}
                  onChange={(e) => setEditDrawer({ ...editDrawer, maxRetries: Number(e.target.value) })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Retry Gap (min)</label>
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={editDrawer.retryIntervalMin}
                  onChange={(e) => setEditDrawer({ ...editDrawer, retryIntervalMin: Number(e.target.value) })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Backoff Strategy</label>
                <select
                  value={editDrawer.retryBackoffType}
                  onChange={(e) =>
                    setEditDrawer({ ...editDrawer, retryBackoffType: e.target.value as 'exponential' | 'fixed' })
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs"
                >
                  <option value="exponential">Exponential</option>
                  <option value="fixed">Fixed</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1.5">Allowed Calling Days</label>
              <div className="flex flex-wrap gap-1.5">
                {ALL_DAYS.map((d) => {
                  const active = editDrawer.callingDays.includes(d.key);
                  return (
                    <button
                      key={d.key}
                      type="button"
                      onClick={() => {
                        const exists = editDrawer.callingDays.includes(d.key);
                        if (exists && editDrawer.callingDays.length === 1) return;
                        setEditDrawer({
                          ...editDrawer,
                          callingDays: exists
                            ? editDrawer.callingDays.filter((x) => x !== d.key)
                            : [...editDrawer.callingDays, d.key],
                        });
                      }}
                      className="rounded px-2.5 py-1 text-[11px] font-medium border"
                      style={{
                        backgroundColor: active ? 'var(--brand-primary)' : 'var(--bg-subtle)',
                        color: active ? '#FFFFFF' : 'var(--text-secondary)',
                        borderColor: active ? 'var(--brand-primary)' : 'var(--border-subtle)',
                      }}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1.5">Retryable Call Outcomes</label>
              <div className="flex flex-wrap gap-3">
                {RETRY_STATUS_OPTS.map((st) => (
                  <label key={st.key} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editDrawer.retryableStatuses.includes(st.key)}
                      onChange={() => {
                        const exists = editDrawer.retryableStatuses.includes(st.key);
                        setEditDrawer({
                          ...editDrawer,
                          retryableStatuses: exists
                            ? editDrawer.retryableStatuses.filter((s) => s !== st.key)
                            : [...editDrawer.retryableStatuses, st.key],
                        });
                      }}
                    />
                    <span>{st.label}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}
      </EditDrawer>

      <ConfirmActionModal
        open={Boolean(confirmCampaign)}
        onClose={() => setConfirmCampaign(null)}
        title={confirmCampaign ? `Archive or Delete "${confirmCampaign.campaign.name}"` : 'Archive or Delete Campaign'}
        description="Archiving halts queued dialing jobs and hides the campaign from active lists while keeping call records and analytics intact."
        archiveLabel="Archive Campaign"
        confirmDeleteLabel="Delete Permanently"
        canArchive={confirmCampaign?.campaign.status !== 'archived'}
        allowDelete={confirmCampaign?.campaign.status !== 'running'}
        dependencyWarning={confirmCampaign?.conflict || null}
        busyAction={confirmCampaign?.busy || null}
        error={confirmCampaign?.error || null}
        onArchive={() => void executeCampaignArchiveOrDelete('archive')}
        onConfirmDelete={() => void executeCampaignArchiveOrDelete('delete')}
      />
    </div>
  );
};
