import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownLeft,
  ArrowUp,
  ArrowUpRight,
  Bot,
  Braces,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileAudio,
  History as HistoryIcon,
  Maximize2,
  MessageSquare,
  Mic,
  Minimize2,
  Pause,
  Phone,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { SemanticTone, StatusLabel } from '../components/StatusBadge.tsx';
import { EditDrawer } from '../components/EditDrawer.tsx';
import { formatDateDdMmmYyyy, formatDuration, formatTimeIst } from '../../shared/formatters.ts';

interface CallRow {
  id: number;
  campaignId: number | null;
  campaignName: string;
  agentId: number;
  agentName: string;
  channel: 'telephony' | 'webrtc' | 'chat';
  source: string;
  shareLinkLabel?: string | null;
  testerRating?: number | null;
  direction: string;
  leadName: string;
  phoneDisplay: string;
  status: string;
  disposition: string;
  providerDisposition?: string | null;
  dispositionReason?: string | null;
  escalated: boolean;
  manualOverride: boolean;
  durationSec: number;
  billableSec: number;
  extractedVarsJson: Record<string, unknown>;
  summary: string;
  isTestCall: boolean;
  tenantChargeInr: string | null;
  gstInr: string | null;
  startedAt: string;
}

interface ChatMessageRow {
  id: number;
  callId: number;
  channel: string;
  recipientMasked: string;
  renderedBody: string;
  status: string;
  costInr: string | null;
  createdAt: string;
}

interface CallHistoryItem {
  id: number;
  direction: string;
  status: string;
  disposition: string;
  durationSec: number;
  leadName: string;
  startedAt: string;
  isTestCall: boolean;
}

