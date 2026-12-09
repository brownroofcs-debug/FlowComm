import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpDown,
  CheckSquare,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Filter,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';

interface ValidationRules {
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  min?: number;
  max?: number;
  minDate?: string;
  maxDate?: string;
}

interface LeadField {
  id: number;
  fieldKey: string;
  label: string;
  fieldType: 'text' | 'number' | 'date' | 'boolean' | 'choice';
  required: boolean;
  isAgentVar: boolean;
  passToAgent?: boolean;
  optionsJson?: string[];
  validationRulesJson?: ValidationRules;
}

interface ImportJobSummary {
  id: number;
  filename: string;
  status: string;
  totalRows: number;
  processedRows: number;
  progressPct?: number;
  validRows: number;
  duplicateRows: number;
  dndSuppressedRows: number;
  invalidPhoneRows: number;
  missingRequiredRows: number;
  invalidTypeRows: number;
  errorRows: number;
  errorMessage?: string | null;
  errorReportCsv: string | null;
}

interface LeadRow {
  id: number;
  listId: number;
  fullName: string;
  phoneDisplay: string;
  customDataJson: Record<string, unknown>;
  tagsJson: string[];
  dndFlag: boolean;
  optOutFlag: boolean;
  status: string;
}

interface LeadOverviewResponse {
  lists: Array<{
    id: number;
    name: string;
    totalRows: number;
    validRows: number;
    errorRows: number;
    status: string;
    createdAt: string;
  }>;
  importJobs: ImportJobSummary[];
  totalFiltered: number;
  availableTags: string[];
  leads: LeadRow[];
  dncOptOuts: Array<{
    id: number;
    phoneMasked: string;
    source: string;
    reason: string;
  }>;
}

interface InspectResponse {
  headers: string[];
  totalRows: number;
  sampleRows: Array<Record<string, string>>;
  autoMapping: Record<string, string>;
  fields: Array<{
    fieldKey: string;
    label: string;
    fieldType: string;
    required: boolean;
    passToAgent: boolean;
  }>;
}

interface BulkCheckResponse {
  summary: { checked: number; suppressed: number; clear: number; invalid: number };
  results: Array<{
    raw: string;
    phoneDisplay: string;
    status: 'suppressed' | 'clear' | 'invalid';
    reason: string;
    source?: string;
  }>;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export const LeadsView: React.FC = () => {
  const { apiFetch, profile, activeTenantOverrideId, getAuthToken } = useAuth();
  const [subTab, setSubTab] = useState<'lists' | 'fields' | 'dnc'>('lists');
  const [overview, setOverview] = useState<LeadOverviewResponse | null>(null);
  const [fields, setFields] = useState<LeadField[]>([]);
  const [unmask, setUnmask] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; tone: 'info' | 'danger' | 'success' } | null>(null);

  // Filters & search
  const [selectedListId, setSelectedListId] = useState<string>('');
  const [searchQ, setSearchQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [dndFilter, setDndFilter] = useState('all');
  const [tagFilter, setTagFilter] = useState('');

  // Multi-select & bulk edit
  const [selectedLeadIds, setSelectedLeadIds] = useState<number[]>([]);
  const [bulkStatus, setBulkStatus] = useState('');
  const [bulkAddTag, setBulkAddTag] = useState('');
  const [bulkRemoveTag, setBulkRemoveTag] = useState('');
  const [bulkWorking, setBulkWorking] = useState(false);

  // Inline single-lead edit modal
  const [editingLead, setEditingLead] = useState<LeadRow | null>(null);
  const [editLeadName, setEditLeadName] = useState('');
  const [editLeadTags, setEditLeadTags] = useState('');
  const [editLeadStatus, setEditLeadStatus] = useState<'pending' | 'dialed' | 'completed' | 'suppressed'>('pending');
  const [editLeadOptOut, setEditLeadOptOut] = useState(false);

  // CSV / Excel Upload & Mapping state
  const [listName, setListName] = useState('');
  const [uploadFilename, setUploadFilename] = useState('leads_batch.csv');
  const [defaultCountryCode, setDefaultCountryCode] = useState('+91');
  const [csvText, setCsvText] = useState(
    'full_name,phone,city,preapproved_limit_inr,tags\nAmit Verma,9820445511,Pune,350000,"priority,loan"\nNeha Kapoor,+919845112233,Bengaluru,500000,vip\nInvalid Row,12345,Delhi,100000,test'
  );
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectResult, setInspectResult] = useState<InspectResponse | null>(null);
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState(false);
  const [activeJob, setActiveJob] = useState<ImportJobSummary | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  // Custom field form
  const [editingFieldId, setEditingFieldId] = useState<number | null>(null);
  const [fieldForm, setFieldForm] = useState({
    fieldKey: '',
    label: '',
    fieldType: 'text' as 'text' | 'number' | 'date' | 'boolean' | 'choice',
    required: false,
    passToAgent: true,
    optionsCsv: '',
    minLength: '',
    maxLength: '',
    pattern: '',
    min: '',
    max: '',
    minDate: '',
    maxDate: '',
  });

  // DND form & bulk check
  const [dndPhone, setDndPhone] = useState('');
  const [dndSource, setDndSource] = useState<'admin' | 'user_opt_out' | 'dnd'>('admin');
  const [dndReason, setDndReason] = useState('Customer requested opt-out');
  const [bulkDndInput, setBulkDndInput] = useState('9820445511\n+919845112233\n12345');
  const [bulkDndResult, setBulkDndResult] = useState<BulkCheckResponse | null>(null);
  const [rescanning, setRescanning] = useState(false);

  const canUpload = Boolean(profile?.permissions.upload_leads);
  const canEdit = Boolean(profile?.permissions.edit_leads);
  const canUnmask = Boolean(profile?.permissions.view_unmasked_phone);
  const canDownload = Boolean(profile?.permissions.download_reports);

