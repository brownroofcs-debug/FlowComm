import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Bot,
  Check,
  FileText,
  IdCard,
  Link2,
  Lock,
  PhoneCall,
  RefreshCw,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Trash2,
  User,
  Zap,
} from 'lucide-react';
import {
  CALL_TYPE_OPTIONS,
  LANGUAGE_CATALOG,
  SPECIALIZATION_OPTIONS,
  formatAgentLanguageSummary,
  inferPrimaryLanguageCode,
  type AgentStudioPayload,
  type CallType,
  type KnowledgeFileSummary,
} from '../../../shared/agent-studio.ts';
import { StatusLabel } from '../../components/StatusBadge.tsx';
import { BehaviorStepPanel } from './BehaviorStepPanel.tsx';
import { ActionsStepPanel, KnowledgeStepPanel } from './KnowledgeActionsPanels.tsx';
import { PromptStepPanel } from './PromptStepPanel.tsx';
import { TestShareStepPanel } from './TestShareStepPanel.tsx';
import {
  type AgentAdminMeta,
  type AgentShareLinkItem,
  type AgentStudioDraft,
  type PromptVersion,
  type StudioStepKey,
  type VoiceCatalogResponse,
  type VoiceChoiceItem,
} from './types.ts';

interface AgentStudioProps {
  agent: AgentStudioPayload;
  draft: AgentStudioDraft;
  isDirty: boolean;
  onDraftChange: (updater: (prev: AgentStudioDraft) => AgentStudioDraft) => void;
  onDiscard: () => void;
  onSave: (changeNote: string) => Promise<void>;
  saving: boolean;
  saveBanner: string | null;
  saveError: string | null;
  onClearMessages: () => void;
  initialStep: StudioStepKey;
  initialTestSubTab: 'test' | 'share';
  isPlatformOwner: boolean;
  canEditStudio: boolean;
  canManageShareLinks: boolean;
  canDeleteAgent: boolean;
  adminMeta: AgentAdminMeta | null;
  versions: PromptVersion[];
  catalog: VoiceCatalogResponse | null;
  voices: VoiceChoiceItem[];
  voicesNote: string | null;
  loadingVoices: boolean;
  previewingVoice: boolean;
  syncingNow: boolean;
  deletingAgent: boolean;
  onRefreshVoices: () => void;
  onPreviewVoice: () => void;
  onTtsDriverChange: (nextTts: string) => void;
  onSyncEngine: () => void;
  onRollback: (version: number) => void;
  onDeleteAgent: () => void;
  knowledgeFiles: KnowledgeFileSummary[];
  onKnowledgeFilesChange: (next: KnowledgeFileSummary[]) => void;
  shareLinks: AgentShareLinkItem[];
  loadingShareLinks: boolean;
  onShareLinksChange: (updater: (prev: AgentShareLinkItem[]) => AgentShareLinkItem[]) => void;
  onBackToDirectory: () => void;
  apiFetch: <T>(path: string, options?: RequestInit) => Promise<T>;
}

function formatStatusLabel(status: string): string {
  if (!status) return 'Active';
  return status.charAt(0).toUpperCase() + status.slice(1).toLowerCase();
}

