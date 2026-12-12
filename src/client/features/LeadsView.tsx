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
import { ApiError, useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
import { EditDrawer } from '../components/EditDrawer.tsx';
import { ConfirmActionModal, DependencyConflictState } from '../components/ConfirmActionModal.tsx';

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

  // Single-lead Edit & Create Drawer state
  const [editingLead, setEditingLead] = useState<LeadRow | null>(null);
  const [editLeadName, setEditLeadName] = useState('');
  const [editLeadPhone, setEditLeadPhone] = useState('');
  const [editLeadCountryCode, setEditLeadCountryCode] = useState('+91');
  const [editLeadListId, setEditLeadListId] = useState<number>(0);
  const [editLeadTags, setEditLeadTags] = useState('');
  const [editLeadStatus, setEditLeadStatus] = useState<'pending' | 'dialed' | 'completed' | 'suppressed' | 'archived'>('pending');
  const [editLeadOptOut, setEditLeadOptOut] = useState(false);
  const [editLeadDnd, setEditLeadDnd] = useState(false);
  const [editLeadCustomData, setEditLeadCustomData] = useState<Record<string, unknown>>({});
  const [savingLead, setSavingLead] = useState(false);
  const [leadDrawerErr, setLeadDrawerErr] = useState<string | null>(null);

  const [addLeadDrawer, setAddLeadDrawer] = useState<{
    listId: number;
    fullName: string;
    phone: string;
    defaultCountryCode: string;
    tags: string;
    dndFlag: boolean;
    optOutFlag: boolean;
    customData: Record<string, unknown>;
  } | null>(null);
  const [savingAddLead, setSavingAddLead] = useState(false);
  const [addLeadErr, setAddLeadErr] = useState<string | null>(null);

  // Lead List Edit Drawer state
  const [editListDrawer, setEditListDrawer] = useState<{
    id: number;
    name: string;
    status: 'ready' | 'archived';
  } | null>(null);
  const [savingList, setSavingList] = useState(false);
  const [listDrawerErr, setListDrawerErr] = useState<string | null>(null);

  // DND Entry Edit Drawer state
  const [editDndDrawer, setEditDndDrawer] = useState<{
    id: number;
    phoneMasked: string;
    source: 'admin' | 'user_opt_out' | 'dnd';
    reason: string;
  } | null>(null);
  const [savingDnd, setSavingDnd] = useState(false);
  const [dndDrawerErr, setDndDrawerErr] = useState<string | null>(null);

  // Dependency-safe Confirm Modal (leads / lists / dnc)
  const [confirmTarget, setConfirmTarget] = useState<{
    kind: 'lead' | 'list' | 'dnc';
    id: number;
    label: string;
    canArchive: boolean;
    conflict: DependencyConflictState | null;
    busy: 'archive' | 'delete' | null;
    error: string | null;
  } | null>(null);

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

  const openAddLeadDrawer = () => {
    setAddLeadErr(null);
    const defaultList =
      (selectedListId ? Number(selectedListId) : 0) ||
      overview?.lists.find((l) => l.status !== 'archived')?.id ||
      overview?.lists[0]?.id ||
      0;
    const initCustom: Record<string, unknown> = {};
    for (const f of fields) {
      if (f.fieldType === 'boolean') initCustom[f.fieldKey] = false;
      else initCustom[f.fieldKey] = '';
    }
    setAddLeadDrawer({
      listId: defaultList,
      fullName: '',
      phone: '',
      defaultCountryCode: '+91',
      tags: '',
      dndFlag: false,
      optOutFlag: false,
      customData: initCustom,
    });
  };

  const handleCreateSingleLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addLeadDrawer) return;
    setSavingAddLead(true);
    setAddLeadErr(null);
    try {
      const cleanedCustom: Record<string, unknown> = {};
      for (const f of fields) {
        const raw = addLeadDrawer.customData[f.fieldKey];
        if (f.fieldType === 'boolean') {
          cleanedCustom[f.fieldKey] = Boolean(raw);
        } else if (raw !== '' && raw !== undefined && raw !== null) {
          cleanedCustom[f.fieldKey] = f.fieldType === 'number' ? Number(raw) : raw;
        }
      }
      await apiFetch('/api/leads', {
        method: 'POST',
        body: JSON.stringify({
          listId: addLeadDrawer.listId,
          fullName: addLeadDrawer.fullName.trim(),
          phone: addLeadDrawer.phone.trim(),
          defaultCountryCode: addLeadDrawer.defaultCountryCode,
          customData: cleanedCustom,
          tags: addLeadDrawer.tags
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
          dndFlag: addLeadDrawer.dndFlag,
          optOutFlag: addLeadDrawer.optOutFlag,
        }),
      });
      setAddLeadDrawer(null);
      setStatusMsg({ text: `Lead "${addLeadDrawer.fullName.trim()}" added.`, tone: 'success' });
      await load();
    } catch (err) {
      setAddLeadErr(err instanceof Error ? err.message : 'Unable to create lead.');
    } finally {
      setSavingAddLead(false);
    }
  };

  const openLeadEditor = (lead: LeadRow) => {
    setLeadDrawerErr(null);
    setEditingLead(lead);
    setEditLeadName(lead.fullName);
    setEditLeadPhone('');
    setEditLeadCountryCode('+91');
    setEditLeadListId(lead.listId);
    setEditLeadTags((lead.tagsJson || []).join(', '));
    setEditLeadStatus((lead.status as 'pending' | 'dialed' | 'completed' | 'suppressed' | 'archived') || 'pending');
    setEditLeadOptOut(lead.optOutFlag);
    setEditLeadDnd(lead.dndFlag);
    setEditLeadCustomData({ ...(lead.customDataJson || {}) });
  };

  const handleSaveSingleLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLead) return;
    setSavingLead(true);
    setLeadDrawerErr(null);
    try {
      const customData: Record<string, unknown> = { ...editLeadCustomData };
      for (const f of fields) {
        if (f.fieldType === 'number' && customData[f.fieldKey] !== '' && customData[f.fieldKey] !== undefined) {
          customData[f.fieldKey] = Number(customData[f.fieldKey]);
        }
      }
      const payload: Record<string, unknown> = {
        fullName: editLeadName.trim(),
        listId: editLeadListId,
        tags: editLeadTags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        status: editLeadStatus,
        optOutFlag: editLeadOptOut,
        dndFlag: editLeadDnd,
        customData,
      };
      if (editLeadPhone.trim()) {
        payload.phone = editLeadPhone.trim();
        payload.defaultCountryCode = editLeadCountryCode;
      }
      await apiFetch(`/api/leads/${editingLead.id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditingLead(null);
      setStatusMsg({ text: 'Lead updated.', tone: 'success' });
      await load();
    } catch (err) {
      setLeadDrawerErr(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSavingLead(false);
    }
  };

  const handleSaveListEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editListDrawer) return;
    setSavingList(true);
    setListDrawerErr(null);
    try {
      await apiFetch(`/api/leads/lists/${editListDrawer.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editListDrawer.name.trim(),
          status: editListDrawer.status,
        }),
      });
      setEditListDrawer(null);
      setStatusMsg({ text: `Lead list "${editListDrawer.name.trim()}" updated.`, tone: 'success' });
      await load();
    } catch (err) {
      setListDrawerErr(err instanceof Error ? err.message : 'Unable to update lead list.');
    } finally {
      setSavingList(false);
    }
  };

  const handleSaveDndEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editDndDrawer) return;
    setSavingDnd(true);
    setDndDrawerErr(null);
    try {
      await apiFetch(`/api/leads/dnc/${editDndDrawer.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          source: editDndDrawer.source,
          reason: editDndDrawer.reason.trim(),
        }),
      });
      setEditDndDrawer(null);
      setStatusMsg({ text: 'Suppression entry updated.', tone: 'success' });
      await load();
    } catch (err) {
      setDndDrawerErr(err instanceof Error ? err.message : 'Unable to update suppression entry.');
    } finally {
      setSavingDnd(false);
    }
  };

  const executeConfirmAction = async (mode: 'archive' | 'delete') => {
    if (!confirmTarget) return;
    setConfirmTarget((prev) => (prev ? { ...prev, busy: mode, error: null } : null));
    try {
      const isForce = mode === 'delete' && confirmTarget.conflict !== null;
      const qs = mode === 'archive' ? '?mode=archive' : isForce ? '?force=true' : '';
      const url =
        confirmTarget.kind === 'lead'
          ? `/api/leads/${confirmTarget.id}${qs}`
          : confirmTarget.kind === 'list'
          ? `/api/leads/lists/${confirmTarget.id}${qs}`
          : `/api/leads/dnc/${confirmTarget.id}`;
      await apiFetch(url, { method: 'DELETE' });
      setStatusMsg({
        text:
          mode === 'archive'
            ? `"${confirmTarget.label}" archived.`
            : `"${confirmTarget.label}" removed.`,
        tone: 'info',
      });
      setConfirmTarget(null);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'FC_HAS_DEPENDENCIES') {
        const body = err.data || {};
        setConfirmTarget((prev) =>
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
      setConfirmTarget((prev) =>
        prev ? { ...prev, busy: null, error: err instanceof Error ? err.message : 'Action failed.' } : null
      );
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

  const requestDeleteDnd = (d: LeadOverviewResponse['dncOptOuts'][number]) => {
    setConfirmTarget({
      kind: 'dnc',
      id: d.id,
      label: d.phoneMasked,
      canArchive: false,
      conflict: null,
      busy: null,
      error: null,
    });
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

          {/* Lead Lists Registry */}
          {overview && overview.lists.length > 0 && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
              <div className="border-b border-[var(--border-subtle)] px-5 py-3 text-xs font-semibold text-[var(--text-primary)]">
                Lead Lists ({overview.lists.length})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                    <tr>
                      <th className="px-4 py-2 font-medium">List Name</th>
                      <th className="px-4 py-2 font-medium text-right">Valid Leads</th>
                      <th className="px-4 py-2 font-medium text-right">Errors</th>
                      <th className="px-4 py-2 font-medium">Status</th>
                      {canEdit && <th className="px-4 py-2 font-medium text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {overview.lists.map((l) => (
                      <tr key={l.id} className={l.status === 'archived' ? 'opacity-65' : ''}>
                        <td className="px-4 py-2.5 font-medium text-[var(--text-primary)]">{l.name}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums">{l.validRows}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[var(--text-secondary)]">
                          {l.errorRows}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusLabel label={l.status} />
                        </td>
                        {canEdit && (
                          <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                            <button
                              type="button"
                              onClick={() => {
                                setListDrawerErr(null);
                                setEditListDrawer({
                                  id: l.id,
                                  name: l.name,
                                  status: l.status === 'archived' ? 'archived' : 'ready',
                                });
                              }}
                              className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
                              style={{ color: 'var(--brand-primary)' }}
                            >
                              <Edit3 className="h-3 w-3" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmTarget({
                                  kind: 'list',
                                  id: l.id,
                                  label: l.name,
                                  canArchive: l.status !== 'archived',
                                  conflict: null,
                                  busy: null,
                                  error: null,
                                })
                              }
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
            </div>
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
                <div className="flex items-center gap-3">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    Lead Directory ({overview?.totalFiltered ?? overview?.leads.length ?? 0} matching)
                  </div>
                  {canEdit && (overview?.lists.length || 0) > 0 && (
                    <button
                      type="button"
                      onClick={openAddLeadDrawer}
                      className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium text-white"
                      style={{ backgroundColor: 'var(--brand-primary)' }}
                    >
                      <Plus className="h-3 w-3" />
                      <span>Add Lead</span>
                    </button>
                  )}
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
                    <option value="archived">Archived</option>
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
                        <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => openLeadEditor(l)}
                            className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
                            style={{ color: 'var(--brand-primary)' }}
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmTarget({
                                kind: 'lead',
                                id: l.id,
                                label: l.fullName,
                                canArchive: l.status !== 'archived',
                                conflict: null,
                                busy: null,
                                error: null,
                              })
                            }
                            className="inline-flex items-center gap-1 text-xs text-[var(--status-danger-text)] hover:underline"
                          >
                            <Trash2 className="h-3 w-3" />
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
                    {canEdit && <th className="px-4 py-2.5 font-medium text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(overview?.dncOptOuts || []).map((d) => (
                    <tr key={d.id}>
                      <td className="px-4 py-2.5 font-mono text-[var(--text-primary)]">{d.phoneMasked}</td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">{d.source}</td>
                      <td className="px-4 py-2.5 text-[var(--text-secondary)]">{d.reason}</td>
                      {canEdit && (
                        <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-3">
                          <button
                            type="button"
                            onClick={() => {
                              setDndDrawerErr(null);
                              setEditDndDrawer({
                                id: d.id,
                                phoneMasked: d.phoneMasked,
                                source:
                                  d.source === 'user_opt_out' || d.source === 'dnd' ? d.source : 'admin',
                                reason: d.reason,
                              });
                            }}
                            className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
                            style={{ color: 'var(--brand-primary)' }}
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => requestDeleteDnd(d)}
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

      {/* Add Lead Slide-Over Drawer */}
      <EditDrawer
        open={Boolean(addLeadDrawer)}
        onClose={() => setAddLeadDrawer(null)}
        title="Add Lead Record"
        subtitle="Create a lead with automatic E.164 normalization, DND check, and custom variables."
        submitLabel="Create Lead"
        onSubmit={(e) => void handleCreateSingleLead(e)}
        saving={savingAddLead}
        error={addLeadErr}
      >
        {addLeadDrawer && (
          <div className="space-y-4 text-xs">
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Lead List</label>
              <select
                value={addLeadDrawer.listId}
                onChange={(e) => setAddLeadDrawer({ ...addLeadDrawer, listId: Number(e.target.value) })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              >
                {(overview?.lists || []).map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({l.validRows} leads)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Full Name</label>
              <input
                required
                value={addLeadDrawer.fullName}
                onChange={(e) => setAddLeadDrawer({ ...addLeadDrawer, fullName: e.target.value })}
                placeholder="e.g. Rohan Kulkarni"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Country Code</label>
                <select
                  value={addLeadDrawer.defaultCountryCode}
                  onChange={(e) => setAddLeadDrawer({ ...addLeadDrawer, defaultCountryCode: e.target.value })}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 font-mono text-xs"
                >
                  <option value="+91">+91</option>
                  <option value="+1">+1</option>
                  <option value="+44">+44</option>
                  <option value="+971">+971</option>
                  <option value="+65">+65</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Phone Number</label>
                <input
                  required
                  value={addLeadDrawer.phone}
                  onChange={(e) => setAddLeadDrawer({ ...addLeadDrawer, phone: e.target.value })}
                  placeholder="9820445511"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                />
              </div>
            </div>
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Tags (comma-separated)</label>
              <input
                value={addLeadDrawer.tags}
                onChange={(e) => setAddLeadDrawer({ ...addLeadDrawer, tags: e.target.value })}
                placeholder="priority, warm"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>

            {fields.length > 0 && (
              <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                <div className="font-semibold text-[var(--text-primary)]">Custom Lead Variables</div>
                {fields.map((f) => {
                  const val = addLeadDrawer.customData[f.fieldKey];
                  const setFieldVal = (next: unknown) =>
                    setAddLeadDrawer({
                      ...addLeadDrawer,
                      customData: { ...addLeadDrawer.customData, [f.fieldKey]: next },
                    });
                  return (
                    <div key={f.id}>
                      <label className="block font-medium text-[var(--text-secondary)] mb-1">
                        {f.label} {f.required && <span className="text-[var(--status-danger-text)]">*</span>}
                      </label>
                      {f.fieldType === 'boolean' ? (
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(val)}
                            onChange={(e) => setFieldVal(e.target.checked)}
                          />
                          <span>Yes / True</span>
                        </label>
                      ) : f.fieldType === 'choice' ? (
                        <select
                          required={f.required}
                          value={String(val ?? '')}
                          onChange={(e) => setFieldVal(e.target.value)}
                          className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                        >
                          <option value="">Select...</option>
                          {(f.optionsJson || []).map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          required={f.required}
                          type={f.fieldType === 'number' ? 'number' : f.fieldType === 'date' ? 'date' : 'text'}
                          value={String(val ?? '')}
                          onChange={(e) => setFieldVal(e.target.value)}
                          className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap gap-4 border-t border-[var(--border-subtle)] pt-3">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={addLeadDrawer.dndFlag}
                  onChange={(e) => setAddLeadDrawer({ ...addLeadDrawer, dndFlag: e.target.checked })}
                />
                <span>Flag as DND</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={addLeadDrawer.optOutFlag}
                  onChange={(e) => setAddLeadDrawer({ ...addLeadDrawer, optOutFlag: e.target.checked })}
                />
                <span>Mark Opt-Out</span>
              </label>
            </div>
          </div>
        )}
      </EditDrawer>

      {/* Single Lead Edit Drawer */}
      <EditDrawer
        open={Boolean(editingLead)}
        onClose={() => setEditingLead(null)}
        title={editingLead ? `Edit Lead — ${editingLead.fullName}` : 'Edit Lead'}
        subtitle={editingLead ? `Current Number: ${editingLead.phoneDisplay}` : undefined}
        submitLabel="Save Lead Changes"
        onSubmit={(e) => void handleSaveSingleLead(e)}
        saving={savingLead}
        error={leadDrawerErr}
      >
        {editingLead && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Full Name</label>
                <input
                  required
                  value={editLeadName}
                  onChange={(e) => setEditLeadName(e.target.value)}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Lead List</label>
                <select
                  value={editLeadListId}
                  onChange={(e) => setEditLeadListId(Number(e.target.value))}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  {(overview?.lists || []).map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Country Code</label>
                <select
                  value={editLeadCountryCode}
                  onChange={(e) => setEditLeadCountryCode(e.target.value)}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 font-mono text-xs"
                >
                  <option value="+91">+91</option>
                  <option value="+1">+1</option>
                  <option value="+44">+44</option>
                  <option value="+971">+971</option>
                  <option value="+65">+65</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="block font-medium text-[var(--text-secondary)] mb-1">
                  Replace Phone Number (Optional)
                </label>
                <input
                  value={editLeadPhone}
                  onChange={(e) => setEditLeadPhone(e.target.value)}
                  placeholder="Leave blank to keep existing phone"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Status</label>
                <select
                  value={editLeadStatus}
                  onChange={(e) =>
                    setEditLeadStatus(
                      e.target.value as 'pending' | 'dialed' | 'completed' | 'suppressed' | 'archived'
                    )
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                >
                  <option value="pending">Pending</option>
                  <option value="dialed">Dialed</option>
                  <option value="completed">Completed</option>
                  <option value="suppressed">Suppressed</option>
                  <option value="archived">Archived</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">Tags (comma-separated)</label>
                <input
                  value={editLeadTags}
                  onChange={(e) => setEditLeadTags(e.target.value)}
                  placeholder="priority, warm, west"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                />
              </div>
            </div>

            {fields.length > 0 && (
              <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                <div className="font-semibold text-[var(--text-primary)]">Custom Lead Variables</div>
                {fields.map((f) => {
                  const val = editLeadCustomData[f.fieldKey];
                  const setFieldVal = (next: unknown) =>
                    setEditLeadCustomData((prev) => ({ ...prev, [f.fieldKey]: next }));
                  return (
                    <div key={f.id}>
                      <label className="block font-medium text-[var(--text-secondary)] mb-1">
                        {f.label} {f.required && <span className="text-[var(--status-danger-text)]">*</span>}
                      </label>
                      {f.fieldType === 'boolean' ? (
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(val)}
                            onChange={(e) => setFieldVal(e.target.checked)}
                          />
                          <span>Yes / True</span>
                        </label>
                      ) : f.fieldType === 'choice' ? (
                        <select
                          value={String(val ?? '')}
                          onChange={(e) => setFieldVal(e.target.value)}
                          className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                        >
                          <option value="">Select...</option>
                          {(f.optionsJson || []).map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type={f.fieldType === 'number' ? 'number' : f.fieldType === 'date' ? 'date' : 'text'}
                          value={String(val ?? '')}
                          onChange={(e) => setFieldVal(e.target.value)}
                          className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex flex-wrap gap-4 border-t border-[var(--border-subtle)] pt-3">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editLeadDnd}
                  onChange={(e) => setEditLeadDnd(e.target.checked)}
                />
                <span>DND Suppressed</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={editLeadOptOut}
                  onChange={(e) => setEditLeadOptOut(e.target.checked)}
                />
                <span>Customer Opt-Out</span>
              </label>
            </div>
          </div>
        )}
      </EditDrawer>

      {/* Lead List Edit Drawer */}
      <EditDrawer
        open={Boolean(editListDrawer)}
        onClose={() => setEditListDrawer(null)}
        title={editListDrawer ? `Edit Lead List — ${editListDrawer.name}` : 'Edit Lead List'}
        submitLabel="Save List Changes"
        onSubmit={(e) => void handleSaveListEdit(e)}
        saving={savingList}
        error={listDrawerErr}
      >
        {editListDrawer && (
          <div className="space-y-4 text-xs">
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">List Name</label>
              <input
                required
                value={editListDrawer.name}
                onChange={(e) => setEditListDrawer({ ...editListDrawer, name: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">List Status</label>
              <select
                value={editListDrawer.status}
                onChange={(e) =>
                  setEditListDrawer({ ...editListDrawer, status: e.target.value as 'ready' | 'archived' })
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              >
                <option value="ready">Ready / Active</option>
                <option value="archived">Archived</option>
              </select>
            </div>
          </div>
        )}
      </EditDrawer>

      {/* DND Entry Edit Drawer */}
      <EditDrawer
        open={Boolean(editDndDrawer)}
        onClose={() => setEditDndDrawer(null)}
        title={editDndDrawer ? `Edit Suppression — ${editDndDrawer.phoneMasked}` : 'Edit Suppression Entry'}
        submitLabel="Save Suppression Changes"
        onSubmit={(e) => void handleSaveDndEdit(e)}
        saving={savingDnd}
        error={dndDrawerErr}
      >
        {editDndDrawer && (
          <div className="space-y-4 text-xs">
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Suppression Source</label>
              <select
                value={editDndDrawer.source}
                onChange={(e) =>
                  setEditDndDrawer({
                    ...editDndDrawer,
                    source: e.target.value as 'admin' | 'user_opt_out' | 'dnd',
                  })
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              >
                <option value="admin">Admin Suppression</option>
                <option value="user_opt_out">Customer Opt-Out</option>
                <option value="dnd">National / Registry DND</option>
              </select>
            </div>
            <div>
              <label className="block font-medium text-[var(--text-secondary)] mb-1">Suppression Reason</label>
              <input
                required
                value={editDndDrawer.reason}
                onChange={(e) => setEditDndDrawer({ ...editDndDrawer, reason: e.target.value })}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
              />
            </div>
          </div>
        )}
      </EditDrawer>

      <ConfirmActionModal
        open={Boolean(confirmTarget)}
        onClose={() => setConfirmTarget(null)}
        title={
          confirmTarget
            ? `Remove ${confirmTarget.kind === 'lead' ? 'Lead' : confirmTarget.kind === 'list' ? 'Lead List' : 'DND Entry'}: ${confirmTarget.label}`
            : 'Confirm Removal'
        }
        description={
          confirmTarget?.kind === 'dnc'
            ? 'Removing this number from the DND suppression registry will allow it to be dialed again.'
            : 'Archiving preserves historical call records and campaign references while hiding the record from active dialing.'
        }
        archiveLabel={confirmTarget?.kind === 'list' ? 'Archive List' : 'Archive Lead'}
        canArchive={Boolean(confirmTarget?.canArchive)}
        dependencyWarning={confirmTarget?.conflict || null}
        busyAction={confirmTarget?.busy || null}
        error={confirmTarget?.error || null}
        onArchive={() => void executeConfirmAction('archive')}
        onConfirmDelete={() => void executeConfirmAction('delete')}
      />
    </div>
  );
};
