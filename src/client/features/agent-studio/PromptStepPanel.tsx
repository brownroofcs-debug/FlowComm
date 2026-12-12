import React, { useMemo, useRef, useState } from 'react';
import {
  Braces,
  Check,
  Clock,
  FileText,
  GitCompare,
  Globe,
  History,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  TableProperties,
  Trash2,
} from 'lucide-react';
import {
  LANGUAGE_CATALOG,
  PROMPT_VARIABLE_TOKENS,
  computePromptMetrics,
  formatAgentLanguageSummary,
  getLanguageCatalogEntry,
  type CallDynamicsConfig,
  type ExtractionFieldDef,
  type LanguagePolicyConfig,
  type LanguageSwitchTrigger,
} from '../../../shared/agent-studio.ts';
import { formatDateDdMmmYyyy } from '../../../shared/formatters.ts';
import { computePromptLineDiff } from '../../../shared/prompt-diff.ts';
import type { AgentStudioDraft, PromptVersion } from './types.ts';

interface PromptStepPanelProps {
  draft: AgentStudioDraft;
  onChange: (updater: (prev: AgentStudioDraft) => AgentStudioDraft) => void;
  changeNote: string;
  onChangeNote: (val: string) => void;
  activeVersion: number;
  lastSyncedAt: string | null;
  isPlatformOwner: boolean;
  canEditStudio: boolean;
  versions: PromptVersion[];
  onRollback: (version: number) => void;
}