  const buildFilterParams = () => {
    const qs = new URLSearchParams();
    qs.set('unmask', unmask && canUnmask ? 'true' : 'false');
    if (selectedListId) qs.set('listId', selectedListId);
    if (searchQ.trim()) qs.set('q', searchQ.trim());
    if (statusFilter !== 'all') qs.set('status', statusFilter);
    if (dndFilter !== 'all') qs.set('dnd', dndFilter);
    if (tagFilter) qs.set('tag', tagFilter);
    return qs;
  };

  const load = async () => {
    const qs = buildFilterParams();
    const [ov, fRes] = await Promise.all([
      apiFetch<LeadOverviewResponse>(`/api/leads/overview?${qs.toString()}`),
      apiFetch<{ fields: LeadField[] }>('/api/leads/fields'),
    ]);
    setOverview(ov);
    setFields(fRes.fields);
  };

  useEffect(() => {
    void load();
  }, [unmask, profile?.tenant.id, selectedListId, statusFilter, dndFilter, tagFilter]);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) window.clearTimeout(pollTimerRef.current);
    };
  }, []);

  const pollImportJob = async (jobId: number) => {
    try {
      const res = await apiFetch<{ importJob: ImportJobSummary }>(`/api/leads/import/${jobId}`);
      setActiveJob(res.importJob);
      if (res.importJob.status === 'queued' || res.importJob.status === 'processing') {
        pollTimerRef.current = window.setTimeout(() => void pollImportJob(jobId), 350);
      } else {
        setUploading(false);
        if (res.importJob.status === 'completed') {
          setStatusMsg({
            text: `Import finished: ${res.importJob.validRows.toLocaleString()} valid, ${res.importJob.duplicateRows.toLocaleString()} duplicates, ${res.importJob.dndSuppressedRows.toLocaleString()} DND suppressed, ${res.importJob.errorRows.toLocaleString()} errors.`,
            tone: 'success',
          });
        } else {
          setStatusMsg({
            text: res.importJob.errorMessage || 'Import job failed.',
            tone: 'danger',
          });
        }
        await load();
      }
    } catch {
      setUploading(false);
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadFilename(file.name);
    if (!listName.trim()) {
      setListName(file.name.replace(/\.(csv|txt|xlsx|xlsm)$/i, ''));
    }
    setInspectResult(null);

    if (/\.xlsx?m?$/i.test(file.name)) {
      const b64 = await readFileAsBase64(file);
      setFileBase64(b64);
      setCsvText('');
      await runInspect(file.name, undefined, b64);
    } else {
      const text = await file.text();
      setFileBase64(null);
      setCsvText(text);
      await runInspect(file.name, text, undefined);
    }
  };

  const runInspect = async (filenameArg?: string, csvArg?: string, b64Arg?: string) => {
    setInspecting(true);
    setStatusMsg(null);
    try {
      const inspected = await apiFetch<InspectResponse>('/api/leads/import/inspect', {
        method: 'POST',
        body: JSON.stringify({
          filename: filenameArg || uploadFilename || 'leads_batch.csv',
          ...(b64Arg || fileBase64 ? { fileBase64: b64Arg || fileBase64 } : { csvText: csvArg ?? csvText }),
        }),
      });
      setInspectResult(inspected);
      setColumnMapping(inspected.autoMapping || {});
    } catch (err) {
      setStatusMsg({ text: err instanceof Error ? err.message : 'Unable to inspect file', tone: 'danger' });
    } finally {
      setInspecting(false);
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUploading(true);
    setStatusMsg(null);
    try {
      const payload: Record<string, unknown> = {
        listName: listName.trim() || `Lead Batch ${new Date().toLocaleDateString('en-IN')}`,
        filename: uploadFilename || 'leads_batch.csv',
        defaultCountryCode,
        awaitCompletion: false,
      };
      if (Object.keys(columnMapping).length > 0) {
        payload.columnMapping = columnMapping;
      }
      if (fileBase64) {
        payload.fileBase64 = fileBase64;
      } else {
        payload.csvText = csvText;
      }

      const res = await apiFetch<{ importJob: ImportJobSummary }>('/api/leads/import', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setActiveJob(res.importJob);
      void pollImportJob(res.importJob.id);
    } catch (err) {
      setUploading(false);
      setStatusMsg({ text: err instanceof Error ? err.message : 'Import failed', tone: 'danger' });
    }
  };

  const downloadAuthenticatedBlob = async (url: string, fallbackName: string, init?: RequestInit) => {
    try {
      const tok = await getAuthToken();
      const headers: Record<string, string> = {
        Authorization: `Bearer ${tok}`,
        ...(init?.headers as Record<string, string> | undefined),
      };
      if (activeTenantOverrideId) {
        headers['X-Active-Tenant-Id'] = String(activeTenantOverrideId);
      }
      const res = await fetch(url, { ...init, headers });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Download failed' }));
        throw new Error(body.error || 'Download failed');
      }
      const disp = res.headers.get('content-disposition') || '';
      const match = disp.match(/filename="([^"]+)"/i);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = match?.[1] || fallbackName;
      a.click();
      URL.revokeObjectURL(objUrl);
    } catch (err) {
      setStatusMsg({ text: err instanceof Error ? err.message : 'Download failed', tone: 'danger' });
    }
  };

  const handleExportFiltered = async (format: 'csv' | 'xlsx') => {
    await downloadAuthenticatedBlob(`/api/leads/export`, `leads_export.${format}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format,
        ...(selectedListId ? { listId: Number(selectedListId) } : {}),
        ...(searchQ.trim() ? { q: searchQ.trim() } : {}),
        ...(statusFilter !== 'all' ? { status: statusFilter } : {}),
        ...(dndFilter !== 'all' ? { dnd: dndFilter } : {}),
        ...(tagFilter ? { tag: tagFilter } : {}),
      }),
    });
  };

  const toggleLeadSelection = (id: number) => {
    setSelectedLeadIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAllVisible = () => {
    const visible = overview?.leads.map((l) => l.id) || [];
    if (visible.length === 0) return;
    if (visible.every((id) => selectedLeadIds.includes(id))) {
      setSelectedLeadIds([]);
    } else {
      setSelectedLeadIds(visible);
    }
  };

  const handleBulkEdit = async (forceOptOut?: boolean) => {
    if (selectedLeadIds.length === 0) return;
    setBulkWorking(true);
    try {
      const body: Record<string, unknown> = {
        leadIds: selectedLeadIds,
        addTags: bulkAddTag
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        removeTags: bulkRemoveTag
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      };
      if (bulkStatus) body.status = bulkStatus;
      if (forceOptOut) {
        body.optOut = true;
        body.dndFlag = true;
      }
      const res = await apiFetch<{ updatedCount: number }>('/api/leads/bulk-edit', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      setStatusMsg({ text: `Updated ${res.updatedCount} lead record(s).`, tone: 'success' });
      setSelectedLeadIds([]);
      setBulkStatus('');
      setBulkAddTag('');
      setBulkRemoveTag('');
      await load();
    } catch (err) {
      setStatusMsg({ text: err instanceof Error ? err.message : 'Bulk edit failed', tone: 'danger' });
    } finally {
      setBulkWorking(false);
    }
  };

  const openLeadEditor = (lead: LeadRow) => {
    setEditingLead(lead);
    setEditLeadName(lead.fullName);
    setEditLeadTags((lead.tagsJson || []).join(', '));
    setEditLeadStatus((lead.status as 'pending' | 'dialed' | 'completed' | 'suppressed') || 'pending');
    setEditLeadOptOut(lead.optOutFlag || lead.dndFlag);
  };

  const handleSaveSingleLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLead) return;
    try {
      await apiFetch(`/api/leads/${editingLead.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: editLeadName.trim(),
          tags: editLeadTags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          status: editLeadStatus,
          optOutFlag: editLeadOptOut,
          dndFlag: editLeadOptOut,
        }),
      });
      setEditingLead(null);
      setStatusMsg({ text: 'Lead updated.', tone: 'success' });
      await load();
    } catch (err) {
      setStatusMsg({ text: err instanceof Error ? err.message : 'Update failed', tone: 'danger' });
    }
  };

  const resetFieldForm = () => {
    setEditingFieldId(null);
    setFieldForm({
      fieldKey: '',
      label: '',
      fieldType: 'text',
      required: false,
      passToAgent: true,
      optionsCsv: '',
      minLength: '',
      maxLength: '',
      pattern: '',
      min: '',
      max: '',
      minDate: '',
      maxDate: '',
    });
  };

  const startEditField = (f: LeadField) => {
    setEditingFieldId(f.id);
    const vr = f.validationRulesJson || {};
    setFieldForm({
      fieldKey: f.fieldKey,
      label: f.label,
      fieldType: f.fieldType,
      required: f.required,
      passToAgent: f.passToAgent ?? f.isAgentVar,
      optionsCsv: (f.optionsJson || []).join(', '),
      minLength: vr.minLength !== undefined ? String(vr.minLength) : '',
      maxLength: vr.maxLength !== undefined ? String(vr.maxLength) : '',
      pattern: vr.pattern || '',
      min: vr.min !== undefined ? String(vr.min) : '',
      max: vr.max !== undefined ? String(vr.max) : '',
      minDate: vr.minDate || '',
      maxDate: vr.maxDate || '',
    });
  };

  const handleSaveField = async (e: React.FormEvent) => {
    e.preventDefault();
    const validationRules: ValidationRules = {};
    if (fieldForm.fieldType === 'text') {
      if (fieldForm.minLength !== '') validationRules.minLength = Number(fieldForm.minLength);
      if (fieldForm.maxLength !== '') validationRules.maxLength = Number(fieldForm.maxLength);
      if (fieldForm.pattern.trim()) validationRules.pattern = fieldForm.pattern.trim();
    } else if (fieldForm.fieldType === 'number') {
      if (fieldForm.min !== '') validationRules.min = Number(fieldForm.min);
      if (fieldForm.max !== '') validationRules.max = Number(fieldForm.max);
    } else if (fieldForm.fieldType === 'date') {
      if (fieldForm.minDate) validationRules.minDate = fieldForm.minDate;
      if (fieldForm.maxDate) validationRules.maxDate = fieldForm.maxDate;
    }

    const options =
      fieldForm.fieldType === 'choice'
        ? fieldForm.optionsCsv
            .split(',')
            .map((o) => o.trim())
            .filter(Boolean)
        : [];

    try {
      if (editingFieldId) {
        await apiFetch(`/api/leads/fields/${editingFieldId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            label: fieldForm.label.trim(),
            fieldType: fieldForm.fieldType,
            required: fieldForm.required,
            passToAgent: fieldForm.passToAgent,
            options,
            validationRules,
          }),
        });
        setStatusMsg({ text: `Custom field "${fieldForm.label}" updated.`, tone: 'success' });
      } else {
        await apiFetch('/api/leads/fields', {
          method: 'POST',
          body: JSON.stringify({
            fieldKey: fieldForm.fieldKey,
            label: fieldForm.label.trim(),
            fieldType: fieldForm.fieldType,
            required: fieldForm.required,
            passToAgent: fieldForm.passToAgent,
            options,
            validationRules,
          }),
        });
        setStatusMsg({ text: `Custom field "${fieldForm.label}" created.`, tone: 'success' });
      }
      resetFieldForm();
      await load();
    } catch (err) {
      setStatusMsg({ text: err instanceof Error ? err.message : 'Unable to save field', tone: 'danger' });
    }
  };

  const handleDeleteField = async (id: number, label: string) => {
    try {
      await apiFetch(`/api/leads/fields/${id}`, { method: 'DELETE' });
      setStatusMsg({ text: `Removed field "${label}".`, tone: 'info' });
      if (editingFieldId === id) resetFieldForm();
      await load();
    } catch (err) {
      setStatusMsg({ text: err instanceof Error ? err.message : 'Unable to delete field', tone: 'danger' });
    }
  };

  const handleAddDnd = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiFetch('/api/leads/dnc', {
        method: 'POST',
        body: JSON.stringify({ phone: dndPhone, source: dndSource, reason: dndReason }),
      });
      setDndPhone('');
      setStatusMsg({ text: 'Number added to DND / opt-out suppression registry.', tone: 'success' });
      await load();
    } catch (err) {
      setStatusMsg({ text: err instanceof Error ? err.message : 'Unable to suppress number', tone: 'danger' });
    }
  };

  const handleBulkDndCheck = async () => {
    const phones = bulkDndInput
      .split(/[\n,;]+/)
      .map((p) => p.trim())
      .filter(Boolean);
    if (phones.length === 0) return;
    try {
      const res = await apiFetch<BulkCheckResponse>('/api/leads/dnc/bulk-check', {
        method: 'POST',
        body: JSON.stringify({ phones }),
      });
      setBulkDndResult(res);
    } catch (err) {
      setStatusMsg({ text: err instanceof Error ? err.message : 'Bulk check failed', tone: 'danger' });
    }
  };

  const handleRescanDirectory = async () => {
    setRescanning(true);
    try {
      const res = await apiFetch<{ scannedLeads: number; newlySuppressed: number }>('/api/leads/dnc/rescan', {
        method: 'POST',
      });
      setStatusMsg({
        text: `Scanned ${res.scannedLeads} leads; newly flagged ${res.newlySuppressed} against DND registry.`,
        tone: 'success',
      });
      await load();
    } finally {
      setRescanning(false);
    }
  };

  const handleDeleteDnd = async (id: number) => {
    await apiFetch(`/api/leads/dnc/${id}`, { method: 'DELETE' });
    await load();
  };

  const mappingOptions: Array<{ value: string; label: string }> = [
    { value: '__ignore__', label: 'Ignore Column' },
    { value: 'phone', label: 'Phone Number (Required · E.164)' },
    { value: 'full_name', label: 'Lead Full Name' },
    { value: 'tags', label: 'Tags (comma-separated)' },
    { value: 'dnd', label: 'DND / Opt-Out Flag' },
    ...(inspectResult?.fields || fields).map((f) => ({
      value: f.fieldKey,
      label: `Custom: ${f.label} (${f.fieldType}${f.required ? ' *' : ''})`,
    })),
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
            Leads, Custom Fields &amp; DND
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            E.164 (+91) normalization, background CSV/Excel ingestion, typed custom variables, and DND enforcement
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canDownload && subTab === 'lists' && (
            <>
              <button
                type="button"
                onClick={() => void handleExportFiltered('csv')}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export CSV</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportFiltered('xlsx')}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>Export Excel</span>
              </button>
            </>
          )}
          {canUnmask && (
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
      </div>

      {/* Minimalist Tab Nav */}
      <div className="flex items-center gap-6 border-b border-[var(--border-subtle)] text-xs font-medium">
        {[
          { id: 'lists', label: 'Lead Lists & Batch Import' },
          { id: 'fields', label: `Custom Lead Fields (${fields.length})` },
          { id: 'dnc', label: `DND & Opt-Out Registry (${overview?.dncOptOuts.length || 0})` },
        ].map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as typeof subTab)}
              className="pb-2.5 transition-colors whitespace-nowrap"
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

      {statusMsg && (
        <div
          className="flex items-center justify-between rounded-md px-4 py-2.5 text-xs font-medium"
          style={{
            backgroundColor:
              statusMsg.tone === 'danger'
                ? 'var(--status-danger-bg)'
                : statusMsg.tone === 'success'
                  ? 'var(--status-success-bg)'
                  : 'var(--status-info-bg)',
            color:
              statusMsg.tone === 'danger'
                ? 'var(--status-danger-text)'
                : statusMsg.tone === 'success'
                  ? 'var(--status-success-text)'
                  : 'var(--status-info-text)',
          }}
        >
          <span>{statusMsg.text}</span>
          <button type="button" onClick={() => setStatusMsg(null)} className="ml-3 opacity-75 hover:opacity-100">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {subTab === 'lists' && (
        <div className="space-y-6">
          {canUpload && (
            <form
              onSubmit={(e) => void handleImportSubmit(e)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    CSV / Excel High-Volume Batch Upload (1L+ Rows Queue)
                  </h2>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    Auto-maps columns to custom fields, validates types/required fields, checks DND, and normalizes phones to E.164.
                  </p>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]">
                  <Upload className="h-3.5 w-3.5" />
                  <span>Select CSV or Excel (.xlsx)</span>
                  <input
                    type="file"
                    accept=".csv,.txt,.xlsx,.xlsm"
                    onChange={(e) => void handleFileSelect(e)}
                    className="hidden"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    List Name
                  </label>
                  <input
                    value={listName}
                    onChange={(e) => setListName(e.target.value)}
                    placeholder="e.g. Q1 Enterprise Prospects"
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Default Country Code
                  </label>
                  <select
                    value={defaultCountryCode}
                    onChange={(e) => setDefaultCountryCode(e.target.value)}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs text-[var(--text-primary)]"
                  >
                    <option value="+91">+91 (India Default)</option>
                    <option value="+1">+1 (US / Canada)</option>
                    <option value="+44">+44 (UK)</option>
                    <option value="+971">+971 (UAE)</option>
                    <option value="+65">+65 (Singapore)</option>
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    {fileBase64 ? `Excel Binary Loaded: ${uploadFilename}` : 'CSV Payload (Header + Rows)'}
                  </label>
                  {fileBase64 ? (
                    <div className="flex items-center justify-between rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]">
                      <span className="font-mono">{uploadFilename} ready for background import</span>
                      <button
                        type="button"
                        onClick={() => {
                          setFileBase64(null);
                          setInspectResult(null);
                        }}
                        className="text-[11px] underline text-[var(--text-secondary)]"
                      >
                        Clear File
                      </button>
                    </div>
                  ) : (
                    <textarea
                      rows={3}
                      value={csvText}
                      onChange={(e) => {
                        setCsvText(e.target.value);
                        setInspectResult(null);
                      }}
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[11px] text-[var(--text-primary)]"
                    />
                  )}
                </div>
              </div>

              {/* Column Mapping & Auto-Matching UI */}
              {inspectResult && (
                <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      Column Mapping Preview ({inspectResult.totalRows.toLocaleString()} row{inspectResult.totalRows === 1 ? '' : 's'} detected)
                    </div>
                    <span className="text-[11px] text-[var(--text-secondary)]">
                      Fields marked * are required by tenant policy
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
                    {inspectResult.headers.map((header) => (
                      <div
                        key={header}
                        className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-medium text-[var(--text-primary)] truncate" title={header}>
                            {header}
                          </span>
                          <ArrowUpDown className="h-3 w-3 text-[var(--text-secondary)] shrink-0" />
                        </div>
                        <div className="text-[10px] text-[var(--text-secondary)] truncate">
                          Sample: {inspectResult.sampleRows[0]?.[header] || '—'}
                        </div>
                        <select
                          value={columnMapping[header] || '__ignore__'}
                          onChange={(e) =>
                            setColumnMapping((prev) => ({
                              ...prev,
                              [header]: e.target.value,
                            }))
                          }
                          className="w-full rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
                        >
                          {mappingOptions.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Live Queue Progress Bar */}
              {activeJob && (
                <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <StatusLabel label={activeJob.status} />
                      <span className="font-medium text-[var(--text-primary)]">{activeJob.filename}</span>
                    </div>
                    <span className="font-mono tabular-nums text-[var(--text-secondary)]">
                      {activeJob.processedRows.toLocaleString()} / {activeJob.totalRows.toLocaleString()} rows (
                      {activeJob.progressPct ??
                        (activeJob.totalRows > 0 ? Math.round((activeJob.processedRows / activeJob.totalRows) * 100) : 100)}
                      %)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded bg-[var(--border-subtle)]">
                    <div
                      className="h-full transition-all duration-200"
                      style={{
                        width: `${activeJob.progressPct ?? (activeJob.totalRows > 0 ? Math.round((activeJob.processedRows / activeJob.totalRows) * 100) : 100)}%`,
                        backgroundColor: 'var(--brand-primary)',
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-4 text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                    <span>Valid: {activeJob.validRows}</span>
                    <span>Duplicates: {activeJob.duplicateRows}</span>
                    <span>DND Suppressed: {activeJob.dndSuppressedRows}</span>
                    <span>Invalid Phones: {activeJob.invalidPhoneRows}</span>
                    <span>Missing Req: {activeJob.missingRequiredRows}</span>
                    <span>Bad Types: {activeJob.invalidTypeRows}</span>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={inspecting || (!csvText.trim() && !fileBase64)}
                  onClick={() => void runInspect()}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] disabled:opacity-50"
                >
                  {inspecting ? 'Inspecting...' : 'Inspect & Auto-Match Columns'}
                </button>
                <button
                  type="submit"
                  disabled={uploading}
                  className="rounded-md px-4 py-2 text-xs font-medium text-white disabled:opacity-60"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  {uploading ? 'Processing Background Queue...' : 'Start Background Import'}
                </button>
              </div>
            </form>
          )}

          {/* Import Validation Reports */}
          {overview && overview.importJobs.length > 0 && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-5 py-3 text-xs font-semibold text-[var(--text-primary)]">
                Recent Import Validation Reports
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {overview.importJobs.map((j) => (
                  <div key={j.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <StatusLabel label={j.status} />
                        <span className="font-medium text-[var(--text-primary)]">{j.filename}</span>
                      </div>
                      <div className="font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                        {j.validRows} valid · {j.duplicateRows} duplicates · {j.dndSuppressedRows} DND · {j.invalidPhoneRows} bad phone · {j.missingRequiredRows} missing req · {j.invalidTypeRows} bad type (of {j.totalRows})
                      </div>
                    </div>
                    {j.errorRows > 0 && (
                      <button
                        type="button"
                        onClick={() => void downloadAuthenticatedBlob(`/api/leads/import/${j.id}/errors.csv`, `errors_${j.filename}.csv`)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline"
                        style={{ color: 'var(--brand-primary)' }}
                      >
                        <Download className="h-3.5 w-3.5" />
                        <span>Download Error CSV ({j.errorRows})</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Lead Directory with Search, Filters & Bulk Edits */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="border-b border-[var(--border-subtle)] px-5 py-3 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  Lead Directory ({overview?.totalFiltered ?? overview?.leads.length ?? 0} matching)
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="h-3.5 w-3.5 text-[var(--text-secondary)] absolute left-2.5 top-2" />
                    <input
                      value={searchQ}
                      onChange={(e) => setSearchQ(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void load();
                      }}
                      placeholder="Search name, phone, tag, field..."
                      className="w-52 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] pl-8 pr-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                    />
                  </div>
                  <select
                    value={selectedListId}
                    onChange={(e) => setSelectedListId(e.target.value)}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    <option value="">All Lists</option>
                    {(overview?.lists || []).map((l) => (
                      <option key={l.id} value={String(l.id)}>
                        {l.name} ({l.validRows})
                      </option>
                    ))}
                  </select>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    <option value="all">All Statuses</option>
                    <option value="pending">Pending</option>
                    <option value="dialed">Dialed</option>
                    <option value="completed">Completed</option>
                    <option value="suppressed">Suppressed</option>
                  </select>
                  <select
                    value={dndFilter}
                    onChange={(e) => setDndFilter(e.target.value)}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    <option value="all">All DND States</option>
                    <option value="clear">DND Clear</option>
                    <option value="suppressed">DND / Opt-Out</option>
                  </select>
                  {overview && overview.availableTags.length > 0 && (
                    <select
                      value={tagFilter}
                      onChange={(e) => setTagFilter(e.target.value)}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                    >
                      <option value="">All Tags</option>
                      {overview.availableTags.map((t) => (
                        <option key={t} value={t}>
                          Tag: {t}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    onClick={() => void load()}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    <Filter className="h-3 w-3" />
                    <span>Apply</span>
                  </button>
                </div>
              </div>

              {canEdit && selectedLeadIds.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs">
                  <CheckSquare className="h-3.5 w-3.5 text-[var(--brand-primary)]" />
                  <span className="font-semibold text-[var(--text-primary)] tabular-nums">
                    {selectedLeadIds.length} selected
                  </span>
                  <select
                    value={bulkStatus}
                    onChange={(e) => setBulkStatus(e.target.value)}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  >
                    <option value="">Keep Status</option>
                    <option value="pending">Set Pending</option>
                    <option value="dialed">Set Dialed</option>
                    <option value="completed">Set Completed</option>
                    <option value="suppressed">Set Suppressed</option>
                  </select>
                  <input
                    value={bulkAddTag}
                    onChange={(e) => setBulkAddTag(e.target.value)}
                    placeholder="+ Add tags (comma)"
                    className="w-36 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  />
                  <input
                    value={bulkRemoveTag}
                    onChange={(e) => setBulkRemoveTag(e.target.value)}
                    placeholder="- Remove tags"
                    className="w-32 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs"
                  />
                  <button
                    type="button"
                    disabled={bulkWorking}
                    onClick={() => void handleBulkEdit(false)}
                    className="rounded px-3 py-1 text-xs font-medium text-white disabled:opacity-50"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    Apply Bulk Edit
                  </button>
                  <button
                    type="button"
                    disabled={bulkWorking}
                    onClick={() => void handleBulkEdit(true)}
                    className="rounded px-3 py-1 text-xs font-medium"
                    style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
                  >
                    Bulk Opt-Out / DND
                  </button>
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    {canEdit && (
                      <th className="w-8 px-3 py-2.5">
                        <input
                          type="checkbox"
                          checked={
                            (overview?.leads.length || 0) > 0 &&
                            (overview?.leads || []).every((l) => selectedLeadIds.includes(l.id))
                          }
                          onChange={toggleSelectAllVisible}
                        />
                      </th>
                    )}
                    <th className="px-4 py-2.5 font-medium">Name &amp; Tags</th>
                    <th className="px-4 py-2.5 font-medium">Phone (E.164)</th>
                    <th className="px-4 py-2.5 font-medium">Custom Variables</th>
                    <th className="px-4 py-2.5 font-medium">Compliance</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    {canEdit && <th className="px-4 py-2.5 font-medium text-right">Edit</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(overview?.leads || []).map((l) => (
                    <tr key={l.id} className="hover:bg-[var(--bg-subtle)]/50">
                      {canEdit && (
                        <td className="px-3 py-2.5">
                          <input
                            type="checkbox"
                            checked={selectedLeadIds.includes(l.id)}
                            onChange={() => toggleLeadSelection(l.id)}
                          />
                        </td>
                      )}
                      <td className="px-4 py-2.5">
                        <div className="font-medium text-[var(--text-primary)]">{l.fullName}</div>
                        {l.tagsJson && l.tagsJson.length > 0 && (
                          <div className="mt-0.5 text-[11px] font-mono text-[var(--text-secondary)]">
                            {l.tagsJson.join(' · ')}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono tabular-nums text-[var(--text-primary)]">
                        {l.phoneDisplay}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        {Object.entries(l.customDataJson || {})
                          .map(([k, v]) => `${k}: ${String(v)}`)
                          .join(' · ') || '—'}
                      </td>
                      <td className="px-4 py-2.5">
                        {l.dndFlag || l.optOutFlag ? (
                          <StatusLabel label="DND / Opt-Out" tone="danger" />
                        ) : (
                          <span className="text-[var(--text-secondary)]">Clear</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusLabel label={l.status} />
                      </td>
                      {canEdit && (
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => openLeadEditor(l)}
                            className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
                            style={{ color: 'var(--brand-primary)' }}
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>Edit</span>
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                  {overview && overview.leads.length === 0 && (
                    <tr>
                      <td colSpan={canEdit ? 7 : 5} className="px-4 py-8 text-center text-xs text-[var(--text-secondary)]">
                        No leads match the selected search or filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'fields' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
            <div className="border-b border-[var(--border-subtle)] px-5 py-3 text-xs font-semibold text-[var(--text-primary)]">
              Defined Tenant Lead Fields &amp; Validation Schema
            </div>
            <table className="w-full text-left text-xs">
              <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Key</th>
                  <th className="px-4 py-2.5 font-medium">Label</th>
                  <th className="px-4 py-2.5 font-medium">Type &amp; Rules</th>
                  <th className="px-4 py-2.5 font-medium">pass_to_agent</th>
                  {canEdit && <th className="px-4 py-2.5 font-medium text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {fields.map((f) => {
                  const vr = f.validationRulesJson || {};
                  const summaryParts: string[] = [];
                  if (f.fieldType === 'choice' && (f.optionsJson || []).length > 0) {
                    summaryParts.push(`Choices: ${(f.optionsJson || []).join(', ')}`);
                  }
                  if (vr.min !== undefined || vr.max !== undefined) {
                    summaryParts.push(`Range: ${vr.min ?? '−∞'}..${vr.max ?? '∞'}`);
                  }
                  if (vr.minLength !== undefined || vr.maxLength !== undefined) {
                    summaryParts.push(`Len: ${vr.minLength ?? 0}..${vr.maxLength ?? '∞'}`);
                  }
                  if (vr.pattern) summaryParts.push(`Regex: ${vr.pattern}`);
                  if (vr.minDate || vr.maxDate) summaryParts.push(`Dates: ${vr.minDate || '*'}..${vr.maxDate || '*'}`);

                  return (
                    <tr key={f.id}>
                      <td className="px-4 py-2.5 font-mono text-[var(--text-primary)]">{f.fieldKey}</td>
                      <td className="px-4 py-2.5 text-[var(--text-primary)]">
                        {f.label} {f.required && <span className="text-[var(--status-danger-text)]">*</span>}
                      </td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                        <span className="font-medium text-[var(--text-primary)]">{f.fieldType}</span>
                        {summaryParts.length > 0 && (
                          <div className="text-[11px] font-mono">{summaryParts.join(' · ')}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">
                        {f.passToAgent ?? f.isAgentVar ? (
                          <StatusLabel label="Pass to Agent" tone="success" />
                        ) : (
                          <span>Storage only</span>
                        )}
                      </td>
                      {canEdit && (
                        <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-3">
                          <button
                            type="button"
                            onClick={() => startEditField(f)}
                            className="text-xs font-medium hover:underline"
                            style={{ color: 'var(--brand-primary)' }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteField(f.id, f.label)}
                            className="text-xs font-medium text-[var(--status-danger-text)] hover:underline"
                          >
                            Delete
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {canEdit && (
            <form
              onSubmit={(e) => void handleSaveField(e)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  {editingFieldId ? 'Edit Custom Field' : 'Add Custom Field'}
                </h3>
                {editingFieldId && (
                  <button
                    type="button"
                    onClick={resetFieldForm}
                    className="text-xs text-[var(--text-secondary)] underline"
                  >
                    Cancel Edit
                  </button>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Field Key</label>
                <input
                  required
                  disabled={Boolean(editingFieldId)}
                  value={fieldForm.fieldKey}
                  onChange={(e) =>
                    setFieldForm({ ...fieldForm, fieldKey: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') })
                  }
                  placeholder="loan_tenure_months"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Display Label</label>
                <input
                  required
                  value={fieldForm.label}
                  onChange={(e) => setFieldForm({ ...fieldForm, label: e.target.value })}
                  placeholder="Loan Tenure (Months)"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Data Type</label>
                <select
                  value={fieldForm.fieldType}
                  onChange={(e) =>
                    setFieldForm({
                      ...fieldForm,
                      fieldType: e.target.value as 'text' | 'number' | 'date' | 'boolean' | 'choice',
                    })
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <option value="text">Text</option>
                  <option value="number">Number</option>
                  <option value="date">Date</option>
                  <option value="boolean">Boolean</option>
                  <option value="choice">Choice</option>
                </select>
              </div>

              {fieldForm.fieldType === 'choice' && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    Allowed Choices (comma-separated)
                  </label>
                  <input
                    required
                    value={fieldForm.optionsCsv}
                    onChange={(e) => setFieldForm({ ...fieldForm, optionsCsv: e.target.value })}
                    placeholder="Salaried, Self-Employed, Business"
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                  />
                </div>
              )}

              {fieldForm.fieldType === 'text' && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    min={0}
                    value={fieldForm.minLength}
                    onChange={(e) => setFieldForm({ ...fieldForm, minLength: e.target.value })}
                    placeholder="Min len"
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="number"
                    min={1}
                    value={fieldForm.maxLength}
                    onChange={(e) => setFieldForm({ ...fieldForm, maxLength: e.target.value })}
                    placeholder="Max len"
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
                  />
                  <input
                    value={fieldForm.pattern}
                    onChange={(e) => setFieldForm({ ...fieldForm, pattern: e.target.value })}
                    placeholder="Optional Regex pattern"
                    className="col-span-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
              )}

              {fieldForm.fieldType === 'number' && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    value={fieldForm.min}
                    onChange={(e) => setFieldForm({ ...fieldForm, min: e.target.value })}
                    placeholder="Min value"
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-xs"
                  />
                  <input
                    type="number"
                    value={fieldForm.max}
                    onChange={(e) => setFieldForm({ ...fieldForm, max: e.target.value })}
                    placeholder="Max value"
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
              )}

              {fieldForm.fieldType === 'date' && (
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="date"
                    value={fieldForm.minDate}
                    onChange={(e) => setFieldForm({ ...fieldForm, minDate: e.target.value })}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
                  />
                  <input
                    type="date"
                    value={fieldForm.maxDate}
                    onChange={(e) => setFieldForm({ ...fieldForm, maxDate: e.target.value })}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs"
                  />
                </div>
              )}

              <label className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={fieldForm.required}
                  onChange={(e) => setFieldForm({ ...fieldForm, required: e.target.checked })}
                />
                <span>Required during CSV / Excel upload</span>
              </label>
              <label className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  checked={fieldForm.passToAgent}
                  onChange={(e) => setFieldForm({ ...fieldForm, passToAgent: e.target.checked })}
                />
                <span>pass_to_agent (Expose to AI voice agent prompt)</span>
              </label>
              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{editingFieldId ? 'Save Changes' : 'Add Field'}</span>
              </button>
            </form>
          )}
        </div>
      )}

      {subTab === 'dnc' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="lg:col-span-2 space-y-6">
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  Suppressed Numbers (DND &amp; Customer Opt-Outs)
                </span>
                {canEdit && (
                  <button
                    type="button"
                    disabled={rescanning}
                    onClick={() => void handleRescanDirectory()}
                    className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline disabled:opacity-50"
                    style={{ color: 'var(--brand-primary)' }}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${rescanning ? 'animate-spin' : ''}`} />
                    <span>Re-scan Lead Directory</span>
                  </button>
                )}
              </div>
              <table className="w-full text-left text-xs">
                <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Masked Number</th>
                    <th className="px-4 py-2.5 font-medium">Source</th>
                    <th className="px-4 py-2.5 font-medium">Reason</th>
                    {canEdit && <th className="px-4 py-2.5 font-medium text-right">Remove</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(overview?.dncOptOuts || []).map((d) => (
                    <tr key={d.id}>
                      <td className="px-4 py-2.5 font-mono text-[var(--text-primary)]">{d.phoneMasked}</td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">{d.source}</td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">{d.reason}</td>
                      {canEdit && (
                        <td className="px-4 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => void handleDeleteDnd(d.id)}
                            className="inline-flex items-center gap-1 text-xs text-[var(--status-danger-text)] hover:underline"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>Remove</span>
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Bulk DND Check */}
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">Bulk DND Scrubbing Check</h3>
                <button
                  type="button"
                  onClick={() => void handleBulkDndCheck()}
                  className="rounded-md px-3 py-1.5 text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--brand-accent)' }}
                >
                  Check Numbers
                </button>
              </div>
              <textarea
                rows={3}
                value={bulkDndInput}
                onChange={(e) => setBulkDndInput(e.target.value)}
                placeholder="Enter one phone number per line or comma-separated..."
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
              />
              {bulkDndResult && (
                <div className="space-y-2">
                  <div className="font-mono text-xs tabular-nums text-[var(--text-secondary)]">
                    Checked: {bulkDndResult.summary.checked} · Clear: {bulkDndResult.summary.clear} · Suppressed: {bulkDndResult.summary.suppressed} · Invalid: {bulkDndResult.summary.invalid}
                  </div>
                  <div className="max-h-48 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded border border-[var(--border-subtle)]">
                    {bulkDndResult.results.map((r, idx) => (
                      <div key={idx} className="flex items-center justify-between px-3 py-2 text-xs">
                        <span className="font-mono text-[var(--text-primary)]">{r.phoneDisplay}</span>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-[var(--text-secondary)]">{r.reason}</span>
                          <StatusLabel
                            label={r.status}
                            tone={r.status === 'clear' ? 'success' : r.status === 'suppressed' ? 'danger' : 'warning'}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {canEdit && (
            <form
              onSubmit={(e) => void handleAddDnd(e)}
              className="h-fit rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <ShieldAlert className="h-4 w-4 text-[var(--status-danger-text)]" />
                <span>Suppress Phone Number</span>
              </div>
              <input
                required
                value={dndPhone}
                onChange={(e) => setDndPhone(e.target.value)}
                placeholder="+91 98XXXXXXXX"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
              />
              <select
                value={dndSource}
                onChange={(e) => setDndSource(e.target.value as 'admin' | 'user_opt_out' | 'dnd')}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              >
                <option value="admin">Admin Suppression</option>
                <option value="user_opt_out">Customer Opt-Out</option>
                <option value="dnd">National / Registry DND</option>
              </select>
              <input
                required
                value={dndReason}
                onChange={(e) => setDndReason(e.target.value)}
                placeholder="Reason"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
              <button
                type="submit"
                className="w-full rounded-md px-3 py-2 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                Add to Suppression List
              </button>
            </form>
          )}
        </div>
      )}

      {/* Single Lead Inline Modal */}
      {editingLead && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form
            onSubmit={(e) => void handleSaveSingleLead(e)}
            className="w-full max-w-md rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-3">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">Edit Lead Record</h3>
                <div className="font-mono text-xs text-[var(--text-secondary)]">{editingLead.phoneDisplay}</div>
              </div>
              <button type="button" onClick={() => setEditingLead(null)}>
                <X className="h-4 w-4 text-[var(--text-secondary)]" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Full Name</label>
              <input
                required
                value={editLeadName}
                onChange={(e) => setEditLeadName(e.target.value)}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Tags (comma-separated)</label>
              <input
                value={editLeadTags}
                onChange={(e) => setEditLeadTags(e.target.value)}
                placeholder="priority, warm, west"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Status</label>
              <select
                value={editLeadStatus}
                onChange={(e) => setEditLeadStatus(e.target.value as 'pending' | 'dialed' | 'completed' | 'suppressed')}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              >
                <option value="pending">Pending</option>
                <option value="dialed">Dialed</option>
                <option value="completed">Completed</option>
                <option value="suppressed">Suppressed</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-xs text-[var(--text-primary)]">
              <input
                type="checkbox"
                checked={editLeadOptOut}
                onChange={(e) => setEditLeadOptOut(e.target.checked)}
              />
              <span>Mark as Opt-Out / DND Suppressed</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingLead(null)}
                className="rounded-md border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-md px-4 py-1.5 text-xs font-medium text-white"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                Save Lead
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
