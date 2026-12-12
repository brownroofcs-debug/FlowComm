import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Brain,
  Check,
  Mic,
  PhoneForwarded,
  Play,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Volume2,
  Waves,
} from 'lucide-react';
import {
  type BehaviorConfig,
  DEFAULT_BEHAVIOR_CONFIG,
  FILLER_PRESET_GROUPS,
  getRecommendedFillersForLanguage,
  type GuardrailStrictness,
} from '../../../shared/agent-studio.ts';
import type {
  AgentStudioDraft,
  VoiceCatalogResponse,
  VoiceChoiceItem,
} from './types.ts';
import {
  computeStackMetrics,
  findProviderCodeForDriver,
  groupDriversByProvider,
} from './types.ts';

export type BehaviorSubTab =
  | 'llm'
  | 'transcriber'
  | 'turn_detection'
  | 'voice'
  | 'transfer'
  | 'noise_cancellation'
  | 'guardrails'
  | 'advance';

interface BehaviorStepPanelProps {
  draft: AgentStudioDraft;
  onChange: (updater: (prev: AgentStudioDraft) => AgentStudioDraft) => void;
  isPlatformOwner: boolean;
  canEditStudio: boolean;
  catalog: VoiceCatalogResponse | null;
  voices: VoiceChoiceItem[];
  voicesNote: string | null;
  loadingVoices: boolean;
  previewingVoice: boolean;
  onRefreshVoices: () => void;
  onPreviewVoice: () => void;
  onTtsDriverChange: (nextTts: string) => void;
}