export const PromptStepPanel: React.FC<PromptStepPanelProps> = ({
  draft,
  onChange,
  changeNote,
  onChangeNote,
  activeVersion,
  isPlatformOwner,
  canEditStudio,
  versions,
  onRollback,
}) => {
  const [subTab, setSubTab] = useState<'prompt' | 'dynamics' | 'extraction'>('prompt');
  const [showVariableMenu, setShowVariableMenu] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [languageSearch, setLanguageSearch] = useState('');
  const [diffVersions, setDiffVersions] = useState<{ from: number; to: number } | null>(() => {
    if (versions.length >= 2) return { from: versions[1].version, to: versions[0].version };
    if (versions.length === 1) return { from: versions[0].version, to: versions[0].version };
    return null;
  });

  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const metrics = useMemo(() => computePromptMetrics(draft.promptText), [draft.promptText]);

  const languagePolicy = draft.behaviorConfig.languagePolicy;
  const updateLanguagePolicy = (updater: (prev: LanguagePolicyConfig) => LanguagePolicyConfig) => {
    onChange((prev) => {
      const nextPolicy = updater(prev.behaviorConfig.languagePolicy);
      const uniqueSupported = Array.from(
        new Set([nextPolicy.primaryLanguage, ...(nextPolicy.supportedLanguages || [])])
      );
      const normalizedPolicy: LanguagePolicyConfig = {
        ...nextPolicy,
        supportedLanguages: uniqueSupported,
      };
      return {
        ...prev,
        languageCode: normalizedPolicy.primaryLanguage,
        language: formatAgentLanguageSummary(normalizedPolicy),
        behaviorConfig: {
          ...prev.behaviorConfig,
          languagePolicy: normalizedPolicy,
        },
      };
    });
  };

  const filteredCatalog = useMemo(() => {
    const q = languageSearch.trim().toLowerCase();
    const list = q
      ? LANGUAGE_CATALOG.filter(
          (item) =>
            item.name.toLowerCase().includes(q) ||
            item.nativeName.toLowerCase().includes(q) ||
            item.code.toLowerCase().includes(q)
        )
      : LANGUAGE_CATALOG;
    return {
      indian: list.filter((item) => item.region === 'indian'),
      foreign: list.filter((item) => item.region === 'foreign'),
    };
  }, [languageSearch]);

  const insertVariableAtCursor = (token: string) => {
    const el = promptTextareaRef.current;
    if (!el || !canEditStudio) {
      onChange((prev) => ({
        ...prev,
        promptText: `${prev.promptText}${prev.promptText.endsWith(' ') ? '' : ' '}${token}`,
      }));
      setShowVariableMenu(false);
      return;
    }
    const start = el.selectionStart ?? draft.promptText.length;
    const end = el.selectionEnd ?? draft.promptText.length;
    const updated =
      draft.promptText.slice(0, start) + token + draft.promptText.slice(end);
    onChange((prev) => ({ ...prev, promptText: updated }));
    setShowVariableMenu(false);
    window.requestAnimationFrame(() => {
      el.focus();
      const cursor = start + token.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const updateDynamics = (updater: (d: CallDynamicsConfig) => CallDynamicsConfig) => {
    onChange((prev) => ({
      ...prev,
      callDynamics: updater(prev.callDynamics),
    }));
  };

  const addExtractionField = (preset?: Partial<ExtractionFieldDef>) => {
    const nextIdx = draft.postCallExtraction.length + 1;
    const nextField: ExtractionFieldDef = {
      id: `ext_${Date.now()}_${nextIdx}`,
      key: preset?.key || `field_${nextIdx}`,
      label: preset?.label || `Custom Field ${nextIdx}`,
      type: preset?.type || 'text',
      ...(preset?.enumValues ? { enumValues: preset.enumValues } : {}),
      description: preset?.description || 'Capture structured answer from caller conversation.',
      required: Boolean(preset?.required),
    };
    onChange((prev) => ({
      ...prev,
      postCallExtraction: [...prev.postCallExtraction, nextField],
    }));
  };

  const computedDiff = useMemo(() => {
    if (versions.length === 0) return null;
    const pair = diffVersions || (versions.length >= 2
      ? { from: versions[1].version, to: versions[0].version }
      : { from: versions[0].version, to: versions[0].version });
    const fromVer = versions.find((v) => v.version === pair.from);
    const toVer = versions.find((v) => v.version === pair.to);
    if (!fromVer || !toVer) return null;
    return {
      fromVer,
      toVer,
      ...computePromptLineDiff(fromVer.promptText, toVer.promptText),
    };
  }, [diffVersions, versions]);

  return (
    <div className="space-y-5">
      {/* Sub-Tabs Header */}
      <div className="flex items-center gap-6 border-b border-[var(--border-subtle)] pb-px">
        {[
          { id: 'prompt', label: 'Prompt', icon: FileText },
          { id: 'dynamics', label: 'Call Dynamics', icon: Clock },
          {
            id: 'extraction',
            label: `Post-call Extraction (${draft.postCallExtraction.length})`,
            icon: TableProperties,
          },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as typeof subTab)}
              className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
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

      {/* Sub-Tab 1: Prompt & Greeting */}
      {subTab === 'prompt' && (
        <div className="space-y-4">
          {/* Voice Languages & Dynamic Switching */}
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-start gap-2.5">
                <Globe className="h-4 w-4 mt-0.5 text-[var(--brand-primary)] shrink-0" />
                <div>
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                    Voice Languages &amp; Dynamic Switching
                  </h3>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    Select all Indian and foreign languages this voice agent can speak, and set whether it switches dynamically.
                  </p>
                </div>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                {languagePolicy.supportedLanguages.length} selected
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <label className="block text-[11px] font-semibold text-[var(--text-primary)] mb-1">
                  Primary Opening Language
                </label>
                <select
                  disabled={!canEditStudio}
                  value={languagePolicy.primaryLanguage}
                  onChange={(e) => {
                    const nextPrimary = e.target.value;
                    updateLanguagePolicy((p) => ({
                      ...p,
                      primaryLanguage: nextPrimary,
                      supportedLanguages: Array.from(new Set([nextPrimary, ...p.supportedLanguages])),
                    }));
                  }}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                >
                  {languagePolicy.supportedLanguages.map((code) => {
                    const entry = getLanguageCatalogEntry(code);
                    return (
                      <option key={entry.code} value={entry.code}>
                        {entry.name} ({entry.code})
                      </option>
                    );
                  })}
                </select>
              </div>

              <div>
                <div className="text-[11px] font-semibold text-[var(--text-primary)] mb-1">
                  Dynamic Language Switch
                </div>
                <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5">
                  <span className="text-xs text-[var(--text-secondary)] truncate">
                    {languagePolicy.dynamicSwitchEnabled ? 'Enabled across selected' : 'Locked to primary'}
                  </span>
                  <button
                    type="button"
                    disabled={!canEditStudio}
                    onClick={() =>
                      updateLanguagePolicy((p) => ({
                        ...p,
                        dynamicSwitchEnabled: !p.dynamicSwitchEnabled,
                      }))
                    }
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                      languagePolicy.dynamicSwitchEnabled
                        ? 'text-white'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                    }`}
                    style={
                      languagePolicy.dynamicSwitchEnabled
                        ? { backgroundColor: 'var(--brand-primary)' }
                        : undefined
                    }
                  >
                    {languagePolicy.dynamicSwitchEnabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--text-primary)] mb-1">
                  Switch Trigger Mode
                </label>
                {languagePolicy.dynamicSwitchEnabled ? (
                  <select
                    disabled={!canEditStudio}
                    value={languagePolicy.switchTrigger}
                    onChange={(e) =>
                      updateLanguagePolicy((p) => ({
                        ...p,
                        switchTrigger: e.target.value as LanguageSwitchTrigger,
                      }))
                    }
                    className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                  >
                    <option value="both">Auto-detect &amp; Caller Request</option>
                    <option value="auto_detect">Auto-detect Speech Only</option>
                    <option value="user_request">Upon Caller Request Only</option>
                  </select>
                ) : (
                  <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)]">
                    Single-language mode active
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
              <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)]">
                <input
                  type="checkbox"
                  disabled={!canEditStudio}
                  checked={languagePolicy.allowCodeMixing}
                  onChange={(e) =>
                    updateLanguagePolicy((p) => ({
                      ...p,
                      allowCodeMixing: e.target.checked,
                    }))
                  }
                />
                <span>Allow natural code-mixing (e.g., Tanglish / Hinglish) within selected languages</span>
              </label>

              <div className="relative w-full sm:w-64">
                <Search className="h-3.5 w-3.5 text-[var(--text-secondary)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  value={languageSearch}
                  onChange={(e) => setLanguageSearch(e.target.value)}
                  placeholder="Search Indian or foreign languages..."
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pl-8 pr-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                />
              </div>
            </div>

            <div className="space-y-3">
              {filteredCatalog.indian.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Indian Languages ({filteredCatalog.indian.length})
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-5">
                    {filteredCatalog.indian.map((entry) => {
                      const isPrimary = languagePolicy.primaryLanguage === entry.code;
                      const isSelected = languagePolicy.supportedLanguages.includes(entry.code);
                      return (
                        <button
                          key={entry.code}
                          type="button"
                          disabled={!canEditStudio || isPrimary}
                          title={
                            isPrimary
                              ? 'Primary language remains enabled — change Primary Opening Language above to remove.'
                              : `Toggle ${entry.name}`
                          }
                          onClick={() =>
                            updateLanguagePolicy((p) => {
                              const exists = p.supportedLanguages.includes(entry.code);
                              if (exists && entry.code === p.primaryLanguage) return p;
                              return {
                                ...p,
                                supportedLanguages: exists
                                  ? p.supportedLanguages.filter((c) => c !== entry.code)
                                  : [...p.supportedLanguages, entry.code],
                              };
                            })
                          }
                          className={`flex items-center justify-between gap-1.5 rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                            isSelected
                              ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)]/10 text-[var(--brand-primary)] font-medium'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <div className="min-w-0 truncate">
                            <div className="truncate">{entry.name}</div>
                            <div className="text-[10px] text-[var(--text-secondary)] truncate">
                              {entry.nativeName} · <span className="font-mono">{entry.code}</span>
                              {isPrimary ? ' · Primary' : ''}
                            </div>
                          </div>
                          {isSelected && <Check className="h-3 w-3 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {filteredCatalog.foreign.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                    Foreign &amp; Global Languages ({filteredCatalog.foreign.length})
                  </div>
                  <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-5">
                    {filteredCatalog.foreign.map((entry) => {
                      const isPrimary = languagePolicy.primaryLanguage === entry.code;
                      const isSelected = languagePolicy.supportedLanguages.includes(entry.code);
                      return (
                        <button
                          key={entry.code}
                          type="button"
                          disabled={!canEditStudio || isPrimary}
                          title={
                            isPrimary
                              ? 'Primary language remains enabled — change Primary Opening Language above to remove.'
                              : `Toggle ${entry.name}`
                          }
                          onClick={() =>
                            updateLanguagePolicy((p) => {
                              const exists = p.supportedLanguages.includes(entry.code);
                              if (exists && entry.code === p.primaryLanguage) return p;
                              return {
                                ...p,
                                supportedLanguages: exists
                                  ? p.supportedLanguages.filter((c) => c !== entry.code)
                                  : [...p.supportedLanguages, entry.code],
                              };
                            })
                          }
                          className={`flex items-center justify-between gap-1.5 rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors ${
                            isSelected
                              ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)]/10 text-[var(--brand-primary)] font-medium'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                          }`}
                        >
                          <div className="min-w-0 truncate">
                            <div className="truncate">{entry.name}</div>
                            <div className="text-[10px] text-[var(--text-secondary)] truncate">
                              {entry.nativeName} · <span className="font-mono">{entry.code}</span>
                              {isPrimary ? ' · Primary' : ''}
                            </div>
                          </div>
                          {isSelected && <Check className="h-3 w-3 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11px] text-[var(--text-secondary)]">
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--brand-primary)] shrink-0" />
              <span>
                Global anti-hallucination guardrails are enforced across every voice agent; adjust per-agent strictness in Behavior &rarr; Safety &amp; Guardrails.
              </span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1.5">
              Opening message
            </label>
            <textarea
              rows={2}
              disabled={!canEditStudio}
              value={draft.firstMessage}
              onChange={(e) =>
                onChange((prev) => ({ ...prev, firstMessage: e.target.value }))
              }
              placeholder="Hello! Thank you for calling. How may I assist you today?"
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs leading-relaxed text-[var(--text-primary)]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1.5">
              Generative Prompt <span style={{ color: 'var(--status-danger-text)' }}>*</span>
            </label>
            <textarea
              ref={promptTextareaRef}
              rows={11}
              disabled={!canEditStudio}
              value={draft.promptText}
              onChange={(e) =>
                onChange((prev) => ({ ...prev, promptText: e.target.value }))
              }
              placeholder="Define the agent persona, call goal, rules, and escalation instructions..."
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs leading-relaxed font-mono text-[var(--text-primary)]"
            />

            {/* Metrics & Toolbar Footer */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                {metrics.words.toLocaleString()} words · {metrics.chars.toLocaleString()} chars · ~{metrics.approxTokens.toLocaleString()} tokens
              </div>

              <div className="relative flex items-center gap-3">
                {isPlatformOwner && versions.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowHistoryDrawer((s) => !s)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                  >
                    <History className="h-3 w-3" />
                    <span>History ({versions.length})</span>
                  </button>
                )}

                {canEditStudio && (
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowVariableMenu((s) => !s)}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                    >
                      <Braces className="h-3 w-3" />
                      <span>Insert variable</span>
                    </button>

                    {showVariableMenu && (
                      <div className="absolute right-0 bottom-full mb-1.5 z-20 w-56 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 shadow-lg">
                        <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
                          Dynamic Variables
                        </div>
                        {PROMPT_VARIABLE_TOKENS.map((item) => (
                          <button
                            key={item.token}
                            type="button"
                            onClick={() => insertVariableAtCursor(item.token)}
                            className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-subtle)]"
                          >
                            <span className="text-[var(--text-primary)]">{item.label}</span>
                            <span className="font-mono text-[10px] text-[var(--brand-primary)]">
                              {item.token}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12 pt-1">
            <div className={isPlatformOwner ? 'sm:col-span-8' : 'sm:col-span-12'}>
              <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1">
                Version note
              </label>
              <input
                disabled={!canEditStudio}
                value={changeNote}
                onChange={(e) => onChangeNote(e.target.value)}
                placeholder="e.g. Softened the escalation wording"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
              />
              <div className="mt-1 text-[11px] text-[var(--text-secondary)]">
                Active version: <span className="font-mono font-medium">v{activeVersion}</span>
              </div>
            </div>

            {isPlatformOwner && (
              <div className="sm:col-span-4">
                <label className="block text-xs font-semibold text-[var(--text-primary)] mb-1">
                  Source of Truth
                </label>
                <select
                  disabled={!canEditStudio}
                  value={draft.sourceOfTruth}
                  onChange={(e) =>
                    onChange((prev) => ({
                      ...prev,
                      sourceOfTruth: e.target.value as 'platform' | 'provider',
                    }))
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
                >
                  <option value="platform">Platform Governed</option>
                  <option value="provider">Voice Engine Upstream</option>
                </select>
              </div>
            )}
          </div>

          {/* Admin-Only Collapsible Prompt Version History & Diff */}
          {isPlatformOwner && showHistoryDrawer && versions.length > 0 && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                  <History className="h-3.5 w-3.5" />
                  <span>Prompt Version History &amp; Diff</span>
                </div>
                {versions.length >= 2 && (
                  <div className="flex items-center gap-2 text-xs">
                    <GitCompare className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                    <select
                      value={diffVersions?.from ?? versions[1].version}
                      onChange={(e) =>
                        setDiffVersions((prev) => ({
                          from: Number(e.target.value),
                          to: prev?.to ?? versions[0].version,
                        }))
                      }
                      className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px]"
                    >
                      {versions.map((v) => (
                        <option key={v.id} value={v.version}>
                          From v{v.version}
                        </option>
                      ))}
                    </select>
                    <span className="text-[var(--text-secondary)]">to</span>
                    <select
                      value={diffVersions?.to ?? versions[0].version}
                      onChange={(e) =>
                        setDiffVersions((prev) => ({
                          from: prev?.from ?? versions[1].version,
                          to: Number(e.target.value),
                        }))
                      }
                      className="rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px]"
                    >
                      {versions.map((v) => (
                        <option key={v.id} value={v.version}>
                          To v{v.version}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                {versions.slice(0, 6).map((v) => (
                  <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-[var(--text-secondary)]">
                      <span className="font-mono font-medium text-[var(--text-primary)]">v{v.version}</span> · {v.changeNote} · {formatDateDdMmmYyyy(v.createdAt)} · {v.syncStatus || 'synced'}
                    </span>
                    <div className="flex items-center gap-3">
                      {v.version !== activeVersion && (
                        <>
                          <button
                            type="button"
                            onClick={() => setDiffVersions({ from: v.version, to: activeVersion })}
                            className="text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          >
                            Diff vs Active
                          </button>
                          <button
                            type="button"
                            onClick={() => onRollback(v.version)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline"
                            style={{ color: 'var(--brand-primary)' }}
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Rollback &amp; Sync</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {computedDiff && (
                <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
                  <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                    <span>
                      Comparing v{computedDiff.fromVer.version} &rarr; v{computedDiff.toVer.version}
                    </span>
                    <span className="font-mono tabular-nums">
                      +{computedDiff.addedCount} added · -{computedDiff.removedCount} removed
                    </span>
                  </div>
                  <div className="max-h-40 overflow-y-auto font-mono text-[11px] leading-relaxed">
                    {computedDiff.lines.map((line, i) => (
                      <div
                        key={i}
                        className="px-3 py-0.5 whitespace-pre-wrap"
                        style={{
                          backgroundColor:
                            line.type === 'added'
                              ? 'var(--status-success-bg)'
                              : line.type === 'removed'
                              ? 'var(--status-danger-bg)'
                              : 'transparent',
                          color:
                            line.type === 'added'
                              ? 'var(--status-success-text)'
                              : line.type === 'removed'
                              ? 'var(--status-danger-text)'
                              : 'var(--text-primary)',
                        }}
                      >
                        <span className="inline-block w-4 select-none opacity-75">
                          {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                        </span>
                        {line.text || ' '}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Sub-Tab 2: Call Dynamics */}
      {subTab === 'dynamics' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-5">
          <div>
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">Call Timing &amp; Pacing</h3>
            <p className="text-xs text-[var(--text-secondary)]">
              Configure pause timing, interruption sensitivity, idle reminders, and maximum call duration.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                Response Delay (ms)
              </label>
              <input
                type="number"
                min={0}
                max={3000}
                step={50}
                disabled={!canEditStudio}
                value={draft.callDynamics.responseDelayMs}
                onChange={(e) =>
                  updateDynamics((d) => ({
                    ...d,
                    responseDelayMs: Number(e.target.value) || 0,
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono tabular-nums text-[var(--text-primary)]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                Interruption Sensitivity
              </label>
              <select
                disabled={!canEditStudio}
                value={draft.callDynamics.interruptionSensitivity}
                onChange={(e) =>
                  updateDynamics((d) => ({
                    ...d,
                    interruptionSensitivity: e.target.value as 'low' | 'balanced' | 'high',
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="low">Low</option>
                <option value="balanced">Balanced</option>
                <option value="high">High</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                Silence Timeout (sec)
              </label>
              <input
                type="number"
                min={3}
                max={60}
                disabled={!canEditStudio}
                value={draft.callDynamics.silenceTimeoutSec}
                onChange={(e) =>
                  updateDynamics((d) => ({
                    ...d,
                    silenceTimeoutSec: Number(e.target.value) || 12,
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono tabular-nums text-[var(--text-primary)]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1.5">
                Max Duration (sec)
              </label>
              <input
                type="number"
                min={30}
                max={3600}
                step={30}
                disabled={!canEditStudio}
                value={draft.callDynamics.maxDurationSec}
                onChange={(e) =>
                  updateDynamics((d) => ({
                    ...d,
                    maxDurationSec: Number(e.target.value) || 600,
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono tabular-nums text-[var(--text-primary)]"
              />
            </div>
          </div>

          <div className="space-y-3">
            <label className="flex items-center justify-between gap-4 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3 cursor-pointer">
              <div>
                <div className="text-xs font-semibold text-[var(--text-primary)]">Conversational Backchanneling</div>
                <div className="text-[11px] text-[var(--text-secondary)]">
                  Acknowledge long caller explanations naturally while listening.
                </div>
              </div>
              <input
                type="checkbox"
                disabled={!canEditStudio}
                checked={draft.callDynamics.backchanneling}
                onChange={(e) =>
                  updateDynamics((d) => ({ ...d, backchanneling: e.target.checked }))
                }
                className="h-4 w-4 accent-[var(--brand-primary)]"
              />
            </label>

            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 space-y-3">
              <label className="flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <div className="text-xs font-semibold text-[var(--text-primary)]">Idle Silence Prompt</div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    Gently check in if the caller stops speaking for several seconds.
                  </div>
                </div>
                <input
                  type="checkbox"
                  disabled={!canEditStudio}
                  checked={draft.callDynamics.idleReminderEnabled}
                  onChange={(e) =>
                    updateDynamics((d) => ({ ...d, idleReminderEnabled: e.target.checked }))
                  }
                  className="h-4 w-4 accent-[var(--brand-primary)]"
                />
              </label>

              {draft.callDynamics.idleReminderEnabled && (
                <input
                  disabled={!canEditStudio}
                  value={draft.callDynamics.idleReminderText}
                  onChange={(e) =>
                    updateDynamics((d) => ({ ...d, idleReminderText: e.target.value }))
                  }
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Sub-Tab 3: Post-call Extraction */}
      {subTab === 'extraction' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Structured Post-Call Data Extraction
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Define JSON schema fields extracted automatically from every completed call transcript and sent to webhooks.
              </p>
            </div>
            {canEditStudio && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    addExtractionField({
                      key: 'preferred_slot',
                      label: 'Preferred Slot',
                      type: 'text',
                      description: 'Requested date and time window for callback or visit.',
                    })
                  }
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  + Appointment Slot
                </button>
                <button
                  type="button"
                  onClick={() =>
                    addExtractionField({
                      key: 'lead_interest',
                      label: 'Lead Interest',
                      type: 'enum',
                      enumValues: ['interested', 'callback', 'not_interested'],
                      description: 'Overall outcome of the qualification call.',
                    })
                  }
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  + Lead Outcome
                </button>
                <button
                  type="button"
                  onClick={() => addExtractionField()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Field</span>
                </button>
              </div>
            )}
          </div>

          {draft.postCallExtraction.length === 0 ? (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-8 text-center text-xs text-[var(--text-secondary)]">
              No post-call extraction fields defined yet. Add fields like <span className="font-mono">preferred_slot</span> or <span className="font-mono">lead_interest</span>.
            </div>
          ) : (
            <div className="space-y-3">
              {draft.postCallExtraction.map((field, idx) => (
                <div
                  key={field.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3"
                >
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                    <div className="sm:col-span-3">
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                        Field Key
                      </label>
                      <input
                        disabled={!canEditStudio}
                        value={field.key}
                        onChange={(e) =>
                          onChange((prev) => ({
                            ...prev,
                            postCallExtraction: prev.postCallExtraction.map((f, i) =>
                              i === idx ? { ...f, key: e.target.value } : f
                            ),
                          }))
                        }
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-mono text-[var(--text-primary)]"
                      />
                    </div>
                    <div className="sm:col-span-4">
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                        Display Label
                      </label>
                      <input
                        disabled={!canEditStudio}
                        value={field.label}
                        onChange={(e) =>
                          onChange((prev) => ({
                            ...prev,
                            postCallExtraction: prev.postCallExtraction.map((f, i) =>
                              i === idx ? { ...f, label: e.target.value } : f
                            ),
                          }))
                        }
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                        Type
                      </label>
                      <select
                        disabled={!canEditStudio}
                        value={field.type}
                        onChange={(e) =>
                          onChange((prev) => ({
                            ...prev,
                            postCallExtraction: prev.postCallExtraction.map((f, i) =>
                              i === idx
                                ? { ...f, type: e.target.value as ExtractionFieldDef['type'] }
                                : f
                            ),
                          }))
                        }
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                      >
                        <option value="text">Text</option>
                        <option value="number">Number</option>
                        <option value="boolean">Yes / No</option>
                        <option value="enum">Choice List</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2 flex items-end pb-1.5">
                      <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={!canEditStudio}
                          checked={Boolean(field.required)}
                          onChange={(e) =>
                            onChange((prev) => ({
                              ...prev,
                              postCallExtraction: prev.postCallExtraction.map((f, i) =>
                                i === idx ? { ...f, required: e.target.checked } : f
                              ),
                            }))
                          }
                          className="h-3.5 w-3.5 accent-[var(--brand-primary)]"
                        />
                        <span>Required</span>
                      </label>
                    </div>
                    <div className="sm:col-span-1 flex items-end justify-end pb-1">
                      {canEditStudio && (
                        <button
                          type="button"
                          onClick={() =>
                            onChange((prev) => ({
                              ...prev,
                              postCallExtraction: prev.postCallExtraction.filter((_, i) => i !== idx),
                            }))
                          }
                          className="rounded p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                          style={{ color: 'var(--status-danger-text)' }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {field.type === 'enum' && (
                    <div>
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                        Allowed Options (comma separated)
                      </label>
                      <input
                        disabled={!canEditStudio}
                        value={(field.enumValues || []).join(', ')}
                        onChange={(e) =>
                          onChange((prev) => ({
                            ...prev,
                            postCallExtraction: prev.postCallExtraction.map((f, i) =>
                              i === idx
                                ? {
                                    ...f,
                                    enumValues: e.target.value
                                      .split(',')
                                      .map((v) => v.trim())
                                      .filter(Boolean),
                                  }
                                : f
                            ),
                          }))
                        }
                        placeholder="interested, callback, not_interested"
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                      />
                    </div>
                  )}

                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      Extraction Instructions
                    </label>
                    <input
                      disabled={!canEditStudio}
                      value={field.description}
                      onChange={(e) =>
                        onChange((prev) => ({
                          ...prev,
                          postCallExtraction: prev.postCallExtraction.map((f, i) =>
                            i === idx ? { ...f, description: e.target.value } : f
                          ),
                        }))
                      }
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