interface CallDetail {
  id: number;
  campaignName: string;
  agentId: number;
  agentName: string;
  channel: 'telephony' | 'webrtc' | 'chat';
  source: string;
  direction: string;
  leadName: string;
  phoneDisplay: string;
  status: string;
  disposition: string;
  providerDisposition?: string | null;
  dispositionReason?: string | null;
  escalated: boolean;
  summary: string;
  manualOverride: boolean;
  durationSec: number;
  billableSec: number;
  isTestCall: boolean;
  extractedVarsJson: Record<string, unknown>;
  transcript: Array<{ speaker: string; text: string; atSec: number }> | null;
  hasRecordingAccess: boolean;
  recordingAvailable: boolean;
  hasEncryptedArchive: boolean;
  startedAt: string;
  tenantChargeInr: string | null;
  gstInr: string | null;
  history: CallHistoryItem[];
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
  | 'customer'
  | 'campaign'
  | 'agent'
  | 'started_at'
  | 'duration'
  | 'direction'
  | 'disposition'
  | 'escalated'
  | 'charge';

const CALL_COLUMNS: Array<{ key: CallColumnKey; label: string; defaultVisible: boolean }> = [
  { key: 'call_id', label: 'Sr / Call ID', defaultVisible: true },
  { key: 'customer', label: 'Customer', defaultVisible: true },
  { key: 'campaign', label: 'Campaign', defaultVisible: true },
  { key: 'agent', label: 'Agent', defaultVisible: false },
  { key: 'started_at', label: 'Date & Time', defaultVisible: true },
  { key: 'duration', label: 'Duration', defaultVisible: true },
  { key: 'direction', label: 'Direction', defaultVisible: true },
  { key: 'disposition', label: 'Disposition', defaultVisible: true },
  { key: 'escalated', label: 'Escalated', defaultVisible: true },
  { key: 'charge', label: 'Charge (INR)', defaultVisible: false },
];

export const CallsDispositionsView: React.FC = () => {
  const { apiFetch, profile, activeTenantOverrideId, getAuthToken } = useAuth();
  const [subTab, setSubTab] = useState<'telephony' | 'webrtc' | 'chat' | 'rules'>('telephony');
  const [calls, setCalls] = useState<CallRow[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessageRow[]>([]);
  const [channelCounts, setChannelCounts] = useState<{ telephony: number; webrtc: number; chat: number }>({
    telephony: 0,
    webrtc: 0,
    chat: 0,
  });
  const [totalCalls, setTotalCalls] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Call filters & popover
  const [searchQuery, setSearchQuery] = useState('');
  const [agentFilter, setAgentFilter] = useState('');
  const [campaignFilter, setCampaignFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [dispositionFilter, setDispositionFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [directionFilter, setDirectionFilter] = useState('');
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [filterOptions, setFilterOptions] = useState<{
    agents: Array<{ id: number; name: string }>;
    campaigns: Array<{ id: number; name: string }>;
    dispositions: string[];
  }>({ agents: [], campaigns: [], dispositions: [] });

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

  // Slide-over Call Detail Drawer state
  const [selectedCall, setSelectedCall] = useState<CallDetail | null>(null);
  const [drawerTab, setDrawerTab] = useState<'record' | 'analysis' | 'variables' | 'history'>('record');
  const [drawerExpanded, setDrawerExpanded] = useState(false);
  const [transcriptSearch, setTranscriptSearch] = useState('');
  const [copiedTranscript, setCopiedTranscript] = useState(false);
  const [showRawVarsJson, setShowRawVarsJson] = useState(false);
  const [overrideVal, setOverrideVal] = useState('');

  // Custom Audio Player state
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null);
  const [recordingExpiresAt, setRecordingExpiresAt] = useState<string | null>(null);
  const [recordingLoading, setRecordingLoading] = useState(false);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [audioCurrentTime, setAudioCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<1 | 1.25 | 1.5 | 2>(1);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const transcriptSearchRef = useRef<HTMLInputElement | null>(null);

  // Call detail editable notes / variables
  const [editCallNotesOpen, setEditCallNotesOpen] = useState(false);
  const [callEditLeadName, setCallEditLeadName] = useState('');
  const [callEditReason, setCallEditReason] = useState('');
  const [callEditVarsJson, setCallEditVarsJson] = useState('{}');
  const [savingCallNotes, setSavingCallNotes] = useState(false);
  const [callNotesErr, setCallNotesErr] = useState<string | null>(null);

  // Status manager & Edit Drawer state
  const [newStatusName, setNewStatusName] = useState('');
  const [newStatusTone, setNewStatusTone] = useState<SemanticTone>('neutral');
  const [newStatusFallback, setNewStatusFallback] = useState(false);
  const [editStatusDrawer, setEditStatusDrawer] = useState<{
    id: number;
    name: string;
    tone: SemanticTone;
    isFallback: boolean;
  } | null>(null);
  const [savingStatusEdit, setSavingStatusEdit] = useState(false);
  const [statusEditErr, setStatusEditErr] = useState<string | null>(null);

  // Edit Rule Drawer state
  const [editRuleDrawer, setEditRuleDrawer] = useState<{
    id: number;
    name: string;
    priority: number;
    targetDisposition: string;
    callStatusMatch: 'any' | 'completed' | 'busy' | 'no_answer' | 'failed';
    signalMatch: 'none' | 'dnd_opt_out' | 'wrong_number' | 'busy_no_answer';
    aiOutcomeMatch: string;
    minDurationSec: number;
    maxDurationSec: string;
    keywords: string;
    extractedFieldKey: string;
    extractedFieldOp: 'equals' | 'contains' | 'exists' | 'gt' | 'lt';
    extractedFieldValue: string;
    active: boolean;
  } | null>(null);
  const [savingRuleEdit, setSavingRuleEdit] = useState(false);
  const [ruleEditErr, setRuleEditErr] = useState<string | null>(null);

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

  const load = async (targetPage = page, targetPageSize = pageSize) => {
    const activeChannel = subTab === 'rules' ? 'telephony' : subTab;
    const qs = new URLSearchParams();
    qs.set('channel', activeChannel);
    qs.set('unmask', unmask && canUnmask ? 'true' : 'false');
    qs.set('page', String(targetPage));
    qs.set('pageSize', String(targetPageSize));
    if (searchQuery.trim()) qs.set('q', searchQuery.trim());
    if (agentFilter) qs.set('agentId', agentFilter);
    if (campaignFilter) qs.set('campaignId', campaignFilter);
    if (dateFrom) qs.set('dateFrom', dateFrom);
    if (dateTo) qs.set('dateTo', dateTo);
    if (dispositionFilter) qs.set('disposition', dispositionFilter);
    if (statusFilter) qs.set('status', statusFilter);
    if (directionFilter) qs.set('direction', directionFilter);

    const [cRes, dRes] = await Promise.all([
      apiFetch<{
        calls: CallRow[];
        chatMessages?: ChatMessageRow[];
        channelCounts?: { telephony: number; webrtc: number; chat: number };
        total: number;
        page: number;
        totalPages: number;
        filterOptions?: {
          agents?: Array<{ id: number; name: string }>;
          campaigns: Array<{ id: number; name: string }>;
          dispositions: string[];
        };
      }>(`/api/calls?${qs.toString()}`),
      apiFetch<DispositionsPayload>('/api/dispositions'),
    ]);
    setCalls(cRes.calls);
    setChatMessages(cRes.chatMessages || []);
    if (cRes.channelCounts) setChannelCounts(cRes.channelCounts);
    setTotalCalls(cRes.total ?? cRes.calls.length);
    setPage(cRes.page || targetPage);
    setTotalPages(cRes.totalPages || 1);
    if (cRes.filterOptions) {
      setFilterOptions({
        agents: cRes.filterOptions.agents || [],
        campaigns: cRes.filterOptions.campaigns || [],
        dispositions: cRes.filterOptions.dispositions || [],
      });
    }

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
    void load(1, pageSize);
  }, [
    unmask,
    profile?.tenant.id,
    subTab,
    pageSize,
    agentFilter,
    campaignFilter,
    dateFrom,
    dateTo,
    dispositionFilter,
    statusFilter,
    directionFilter,
  ]);

  useEffect(() => {
    return () => {
      if (recordingUrl && recordingUrl.startsWith('blob:')) URL.revokeObjectURL(recordingUrl);
      if (pollTimerRef.current) window.clearTimeout(pollTimerRef.current);
    };
  }, [recordingUrl]);

  // Keyboard shortcut '/' to focus transcript search inside open drawer
  useEffect(() => {
    if (!selectedCall) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      if (ev.key === '/' && !inInput) {
        ev.preventDefault();
        setDrawerTab('record');
        window.setTimeout(() => transcriptSearchRef.current?.focus(), 20);
      } else if (ev.key === 'Escape') {
        closeDrawer();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedCall]);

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
    if (audioElRef.current) {
      audioElRef.current.pause();
    }
    if (recordingUrl && recordingUrl.startsWith('blob:')) {
      URL.revokeObjectURL(recordingUrl);
    }
    setRecordingUrl(null);
    setRecordingExpiresAt(null);
    setRecordingError(null);
    setIsPlaying(false);
    setAudioCurrentTime(0);
    setAudioDuration(0);
    setSelectedCall(null);
  };

  const fetchRecordingStream = async (callId: number): Promise<string | null> => {
    setRecordingLoading(true);
    setRecordingError(null);
    try {
      const signed = await apiFetch<{ url: string; expiresAt: string; ttlSeconds: number }>(
        `/api/calls/${callId}/recording-url`
      );
      setRecordingUrl(signed.url);
      setRecordingExpiresAt(signed.expiresAt);
      return signed.url;
    } catch (signedErr) {
      try {
        const tok = await getAuthToken();
        const headers: Record<string, string> = { Authorization: `Bearer ${tok}` };
        if (activeTenantOverrideId) {
          headers['X-Active-Tenant-Id'] = String(activeTenantOverrideId);
        }
        const res = await fetch(`/api/calls/${callId}/recording`, { headers });
        if (!res.ok) {
          const body = await res.json().catch(() => ({ error: 'Recording unavailable' }));
          throw new Error(body.error || 'Recording unavailable');
        }
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        setRecordingUrl(blobUrl);
        setRecordingExpiresAt(null);
        return blobUrl;
      } catch (err) {
        setRecordingError(
          err instanceof Error
            ? err.message
            : signedErr instanceof Error
            ? signedErr.message
            : 'Unable to stream recording'
        );
        return null;
      }
    } finally {
      setRecordingLoading(false);
    }
  };

  const openDrawer = async (id: number, targetTab: 'record' | 'analysis' | 'variables' | 'history' = 'record') => {
    if (audioElRef.current) {
      audioElRef.current.pause();
    }
    if (recordingUrl && recordingUrl.startsWith('blob:')) {
      URL.revokeObjectURL(recordingUrl);
    }
    setRecordingUrl(null);
    setRecordingExpiresAt(null);
    setRecordingError(null);
    setIsPlaying(false);
    setAudioCurrentTime(0);
    setAudioDuration(0);
    setTranscriptSearch('');
    setCopiedTranscript(false);
    setShowRawVarsJson(false);
    setEditCallNotesOpen(false);
    setCallNotesErr(null);
    setDrawerTab(targetTab);

    const res = await apiFetch<{ call: CallDetail }>(`/api/calls/${id}`);
    setSelectedCall(res.call);
    setOverrideVal(res.call.disposition);
    setCallEditLeadName(res.call.leadName);
    setCallEditReason(res.call.dispositionReason || '');
    setCallEditVarsJson(JSON.stringify(res.call.extractedVarsJson || {}, null, 2));

    if (res.call.hasRecordingAccess && res.call.recordingAvailable) {
      void fetchRecordingStream(res.call.id);
    }
  };

  const handleTogglePlay = async () => {
    if (!selectedCall) return;
    let url = recordingUrl;
    if (!url) {
      url = await fetchRecordingStream(selectedCall.id);
    }
    const audio = audioElRef.current;
    if (!audio || !url) return;
    if (audio.paused) {
      audio.playbackRate = playbackRate;
      await audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  };

  const handleCyclePlaybackRate = () => {
    const order: Array<1 | 1.25 | 1.5 | 2> = [1, 1.25, 1.5, 2];
    const next = order[(order.indexOf(playbackRate) + 1) % order.length];
    setPlaybackRate(next);
    if (audioElRef.current) {
      audioElRef.current.playbackRate = next;
    }
  };

  const handleDownloadRecording = async () => {
    if (!selectedCall) return;
    const url = recordingUrl || (await fetchRecordingStream(selectedCall.id));
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = `call-fc-${selectedCall.id}.wav`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleCopyTranscript = async () => {
    if (!selectedCall?.transcript) return;
    const formatted = selectedCall.transcript
      .map((t) => `[${formatDuration(t.atSec)}] ${t.speaker.toUpperCase()}: ${t.text}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(formatted);
      setCopiedTranscript(true);
      window.setTimeout(() => setCopiedTranscript(false), 1800);
    } catch {
      // Ignore clipboard permission failure
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'ID',
      'Channel',
      'Customer',
      'Phone',
      'Agent',
      'Campaign',
      'Started At',
      'Duration (s)',
      'Direction',
      'Disposition',
      'Escalated',
      'Test Call',
    ];
    const escapeCsv = (val: unknown) => {
      const s = String(val ?? '');
      return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rowsCsv = calls.map((c) =>
      [
        `FC-${c.id}`,
        c.channel,
        c.leadName,
        c.phoneDisplay,
        c.agentName,
        c.campaignName,
        `${formatDateDdMmmYyyy(c.startedAt, tz)} ${formatTimeIst(c.startedAt, tz)}`,
        c.durationSec,
        c.direction,
        c.disposition,
        c.escalated ? 'Yes' : 'No',
        c.isTestCall ? 'Yes' : 'No',
      ]
        .map(escapeCsv)
        .join(',')
    );
    const csv = [headers.join(','), ...rowsCsv].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `call-records-${subTab}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleSaveCallDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCall) return;
    setCallNotesErr(null);
    let parsedVars: Record<string, unknown> = {};
    try {
      const candidate = JSON.parse(callEditVarsJson || '{}');
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        parsedVars = candidate as Record<string, unknown>;
      } else {
        throw new Error('Extracted variables must be a JSON object.');
      }
    } catch (err) {
      setCallNotesErr(err instanceof Error ? err.message : 'Invalid JSON format in extracted variables.');
      return;
    }

    setSavingCallNotes(true);
    try {
      await apiFetch(`/api/calls/${selectedCall.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          leadName: callEditLeadName.trim(),
          dispositionReason: callEditReason.trim(),
          extractedVars: parsedVars,
        }),
      });
      setEditCallNotesOpen(false);
      await openDrawer(selectedCall.id, drawerTab);
      await load(page);
    } catch (err) {
      setCallNotesErr(err instanceof Error ? err.message : 'Unable to save call details.');
    } finally {
      setSavingCallNotes(false);
    }
  };

  const handleLoadRecording = async () => {
    if (!selectedCall) return;
    await fetchRecordingStream(selectedCall.id);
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

  const openEditStatusDrawer = (st: TenantDispositionStatus) => {
    setStatusEditErr(null);
    setEditStatusDrawer({
      id: st.id,
      name: st.name,
      tone: st.tone,
      isFallback: st.isFallback,
    });
  };

  const handleSaveStatusEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editStatusDrawer) return;
    setSavingStatusEdit(true);
    setStatusEditErr(null);
    try {
      const res = await apiFetch<{ reclassJob: ReclassJob }>(`/api/dispositions/statuses/${editStatusDrawer.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editStatusDrawer.name.trim(),
          tone: editStatusDrawer.tone,
          isFallback: editStatusDrawer.isFallback,
        }),
      });
      setEditStatusDrawer(null);
      trackReclassJob(res.reclassJob);
      await load(page);
    } catch (err) {
      setStatusEditErr(err instanceof Error ? err.message : 'Unable to save status changes.');
    } finally {
      setSavingStatusEdit(false);
    }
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

  const openEditRuleDrawer = (r: DispositionRule) => {
    setRuleEditErr(null);
    setEditRuleDrawer({
      id: r.id,
      name: r.name,
      priority: r.priority,
      targetDisposition: r.targetDisposition,
      callStatusMatch: (r.callStatusMatch as 'any' | 'completed' | 'busy' | 'no_answer' | 'failed') || 'any',
      signalMatch: (r.signalMatch as 'none' | 'dnd_opt_out' | 'wrong_number' | 'busy_no_answer') || 'none',
      aiOutcomeMatch: r.aiOutcomeMatch || '',
      minDurationSec: r.minDurationSec || 0,
      maxDurationSec: r.maxDurationSec !== null && r.maxDurationSec !== undefined ? String(r.maxDurationSec) : '',
      keywords: (r.keywordsJson || []).join(', '),
      extractedFieldKey: r.extractedFieldKey || '',
      extractedFieldOp: (r.extractedFieldOp as 'equals' | 'contains' | 'exists' | 'gt' | 'lt') || 'equals',
      extractedFieldValue: r.extractedFieldValue || '',
      active: r.active,
    });
  };

  const handleSaveRuleEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editRuleDrawer) return;
    setSavingRuleEdit(true);
    setRuleEditErr(null);
    try {
      const res = await apiFetch<{ reclassJob: ReclassJob }>(`/api/dispositions/${editRuleDrawer.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editRuleDrawer.name.trim(),
          priority: Number(editRuleDrawer.priority) || 1,
          targetDisposition: editRuleDrawer.targetDisposition,
          callStatusMatch: editRuleDrawer.callStatusMatch,
          signalMatch: editRuleDrawer.signalMatch,
          aiOutcomeMatch: editRuleDrawer.aiOutcomeMatch.trim(),
          minDurationSec: Number(editRuleDrawer.minDurationSec) || 0,
          maxDurationSec: editRuleDrawer.maxDurationSec !== '' ? Number(editRuleDrawer.maxDurationSec) : null,
          keywords: editRuleDrawer.keywords
            .split(',')
            .map((k) => k.trim())
            .filter(Boolean),
          extractedFieldKey: editRuleDrawer.extractedFieldKey.trim(),
          extractedFieldOp: editRuleDrawer.extractedFieldOp,
          extractedFieldValue: editRuleDrawer.extractedFieldValue.trim(),
          active: editRuleDrawer.active,
        }),
      });
      setEditRuleDrawer(null);
      trackReclassJob(res.reclassJob);
      await load(page);
    } catch (err) {
      setRuleEditErr(err instanceof Error ? err.message : 'Unable to save disposition rule.');
    } finally {
      setSavingRuleEdit(false);
    }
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
  const currentCallIndex = selectedCall ? calls.findIndex((c) => c.id === selectedCall.id) : -1;

  const transcriptMatchCount = useMemo(() => {
    const q = transcriptSearch.trim().toLowerCase();
    if (!q || !selectedCall?.transcript) return 0;
    return selectedCall.transcript.filter((t) => t.text.toLowerCase().includes(q)).length;
  }, [transcriptSearch, selectedCall?.transcript]);

  const highlightSearchText = (text: string) => {
    const q = transcriptSearch.trim();
    if (!q) return text;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(${escaped})`, 'gi');
    const parts = text.split(regex);
    return parts.map((part, i) =>
      part.toLowerCase() === q.toLowerCase() ? (
        <mark
          key={i}
          className="rounded px-0.5"
          style={{ backgroundColor: 'var(--status-warning-bg)', color: 'var(--status-warning-text)' }}
        >
          {part}
        </mark>
      ) : (
        <React.Fragment key={i}>{part}</React.Fragment>
      )
    );
  };

  return (
    <div className="space-y-5">
      {/* Header + Inline Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Call Records
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            Inspect telephony, WebRTC share-link tests, and chat interactions alongside ordered disposition rules
          </p>
        </div>

        {subTab !== 'rules' && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
              aria-label="Filter by agent"
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="">All agents</option>
              {filterOptions.agents.map((a) => (
                <option key={a.id} value={String(a.id)}>
                  {a.name}
                </option>
              ))}
            </select>

            <select
              value={campaignFilter}
              onChange={(e) => setCampaignFilter(e.target.value)}
              aria-label="Filter by campaign"
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
            >
              <option value="">All campaigns</option>
              {filterOptions.campaigns.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                aria-label="Start date"
                className="bg-transparent text-xs text-[var(--text-primary)] outline-none w-[112px]"
              />
              <span className="text-[var(--text-secondary)]">-</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                aria-label="End date"
                className="bg-transparent text-xs text-[var(--text-primary)] outline-none w-[112px]"
              />
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => setMoreFiltersOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap shrink-0"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" style={{ color: 'var(--brand-primary)' }} />
                <span>More</span>
              </button>
              {moreFiltersOpen && (
                <div className="absolute right-0 z-30 mt-1.5 w-64 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 shadow-lg space-y-3 text-xs">
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                    <span className="font-semibold text-[var(--text-primary)]">Filters &amp; Columns</span>
                    <button
                      type="button"
                      onClick={() => {
                        setAgentFilter('');
                        setCampaignFilter('');
                        setDateFrom('');
                        setDateTo('');
                        setDispositionFilter('');
                        setStatusFilter('');
                        setDirectionFilter('');
                        setSearchQuery('');
                      }}
                      className="text-[11px] font-medium hover:underline"
                      style={{ color: 'var(--brand-primary)' }}
                    >
                      Reset all
                    </button>
                  </div>

                  <div className="space-y-2">
                    <select
                      value={dispositionFilter}
                      onChange={(e) => setDispositionFilter(e.target.value)}
                      className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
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
                      className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
                    >
                      <option value="">All Statuses</option>
                      <option value="completed">completed</option>
                      <option value="in_progress">in_progress</option>
                      <option value="busy">busy</option>
                      <option value="no_answer">no_answer</option>
                      <option value="failed">failed</option>
                    </select>
                    {subTab === 'telephony' && (
                      <select
                        value={directionFilter}
                        onChange={(e) => setDirectionFilter(e.target.value)}
                        className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
                      >
                        <option value="">All Directions</option>
                        <option value="outbound">outbound</option>
                        <option value="inbound">inbound</option>
                      </select>
                    )}
                  </div>

                  {canUnmask && (
                    <button
                      type="button"
                      onClick={() => setUnmask((u) => !u)}
                      className="w-full inline-flex items-center justify-between rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)]"
                    >
                      <span>{unmask ? 'Mask Phone Numbers' : 'Unmask Phone Numbers'}</span>
                      {unmask ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  )}

                  {subTab === 'telephony' && (
                    <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2">
                      <div className="text-[11px] font-semibold text-[var(--text-secondary)]">
                        Telephony Columns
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
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void load(1);
              }}
              className="relative"
            >
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-secondary)]" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search records..."
                className="w-44 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-3 py-1.5 text-xs text-[var(--text-primary)]"
              />
            </form>

            <button
              type="button"
              onClick={handleExportCsv}
              title="Export current view as CSV"
              className="inline-flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Channel & Rules Sub-Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-6 border-b border-[var(--border-subtle)] text-xs font-medium">
        {[
          { id: 'telephony', label: `Telephony (${channelCounts.telephony})`, icon: Phone },
          { id: 'webrtc', label: `WebRTC (${channelCounts.webrtc})`, icon: Mic },
          { id: 'chat', label: `Chat (${channelCounts.chat})`, icon: MessageSquare },
          { id: 'rules', label: 'Dispositions & Ordered Rules', icon: null },
        ].map((tab) => {
          const active = subTab === tab.id;
          const IconComp = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as typeof subTab)}
              className="inline-flex items-center gap-1.5 pb-2.5 transition-colors whitespace-nowrap shrink-0"
              style={{
                color: active ? 'var(--brand-primary)' : 'var(--text-secondary)',
                borderBottom: active ? '2px solid var(--brand-primary)' : '2px solid transparent',
              }}
            >
              {IconComp && <IconComp className="h-3.5 w-3.5" />}
              <span>{tab.label}</span>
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

      {/* Telephony Table */}
      {subTab === 'telephony' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    {visibleCols.call_id && <th className="px-4 py-2.5 font-medium">SR.</th>}
                    {visibleCols.customer && <th className="px-4 py-2.5 font-medium">CUSTOMER</th>}
                    {visibleCols.campaign && <th className="px-4 py-2.5 font-medium">CAMPAIGN</th>}
                    {visibleCols.agent && <th className="px-4 py-2.5 font-medium">AGENT</th>}
                    {visibleCols.started_at && <th className="px-4 py-2.5 font-medium">DATE &amp; TIME</th>}
                    {visibleCols.duration && <th className="px-4 py-2.5 font-medium">DURATION</th>}
                    {visibleCols.direction && <th className="px-4 py-2.5 font-medium">DIRECTION</th>}
                    {visibleCols.disposition && <th className="px-4 py-2.5 font-medium">DISPOSITION</th>}
                    {visibleCols.escalated && <th className="px-4 py-2.5 font-medium">ESCALATED</th>}
                    {visibleCols.charge && <th className="px-4 py-2.5 font-medium text-right">CHARGE (INR)</th>}
                    <th className="px-4 py-2.5 font-medium text-right">ACTIONS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {calls.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-10 text-center text-xs text-[var(--text-secondary)]">
                        No telephony calls matched the current search or filter criteria.
                      </td>
                    </tr>
                  ) : (
                    calls.map((c, idx) => (
                      <tr
                        key={c.id}
                        onClick={() => void openDrawer(c.id)}
                        className="cursor-pointer hover:bg-[var(--bg-subtle)]/60 transition-colors"
                      >
                        {visibleCols.call_id && (
                          <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
                            {(page - 1) * pageSize + idx + 1}
                          </td>
                        )}
                        {visibleCols.customer && (
                          <td className="px-4 py-2.5">
                            <div className="font-mono tabular-nums font-medium text-[var(--text-primary)]">
                              {c.phoneDisplay}
                            </div>
                            <div className="text-[11px] text-[var(--text-secondary)]">{c.leadName}</div>
                          </td>
                        )}
                        {visibleCols.campaign && (
                          <td className="px-4 py-2.5 text-[var(--text-primary)]">{c.campaignName || '—'}</td>
                        )}
                        {visibleCols.agent && (
                          <td className="px-4 py-2.5 text-[var(--text-secondary)]">{c.agentName}</td>
                        )}
                        {visibleCols.started_at && (
                          <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-primary)] whitespace-nowrap">
                            {formatDateDdMmmYyyy(c.startedAt, tz)}, {formatTimeIst(c.startedAt, tz)}
                          </td>
                        )}
                        {visibleCols.duration && (
                          <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-primary)]">
                            {formatDuration(c.durationSec)}
                          </td>
                        )}
                        {visibleCols.direction && (
                          <td className="px-4 py-2.5">
                            <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                              {c.direction === 'inbound' ? (
                                <ArrowDownLeft className="h-3.5 w-3.5" style={{ color: 'var(--brand-accent)' }} />
                              ) : (
                                <ArrowUpRight className="h-3.5 w-3.5" style={{ color: 'var(--brand-primary)' }} />
                              )}
                              <span>{c.direction}</span>
                            </span>
                          </td>
                        )}
                        {visibleCols.disposition && (
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-1.5">
                              <StatusLabel label={c.disposition} />
                              {c.manualOverride && (
                                <span className="text-[11px] font-medium text-[var(--text-secondary)]">Lock</span>
                              )}
                            </div>
                          </td>
                        )}
                        {visibleCols.escalated && (
                          <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                            {c.escalated ? 'Yes' : 'No'}
                          </td>
                        )}
                        {visibleCols.charge && (
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-primary)]">
                            {c.tenantChargeInr !== null ? `Rs ${Number(c.tenantChargeInr).toFixed(2)}` : '—'}
                          </td>
                        )}
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void openDrawer(c.id);
                            }}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[var(--brand-primary)] hover:bg-[var(--bg-subtle)]"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Inspect</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-4 py-3 text-xs">
              <div className="flex items-center gap-3">
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  aria-label="Entries per page"
                  className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)]"
                >
                  <option value={15}>15 Entries</option>
                  <option value={20}>20 Entries</option>
                  <option value={50}>50 Entries</option>
                </select>
                <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                  Page {page} of {totalPages}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                  {totalCalls.toLocaleString('en-IN')} records
                </span>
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

      {/* WebRTC / Share-Link Calls Table */}
      {subTab === 'webrtc' && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">SR.</th>
                    <th className="px-4 py-2.5 font-medium">TESTER / CALLER</th>
                    <th className="px-4 py-2.5 font-medium">AGENT</th>
                    <th className="px-4 py-2.5 font-medium">LINK / SOURCE</th>
                    <th className="px-4 py-2.5 font-medium">DATE &amp; TIME</th>
                    <th className="px-4 py-2.5 font-medium">DURATION</th>
                    <th className="px-4 py-2.5 font-medium">STATUS</th>
                    <th className="px-4 py-2.5 font-medium">FEEDBACK</th>
                    <th className="px-4 py-2.5 font-medium text-right">ACTIONS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {calls.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-xs text-[var(--text-secondary)]">
                        No WebRTC or share-link test calls recorded yet. Calls placed from shareable links or live browser tests appear here automatically.
                      </td>
                    </tr>
                  ) : (
                    calls.map((c, idx) => (
                      <tr
                        key={c.id}
                        onClick={() => void openDrawer(c.id)}
                        className="cursor-pointer hover:bg-[var(--bg-subtle)]/60 transition-colors"
                      >
                        <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-secondary)]">
                          {(page - 1) * pageSize + idx + 1}
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-[var(--text-primary)]">{c.leadName}</div>
                          <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                            FC-{c.id} · Non-billable
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-[var(--text-primary)]">{c.agentName}</td>
                        <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                          {c.shareLinkLabel || (c.source === 'public_share_link' ? 'Shareable Web Link' : 'Browser Test')}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-primary)] whitespace-nowrap">
                          {formatDateDdMmmYyyy(c.startedAt, tz)}, {formatTimeIst(c.startedAt, tz)}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-primary)]">
                          {formatDuration(c.durationSec)}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusLabel label={c.status === 'in_progress' ? 'In Progress' : c.disposition} />
                        </td>
                        <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                          {c.testerRating ? (
                            <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[var(--text-primary)]">
                              <Star className="h-3.5 w-3.5" style={{ color: 'var(--status-warning-text)' }} fill="currentColor" />
                              <span>{c.testerRating}/5</span>
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void openDrawer(c.id);
                            }}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[var(--brand-primary)] hover:bg-[var(--bg-subtle)]"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Inspect</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-4 py-3 text-xs">
              <div className="flex items-center gap-3">
                <select
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value))}
                  aria-label="Entries per page"
                  className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)]"
                >
                  <option value={15}>15 Entries</option>
                  <option value={20}>20 Entries</option>
                  <option value={50}>50 Entries</option>
                </select>
                <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                  Page {page} of {totalPages}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                  {totalCalls.toLocaleString('en-IN')} WebRTC record(s)
                </span>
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

      {/* Chat & Follow-up Messaging Records Tab */}
      {subTab === 'chat' && (
        <div className="space-y-4">
          {calls.length > 0 && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-4 py-2.5 text-xs font-semibold text-[var(--text-primary)]">
                Saved Agent Chat Simulations ({calls.length})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="px-4 py-2 font-medium">SR.</th>
                      <th className="px-4 py-2 font-medium">TESTER</th>
                      <th className="px-4 py-2 font-medium">AGENT</th>
                      <th className="px-4 py-2 font-medium">DATE &amp; TIME</th>
                      <th className="px-4 py-2 font-medium">DISPOSITION</th>
                      <th className="px-4 py-2 font-medium text-right">ACTIONS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {calls.map((c, idx) => (
                      <tr
                        key={c.id}
                        onClick={() => void openDrawer(c.id)}
                        className="cursor-pointer hover:bg-[var(--bg-subtle)]/60 transition-colors"
                      >
                        <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-secondary)]">
                          {idx + 1}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-[var(--text-primary)]">{c.leadName}</td>
                        <td className="px-4 py-2.5 text-[var(--text-primary)]">{c.agentName}</td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
                          {formatDateDdMmmYyyy(c.startedAt, tz)}, {formatTimeIst(c.startedAt, tz)}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusLabel label={c.disposition} />
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void openDrawer(c.id);
                            }}
                            className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[var(--brand-primary)] hover:bg-[var(--bg-subtle)]"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Inspect</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="border-b border-[var(--border-subtle)] px-4 py-2.5 text-xs font-semibold text-[var(--text-primary)]">
              WhatsApp &amp; SMS Follow-up Chat Dispatches ({chatMessages.length})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">CHANNEL</th>
                    <th className="px-4 py-2.5 font-medium">CUSTOMER</th>
                    <th className="px-4 py-2.5 font-medium">CALL REF</th>
                    <th className="px-4 py-2.5 font-medium">MESSAGE PREVIEW</th>
                    <th className="px-4 py-2.5 font-medium">STATUS</th>
                    <th className="px-4 py-2.5 font-medium text-right">DATE &amp; TIME</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {chatMessages.length === 0 && calls.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-xs text-[var(--text-secondary)]">
                        No chat simulations or automated WhatsApp/SMS follow-up dispatches recorded yet.
                      </td>
                    </tr>
                  ) : chatMessages.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-6 text-center text-xs text-[var(--text-secondary)]">
                        No WhatsApp or SMS follow-up messages dispatched yet.
                      </td>
                    </tr>
                  ) : (
                    chatMessages.map((m) => (
                      <tr
                        key={m.id}
                        onClick={() => void openDrawer(m.callId)}
                        className="cursor-pointer hover:bg-[var(--bg-subtle)]/60 transition-colors"
                      >
                        <td className="px-4 py-2.5 uppercase font-mono text-[11px] text-[var(--text-primary)]">
                          {m.channel}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-primary)]">
                          {m.recipientMasked}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[var(--brand-primary)]">
                          FC-{m.callId}
                        </td>
                        <td className="px-4 py-2.5 max-w-md truncate text-[var(--text-secondary)]">
                          {m.renderedBody}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusLabel label={m.status} />
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)] whitespace-nowrap">
                          {formatDateDdMmmYyyy(m.createdAt, tz)}, {formatTimeIst(m.createdAt, tz)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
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
                        <StatusLabel label={st.name} tone={st.tone} />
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
                              onClick={() => openEditStatusDrawer(st)}
                              className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
                              style={{ color: 'var(--brand-primary)' }}
                            >
                              <Edit3 className="h-3 w-3" />
                              <span>Edit</span>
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
                                  onClick={() => openEditRuleDrawer(r)}
                                  className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--brand-primary)] hover:bg-[var(--bg-subtle)]"
                                >
                                  <Edit3 className="h-3 w-3" />
                                  <span>Edit</span>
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

      {/* Slide-Over Call Detail Drawer (4-tab Record / Analysis / Variables / History) */}
      {selectedCall && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/40"
          onClick={closeDrawer}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`h-full w-full ${
              drawerExpanded ? 'max-w-3xl' : 'max-w-xl'
            } flex flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] transition-all duration-150`}
          >
            {/* Drawer Header */}
            <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                  <span className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 font-medium text-[var(--text-primary)] capitalize">
                    {selectedCall.channel === 'webrtc' ? (
                      <Mic className="h-3 w-3" />
                    ) : selectedCall.channel === 'chat' ? (
                      <MessageSquare className="h-3 w-3" />
                    ) : (
                      <Phone className="h-3 w-3" />
                    )}
                    <span>{selectedCall.channel === 'webrtc' ? 'WebRTC' : selectedCall.channel === 'chat' ? 'Chat' : 'Telephony'}</span>
                  </span>
                  <span className="font-mono">FC-{selectedCall.id}</span>
                  <span>·</span>
                  <span className="truncate font-medium text-[var(--text-primary)]">{selectedCall.agentName}</span>
                  {selectedCall.isTestCall && (
                    <>
                      <span>·</span>
                      <span className="font-medium text-[var(--brand-accent)]">Non-billable Test</span>
                    </>
                  )}
                </div>
                <div className="text-sm font-semibold text-[var(--text-primary)] truncate">
                  {selectedCall.phoneDisplay !== 'Shared Web Link' && selectedCall.phoneDisplay !== 'WebRTC Test' && selectedCall.phoneDisplay !== 'Web Chat Test'
                    ? selectedCall.phoneDisplay
                    : selectedCall.leadName}{' '}
                  <span className="font-normal text-[var(--text-secondary)]">
                    · {formatDateDdMmmYyyy(selectedCall.startedAt, tz)}, {formatTimeIst(selectedCall.startedAt, tz)}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0 text-xs text-[var(--text-secondary)]">
                {currentCallIndex >= 0 && (
                  <span className="mr-1 font-mono tabular-nums text-[11px]">
                    {currentCallIndex + 1} / {calls.length}
                  </span>
                )}
                <button
                  type="button"
                  disabled={currentCallIndex <= 0}
                  onClick={() => currentCallIndex > 0 && void openDrawer(calls[currentCallIndex - 1].id, drawerTab)}
                  title="Previous record"
                  className="rounded p-1 hover:bg-[var(--bg-subtle)] disabled:opacity-30"
                >
                  <ChevronUp className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  disabled={currentCallIndex < 0 || currentCallIndex >= calls.length - 1}
                  onClick={() =>
                    currentCallIndex >= 0 &&
                    currentCallIndex < calls.length - 1 &&
                    void openDrawer(calls[currentCallIndex + 1].id, drawerTab)
                  }
                  title="Next record"
                  className="rounded p-1 hover:bg-[var(--bg-subtle)] disabled:opacity-30"
                >
                  <ChevronDown className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerExpanded((e) => !e)}
                  title={drawerExpanded ? 'Collapse width' : 'Expand width'}
                  className="rounded p-1 hover:bg-[var(--bg-subtle)]"
                >
                  {drawerExpanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  onClick={closeDrawer}
                  title="Close drawer"
                  className="rounded p-1 hover:bg-[var(--bg-subtle)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Drawer 4-Tab Bar */}
            <div className="flex items-center gap-6 border-b border-[var(--border-subtle)] px-6 text-xs font-medium">
              {[
                { id: 'record', label: 'Record', icon: FileAudio },
                { id: 'analysis', label: 'Analysis', icon: Sparkles },
                { id: 'variables', label: 'Variables', icon: Braces },
                { id: 'history', label: 'History', icon: HistoryIcon },
              ].map((t) => {
                const active = drawerTab === t.id;
                const IconComp = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setDrawerTab(t.id as typeof drawerTab)}
                    className="inline-flex items-center gap-1.5 pb-2.5 transition-colors whitespace-nowrap shrink-0"
                    style={{
                      color: active ? 'var(--brand-primary)' : 'var(--text-secondary)',
                      borderBottom: active ? '2px solid var(--brand-primary)' : '2px solid transparent',
                    }}
                  >
                    <IconComp className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Drawer Scrollable Body */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
              {drawerTab === 'record' && (
                <div className="space-y-4">
                  {/* Search transcript */}
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <input
                      ref={transcriptSearchRef}
                      value={transcriptSearch}
                      onChange={(e) => setTranscriptSearch(e.target.value)}
                      placeholder="Search transcript ( / )"
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] pl-9 pr-24 py-2 text-xs text-[var(--text-primary)]"
                    />
                    {transcriptSearch.trim() && (
                      <div className="absolute right-2.5 top-2 flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                        <span className="font-mono tabular-nums">{transcriptMatchCount} hits</span>
                        <button
                          type="button"
                          onClick={() => setTranscriptSearch('')}
                          className="rounded p-0.5 hover:bg-[var(--bg-surface)]"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Audio Player Card */}
                  {!selectedCall.hasRecordingAccess ? (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-4 py-3 text-xs text-[var(--text-secondary)]">
                      Recording playback is restricted for your role permissions.
                    </div>
                  ) : (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3.5 space-y-2">
                      <audio
                        ref={audioElRef}
                        src={recordingUrl || undefined}
                        preload="metadata"
                        onLoadedMetadata={(e) => {
                          const dur = e.currentTarget.duration;
                          if (Number.isFinite(dur) && dur > 0) setAudioDuration(dur);
                        }}
                        onTimeUpdate={(e) => setAudioCurrentTime(e.currentTarget.currentTime)}
                        onPlay={() => setIsPlaying(true)}
                        onPause={() => setIsPlaying(false)}
                        onEnded={() => setIsPlaying(false)}
                        className="hidden"
                      />
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          disabled={recordingLoading}
                          onClick={() => void handleTogglePlay()}
                          aria-label={isPlaying ? 'Pause recording' : 'Play recording'}
                          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-60 transition-opacity"
                          style={{ backgroundColor: 'var(--brand-primary)' }}
                        >
                          {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ml-0.5" />}
                        </button>

                        <div className="flex-1 min-w-0 space-y-1">
                          <input
                            type="range"
                            min={0}
                            max={Math.max(1, audioDuration || selectedCall.durationSec || 1)}
                            step={0.1}
                            value={audioCurrentTime}
                            onChange={(e) => {
                              const nextTime = Number(e.target.value);
                              setAudioCurrentTime(nextTime);
                              if (audioElRef.current) audioElRef.current.currentTime = nextTime;
                            }}
                            aria-label="Audio playback progress"
                            className="w-full accent-[var(--brand-primary)] cursor-pointer"
                          />
                          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                            <span>{formatDuration(Math.floor(audioCurrentTime))}</span>
                            <span>
                              {recordingLoading
                                ? 'Loading audio...'
                                : formatDuration(Math.round(audioDuration || selectedCall.durationSec))}
                            </span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={handleCyclePlaybackRate}
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-mono font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] shrink-0"
                        >
                          {playbackRate}x
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleDownloadRecording()}
                          title="Download recording WAV"
                          className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] shrink-0"
                        >
                          <Download className="h-4 w-4" />
                        </button>
                      </div>

                      {recordingError && (
                        <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--status-danger-text)' }}>
                          <span>{recordingError}</span>
                          <button
                            type="button"
                            onClick={() => void handleLoadRecording()}
                            className="underline font-medium"
                          >
                            Retry
                          </button>
                        </div>
                      )}
                      {recordingExpiresAt && !recordingError && (
                        <div className="text-[10px] font-mono text-[var(--text-secondary)]">
                          Signed encrypted stream valid until {formatTimeIst(recordingExpiresAt, tz)}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Chat Bubble Transcript */}
                  <div className="space-y-3 pt-1">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">Transcript</span>
                      {selectedCall.transcript && selectedCall.transcript.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleCopyTranscript()}
                          className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                        >
                          {copiedTranscript ? (
                            <Check className="h-3.5 w-3.5" style={{ color: 'var(--status-success-text)' }} />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          <span>{copiedTranscript ? 'Copied' : 'Copy'}</span>
                        </button>
                      )}
                    </div>

                    {selectedCall.transcript === null ? (
                      <p className="text-xs text-[var(--text-secondary)]">
                        Transcript viewing is disabled for your role permissions.
                      </p>
                    ) : selectedCall.transcript.length === 0 ? (
                      <p className="text-xs text-[var(--text-secondary)]">
                        No speech turns captured for this call session.
                      </p>
                    ) : (
                      <div className="space-y-4">
                        {selectedCall.transcript.map((turn, i) => {
                          const isAgent = turn.speaker === 'agent' || turn.speaker === 'assistant';
                          return (
                            <div
                              key={i}
                              className={`flex items-start gap-2.5 ${isAgent ? 'justify-start' : 'justify-end'}`}
                            >
                              {isAgent && (
                                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--brand-primary)]">
                                  <Bot className="h-3.5 w-3.5" />
                                </div>
                              )}
                              <div className={`max-w-[78%] space-y-1 ${isAgent ? 'items-start' : 'items-end flex flex-col'}`}>
                                <div
                                  className={`rounded-lg px-3.5 py-2.5 text-xs leading-relaxed ${
                                    isAgent
                                      ? 'border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-[var(--text-primary)]'
                                      : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                                  }`}
                                >
                                  {highlightSearchText(turn.text)}
                                </div>
                                <div className="text-[10px] font-mono tabular-nums text-[var(--text-secondary)]">
                                  {isAgent ? (
                                    <>AGENT · {formatDuration(turn.atSec)}</>
                                  ) : (
                                    <>{formatDuration(turn.atSec)} · CALLER</>
                                  )}
                                </div>
                              </div>
                              {!isAgent && (
                                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                                  <User className="h-3.5 w-3.5" />
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {drawerTab === 'analysis' && (
                <div className="space-y-4">
                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 p-3.5 text-xs space-y-1">
                    <div className="font-semibold text-[var(--text-primary)]">Call Summary</div>
                    <p className="leading-relaxed text-[var(--text-primary)]">{selectedCall.summary}</p>
                  </div>

                  <div className="grid grid-cols-3 gap-3 text-xs">
                    <div className="rounded-md bg-[var(--bg-subtle)] p-3">
                      <div className="text-[var(--text-secondary)]">Duration / Billable</div>
                      <div className="mt-1 font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                        {formatDuration(selectedCall.durationSec)} ({selectedCall.billableSec}s)
                      </div>
                    </div>
                    <div className="rounded-md bg-[var(--bg-subtle)] p-3">
                      <div className="text-[var(--text-secondary)]">Charge (Excl. GST)</div>
                      <div className="mt-1 font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                        {selectedCall.isTestCall
                          ? 'Test (Rs 0.00)'
                          : selectedCall.tenantChargeInr !== null
                          ? `Rs ${Number(selectedCall.tenantChargeInr).toFixed(2)}`
                          : 'Managed'}
                      </div>
                    </div>
                    <div className="rounded-md bg-[var(--bg-subtle)] p-3">
                      <div className="text-[var(--text-secondary)]">Escalated</div>
                      <div className="mt-1 font-semibold text-[var(--text-primary)]">
                        {selectedCall.escalated ? 'Yes' : 'No'}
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
                    <div className="space-y-4 border-t border-[var(--border-subtle)] pt-4">
                      <div className="space-y-2">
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

                      <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3 space-y-2.5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-[var(--text-primary)]">
                            Call Notes &amp; Customer Label
                          </span>
                          <button
                            type="button"
                            onClick={() => setEditCallNotesOpen((v) => !v)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline"
                            style={{ color: 'var(--brand-primary)' }}
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>{editCallNotesOpen ? 'Close Editor' : 'Edit Record'}</span>
                          </button>
                        </div>
                        {editCallNotesOpen && (
                          <form onSubmit={(e) => void handleSaveCallDetails(e)} className="space-y-2.5 text-xs">
                            {callNotesErr && (
                              <div
                                className="rounded px-2.5 py-1.5 text-[11px]"
                                style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
                              >
                                {callNotesErr}
                              </div>
                            )}
                            <div>
                              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">Lead / Caller Name</label>
                              <input
                                required
                                value={callEditLeadName}
                                onChange={(e) => setCallEditLeadName(e.target.value)}
                                className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] text-[var(--text-secondary)] mb-1">
                                Disposition Note / Reason
                              </label>
                              <textarea
                                rows={2}
                                value={callEditReason}
                                onChange={(e) => setCallEditReason(e.target.value)}
                                className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs"
                              />
                            </div>
                            <div className="flex justify-end">
                              <button
                                type="submit"
                                disabled={savingCallNotes}
                                className="rounded px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                                style={{ backgroundColor: 'var(--brand-primary)' }}
                              >
                                {savingCallNotes ? 'Saving...' : 'Save Call Details'}
                              </button>
                            </div>
                          </form>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {drawerTab === 'variables' && (
                <div className="space-y-4">
                  {(typeof selectedCall.extractedVarsJson?.testerRating === 'number' ||
                    typeof selectedCall.extractedVarsJson?.testerFeedback === 'string') && (
                    <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5 text-xs space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--text-primary)]">Tester Feedback</span>
                        {typeof selectedCall.extractedVarsJson?.testerRating === 'number' && (
                          <span className="inline-flex items-center gap-1 font-mono tabular-nums font-semibold text-[var(--text-primary)]">
                            <Star className="h-3.5 w-3.5" style={{ color: 'var(--status-warning-text)' }} fill="currentColor" />
                            <span>{String(selectedCall.extractedVarsJson.testerRating)} / 5</span>
                          </span>
                        )}
                      </div>
                      {typeof selectedCall.extractedVarsJson?.testerFeedback === 'string' && (
                        <p className="text-[var(--text-secondary)]">
                          &ldquo;{selectedCall.extractedVarsJson.testerFeedback}&rdquo;
                        </p>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      Extracted Fields ({extractedEntries.length})
                    </span>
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

                  {canEdit && (
                    <form onSubmit={(e) => void handleSaveCallDetails(e)} className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4 text-xs">
                      <label className="block font-semibold text-[var(--text-primary)]">
                        Edit Extracted Variables (JSON)
                      </label>
                      {callNotesErr && (
                        <div
                          className="rounded px-2.5 py-1.5 text-[11px]"
                          style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
                        >
                          {callNotesErr}
                        </div>
                      )}
                      <textarea
                        rows={5}
                        value={callEditVarsJson}
                        onChange={(e) => setCallEditVarsJson(e.target.value)}
                        className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[11px]"
                      />
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={savingCallNotes}
                          className="rounded px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                          style={{ backgroundColor: 'var(--brand-primary)' }}
                        >
                          {savingCallNotes ? 'Saving...' : 'Save Variables'}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}

              {drawerTab === 'history' && (
                <div className="space-y-4">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Recent Interactions ({selectedCall.history?.length || 0})
                  </div>
                  {!selectedCall.history || selectedCall.history.length === 0 ? (
                    <p className="text-xs text-[var(--text-secondary)]">
                      No other recent interactions found for this customer or voice agent.
                    </p>
                  ) : (
                    <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)]">
                      {selectedCall.history.map((h) => {
                        const isCurrent = h.id === selectedCall.id;
                        return (
                          <button
                            key={h.id}
                            type="button"
                            onClick={() => !isCurrent && void openDrawer(h.id, 'record')}
                            className={`w-full px-3.5 py-2.5 text-left text-xs flex items-center justify-between gap-3 transition-colors ${
                              isCurrent ? 'bg-[var(--bg-subtle)]/70' : 'hover:bg-[var(--bg-subtle)]/40'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-[var(--text-primary)]">FC-{h.id}</span>
                                <StatusLabel label={h.disposition} />
                                {isCurrent && (
                                  <span className="text-[10px] font-medium text-[var(--brand-primary)]">Current</span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[var(--text-secondary)] truncate">
                                {h.leadName} · {h.direction} · {formatDateDdMmmYyyy(h.startedAt, tz)}, {formatTimeIst(h.startedAt, tz)}
                              </div>
                            </div>
                            <span className="font-mono tabular-nums text-[var(--text-secondary)] shrink-0">
                              {formatDuration(h.durationSec)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3 text-[11px] text-[var(--text-secondary)]">
                    Encrypted Vault Archive: {selectedCall.hasEncryptedArchive ? 'AES-256-GCM Archived' : 'Active Session Media'}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Edit Disposition Status Drawer */}
      <EditDrawer
        open={Boolean(editStatusDrawer)}
        onClose={() => setEditStatusDrawer(null)}
        title={editStatusDrawer ? `Edit Disposition Status — ${editStatusDrawer.name}` : 'Edit Disposition Status'}
        subtitle="Renaming cascades automatically to existing rules and non-locked call records."
        submitLabel="Save Status"
        onSubmit={(e) => void handleSaveStatusEdit(e)}
        saving={savingStatusEdit}
        error={statusEditErr}
      >
        {editStatusDrawer && (
          <div className="space-y-4 text-xs">
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Status Label</label>
              <input
                required
                value={editStatusDrawer.name}
                onChange={(e) => setEditStatusDrawer({ ...editStatusDrawer, name: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Semantic Badge Tone</label>
              <select
                value={editStatusDrawer.tone}
                onChange={(e) =>
                  setEditStatusDrawer({ ...editStatusDrawer, tone: e.target.value as SemanticTone })
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              >
                <option value="success">Success (Green)</option>
                <option value="warning">Warning (Amber)</option>
                <option value="danger">Danger (Red)</option>
                <option value="info">Info (Blue)</option>
                <option value="neutral">Neutral (Slate)</option>
              </select>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={editStatusDrawer.isFallback}
                onChange={(e) => setEditStatusDrawer({ ...editStatusDrawer, isFallback: e.target.checked })}
              />
              <span>Set as Tenant Default Fallback Status</span>
            </label>
          </div>
        )}
      </EditDrawer>

      {/* Edit Ordered Disposition Rule Drawer */}
      <EditDrawer
        open={Boolean(editRuleDrawer)}
        onClose={() => setEditRuleDrawer(null)}
        title={editRuleDrawer ? `Edit Rule — ${editRuleDrawer.name}` : 'Edit Disposition Rule'}
        subtitle="Changes trigger background re-classification on calls without manual locks."
        submitLabel="Save Rule & Re-classify"
        onSubmit={(e) => void handleSaveRuleEdit(e)}
        saving={savingRuleEdit}
        error={ruleEditErr}
      >
        {editRuleDrawer && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Rule Name</label>
                <input
                  required
                  value={editRuleDrawer.name}
                  onChange={(e) => setEditRuleDrawer({ ...editRuleDrawer, name: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Priority</label>
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={editRuleDrawer.priority}
                  onChange={(e) => setEditRuleDrawer({ ...editRuleDrawer, priority: Number(e.target.value) })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Target Disposition</label>
                <select
                  value={editRuleDrawer.targetDisposition}
                  onChange={(e) => setEditRuleDrawer({ ...editRuleDrawer, targetDisposition: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  {statuses.map((st) => (
                    <option key={st.id} value={st.name}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Signal Match</label>
                <select
                  value={editRuleDrawer.signalMatch}
                  onChange={(e) =>
                    setEditRuleDrawer({
                      ...editRuleDrawer,
                      signalMatch: e.target.value as 'none' | 'dnd_opt_out' | 'wrong_number' | 'busy_no_answer',
                    })
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <option value="none">None</option>
                  <option value="dnd_opt_out">DND / Opt-Out</option>
                  <option value="wrong_number">Wrong Number</option>
                  <option value="busy_no_answer">Busy / No Answer</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Call Status Match</label>
                <select
                  value={editRuleDrawer.callStatusMatch}
                  onChange={(e) =>
                    setEditRuleDrawer({
                      ...editRuleDrawer,
                      callStatusMatch: e.target.value as 'any' | 'completed' | 'busy' | 'no_answer' | 'failed',
                    })
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <option value="any">Any</option>
                  <option value="completed">Completed</option>
                  <option value="busy">Busy</option>
                  <option value="no_answer">No Answer</option>
                  <option value="failed">Failed</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">AI Outcome Match</label>
                <input
                  value={editRuleDrawer.aiOutcomeMatch}
                  onChange={(e) => setEditRuleDrawer({ ...editRuleDrawer, aiOutcomeMatch: e.target.value })}
                  placeholder="Optional"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Min Talk Time (sec)</label>
                <input
                  type="number"
                  min={0}
                  value={editRuleDrawer.minDurationSec}
                  onChange={(e) => setEditRuleDrawer({ ...editRuleDrawer, minDurationSec: Number(e.target.value) })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Max Talk Time (sec)</label>
                <input
                  type="number"
                  min={0}
                  value={editRuleDrawer.maxDurationSec}
                  onChange={(e) => setEditRuleDrawer({ ...editRuleDrawer, maxDurationSec: e.target.value })}
                  placeholder="Optional"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                />
              </div>
            </div>
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Transcript Keywords (comma-separated)</label>
              <input
                value={editRuleDrawer.keywords}
                onChange={(e) => setEditRuleDrawer({ ...editRuleDrawer, keywords: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input
                value={editRuleDrawer.extractedFieldKey}
                onChange={(e) => setEditRuleDrawer({ ...editRuleDrawer, extractedFieldKey: e.target.value })}
                placeholder="Extracted field key"
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 font-mono text-xs"
              />
              <select
                value={editRuleDrawer.extractedFieldOp}
                onChange={(e) =>
                  setEditRuleDrawer({
                    ...editRuleDrawer,
                    extractedFieldOp: e.target.value as 'equals' | 'contains' | 'exists' | 'gt' | 'lt',
                  })
                }
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs"
              >
                <option value="equals">equals</option>
                <option value="contains">contains</option>
                <option value="exists">exists</option>
                <option value="gt">&gt;</option>
                <option value="lt">&lt;</option>
              </select>
              <input
                value={editRuleDrawer.extractedFieldValue}
                onChange={(e) => setEditRuleDrawer({ ...editRuleDrawer, extractedFieldValue: e.target.value })}
                placeholder="Field value"
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs"
              />
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={editRuleDrawer.active}
                onChange={(e) => setEditRuleDrawer({ ...editRuleDrawer, active: e.target.checked })}
              />
              <span>Rule active in evaluation pipeline</span>
            </label>
          </div>
        )}
      </EditDrawer>
    </div>
  );
};
