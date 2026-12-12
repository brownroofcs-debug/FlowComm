import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpDown,
  ArrowUpRight,
  Bot,
  Link2,
  MoreHorizontal,
  PauseCircle,
  Pencil,
  PhoneCall,
  PlayCircle,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
import { formatDateDdMmmYyyy } from '../../shared/formatters.ts';
import {
  CALL_TYPE_OPTIONS,
  LANGUAGE_CATALOG,
  SPECIALIZATION_OPTIONS,
  inferPrimaryLanguageCode,
  type AgentStudioPayload,
  type CallType,
  type KnowledgeFileSummary,
} from '../../shared/agent-studio.ts';
import { AgentStudio } from './agent-studio/AgentStudio.tsx';
import {
  buildInitialStudioDraft,
  computeStackMetrics,
  findProviderCodeForDriver,
  groupDriversByProvider,
  serializeDraftForCompare,
  type AgentAdminMeta,
  type AgentShareLinkItem,
  type AgentStudioDraft,
  type PromptVersion,
  type StudioStepKey,
  type VoiceCatalogResponse,
  type VoiceChoiceItem,
  type VoicesFetchResponse,
} from './agent-studio/types.ts';

interface AgentItem {
  id: number;
  name: string;
  callType?: CallType;
  specialization?: string;
  enableRag?: boolean;
  voiceLabel: string;
  language: string;
  firstMessage: string;
  activePromptText: string | null;
  activeVersion: number;
  status: string;
  usageType?: string;
  createdAt?: string;
  updatedAt: string;
}

type SortField = 'name' | 'status' | 'createdAt' | 'updatedAt';