export const AgentStudio: React.FC<AgentStudioProps> = ({
  agent,
  draft,
  isDirty,
  onDraftChange,
  onDiscard,
  onSave,
  saving,
  saveBanner,
  saveError,
  onClearMessages,
  initialStep,
  initialTestSubTab,
  isPlatformOwner,
  canEditStudio,
  canManageShareLinks,
  canDeleteAgent,
  adminMeta,
  versions,
  catalog,
  voices,
  voicesNote,
  loadingVoices,
  previewingVoice,
  syncingNow,
  deletingAgent,
  onRefreshVoices,
  onPreviewVoice,
  onTtsDriverChange,
  onSyncEngine,
  onRollback,
  onDeleteAgent,
  knowledgeFiles,
  onKnowledgeFilesChange,
  shareLinks,
  loadingShareLinks,
  onShareLinksChange,
  onBackToDirectory,
  apiFetch,
}) => {
  const [step, setStep] = useState<StudioStepKey>(initialStep);
  const [testSubTab, setTestSubTab] = useState<'test' | 'share'>(initialTestSubTab);
  const [changeNote, setChangeNote] = useState('');
  const [confirmExitDirty, setConfirmExitDirty] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  React.useEffect(() => {
    setStep(initialStep);
  }, [initialStep, agent.id]);

  React.useEffect(() => {
    setTestSubTab(initialTestSubTab);
  }, [initialTestSubTab, agent.id]);

  const steps = useMemo(
    () => [
      {
        key: 'identity' as const,
        title: 'Identity',
        railSubtitle: 'Name, type & language',
        headerSubtitle: 'name, type & language',
        icon: IdCard,
        completed: Boolean(draft.name.trim().length >= 2 && draft.specialization.trim()),
      },
      {
        key: 'prompt' as const,
        title: 'Prompt',
        railSubtitle: 'Greeting & instructions',
        headerSubtitle: 'greeting, script & extraction',
        icon: FileText,
        completed: Boolean(
          draft.firstMessage.trim().length >= 2 && draft.promptText.trim().length >= 10
        ),
      },
      {
        key: 'behavior' as const,
        title: 'Behavior',
        railSubtitle: isPlatformOwner
          ? 'Engines, tone & guardrails'
          : 'Turn detection & guardrails',
        headerSubtitle: isPlatformOwner
          ? 'engines, tone & guardrails'
          : 'turn detection, transfer & guardrails',
        icon: SlidersHorizontal,
        completed: isPlatformOwner
          ? Boolean(draft.sttDriver && draft.llmDriver && draft.ttsDriver)
          : true,
      },
      {
        key: 'knowledge' as const,
        title: 'Knowledge',
        railSubtitle: 'Sources, RAG & dictionary',
        headerSubtitle: 'RAG sources & dictionary',
        icon: BookOpen,
        completed:
          draft.enableRag || knowledgeFiles.length > 0 || draft.dictionary.length > 0,
      },
      {
        key: 'actions' as const,
        title: 'Actions',
        railSubtitle: 'Functions & webhooks',
        headerSubtitle: 'functions & webhooks',
        icon: Zap,
        completed:
          draft.actionsConfig.functions.length > 0 ||
          draft.actionsConfig.preCallPipeline.enabled ||
          draft.actionsConfig.postCallWebhook.enabled ||
          draft.actionsConfig.postCallRequest.enabled,
      },
      {
        key: 'test_share' as const,
        title: 'Test & Share',
        railSubtitle: 'Simulation & web links',
        headerSubtitle: 'simulation & shareable links',
        icon: PhoneCall,
        completed: shareLinks.length > 0,
      },
    ],
    [
      draft,
      isPlatformOwner,
      knowledgeFiles.length,
      shareLinks.length,
    ]
  );

  const stepIndex = Math.max(0, steps.findIndex((s) => s.key === step));
  const currentStepMeta = steps[stepIndex];
  const prevStep = stepIndex > 0 ? steps[stepIndex - 1] : null;
  const nextStep = stepIndex < steps.length - 1 ? steps[stepIndex + 1] : null;

  const handleTriggerSave = async () => {
    await onSave(changeNote);
    setChangeNote('');
  };

  const handleBackNavigation = () => {
    if (isDirty) {
      setConfirmExitDirty(true);
      return;
    }
    onBackToDirectory();
  };

  const jumpToTestOrShare = (target: 'test' | 'share') => {
    setTestSubTab(target);
    setStep('test_share');
  };

  return (
    <div className="space-y-4">
      {/* Top Studio Header Bar */}
      <div className="sticky top-0 z-20 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={handleBackNavigation}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>All Voice Agents</span>
            </button>

            <div
              className="hidden sm:flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--brand-primary)',
              }}
            >
              <Bot className="h-4 w-4" />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm sm:text-base font-semibold text-[var(--text-primary)] truncate">
                  Edit {agent.name}
                </h2>
                <StatusLabel label={formatStatusLabel(draft.status)} />
                {isDirty && (
                  <span
                    className="text-[11px] font-medium"
                    style={{ color: 'var(--status-warning-text)' }}
                  >
                    · Unsaved changes
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-secondary)] truncate">
                Step {stepIndex + 1} of {steps.length}: {currentStepMeta.title} &mdash;{' '}
                {currentStepMeta.headerSubtitle}
                <span className="mx-1.5">·</span>
                <span className="font-mono tabular-nums">v{agent.activeVersion}</span>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => jumpToTestOrShare('test')}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                step === 'test_share' && testSubTab === 'test'
                  ? 'border-[var(--brand-primary)] bg-[var(--bg-subtle)] text-[var(--brand-primary)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
              }`}
            >
              <PhoneCall className="h-3.5 w-3.5" />
              <span>Test Call</span>
            </button>

            <button
              type="button"
              onClick={() => jumpToTestOrShare('share')}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap ${
                step === 'test_share' && testSubTab === 'share'
                  ? 'border-[var(--brand-primary)] bg-[var(--bg-subtle)] text-[var(--brand-primary)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
              }`}
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>Share Link</span>
            </button>

            {canEditStudio ? (
              <>
                <button
                  type="button"
                  disabled={!isDirty || saving}
                  onClick={() => void handleTriggerSave()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-45 whitespace-nowrap"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{saving ? 'Saving...' : 'Save changes'}</span>
                </button>

                <button
                  type="button"
                  disabled={!isDirty || saving}
                  onClick={() => {
                    onDiscard();
                    setConfirmExitDirty(false);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-45 whitespace-nowrap"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Discard</span>
                </button>
              </>
            ) : (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)]">
                <Lock className="h-3.5 w-3.5" />
                <span>View only</span>
              </span>
            )}

            {isPlatformOwner && (
              <>
                <button
                  type="button"
                  disabled={syncingNow}
                  onClick={onSyncEngine}
                  title="Synchronize prompt & engines"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingNow ? 'animate-spin' : ''}`} />
                  <span className="hidden xl:inline">{syncingNow ? 'Syncing...' : 'Sync'}</span>
                </button>

                {canDeleteAgent && (
                  confirmDelete ? (
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={deletingAgent}
                        onClick={onDeleteAgent}
                        className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-white whitespace-nowrap"
                        style={{ backgroundColor: 'var(--status-danger-text)' }}
                      >
                        {deletingAgent ? 'Deleting...' : 'Confirm'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="rounded-lg border border-[var(--border-subtle)] px-2 py-1.5 text-xs text-[var(--text-secondary)]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      title="Delete agent"
                      className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                      style={{ color: 'var(--status-danger-text)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )
                )}
              </>
            )}
          </div>
        </div>

        {/* Unsaved Changes Exit Guard */}
        {confirmExitDirty && (
          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg px-3.5 py-2 text-xs"
            style={{ backgroundColor: 'var(--status-warning-bg)', color: 'var(--status-warning-text)' }}
          >
            <span className="font-medium">
              You have unsaved edits in {agent.name}. Save changes before returning to All Voice Agents?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmExitDirty(false)}
                className="rounded border border-current/25 px-2.5 py-1 text-[11px] font-medium"
              >
                Keep Editing
              </button>
              <button
                type="button"
                onClick={() => {
                  onDiscard();
                  setConfirmExitDirty(false);
                  onBackToDirectory();
                }}
                className="rounded border border-current/25 px-2.5 py-1 text-[11px] font-medium"
              >
                Discard &amp; Exit
              </button>
              <button
                type="button"
                onClick={async () => {
                  await handleTriggerSave();
                  setConfirmExitDirty(false);
                  onBackToDirectory();
                }}
                className="rounded px-2.5 py-1 text-[11px] font-semibold text-white"
                style={{ backgroundColor: 'var(--brand-primary)' }}
              >
                Save &amp; Exit
              </button>
            </div>
          </div>
        )}
      </div>

      {saveBanner && (
        <div
          className="flex items-center justify-between rounded-lg px-4 py-2.5 text-xs font-medium"
          style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
        >
          <span>{saveBanner}</span>
          <button type="button" onClick={onClearMessages} className="opacity-75 hover:opacity-100">
            &times;
          </button>
        </div>
      )}

      {saveError && (
        <div
          className="flex items-center justify-between rounded-lg px-4 py-2.5 text-xs font-medium"
          style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
        >
          <span>{saveError}</span>
          <button type="button" onClick={onClearMessages} className="opacity-75 hover:opacity-100">
            &times;
          </button>
        </div>
      )}

      {/* Mobile Stepper Strip */}
      <div className="flex lg:hidden overflow-x-auto gap-2 pb-1">
        {steps.map((s, idx) => {
          const active = s.key === step;
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => setStep(s.key)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium whitespace-nowrap shrink-0 ${
                active
                  ? 'border-[var(--brand-primary)] bg-[var(--bg-subtle)] text-[var(--brand-primary)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
              }`}
            >
              <span className="font-mono text-[11px]">{idx + 1}.</span>
              <span>{s.title}</span>
            </button>
          );
        })}
      </div>

      {/* Main Split Studio Canvas: Left Setup Progress Rail + Right Step Card */}
      <div className="flex flex-col lg:flex-row gap-4 items-stretch">
        {/* Left Vertical SETUP PROGRESS Panel */}
        <aside className="hidden lg:flex lg:w-[228px] shrink-0 flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="pb-3 text-center text-[10px] font-semibold uppercase tracking-[0.09em] text-[var(--text-secondary)]">
            Setup Progress
          </div>

          <div className="space-y-2">
            {steps.map((s) => {
              const Icon = s.icon;
              const active = s.key === step;
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setStep(s.key)}
                  className={`w-full rounded-xl border px-3 py-3 text-center transition-all flex flex-col items-center gap-1.5 ${
                    active
                      ? 'shadow-xs'
                      : 'border-transparent hover:bg-[var(--bg-subtle)]/60'
                  }`}
                  style={
                    active
                      ? {
                          background:
                            'linear-gradient(180deg, color-mix(in srgb, var(--brand-primary) 13%, var(--bg-surface)) 0%, color-mix(in srgb, var(--brand-primary) 6%, var(--bg-surface)) 100%)',
                          borderColor: 'color-mix(in srgb, var(--brand-primary) 26%, transparent)',
                        }
                      : undefined
                  }
                >
                  <div className="relative">
                    <div
                      className="flex h-10 w-10 items-center justify-center rounded-full border transition-colors"
                      style={
                        active || s.completed
                          ? {
                              background:
                                'linear-gradient(135deg, color-mix(in srgb, var(--brand-primary) 88%, #ffffff) 0%, var(--brand-primary) 100%)',
                              borderColor: 'color-mix(in srgb, var(--brand-primary) 40%, transparent)',
                              color: '#ffffff',
                            }
                          : {
                              backgroundColor: 'var(--bg-canvas)',
                              borderColor: 'var(--border-subtle)',
                              color: 'var(--text-secondary)',
                            }
                      }
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    {s.completed && (
                      <span
                        className="absolute -right-0.5 -top-0.5 flex h-4 w-4 items-center justify-center rounded-full border border-[var(--bg-surface)] text-white"
                        style={{ backgroundColor: '#16A34A' }}
                        aria-label="Step configured"
                      >
                        <Check className="h-2.5 w-2.5 stroke-[3]" />
                      </span>
                    )}
                  </div>

                  <div>
                    <div
                      className={`text-xs font-semibold ${
                        active ? 'text-[var(--brand-primary)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {s.title}
                    </div>
                    <div className="mt-0.5 text-[10.5px] leading-tight text-[var(--text-secondary)]">
                      {s.railSubtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Right Active Step Panel */}
        <section className="flex-1 min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 lg:p-6 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            {/* Step 1: Identity */}
            {step === 'identity' && (
              <div className="space-y-5">
                <div className="flex items-center gap-6 border-b border-[var(--border-subtle)] pb-px">
                  <div className="inline-flex items-center gap-1.5 border-b-2 border-[var(--brand-primary)] pb-2.5 text-xs font-medium text-[var(--brand-primary)]">
                    <User className="h-3.5 w-3.5" />
                    <span>Profile</span>
                  </div>
                </div>

                <div className="space-y-4">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1.5">
                      Agent Name <span style={{ color: 'var(--status-danger-text)' }}>*</span>
                    </label>
                    <input
                      required
                      disabled={!canEditStudio}
                      value={draft.name}
                      onChange={(e) =>
                        onDraftChange((prev) => ({ ...prev, name: e.target.value }))
                      }
                      placeholder="e.g. Patient Care & Appointment Advisor"
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
                    />
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1.5">
                        Call Type
                      </label>
                      <select
                        disabled={!canEditStudio}
                        value={draft.callType}
                        onChange={(e) =>
                          onDraftChange((prev) => ({
                            ...prev,
                            callType: e.target.value as CallType,
                          }))
                        }
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-xs text-[var(--text-primary)]"
                      >
                        {CALL_TYPE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1.5">
                        Specialization <span style={{ color: 'var(--status-danger-text)' }}>*</span>
                      </label>
                      <select
                        disabled={!canEditStudio}
                        value={draft.specialization}
                        onChange={(e) =>
                          onDraftChange((prev) => ({
                            ...prev,
                            specialization: e.target.value,
                          }))
                        }
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-xs text-[var(--text-primary)]"
                      >
                        {SPECIALIZATION_OPTIONS.map((spec) => (
                          <option key={spec} value={spec}>
                            {spec}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1.5">
                        Primary Language
                      </label>
                      <select
                        disabled={!canEditStudio}
                        value={inferPrimaryLanguageCode(
                          draft.language,
                          draft.behaviorConfig.languagePolicy
                        )}
                        onChange={(e) => {
                          const nextCode = e.target.value;
                          onDraftChange((prev) => {
                            const nextPolicy = {
                              ...prev.behaviorConfig.languagePolicy,
                              primaryLanguage: nextCode,
                              supportedLanguages: Array.from(
                                new Set([nextCode, ...prev.behaviorConfig.languagePolicy.supportedLanguages])
                              ),
                            };
                            return {
                              ...prev,
                              languageCode: nextCode,
                              language: formatAgentLanguageSummary(nextPolicy),
                              behaviorConfig: {
                                ...prev.behaviorConfig,
                                languagePolicy: nextPolicy,
                              },
                            };
                          });
                        }}
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
                      >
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

                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1.5">
                        Status
                      </label>
                      <select
                        disabled={!canEditStudio}
                        value={draft.status}
                        onChange={(e) =>
                          onDraftChange((prev) => ({
                            ...prev,
                            status: e.target.value as 'active' | 'paused' | 'draft',
                          }))
                        }
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
                      >
                        <option value="active">Active</option>
                        <option value="paused">Paused</option>
                        <option value="draft">Draft</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1.5">
                        Voice Display Label
                      </label>
                      <input
                        disabled={!canEditStudio}
                        value={draft.voiceLabel}
                        onChange={(e) =>
                          onDraftChange((prev) => ({ ...prev, voiceLabel: e.target.value }))
                        }
                        placeholder="e.g. Warm Indian Advisor"
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Step 2: Prompt */}
            {step === 'prompt' && (
              <PromptStepPanel
                draft={draft}
                onChange={onDraftChange}
                changeNote={changeNote}
                onChangeNote={setChangeNote}
                activeVersion={agent.activeVersion}
                lastSyncedAt={adminMeta?.lastSyncedAt || null}
                isPlatformOwner={isPlatformOwner}
                canEditStudio={canEditStudio}
                versions={versions}
                onRollback={onRollback}
              />
            )}

            {/* Step 3: Behavior */}
            {step === 'behavior' && (
              <BehaviorStepPanel
                draft={draft}
                onChange={onDraftChange}
                isPlatformOwner={isPlatformOwner}
                canEditStudio={canEditStudio}
                catalog={catalog}
                voices={voices}
                voicesNote={voicesNote}
                loadingVoices={loadingVoices}
                previewingVoice={previewingVoice}
                onRefreshVoices={onRefreshVoices}
                onPreviewVoice={onPreviewVoice}
                onTtsDriverChange={onTtsDriverChange}
              />
            )}

            {/* Step 4: Knowledge */}
            {step === 'knowledge' && (
              <KnowledgeStepPanel
                agentId={agent.id}
                draft={draft}
                onChange={onDraftChange}
                knowledgeFiles={knowledgeFiles}
                onKnowledgeFilesChange={onKnowledgeFilesChange}
                canEditStudio={canEditStudio}
                apiFetch={apiFetch}
              />
            )}

            {/* Step 5: Actions */}
            {step === 'actions' && (
              <ActionsStepPanel
                agentId={agent.id}
                draft={draft}
                onChange={onDraftChange}
                canEditStudio={canEditStudio}
                apiFetch={apiFetch}
              />
            )}

            {/* Step 6: Test & Share */}
            {step === 'test_share' && (
              <TestShareStepPanel
                agentId={agent.id}
                agentName={draft.name || agent.name}
                initialGreeting={draft.firstMessage || agent.firstMessage}
                initialSubTab={testSubTab}
                canManageShareLinks={canManageShareLinks}
                shareLinks={shareLinks}
                loadingShareLinks={loadingShareLinks}
                onShareLinksChange={onShareLinksChange}
                apiFetch={apiFetch}
              />
            )}
          </div>

          {/* Bottom Stepper Footer Navigation */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
            <button
              type="button"
              disabled={!prevStep}
              onClick={() => prevStep && setStep(prevStep.key)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-45 whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>{prevStep ? `Back to ${prevStep.title}` : 'Back'}</span>
            </button>

            <div className="flex items-center gap-2.5">
              {nextStep ? (
                <button
                  type="button"
                  onClick={() => setStep(nextStep.key)}
                  className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white whitespace-nowrap"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <span>Continue to {nextStep.title}</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              ) : (
                canEditStudio && (
                  <button
                    type="button"
                    disabled={!isDirty || saving}
                    onClick={() => void handleTriggerSave()}
                    className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-45 whitespace-nowrap"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    <Save className="h-3.5 w-3.5" />
                    <span>{saving ? 'Saving...' : isDirty ? 'Save changes' : 'All changes saved'}</span>
                  </button>
                )
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