export const BehaviorStepPanel: React.FC<BehaviorStepPanelProps> = ({
  draft,
  onChange,
  isPlatformOwner,
  canEditStudio,
  catalog,
  voices,
  voicesNote,
  loadingVoices,
  previewingVoice,
  onRefreshVoices,
  onPreviewVoice,
  onTtsDriverChange,
}) => {
  const [subTab, setSubTab] = useState<BehaviorSubTab>(
    isPlatformOwner ? 'llm' : 'turn_detection'
  );
  const [newPhrase, setNewPhrase] = useState('');
  const [customFiller, setCustomFiller] = useState('');

  const tabs: Array<{
    id: BehaviorSubTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    adminOnly?: boolean;
  }> = [
    ...(isPlatformOwner
      ? ([
          { id: 'llm', label: 'LLM', icon: Brain, adminOnly: true },
          { id: 'transcriber', label: 'Transcriber', icon: Mic, adminOnly: true },
        ] as const)
      : []),
    { id: 'turn_detection', label: 'Turn Detection', icon: ArrowLeftRight },
    ...(isPlatformOwner
      ? ([{ id: 'voice', label: 'Voice', icon: Volume2, adminOnly: true }] as const)
      : []),
    { id: 'transfer', label: 'Transfer', icon: PhoneForwarded },
    { id: 'noise_cancellation', label: 'Noise Cancellation', icon: Waves },
    { id: 'guardrails', label: 'Safety & Guardrails', icon: ShieldCheck },
    { id: 'advance', label: 'Advance Settings', icon: Sliders },
  ];

  const activeSubTab =
    !isPlatformOwner && (subTab === 'llm' || subTab === 'transcriber' || subTab === 'voice')
      ? 'turn_detection'
      : subTab;

  const llmGroups = useMemo(
    () => (catalog ? groupDriversByProvider(catalog.llm) : []),
    [catalog]
  );
  const sttGroups = useMemo(
    () => (catalog ? groupDriversByProvider(catalog.stt) : []),
    [catalog]
  );
  const ttsGroups = useMemo(
    () => (catalog ? groupDriversByProvider(catalog.tts) : []),
    [catalog]
  );

  const selectedLlmProvider = useMemo(
    () => (catalog ? findProviderCodeForDriver(catalog.llm, draft.llmDriver) : ''),
    [catalog, draft.llmDriver]
  );
  const selectedSttProvider = useMemo(
    () => (catalog ? findProviderCodeForDriver(catalog.stt, draft.sttDriver) : ''),
    [catalog, draft.sttDriver]
  );
  const selectedTtsProvider = useMemo(
    () => (catalog ? findProviderCodeForDriver(catalog.tts, draft.ttsDriver) : ''),
    [catalog, draft.ttsDriver]
  );

  const llmModelsForProvider = useMemo(
    () => llmGroups.find((g) => g.providerCode === selectedLlmProvider)?.models || [],
    [llmGroups, selectedLlmProvider]
  );
  const sttModelsForProvider = useMemo(
    () => sttGroups.find((g) => g.providerCode === selectedSttProvider)?.models || [],
    [sttGroups, selectedSttProvider]
  );
  const ttsModelsForProvider = useMemo(
    () => ttsGroups.find((g) => g.providerCode === selectedTtsProvider)?.models || [],
    [ttsGroups, selectedTtsProvider]
  );

  const stackMetrics = useMemo(
    () => computeStackMetrics(catalog, draft.sttDriver, draft.llmDriver, draft.ttsDriver),
    [catalog, draft.sttDriver, draft.llmDriver, draft.ttsDriver]
  );

  const updateBehavior = (updater: (b: BehaviorConfig) => BehaviorConfig) => {
    onChange((prev) => ({
      ...prev,
      behaviorConfig: updater(prev.behaviorConfig),
    }));
  };

  const renderStackEstimateCard = () => {
    if (!isPlatformOwner || !stackMetrics) return null;
    return (
      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-4 py-3.5 space-y-2">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <div className="text-[11px] font-medium text-[var(--text-secondary)]">
              Expected Latency
            </div>
            <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-[var(--text-primary)]">
              ~{stackMetrics.totalLatencyMs} ms
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-[var(--text-secondary)]">
              Estimated Cost / Min
            </div>
            <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-[var(--text-primary)]">
              ₹{stackMetrics.totalCostInr.toFixed(2)} / min
              <span className="mx-1.5 text-[var(--text-secondary)]">·</span>
              ${stackMetrics.totalCostUsd.toFixed(4)} / min
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium text-[var(--text-secondary)]">
              Subscription &amp; Key Status
            </div>
            <div
              className="mt-0.5 text-xs font-medium"
              style={{
                color: stackMetrics.allConfigured
                  ? 'var(--status-success-text)'
                  : 'var(--status-info-text)',
              }}
            >
              {stackMetrics.allConfigured
                ? 'All selected keys active'
                : `Key needed: ${stackMetrics.missingKeys.join(', ')}`}
            </div>
          </div>
        </div>
        {!stackMetrics.allConfigured && (
          <p className="text-[11px] text-[var(--text-secondary)]">
            You can save this stack now. Add {stackMetrics.missingKeys.join(', ')} in Settings &gt; Secrets or partner credentials to run live calls on those models.
          </p>
        )}
      </div>
    );
  };

  const addTriggerPhrase = () => {
    const clean = newPhrase.trim();
    if (!clean) return;
    updateBehavior((b) => ({
      ...b,
      transfer: {
        ...b.transfer,
        triggerPhrases: Array.from(new Set([...b.transfer.triggerPhrases, clean])).slice(0, 15),
      },
    }));
    setNewPhrase('');
  };

  return (
    <div className="space-y-5">
      {/* Sub-Tabs Strip matching Step 3 layout */}
      <div className="flex items-center gap-5 overflow-x-auto border-b border-[var(--border-subtle)] pb-px">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
                  : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Admin Sub-Tab 1: Two-Tier LLM Provider -> Model */}
      {activeSubTab === 'llm' && isPlatformOwner && catalog && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Language Model</h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Choose the model provider and reasoning engine that powers this agent&apos;s responses.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                  LLM Provider <span style={{ color: 'var(--status-danger-text)' }}>*</span>
                </label>
                <select
                  value={selectedLlmProvider}
                  disabled={!canEditStudio}
                  onChange={(e) => {
                    const group = llmGroups.find((g) => g.providerCode === e.target.value);
                    const nextModel = group?.models[0]?.code || draft.llmDriver;
                    onChange((prev) => ({ ...prev, llmDriver: nextModel }));
                  }}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-xs text-[var(--text-primary)]"
                >
                  {llmGroups.map((grp) => (
                    <option key={grp.providerCode} value={grp.providerCode}>
                      {grp.providerName} · {grp.anyConfigured ? 'Active' : 'Key Needed'}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                  LLM Model <span style={{ color: 'var(--status-danger-text)' }}>*</span>
                </label>
                <select
                  value={draft.llmDriver}
                  disabled={!canEditStudio}
                  onChange={(e) =>
                    onChange((prev) => ({ ...prev, llmDriver: e.target.value }))
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-xs text-[var(--text-primary)]"
                >
                  {llmModelsForProvider.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.modelName || opt.label} · {opt.latencyMs} ms · {opt.configured ? 'Ready' : 'Key Needed'}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {stackMetrics && (
              <p className="text-[11px] text-[var(--text-secondary)]">
                Selected: <span className="font-medium text-[var(--text-primary)]">{stackMetrics.llm.label}</span> — {stackMetrics.llm.description}
              </p>
            )}
          </div>

          {renderStackEstimateCard()}
        </div>
      )}

      {/* Admin Sub-Tab 2: Two-Tier Transcriber (STT) Provider -> Model */}
      {activeSubTab === 'transcriber' && isPlatformOwner && catalog && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Speech-to-Text Transcriber
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Select the speech recognition provider and acoustic model optimized for caller accents.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                  STT Provider <span style={{ color: 'var(--status-danger-text)' }}>*</span>
                </label>
                <select
                  value={selectedSttProvider}
                  disabled={!canEditStudio}
                  onChange={(e) => {
                    const group = sttGroups.find((g) => g.providerCode === e.target.value);
                    const nextModel = group?.models[0]?.code || draft.sttDriver;
                    onChange((prev) => ({ ...prev, sttDriver: nextModel }));
                  }}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-xs text-[var(--text-primary)]"
                >
                  {sttGroups.map((grp) => (
                    <option key={grp.providerCode} value={grp.providerCode}>
                      {grp.providerName} · {grp.anyConfigured ? 'Active' : 'Key Needed'}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                  STT Model <span style={{ color: 'var(--status-danger-text)' }}>*</span>
                </label>
                <select
                  value={draft.sttDriver}
                  disabled={!canEditStudio}
                  onChange={(e) =>
                    onChange((prev) => ({ ...prev, sttDriver: e.target.value }))
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-xs text-[var(--text-primary)]"
                >
                  {sttModelsForProvider.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.modelName || opt.label} · {opt.latencyMs} ms · {opt.configured ? 'Ready' : 'Key Needed'}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {stackMetrics && (
              <p className="text-[11px] text-[var(--text-secondary)]">
                Selected: <span className="font-medium text-[var(--text-primary)]">{stackMetrics.stt.label}</span> — {stackMetrics.stt.description}
              </p>
            )}
          </div>

          {renderStackEstimateCard()}
        </div>
      )}

      {/* Admin Sub-Tab 3: Two-Tier Voice (TTS) Provider -> Model -> Speaker */}
      {activeSubTab === 'voice' && isPlatformOwner && catalog && (
        <div className="space-y-4">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  Voice &amp; Speech Synthesis
                </h3>
                <p className="text-xs text-[var(--text-secondary)]">
                  Choose the synthesis provider, model tier, and speaker persona heard by callers.
                </p>
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  disabled={loadingVoices}
                  onClick={onRefreshVoices}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingVoices ? 'animate-spin' : ''}`} />
                  <span>{loadingVoices ? 'Refreshing...' : 'Refresh Voices'}</span>
                </button>
                <button
                  type="button"
                  disabled={previewingVoice || !draft.voiceName}
                  onClick={onPreviewVoice}
                  className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 whitespace-nowrap"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <Play className="h-3 w-3" />
                  <span>{previewingVoice ? 'Playing...' : 'Preview Voice'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                  Voice Provider <span style={{ color: 'var(--status-danger-text)' }}>*</span>
                </label>
                <select
                  value={selectedTtsProvider}
                  disabled={!canEditStudio}
                  onChange={(e) => {
                    const group = ttsGroups.find((g) => g.providerCode === e.target.value);
                    const nextModel = group?.models[0]?.code || draft.ttsDriver;
                    onTtsDriverChange(nextModel);
                  }}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-xs text-[var(--text-primary)]"
                >
                  {ttsGroups.map((grp) => (
                    <option key={grp.providerCode} value={grp.providerCode}>
                      {grp.providerName} · {grp.anyConfigured ? 'Active' : 'Key Needed'}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                  Voice Model <span style={{ color: 'var(--status-danger-text)' }}>*</span>
                </label>
                <select
                  value={draft.ttsDriver}
                  disabled={!canEditStudio}
                  onChange={(e) => onTtsDriverChange(e.target.value)}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-xs text-[var(--text-primary)]"
                >
                  {ttsModelsForProvider.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.modelName || opt.label} · {opt.latencyMs} ms · {opt.configured ? 'Ready' : 'Key Needed'}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                  Speaker Selection ({voices.length})
                </label>
                <select
                  value={draft.voiceName}
                  disabled={!canEditStudio}
                  onChange={(e) =>
                    onChange((prev) => ({ ...prev, voiceName: e.target.value }))
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-xs text-[var(--text-primary)]"
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label} · {v.gender} · {v.style} ({v.source === 'live' ? 'Live' : 'Preset'})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {voicesNote && (
              <p className="text-[11px] text-[var(--text-secondary)]">{voicesNote}</p>
            )}
          </div>

          {renderStackEstimateCard()}
        </div>
      )}

      {/* Turn Detection (Tenants + Admins) */}
      {activeSubTab === 'turn_detection' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Turn Detection &amp; Interruption</h3>
            <p className="text-xs text-[var(--text-secondary)]">
              Fine-tune how quickly the agent detects caller speech pauses and handles interruptions.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                Turn Eagerness
              </label>
              <select
                disabled={!canEditStudio}
                value={draft.behaviorConfig.turnDetection.eagerness}
                onChange={(e) =>
                  updateBehavior((b) => ({
                    ...b,
                    turnDetection: {
                      ...b.turnDetection,
                      eagerness: e.target.value as 'low' | 'balanced' | 'high',
                    },
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="low">Patient (Low eagerness)</option>
                <option value="balanced">Balanced (Default)</option>
                <option value="high">Fast (High eagerness)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                Minimum Speech Trigger (ms)
              </label>
              <input
                type="number"
                min={80}
                max={2000}
                step={20}
                disabled={!canEditStudio}
                value={draft.behaviorConfig.turnDetection.minSpeechMs}
                onChange={(e) =>
                  updateBehavior((b) => ({
                    ...b,
                    turnDetection: {
                      ...b.turnDetection,
                      minSpeechMs: Number(e.target.value) || 240,
                    },
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono tabular-nums text-[var(--text-primary)]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                Endpoint Silence Window (ms)
              </label>
              <input
                type="number"
                min={200}
                max={3000}
                step={50}
                disabled={!canEditStudio}
                value={draft.behaviorConfig.turnDetection.endpointSilenceMs}
                onChange={(e) =>
                  updateBehavior((b) => ({
                    ...b,
                    turnDetection: {
                      ...b.turnDetection,
                      endpointSilenceMs: Number(e.target.value) || 480,
                    },
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono tabular-nums text-[var(--text-primary)]"
              />
            </div>
          </div>

          <label className="flex items-center justify-between gap-4 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3 cursor-pointer">
            <div>
              <div className="text-xs font-semibold text-[var(--text-primary)]">Allow Caller Barge-In</div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Stop speaking immediately when the caller starts talking mid-sentence.
              </div>
            </div>
            <input
              type="checkbox"
              disabled={!canEditStudio}
              checked={draft.behaviorConfig.turnDetection.allowBargeIn}
              onChange={(e) =>
                updateBehavior((b) => ({
                  ...b,
                  turnDetection: { ...b.turnDetection, allowBargeIn: e.target.checked },
                }))
              }
              className="h-4 w-4 accent-[var(--brand-primary)]"
            />
          </label>
        </div>
      )}

      {/* Call Transfer */}
      {activeSubTab === 'transfer' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Human Call Transfer</h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Allow the agent to hand off live calls to a human desk when escalation conditions match.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEditStudio}
                checked={draft.behaviorConfig.transfer.enabled}
                onChange={(e) =>
                  updateBehavior((b) => ({
                    ...b,
                    transfer: { ...b.transfer, enabled: e.target.checked },
                  }))
                }
                className="h-4 w-4 accent-[var(--brand-primary)]"
              />
              <span>{draft.behaviorConfig.transfer.enabled ? 'Enabled' : 'Disabled'}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                Transfer Destination (Phone / SIP URI)
              </label>
              <input
                disabled={!canEditStudio}
                value={draft.behaviorConfig.transfer.targetNumber}
                onChange={(e) =>
                  updateBehavior((b) => ({
                    ...b,
                    transfer: { ...b.transfer, targetNumber: e.target.value },
                  }))
                }
                placeholder="+91 98100 00000"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                Transfer Mode
              </label>
              <select
                disabled={!canEditStudio}
                value={draft.behaviorConfig.transfer.transferMode}
                onChange={(e) =>
                  updateBehavior((b) => ({
                    ...b,
                    transfer: {
                      ...b.transfer,
                      transferMode: e.target.value as 'warm' | 'cold',
                    },
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="warm">Warm Handoff (Briefs human advisor)</option>
                <option value="cold">Cold Transfer (Immediate bridge)</option>
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-[var(--text-primary)]">
              Escalation Trigger Phrases
            </label>
            <div className="flex flex-wrap gap-2">
              {draft.behaviorConfig.transfer.triggerPhrases.map((phrase, idx) => (
                <span
                  key={`${phrase}-${idx}`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs text-[var(--text-primary)]"
                >
                  <span>{phrase}</span>
                  {canEditStudio && (
                    <button
                      type="button"
                      onClick={() =>
                        updateBehavior((b) => ({
                          ...b,
                          transfer: {
                            ...b.transfer,
                            triggerPhrases: b.transfer.triggerPhrases.filter((_, i) => i !== idx),
                          },
                        }))
                      }
                      className="text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      aria-label={`Remove trigger phrase ${phrase}`}
                    >
                      &times;
                    </button>
                  )}
                </span>
              ))}
            </div>
            {canEditStudio && (
              <div className="flex gap-2 pt-1">
                <input
                  value={newPhrase}
                  onChange={(e) => setNewPhrase(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addTriggerPhrase();
                    }
                  }}
                  placeholder="Add phrase (e.g. connect me to billing desk)"
                  className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
                />
                <button
                  type="button"
                  onClick={addTriggerPhrase}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] whitespace-nowrap"
                >
                  Add Phrase
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Noise Cancellation */}
      {activeSubTab === 'noise_cancellation' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Background Noise Cancellation
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Suppress ambient traffic, office chatter, and line static before speech reaches transcription.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEditStudio}
                checked={draft.behaviorConfig.noiseCancellation.enabled}
                onChange={(e) =>
                  updateBehavior((b) => ({
                    ...b,
                    noiseCancellation: { ...b.noiseCancellation, enabled: e.target.checked },
                  }))
                }
                className="h-4 w-4 accent-[var(--brand-primary)]"
              />
              <span>{draft.behaviorConfig.noiseCancellation.enabled ? 'Enabled' : 'Disabled'}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(['standard', 'aggressive'] as const).map((lvl) => {
              const selected = draft.behaviorConfig.noiseCancellation.level === lvl;
              return (
                <button
                  key={lvl}
                  type="button"
                  disabled={!canEditStudio}
                  onClick={() =>
                    updateBehavior((b) => ({
                      ...b,
                      noiseCancellation: { ...b.noiseCancellation, level: lvl },
                    }))
                  }
                  className={`rounded-lg border p-3.5 text-left transition-colors ${
                    selected
                      ? 'border-[var(--brand-primary)] bg-[var(--bg-subtle)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)]/60'
                  }`}
                >
                  <div className="text-xs font-semibold text-[var(--text-primary)] capitalize">
                    {lvl} Suppression
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--text-secondary)]">
                    {lvl === 'standard'
                      ? 'Preserves natural room voice timbre while filtering steady ambient hum.'
                      : 'Maximum isolation for callers on noisy streets or call-center floors.'}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Advance Settings */}
      {activeSubTab === 'advance' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Advance Voice &amp; Reasoning Tuning</h3>
            <p className="text-xs text-[var(--text-secondary)]">
              Control reasoning depth, speaking cadence, and conversational pacing.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                Reasoning / Thinking Depth
              </label>
              <select
                disabled={!canEditStudio}
                value={draft.behaviorConfig.advanceSettings.thinkingDepth}
                onChange={(e) =>
                  updateBehavior((b) => ({
                    ...b,
                    advanceSettings: {
                      ...b.advanceSettings,
                      thinkingDepth: e.target.value as 'minimal' | 'low' | 'medium' | 'high',
                    },
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="minimal">Minimal (Fastest real-time turn latency)</option>
                <option value="low">Low (Balanced conversational reasoning)</option>
                <option value="medium">Medium (Complex policy &amp; tool rules)</option>
                <option value="high">High (Deep multi-step verification)</option>
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-medium text-[var(--text-primary)]">
                  Speaking Rate
                </label>
                <span className="text-xs font-mono tabular-nums text-[var(--brand-primary)]">
                  {draft.behaviorConfig.advanceSettings.speakingRate.toFixed(2)}x
                </span>
              </div>
              <input
                type="range"
                min={0.7}
                max={1.4}
                step={0.05}
                disabled={!canEditStudio}
                value={draft.behaviorConfig.advanceSettings.speakingRate}
                onChange={(e) =>
                  updateBehavior((b) => ({
                    ...b,
                    advanceSettings: {
                      ...b.advanceSettings,
                      speakingRate: Number(e.target.value),
                    },
                  }))
                }
                className="w-full accent-[var(--brand-primary)]"
              />
            </div>
          </div>

          <div className="space-y-4">
            <label className="flex items-center justify-between gap-4 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">
                  Natural Conversational Fillers
                </div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Allow brief natural acknowledgments at pauses and before longer responses.
                </div>
              </div>
              <input
                type="checkbox"
                disabled={!canEditStudio}
                checked={draft.behaviorConfig.advanceSettings.fillerWords}
                onChange={(e) => {
                  const checked = e.target.checked;
                  updateBehavior((b) => {
                    const existingChoices = b.advanceSettings.fillerChoices || [];
                    const nextChoices =
                      checked && existingChoices.length === 0
                        ? getRecommendedFillersForLanguage(draft.language)
                        : existingChoices;
                    return {
                      ...b,
                      advanceSettings: {
                        ...b.advanceSettings,
                        fillerWords: checked,
                        fillerChoices: nextChoices,
                      },
                    };
                  });
                }}
                className="h-4 w-4 accent-[var(--brand-primary)]"
              />
            </label>

            {draft.behaviorConfig.advanceSettings.fillerWords && (() => {
              const selectedFillers = draft.behaviorConfig.advanceSettings.fillerChoices || [];
              const presetAll = new Set(FILLER_PRESET_GROUPS.flatMap((g) => g.choices));
              const customFillers = selectedFillers.filter((f) => !presetAll.has(f));

              const toggleFiller = (choice: string) => {
                if (!canEditStudio) return;
                updateBehavior((b) => {
                  const current = b.advanceSettings.fillerChoices || [];
                  const exists = current.includes(choice);
                  const next = exists
                    ? current.filter((item) => item !== choice)
                    : current.length < 15
                      ? [...current, choice]
                      : current;
                  return {
                    ...b,
                    advanceSettings: {
                      ...b.advanceSettings,
                      fillerChoices: next,
                    },
                  };
                });
              };

              const addCustomFiller = () => {
                if (!canEditStudio) return;
                const clean = customFiller.trim().slice(0, 48);
                if (!clean) return;
                updateBehavior((b) => {
                  const current = b.advanceSettings.fillerChoices || [];
                  if (current.includes(clean) || current.length >= 15) return b;
                  return {
                    ...b,
                    advanceSettings: {
                      ...b.advanceSettings,
                      fillerChoices: [...current, clean],
                    },
                  };
                });
                setCustomFiller('');
              };

              return (
                <div className="border-t border-[var(--border-subtle)] pt-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        Selectable Filler Words &amp; Phrases ({selectedFillers.length}/15)
                      </div>
                      <p className="text-[11px] text-[var(--text-secondary)]">
                        Choose which fillers the voice agent uses naturally in conversation and during quick pauses.
                      </p>
                    </div>
                    {canEditStudio && (
                      <button
                        type="button"
                        onClick={() =>
                          updateBehavior((b) => ({
                            ...b,
                            advanceSettings: {
                              ...b.advanceSettings,
                              fillerChoices: getRecommendedFillersForLanguage(draft.language),
                            },
                          }))
                        }
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] whitespace-nowrap"
                      >
                        Apply Recommended ({draft.language || 'Default'})
                      </button>
                    )}
                  </div>

                  <div className="space-y-3">
                    {FILLER_PRESET_GROUPS.map((group) => (
                      <div key={group.id} className="space-y-1.5">
                        <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                          {group.label}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {group.choices.map((choice) => {
                            const active = selectedFillers.includes(choice);
                            return (
                              <button
                                key={choice}
                                type="button"
                                disabled={!canEditStudio}
                                onClick={() => toggleFiller(choice)}
                                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs transition-colors ${
                                  active
                                    ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)]/10 text-[var(--brand-primary)] font-medium'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                                }`}
                              >
                                {active && <Check className="h-3 w-3 shrink-0" />}
                                <span>{choice}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}

                    {customFillers.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                          Custom Fillers
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {customFillers.map((choice) => (
                            <button
                              key={choice}
                              type="button"
                              disabled={!canEditStudio}
                              onClick={() => toggleFiller(choice)}
                              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--brand-primary)] bg-[var(--brand-primary)]/10 px-2.5 py-1.5 text-xs font-medium text-[var(--brand-primary)]"
                            >
                              <Check className="h-3 w-3 shrink-0" />
                              <span>{choice}</span>
                              {canEditStudio && <span className="ml-0.5 text-[var(--text-secondary)]">&times;</span>}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {canEditStudio && (
                    <div className="flex gap-2">
                      <input
                        value={customFiller}
                        onChange={(e) => setCustomFiller(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addCustomFiller();
                          }
                        }}
                        placeholder="Add custom filler phrase (e.g. Surely, Hmm okay)"
                        className="flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
                      />
                      <button
                        type="button"
                        onClick={addCustomFiller}
                        disabled={!customFiller.trim() || selectedFillers.length >= 15}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-canvas)] disabled:opacity-50 whitespace-nowrap"
                      >
                        Add Filler
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Safety & Anti-Hallucination Guardrails */}
      {activeSubTab === 'guardrails' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              Anti-Hallucination &amp; Grounding Guardrails
            </h3>
            <p className="text-xs text-[var(--text-secondary)]">
              Platform-wide truthfulness rules protect every voice agent automatically. Tune strictness and fallback wording for this agent below.
            </p>
          </div>

          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 space-y-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <ShieldCheck className="h-4 w-4 text-[var(--brand-primary)] shrink-0" />
              <span>Mandatory Global Baseline (Always Enforced)</span>
            </div>
            <ul className="space-y-1 text-xs text-[var(--text-secondary)] pl-6 list-disc">
              <li>
                Only state numbers, test readings, fees, schedules, or policies explicitly present in the prompt, caller variables, Knowledge Base, or verified tool responses.
              </li>
              <li>
                Never fabricate outcomes or confirm bookings, SMS/WhatsApp dispatches, or escalations unless a live tool call succeeded in the current session.
              </li>
              <li>
                Preserve caller transcript fidelity and never invent unstated intent or medical/financial claims.
              </li>
            </ul>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[var(--text-primary)] mb-2">
              Per-Agent Grounding Strictness
            </label>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {(
                [
                  {
                    value: 'strict_grounded',
                    title: 'Strict Grounded Only (Recommended)',
                    desc: 'Refuses speculation outside prompt, Knowledge Base, and tool results using your verified fallback response.',
                  },
                  {
                    value: 'standard_verified',
                    title: 'Standard Verified',
                    desc: 'Allows general conversational orientation consistent with your role while still blocking fabricated numbers or commitments.',
                  },
                ] as Array<{ value: GuardrailStrictness; title: string; desc: string }>
              ).map((opt) => {
                const active = draft.behaviorConfig.guardrails.strictness === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={!canEditStudio}
                    onClick={() =>
                      updateBehavior((b) => ({
                        ...b,
                        guardrails: {
                          ...b.guardrails,
                          strictness: opt.value,
                        },
                      }))
                    }
                    className={`rounded-md border p-3 text-left transition-colors ${
                      active
                        ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)]/10'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">
                        {opt.title}
                      </span>
                      {active && <Check className="h-3.5 w-3.5 text-[var(--brand-primary)] shrink-0" />}
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {opt.desc}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-medium text-[var(--text-primary)]">
            <input
              type="checkbox"
              disabled={!canEditStudio}
              checked={draft.behaviorConfig.guardrails.clarifyUnclearSpeech}
              onChange={(e) =>
                updateBehavior((b) => ({
                  ...b,
                  guardrails: {
                    ...b.guardrails,
                    clarifyUnclearSpeech: e.target.checked,
                  },
                }))
              }
            />
            <span>Ask a brief polite clarification if caller audio is noisy or unclear instead of guessing</span>
          </label>

          <div>
            <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1.5">
              Out-of-Scope Fallback Response
            </label>
            <textarea
              rows={2}
              disabled={!canEditStudio}
              value={draft.behaviorConfig.guardrails.fallbackResponse}
              onChange={(e) =>
                updateBehavior((b) => ({
                  ...b,
                  guardrails: {
                    ...b.guardrails,
                    fallbackResponse: e.target.value,
                  },
                }))
              }
              placeholder={DEFAULT_BEHAVIOR_CONFIG.guardrails.fallbackResponse}
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1.5">
              Custom Never-Fabricate Domain Rules (Optional)
            </label>
            <textarea
              rows={3}
              disabled={!canEditStudio}
              value={draft.behaviorConfig.guardrails.neverInventNotes}
              onChange={(e) =>
                updateBehavior((b) => ({
                  ...b,
                  guardrails: {
                    ...b.guardrails,
                    neverInventNotes: e.target.value,
                  },
                }))
              }
              placeholder="e.g. Never quote doctor slot timings, fee waivers, or test numbers unless returned by the live lookup tool."
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
            />
          </div>
        </div>
      )}
    </div>
  );
};