function getAgentInitials(name: string): string {
  const words = name
    .trim()
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return 'VA';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

function formatStatusLabel(status: string): string {
  if (!status) return 'Active';
  return status.charAt(0).toUpperCase() + status.slice(1).toLowerCase();
}

export const AgentsView: React.FC = () => {
  const { apiFetch, profile } = useAuth();
  const isPlatformOwner =
    profile?.user.systemRole === 'SUPER_ADMIN' || profile?.user.systemRole === 'PLATFORM_ADMIN';
  const canEditStudio = Boolean(
    isPlatformOwner ||
      profile?.user.systemRole === 'TENANT_ADMIN' ||
      profile?.permissions.start_pause_stop_campaigns
  );
  const canManageShareLinks = Boolean(profile?.permissions.start_pause_stop_campaigns);

  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [loadingAgents, setLoadingAgents] = useState(true);
  const [viewMode, setViewMode] = useState<'list' | 'studio'>('list');
  const [studioInitialStep, setStudioInitialStep] = useState<StudioStepKey>('identity');
  const [studioTestSubTab, setStudioTestSubTab] = useState<'test' | 'share'>('test');

  // Directory Table Search, Filters & Sort
  const [searchQuery, setSearchQuery] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused' | 'draft'>('all');
  const [languageFilter, setLanguageFilter] = useState<string>('all');
  const [sortField, setSortField] = useState<SortField>('updatedAt');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [openMenuAgentId, setOpenMenuAgentId] = useState<number | null>(null);
  const [listBanner, setListBanner] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [pendingDeleteAgent, setPendingDeleteAgent] = useState<AgentItem | null>(null);

  // Studio Active Agent State
  const [studioAgent, setStudioAgent] = useState<AgentStudioPayload | null>(null);
  const [savedDraft, setSavedDraft] = useState<AgentStudioDraft | null>(null);
  const [draft, setDraft] = useState<AgentStudioDraft | null>(null);
  const [knowledgeFiles, setKnowledgeFiles] = useState<KnowledgeFileSummary[]>([]);
  const [adminMeta, setAdminMeta] = useState<AgentAdminMeta | null>(null);
  const [versions, setVersions] = useState<PromptVersion[]>([]);
  const [shareLinks, setShareLinks] = useState<AgentShareLinkItem[]>([]);
  const [loadingShareLinks, setLoadingShareLinks] = useState(false);

  // Admin-only engine catalog & voice options (never fetched for tenant roles)
  const [catalog, setCatalog] = useState<VoiceCatalogResponse | null>(null);
  const [editVoices, setEditVoices] = useState<VoiceChoiceItem[]>([]);
  const [editVoicesNote, setEditVoicesNote] = useState<string | null>(null);
  const [loadingEditVoices, setLoadingEditVoices] = useState(false);
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  const [savingStudio, setSavingStudio] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [deletingAgent, setDeletingAgent] = useState(false);
  const [saveBanner, setSaveBanner] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Create New Agent Builder State (Admin only)
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createCallType, setCreateCallType] = useState<CallType>('both');
  const [createSpecialization, setCreateSpecialization] = useState('General');
  const [createVoiceLabel, setCreateVoiceLabel] = useState('');
  const [createLanguage, setCreateLanguage] = useState('en-IN / hi-IN');
  const [createStatus, setCreateStatus] = useState<'active' | 'paused' | 'draft'>('active');
  const [createFirstMsg, setCreateFirstMsg] = useState(
    'Hello! Thank you for calling. How may I assist you today?'
  );
  const [createPrompt, setCreatePrompt] = useState(
    'You are a polite, knowledgeable voice advisor. Greet callers naturally, understand their requirement clearly, answer concisely in 1 to 3 spoken sentences, and confirm next steps.'
  );
  const [createSttDriver, setCreateSttDriver] = useState('');
  const [createLlmDriver, setCreateLlmDriver] = useState('');
  const [createTtsDriver, setCreateTtsDriver] = useState('');
  const [createVoiceName, setCreateVoiceName] = useState('');
  const [createVoices, setCreateVoices] = useState<VoiceChoiceItem[]>([]);
  const [createVoicesNote, setCreateVoicesNote] = useState<string | null>(null);
  const [loadingCreateVoices, setLoadingCreateVoices] = useState(false);
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Close row action popover when clicking outside or pressing Escape
  useEffect(() => {
    if (openMenuAgentId === null) return;
    const handleOutside = () => setOpenMenuAgentId(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuAgentId(null);
    };
    window.addEventListener('click', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('click', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [openMenuAgentId]);

  const fetchVoicesFor = async (
    ttsDriver: string,
    target: 'edit' | 'create',
    refresh = false,
    preferredVoice?: string
  ) => {
    if (!isPlatformOwner || !ttsDriver) return;
    if (target === 'edit') {
      setLoadingEditVoices(true);
      setEditVoicesNote(null);
    } else {
      setLoadingCreateVoices(true);
      setCreateVoicesNote(null);
    }
    try {
      const res = await apiFetch<VoicesFetchResponse>(
        `/api/admin/voices?ttsDriver=${encodeURIComponent(ttsDriver)}${refresh ? '&refresh=true' : ''}`
      );
      const list = res.voices || [];
      if (target === 'edit') {
        setEditVoices(list);
        setEditVoicesNote(res.note || null);
        const resolvedVoice =
          preferredVoice && list.some((v) => v.id === preferredVoice)
            ? preferredVoice
            : list[0]?.id || '';
        if (resolvedVoice) {
          setDraft((prev) => (prev ? { ...prev, voiceName: resolvedVoice } : prev));
        }
      } else {
        setCreateVoices(list);
        setCreateVoicesNote(res.note || null);
        if (preferredVoice && list.some((v) => v.id === preferredVoice)) {
          setCreateVoiceName(preferredVoice);
        } else if (list[0]) {
          setCreateVoiceName(list[0].id);
        }
      }
    } catch {
      if (target === 'edit') setEditVoices([]);
      else setCreateVoices([]);
    } finally {
      if (target === 'edit') setLoadingEditVoices(false);
      else setLoadingCreateVoices(false);
    }
  };

  const loadVoiceCatalog = async (): Promise<VoiceCatalogResponse | null> => {
    if (!isPlatformOwner) return null;
    try {
      const cat = await apiFetch<VoiceCatalogResponse>('/api/admin/voice-catalog');
      setCatalog(cat);
      if (!createSttDriver && cat.stt[0]) setCreateSttDriver(cat.stt[0].code);
      if (!createLlmDriver && cat.llm[0]) setCreateLlmDriver(cat.llm[0].code);
      if (!createTtsDriver && cat.tts[0]) {
        setCreateTtsDriver(cat.tts[0].code);
        void fetchVoicesFor(cat.tts[0].code, 'create');
      }
      return cat;
    } catch {
      return null;
    }
  };

  const loadShareLinks = async (agentId: number) => {
    setLoadingShareLinks(true);
    try {
      const sRes = await apiFetch<{ links: AgentShareLinkItem[] }>(
        `/api/agents/${agentId}/share-links`
      );
      setShareLinks(sRes.links || []);
    } catch {
      setShareLinks([]);
    } finally {
      setLoadingShareLinks(false);
    }
  };

  const hydrateStudioAgent = async (
    agentId: number,
    activeCat?: VoiceCatalogResponse | null
  ) => {
    const cat = activeCat || catalog;
    const [studioRes, adminRes] = await Promise.all([
      apiFetch<{ agent: AgentStudioPayload }>(`/api/agents/${agentId}`),
      isPlatformOwner
        ? apiFetch<{ agentMeta: AgentAdminMeta; versions: PromptVersion[] }>(
            `/api/admin/agents/${agentId}/versions`
          ).catch(() => null)
        : Promise.resolve(null),
      loadShareLinks(agentId),
    ]);

    const payload = studioRes.agent;
    setStudioAgent(payload);
    setKnowledgeFiles(payload.knowledgeFiles || []);

    if (adminRes) {
      setAdminMeta(adminRes.agentMeta);
      setVersions(adminRes.versions || []);
    } else {
      setAdminMeta(null);
      setVersions([]);
    }

    const initialDraft = buildInitialStudioDraft(
      payload,
      adminRes?.agentMeta || null,
      cat
    );
    setSavedDraft(initialDraft);
    setDraft(initialDraft);

    if (isPlatformOwner && initialDraft.ttsDriver) {
      await fetchVoicesFor(initialDraft.ttsDriver, 'edit', false, initialDraft.voiceName);
    }
  };

  const load = async (targetAgentId?: number) => {
    setLoadingAgents(true);
    try {
      const [res, cat] = await Promise.all([
        apiFetch<{ agents: AgentItem[] }>('/api/agents'),
        catalog ? Promise.resolve(catalog) : loadVoiceCatalog(),
      ]);
      setAgents(res.agents);
      const chosenId = targetAgentId ?? studioAgent?.id;
      if (chosenId && res.agents.some((a) => a.id === chosenId)) {
        await hydrateStudioAgent(chosenId, cat);
      } else if (viewMode === 'studio' && res.agents[0]) {
        await hydrateStudioAgent(res.agents[0].id, cat);
      } else if (!chosenId) {
        setStudioAgent(null);
      }
    } finally {
      setLoadingAgents(false);
    }
  };

  useEffect(() => {
    void load();
  }, [profile?.tenant.id]);

  const openAgentStudio = async (
    agent: AgentItem,
    step: StudioStepKey = 'identity',
    testSubTab: 'test' | 'share' = 'test'
  ) => {
    setOpenMenuAgentId(null);
    setShowCreateForm(false);
    setSaveBanner(null);
    setSaveError(null);
    setStudioInitialStep(step);
    setStudioTestSubTab(testSubTab);
    setViewMode('studio');
    await hydrateStudioAgent(agent.id);
  };

  const backToDirectory = () => {
    setViewMode('list');
    setPendingDeleteAgent(null);
  };

  const isDirty = useMemo(() => {
    if (!draft || !savedDraft) return false;
    return (
      serializeDraftForCompare(draft, isPlatformOwner) !==
      serializeDraftForCompare(savedDraft, isPlatformOwner)
    );
  }, [draft, savedDraft, isPlatformOwner]);

  const handleSaveStudio = async (changeNoteInput: string) => {
    if (!studioAgent || !draft || !canEditStudio) return;
    setSaveBanner(null);
    setSaveError(null);

    if (draft.name.trim().length < 2) {
      setSaveError('Agent name must be at least 2 characters.');
      return;
    }
    if (draft.firstMessage.trim().length < 2) {
      setSaveError('Opening greeting message must be at least 2 characters.');
      return;
    }
    if (draft.promptText.trim().length < 10) {
      setSaveError('Generative prompt must be at least 10 characters.');
      return;
    }
    if (draft.promptText.trim().length > 100000) {
      setSaveError('Generative prompt must be at most 100,000 characters.');
      return;
    }

    setSavingStudio(true);
    try {
      const cleanChangeNote =
        changeNoteInput.trim().length >= 2 ? changeNoteInput.trim() : 'Workspace studio update';
      const inferredCode = inferPrimaryLanguageCode(
        draft.language,
        draft.behaviorConfig.languagePolicy
      );

      if (isPlatformOwner) {
        await apiFetch(`/api/admin/agents/${studioAgent.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: draft.name.trim(),
            callType: draft.callType,
            specialization: draft.specialization,
            language: draft.language.trim() || studioAgent.language,
            status: draft.status,
            voiceLabel: draft.voiceLabel.trim() || undefined,
            firstMessage: draft.firstMessage.trim(),
            promptText: draft.promptText.trim(),
            sourceOfTruth: draft.sourceOfTruth,
            changeNote: cleanChangeNote,
            enableRag: draft.enableRag,
            callDynamics: draft.callDynamics,
            postCallExtraction: draft.postCallExtraction,
            behaviorConfig: draft.behaviorConfig,
            dictionary: draft.dictionary,
            actionsConfig: draft.actionsConfig,
            engineProfile: {
              sttDriver: draft.sttDriver || undefined,
              llmDriver: draft.llmDriver || undefined,
              ttsDriver: draft.ttsDriver || undefined,
              voiceName: draft.voiceName || undefined,
              languageCode: inferredCode,
            },
          }),
        });
      } else {
        await apiFetch(`/api/agents/${studioAgent.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: draft.name.trim(),
            callType: draft.callType,
            specialization: draft.specialization,
            language: draft.language.trim() || studioAgent.language,
            status: draft.status,
            voiceLabel: draft.voiceLabel.trim() || undefined,
            firstMessage: draft.firstMessage.trim(),
            promptText: draft.promptText.trim(),
            changeNote: cleanChangeNote,
            enableRag: draft.enableRag,
            callDynamics: draft.callDynamics,
            postCallExtraction: draft.postCallExtraction,
            behaviorConfig: draft.behaviorConfig,
            dictionary: draft.dictionary,
            actionsConfig: draft.actionsConfig,
          }),
        });
      }

      setSaveBanner('Saved agent configuration, prompt, knowledge settings, and actions.');
      await load(studioAgent.id);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save agent changes.');
    } finally {
      setSavingStudio(false);
    }
  };

  const handleEditTtsChange = async (nextTts: string) => {
    setDraft((prev) => (prev ? { ...prev, ttsDriver: nextTts } : prev));
    await fetchVoicesFor(nextTts, 'edit');
  };

  const handleCreateTtsChange = async (nextTts: string) => {
    setCreateTtsDriver(nextTts);
    await fetchVoicesFor(nextTts, 'create');
  };

  const handlePreviewVoice = async () => {
    if (!isPlatformOwner || !draft?.ttsDriver || !draft?.voiceName) return;
    setPreviewingVoice(true);
    setSaveError(null);
    try {
      const languageCode = inferPrimaryLanguageCode(
        draft.language,
        draft.behaviorConfig.languagePolicy
      );
      const res = await apiFetch<{
        audioBase64: string | null;
        audioMime: string;
        fallbackReason?: string;
        voiceUsed: string;
      }>('/api/admin/voices/preview', {
        method: 'POST',
        body: JSON.stringify({
          ttsDriver: draft.ttsDriver,
          voiceName: draft.voiceName,
          languageCode,
        }),
      });
      if (res.fallbackReason) {
        setSaveBanner(res.fallbackReason);
      } else {
        setSaveBanner(`Playing sample audio for voice "${res.voiceUsed}".`);
      }
      if (res.audioBase64 && previewAudioRef.current) {
        previewAudioRef.current.src = `data:${res.audioMime || 'audio/wav'};base64,${res.audioBase64}`;
        void previewAudioRef.current.play().catch(() => {});
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to preview voice.');
    } finally {
      setPreviewingVoice(false);
    }
  };

  const handleExplicitSync = async () => {
    if (!studioAgent || !isPlatformOwner) return;
    setSyncingNow(true);
    setSaveBanner(null);
    setSaveError(null);
    try {
      const res = await apiFetch<{ syncStatus: string; sourceOfTruth: string }>(
        `/api/admin/agents/${studioAgent.id}/sync`,
        {
          method: 'POST',
          body: JSON.stringify({ sourceOfTruth: draft?.sourceOfTruth || 'platform' }),
        }
      );
      setSaveBanner(
        `Engine sync status: ${res.syncStatus.toUpperCase()} (Source of truth: ${res.sourceOfTruth}).`
      );
      await hydrateStudioAgent(studioAgent.id);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to sync engine configuration.');
    } finally {
      setSyncingNow(false);
    }
  };

  const handleRollback = async (ver: number) => {
    if (!studioAgent || !isPlatformOwner) return;
    setSaveError(null);
    try {
      await apiFetch(`/api/admin/agents/${studioAgent.id}/rollback/${ver}`, { method: 'POST' });
      setSaveBanner(`Rolled back prompt to v${ver} and synced with the voice engine.`);
      await load(studioAgent.id);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to rollback agent version.');
    }
  };

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isPlatformOwner) return;
    setCreateError(null);
    if (createName.trim().length < 2) {
      setCreateError('Please enter an agent name (at least 2 characters).');
      return;
    }
    if (createFirstMsg.trim().length < 2) {
      setCreateError('First greeting message must be at least 2 characters.');
      return;
    }
    if (createPrompt.trim().length < 10) {
      setCreateError('System prompt must be at least 10 characters.');
      return;
    }
    if (createPrompt.trim().length > 100000) {
      setCreateError('System prompt must be at most 100,000 characters.');
      return;
    }
    setCreatingAgent(true);
    try {
      const selectedVoiceObj = createVoices.find((v) => v.id === createVoiceName);
      const cleanDefaultVoiceLabel =
        createVoiceLabel.trim() ||
        (selectedVoiceObj ? `${selectedVoiceObj.label} Voice` : `${createVoiceName || 'Studio'} Voice`);
      const languageCode = inferPrimaryLanguageCode(createLanguage);

      const res = await apiFetch<{ agent: AgentItem }>('/api/admin/agents', {
        method: 'POST',
        body: JSON.stringify({
          name: createName.trim(),
          callType: createCallType,
          specialization: createSpecialization,
          voiceLabel: cleanDefaultVoiceLabel,
          language: createLanguage.trim() || 'en-IN / hi-IN',
          status: createStatus,
          firstMessage: createFirstMsg.trim(),
          promptText: createPrompt.trim(),
          engineProfile: {
            sttDriver: createSttDriver || undefined,
            llmDriver: createLlmDriver || undefined,
            ttsDriver: createTtsDriver || undefined,
            voiceName: createVoiceName || undefined,
            languageCode,
          },
        }),
      });
      setShowCreateForm(false);
      setCreateName('');
      setCreateVoiceLabel('');
      setListError(null);
      setSaveBanner(`Created voice agent "${res.agent.name}".`);
      setStudioInitialStep('identity');
      setViewMode('studio');
      await load(res.agent.id);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Unable to create agent.');
    } finally {
      setCreatingAgent(false);
    }
  };

  const handleQuickToggleStatus = async (agent: AgentItem) => {
    if (!isPlatformOwner) return;
    setOpenMenuAgentId(null);
    setListError(null);
    setListBanner(null);
    const nextStatus = agent.status === 'active' ? 'paused' : 'active';
    try {
      await apiFetch(`/api/admin/agents/${agent.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          changeNote: `Status changed to ${nextStatus} from directory`,
        }),
      });
      setListBanner(`"${agent.name}" is now ${nextStatus}.`);
      await load();
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'Unable to update agent status.');
    }
  };

  const handleDeleteAgent = async (agentId: number, agentName: string, fromDirectory = false) => {
    if (!isPlatformOwner) return;
    setDeletingAgent(true);
    setSaveError(null);
    setSaveBanner(null);
    setListError(null);
    setListBanner(null);
    try {
      await apiFetch(`/api/admin/agents/${agentId}`, { method: 'DELETE' });
      setPendingDeleteAgent(null);
      setStudioAgent(null);
      setDraft(null);
      setSavedDraft(null);
      setViewMode('list');
      setListBanner(`Deleted agent "${agentName}".`);
      await load();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to delete agent.';
      setPendingDeleteAgent(null);
      if (fromDirectory || viewMode === 'list') {
        setListError(msg);
      } else {
        setSaveError(msg);
      }
    } finally {
      setDeletingAgent(false);
    }
  };

  // Two-tier create builder dropdown groups
  const createSttGroups = useMemo(
    () => (catalog ? groupDriversByProvider(catalog.stt) : []),
    [catalog]
  );
  const createLlmGroups = useMemo(
    () => (catalog ? groupDriversByProvider(catalog.llm) : []),
    [catalog]
  );
  const createTtsGroups = useMemo(
    () => (catalog ? groupDriversByProvider(catalog.tts) : []),
    [catalog]
  );
  const createSttProvider = useMemo(
    () => (catalog ? findProviderCodeForDriver(catalog.stt, createSttDriver) : ''),
    [catalog, createSttDriver]
  );
  const createLlmProvider = useMemo(
    () => (catalog ? findProviderCodeForDriver(catalog.llm, createLlmDriver) : ''),
    [catalog, createLlmDriver]
  );
  const createTtsProvider = useMemo(
    () => (catalog ? findProviderCodeForDriver(catalog.tts, createTtsDriver) : ''),
    [catalog, createTtsDriver]
  );
  const createStackMetrics = useMemo(
    () => computeStackMetrics(catalog, createSttDriver, createLlmDriver, createTtsDriver),
    [catalog, createSttDriver, createLlmDriver, createTtsDriver]
  );

  const availableLanguages = useMemo(
    () => Array.from(new Set(agents.map((a) => a.language).filter(Boolean))),
    [agents]
  );

  const filteredAgents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = agents.filter((a) => {
      if (statusFilter !== 'all' && a.status.toLowerCase() !== statusFilter) return false;
      if (languageFilter !== 'all' && a.language !== languageFilter) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.voiceLabel.toLowerCase().includes(q) ||
        a.language.toLowerCase().includes(q) ||
        (a.specialization || '').toLowerCase().includes(q) ||
        (a.activePromptText || '').toLowerCase().includes(q) ||
        (a.usageType || '').toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      const mul = sortDir === 'asc' ? 1 : -1;
      if (sortField === 'name') return a.name.localeCompare(b.name) * mul;
      if (sortField === 'status') return a.status.localeCompare(b.status) * mul;
      if (sortField === 'createdAt') {
        const ta = new Date(a.createdAt || a.updatedAt).getTime();
        const tb = new Date(b.createdAt || b.updatedAt).getTime();
        return (ta - tb) * mul;
      }
      const ua = new Date(a.updatedAt).getTime();
      const ub = new Date(b.updatedAt).getTime();
      return (ua - ub) * mul;
    });
  }, [agents, searchQuery, statusFilter, languageFilter, sortField, sortDir]);

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'name' || field === 'status' ? 'asc' : 'desc');
    }
  };

  const activeFilterCount =
    (statusFilter !== 'all' ? 1 : 0) + (languageFilter !== 'all' ? 1 : 0);

  return (
    <div className="space-y-5">
      <audio ref={previewAudioRef} className="hidden" />

      {/* Top Page Toolbar — Directory Mode */}
      {viewMode === 'list' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--brand-primary)]">
                <Bot className="h-4 w-4" />
              </div>
              <div>
                <h1 className="text-lg font-semibold tracking-tight text-[var(--text-primary)]">
                  Voice Agents
                </h1>
                <p className="text-xs text-[var(--text-secondary)] tabular-nums">
                  {agents.length} configured {agents.length === 1 ? 'agent' : 'agents'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-secondary)]" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search agents..."
                  className="w-56 sm:w-64 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-8 pr-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none focus:ring-2 focus:ring-[var(--brand-primary)]/30"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowFilters((f) => !f)}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
              >
                <SlidersHorizontal className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
              </button>

              {isPlatformOwner && (
                <button
                  type="button"
                  onClick={() => {
                    setShowCreateForm((v) => !v);
                    setCreateError(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  {showCreateForm ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                  <span>{showCreateForm ? 'Close Builder' : 'Create Voice Agent'}</span>
                </button>
              )}
            </div>
          </div>

          {showFilters && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1 rounded-md bg-[var(--bg-subtle)] p-1">
                  {(['all', 'active', 'paused', 'draft'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setStatusFilter(st)}
                      className={`rounded px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        statusFilter === st
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {st === 'all' ? 'All Statuses' : formatStatusLabel(st)}
                    </button>
                  ))}
                </div>

                <select
                  value={languageFilter}
                  onChange={(e) => setLanguageFilter(e.target.value)}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
                >
                  <option value="all">All Languages</option>
                  {availableLanguages.map((lang) => (
                    <option key={lang} value={lang}>
                      {lang}
                    </option>
                  ))}
                </select>
              </div>

              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('all');
                    setLanguageFilter('all');
                    setSearchQuery('');
                  }}
                  className="text-xs font-medium text-[var(--brand-primary)] hover:underline whitespace-nowrap"
                >
                  Reset filters
                </button>
              )}
            </div>
          )}

          {listBanner && (
            <div
              className="flex items-center justify-between rounded-md px-4 py-2.5 text-xs font-medium"
              style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
            >
              <span>{listBanner}</span>
              <button type="button" onClick={() => setListBanner(null)} className="opacity-75 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {listError && (
            <div
              className="flex items-center justify-between rounded-md px-4 py-2.5 text-xs font-medium"
              style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
            >
              <span>{listError}</span>
              <button type="button" onClick={() => setListError(null)} className="opacity-75 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {pendingDeleteAgent && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
              <div className="text-xs text-[var(--text-primary)]">
                Delete voice agent <span className="font-semibold">"{pendingDeleteAgent.name}"</span>? This action permanently removes the agent if no call history or campaigns are linked.
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPendingDeleteAgent(null)}
                  className="rounded-md border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingAgent}
                  onClick={() => void handleDeleteAgent(pendingDeleteAgent.id, pendingDeleteAgent.name, true)}
                  className="rounded-md px-3.5 py-1.5 text-xs font-medium text-white whitespace-nowrap disabled:opacity-50"
                  style={{ backgroundColor: 'var(--status-danger-text)' }}
                >
                  {deletingAgent ? 'Deleting...' : 'Confirm Delete'}
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {/* Admin-Only Create New Agent Panel */}
      {isPlatformOwner && showCreateForm && viewMode === 'list' && (
        <form
          onSubmit={(e) => void handleCreateAgent(e)}
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                Create New Voice Agent
              </h2>
              <p className="text-xs text-[var(--text-secondary)]">
                Define identity, speech/reasoning engines, and opening script &mdash; then customize dynamics, RAG knowledge, and actions in Studio
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="rounded-md p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              aria-label="Close builder"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {createError && (
            <div
              className="rounded-md px-3.5 py-2 text-xs font-medium"
              style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
            >
              {createError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-4">
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Agent Name
              </label>
              <input
                required
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                placeholder="e.g. Policy Renewal Advisor"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Call Type
              </label>
              <select
                value={createCallType}
                onChange={(e) => setCreateCallType(e.target.value as CallType)}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
              >
                {CALL_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Specialization
              </label>
              <select
                value={createSpecialization}
                onChange={(e) => setCreateSpecialization(e.target.value)}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
              >
                {SPECIALIZATION_OPTIONS.map((spec) => (
                  <option key={spec} value={spec}>
                    {spec}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Language
              </label>
              <select
                value={createLanguage}
                onChange={(e) => setCreateLanguage(e.target.value)}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="en-IN / hi-IN">Bilingual (en-IN / hi-IN)</option>
                <optgroup label="Indian Languages">
                  {LANGUAGE_CATALOG.filter((l) => l.region === 'indian').map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.name} ({lang.code})
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Foreign &amp; Global Languages">
                  {LANGUAGE_CATALOG.filter((l) => l.region === 'foreign').map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.name} ({lang.code})
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                Status
              </label>
              <select
                value={createStatus}
                onChange={(e) => setCreateStatus(e.target.value as 'active' | 'paused' | 'draft')}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="active">Active</option>
                <option value="draft">Draft</option>
                <option value="paused">Paused</option>
              </select>
            </div>
          </div>

          {catalog && (
            <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
              <div className="text-xs font-semibold text-[var(--text-primary)]">
                Speech &amp; Reasoning Stack (Platform Admin Only)
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                {/* Two-tier STT */}
                <div className="space-y-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                  <div className="text-[11px] font-semibold text-[var(--text-primary)]">Transcriber (STT)</div>
                  <select
                    value={createSttProvider}
                    onChange={(e) => {
                      const grp = createSttGroups.find((g) => g.providerCode === e.target.value);
                      if (grp?.models[0]) setCreateSttDriver(grp.models[0].code);
                    }}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    {createSttGroups.map((g) => (
                      <option key={g.providerCode} value={g.providerCode}>
                        {g.providerName} · {g.anyConfigured ? 'Active' : 'Key Needed'}
                      </option>
                    ))}
                  </select>
                  <select
                    value={createSttDriver}
                    onChange={(e) => setCreateSttDriver(e.target.value)}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    {(createSttGroups.find((g) => g.providerCode === createSttProvider)?.models || []).map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.modelName || opt.label} · {opt.latencyMs} ms
                      </option>
                    ))}
                  </select>
                </div>

                {/* Two-tier LLM */}
                <div className="space-y-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                  <div className="text-[11px] font-semibold text-[var(--text-primary)]">Language Model (LLM)</div>
                  <select
                    value={createLlmProvider}
                    onChange={(e) => {
                      const grp = createLlmGroups.find((g) => g.providerCode === e.target.value);
                      if (grp?.models[0]) setCreateLlmDriver(grp.models[0].code);
                    }}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    {createLlmGroups.map((g) => (
                      <option key={g.providerCode} value={g.providerCode}>
                        {g.providerName} · {g.anyConfigured ? 'Active' : 'Key Needed'}
                      </option>
                    ))}
                  </select>
                  <select
                    value={createLlmDriver}
                    onChange={(e) => setCreateLlmDriver(e.target.value)}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    {(createLlmGroups.find((g) => g.providerCode === createLlmProvider)?.models || []).map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.modelName || opt.label} · {opt.latencyMs} ms
                      </option>
                    ))}
                  </select>
                </div>

                {/* Two-tier TTS + Voice */}
                <div className="space-y-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                      Voice (TTS · {createVoices.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => void fetchVoicesFor(createTtsDriver, 'create', true)}
                      className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                      {loadingCreateVoices ? 'Loading...' : 'Refresh'}
                    </button>
                  </div>
                  <select
                    value={createTtsProvider}
                    onChange={(e) => {
                      const grp = createTtsGroups.find((g) => g.providerCode === e.target.value);
                      if (grp?.models[0]) void handleCreateTtsChange(grp.models[0].code);
                    }}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    {createTtsGroups.map((g) => (
                      <option key={g.providerCode} value={g.providerCode}>
                        {g.providerName} · {g.anyConfigured ? 'Active' : 'Key Needed'}
                      </option>
                    ))}
                  </select>
                  <select
                    value={createTtsDriver}
                    onChange={(e) => void handleCreateTtsChange(e.target.value)}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    {(createTtsGroups.find((g) => g.providerCode === createTtsProvider)?.models || []).map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.modelName || opt.label} · {opt.latencyMs} ms
                      </option>
                    ))}
                  </select>
                  <select
                    value={createVoiceName}
                    onChange={(e) => setCreateVoiceName(e.target.value)}
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    {createVoices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label} · {v.gender} ({v.source === 'live' ? 'Live' : 'Preset'})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {createStackMetrics && (
                <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-3 space-y-2">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                      <div className="text-[11px] text-[var(--text-secondary)]">Expected Latency</div>
                      <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                        ~{createStackMetrics.totalLatencyMs} ms
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--text-secondary)]">Estimated Cost / Min</div>
                      <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-[var(--text-primary)]">
                        ₹{createStackMetrics.totalCostInr.toFixed(2)} / min
                        <span className="mx-1.5 text-[var(--text-secondary)]">·</span>
                        ${createStackMetrics.totalCostUsd.toFixed(4)} / min
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--text-secondary)]">Subscription &amp; Key Status</div>
                      <div
                        className="mt-0.5 text-xs font-medium"
                        style={{
                          color: createStackMetrics.allConfigured
                            ? 'var(--status-success-text)'
                            : 'var(--status-info-text)',
                        }}
                      >
                        {createStackMetrics.allConfigured
                          ? 'All selected keys active'
                          : `Key needed: ${createStackMetrics.missingKeys.join(', ')}`}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {createVoicesNote && (
                <p className="text-[11px] text-[var(--text-secondary)]">{createVoicesNote}</p>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                White-Label Voice Label (Shown to Clients)
              </label>
              <input
                value={createVoiceLabel}
                onChange={(e) => setCreateVoiceLabel(e.target.value)}
                placeholder="Auto-filled cleanly from voice if blank"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                First Greeting Message
              </label>
              <input
                required
                value={createFirstMsg}
                onChange={(e) => setCreateFirstMsg(e.target.value)}
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                System Prompt
              </label>
              <span className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                {createPrompt.length.toLocaleString()} / 100,000 chars
              </span>
            </div>
            <textarea
              required
              rows={4}
              value={createPrompt}
              onChange={(e) => setCreatePrompt(e.target.value)}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs leading-relaxed font-mono text-[var(--text-primary)]"
            />
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="rounded-md border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creatingAgent}
              className="rounded-md px-4 py-2 text-xs font-medium text-white disabled:opacity-50 whitespace-nowrap"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {creatingAgent ? 'Creating Agent...' : 'Create & Open Studio'}
            </button>
          </div>
        </form>
      )}

      {/* Directory Data Table View */}
      {viewMode === 'list' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-visible">
          {loadingAgents && agents.length === 0 ? (
            <div className="divide-y divide-[var(--border-subtle)]">
              {[1, 2, 3, 4].map((row) => (
                <div key={row} className="flex items-center justify-between px-5 py-4 animate-pulse">
                  <div className="flex items-center gap-3">
                    <div className="h-8 w-8 rounded-full bg-[var(--bg-subtle)]" />
                    <div className="space-y-1.5">
                      <div className="h-3.5 w-44 rounded bg-[var(--bg-subtle)]" />
                      <div className="h-2.5 w-64 rounded bg-[var(--bg-subtle)]" />
                    </div>
                  </div>
                  <div className="h-5 w-16 rounded bg-[var(--bg-subtle)]" />
                </div>
              ))}
            </div>
          ) : filteredAgents.length === 0 ? (
            <div className="px-6 py-12 text-center space-y-3">
              <p className="text-sm font-medium text-[var(--text-primary)]">
                {agents.length === 0 ? 'No voice agents created yet' : 'No agents match your search or filters'}
              </p>
              <p className="text-xs text-[var(--text-secondary)]">
                {agents.length === 0
                  ? 'Create your first voice agent to configure prompts, voice models, knowledge bases, and live web test links.'
                  : 'Try adjusting your search query or resetting active filters.'}
              </p>
              <div className="pt-1 flex justify-center gap-2">
                {agents.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setStatusFilter('all');
                      setLanguageFilter('all');
                    }}
                    className="rounded-md border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                  >
                    Clear Filters
                  </button>
                )}
                {isPlatformOwner && !showCreateForm && (
                  <button
                    type="button"
                    onClick={() => setShowCreateForm(true)}
                    className="inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-xs font-medium text-white"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Create Voice Agent</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-[11px] font-semibold text-[var(--text-secondary)]">
                    <th className="py-3 pl-5 pr-3 w-16 whitespace-nowrap">Sr. No.</th>
                    <th className="py-3 px-3">
                      <button
                        type="button"
                        onClick={() => toggleSort('name')}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                      >
                        <span>Voice Agent</span>
                        <ArrowUpDown className="h-3 w-3 opacity-60" />
                      </button>
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">Type</th>
                    <th className="py-3 px-3 whitespace-nowrap">Language</th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('status')}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                      >
                        <span>Status</span>
                        <ArrowUpDown className="h-3 w-3 opacity-60" />
                      </button>
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('createdAt')}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                      >
                        <span>Created</span>
                        <ArrowUpDown className="h-3 w-3 opacity-60" />
                      </button>
                    </th>
                    <th className="py-3 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => toggleSort('updatedAt')}
                        className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]"
                      >
                        <span>Modified</span>
                        <ArrowUpDown className="h-3 w-3 opacity-60" />
                      </button>
                    </th>
                    <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] text-xs">
                  {filteredAgents.map((agent, idx) => {
                    const usage = agent.usageType || 'Omni-Voice';
                    const promptPreview =
                      agent.activePromptText || agent.firstMessage || agent.voiceLabel;
                    const menuOpen = openMenuAgentId === agent.id;

                    return (
                      <tr
                        key={agent.id}
                        onClick={() => void openAgentStudio(agent, 'identity')}
                        className="group cursor-pointer transition-colors hover:bg-[var(--bg-subtle)]/50"
                      >
                        <td className="py-3.5 pl-5 pr-3 font-mono tabular-nums text-[var(--text-secondary)]">
                          {idx + 1}
                        </td>
                        <td className="py-3.5 px-3 max-w-[340px]">
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold"
                              style={{
                                backgroundColor: 'var(--bg-subtle)',
                                color: 'var(--brand-primary)',
                              }}
                            >
                              {getAgentInitials(agent.name)}
                            </div>
                            <div className="min-w-0">
                              <div className="font-semibold text-[var(--text-primary)] truncate">
                                {agent.name}
                              </div>
                              <div className="text-[11px] text-[var(--text-secondary)] truncate">
                                {promptPreview}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3.5 px-3 whitespace-nowrap text-[var(--text-secondary)]">
                          <span className="inline-flex items-center gap-1.5">
                            {usage === 'Inbound' ? (
                              <ArrowDownLeft className="h-3.5 w-3.5 text-[var(--brand-accent)]" />
                            ) : usage === 'Outbound' ? (
                              <ArrowUpRight className="h-3.5 w-3.5 text-[var(--brand-primary)]" />
                            ) : (
                              <PhoneCall className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                            )}
                            <span>{usage}</span>
                          </span>
                        </td>
                        <td className="py-3.5 px-3 whitespace-nowrap text-[var(--text-primary)]">
                          {agent.language || '—'}
                        </td>
                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <StatusLabel label={formatStatusLabel(agent.status)} />
                        </td>
                        <td className="py-3.5 px-3 whitespace-nowrap font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                          {formatDateDdMmmYyyy(agent.createdAt || agent.updatedAt)}
                        </td>
                        <td className="py-3.5 px-3 whitespace-nowrap font-mono tabular-nums text-[11px] text-[var(--text-secondary)]">
                          {formatDateDdMmmYyyy(agent.updatedAt)}
                        </td>
                        <td
                          className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="relative inline-flex items-center justify-end gap-1">
                            <button
                              type="button"
                              title={canEditStudio ? 'Edit Voice Agent' : 'View Voice Agent'}
                              onClick={() => void openAgentStudio(agent, 'identity')}
                              className="rounded-md p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              title="Browser Test Call"
                              onClick={() => void openAgentStudio(agent, 'test_share', 'test')}
                              className="rounded-md p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                            >
                              <PhoneCall className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Actions for ${agent.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenMenuAgentId(menuOpen ? null : agent.id);
                              }}
                              className="rounded-md p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>

                            {menuOpen && (
                              <div
                                onClick={(e) => e.stopPropagation()}
                                className={`absolute z-30 w-48 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 text-left shadow-lg ${
                                  filteredAgents.length === 1
                                    ? 'right-full top-0 mr-1.5'
                                    : idx >= filteredAgents.length - 1
                                    ? 'right-0 bottom-full mb-1'
                                    : 'right-0 top-full mt-1'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => void openAgentStudio(agent, 'identity')}
                                  className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                                >
                                  <Pencil className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                                  <span>{canEditStudio ? 'Edit in Studio' : 'View in Studio'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void openAgentStudio(agent, 'test_share', 'test')}
                                  className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                                >
                                  <PhoneCall className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                                  <span>Browser Test Call</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void openAgentStudio(agent, 'test_share', 'share')}
                                  className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                                >
                                  <Link2 className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                                  <span>Shareable Test Link</span>
                                </button>

                                {isPlatformOwner && (
                                  <>
                                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                                    <button
                                      type="button"
                                      onClick={() => void handleQuickToggleStatus(agent)}
                                      className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                                    >
                                      {agent.status === 'active' ? (
                                        <>
                                          <PauseCircle className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                                          <span>Pause Agent</span>
                                        </>
                                      ) : (
                                        <>
                                          <PlayCircle className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                                          <span>Activate Agent</span>
                                        </>
                                      )}
                                    </button>
                                    {agents.length > 1 && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setOpenMenuAgentId(null);
                                          setPendingDeleteAgent(agent);
                                        }}
                                        className="flex w-full items-center gap-2 px-3 py-1.5 text-xs hover:bg-[var(--bg-subtle)]"
                                        style={{ color: 'var(--status-danger-text)' }}
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                        <span>Delete Agent</span>
                                      </button>
                                    )}
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 6-Step Voice Agent Studio Drill-Down View */}
      {viewMode === 'studio' && studioAgent && draft && (
        <AgentStudio
          agent={studioAgent}
          draft={draft}
          isDirty={isDirty}
          onDraftChange={(updater) => setDraft((prev) => (prev ? updater(prev) : prev))}
          onDiscard={() => {
            if (savedDraft) setDraft(savedDraft);
            setSaveBanner(null);
            setSaveError(null);
          }}
          onSave={handleSaveStudio}
          saving={savingStudio}
          saveBanner={saveBanner}
          saveError={saveError}
          onClearMessages={() => {
            setSaveBanner(null);
            setSaveError(null);
          }}
          initialStep={studioInitialStep}
          initialTestSubTab={studioTestSubTab}
          isPlatformOwner={isPlatformOwner}
          canEditStudio={canEditStudio}
          canManageShareLinks={canManageShareLinks}
          canDeleteAgent={isPlatformOwner && agents.length > 1}
          adminMeta={adminMeta}
          versions={versions}
          catalog={catalog}
          voices={editVoices}
          voicesNote={editVoicesNote}
          loadingVoices={loadingEditVoices}
          previewingVoice={previewingVoice}
          syncingNow={syncingNow}
          deletingAgent={deletingAgent}
          onRefreshVoices={() =>
            void fetchVoicesFor(draft.ttsDriver, 'edit', true, draft.voiceName)
          }
          onPreviewVoice={() => void handlePreviewVoice()}
          onTtsDriverChange={(nextTts) => void handleEditTtsChange(nextTts)}
          onSyncEngine={() => void handleExplicitSync()}
          onRollback={(ver) => void handleRollback(ver)}
          onDeleteAgent={() =>
            void handleDeleteAgent(studioAgent.id, studioAgent.name, false)
          }
          knowledgeFiles={knowledgeFiles}
          onKnowledgeFilesChange={setKnowledgeFiles}
          shareLinks={shareLinks}
          loadingShareLinks={loadingShareLinks}
          onShareLinksChange={setShareLinks}
          onBackToDirectory={backToDirectory}
          apiFetch={apiFetch}
        />
      )}
    </div>
  );
};
