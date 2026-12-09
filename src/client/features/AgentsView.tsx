import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GitCompare, History, Lock, Mic, PhoneCall, RefreshCw, RotateCcw, Send, Volume2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { StatusLabel } from '../components/StatusBadge.tsx';
import { formatDateDdMmmYyyy, formatDateTimeIst } from '../../shared/formatters.ts';
import { computePromptLineDiff } from '../../shared/prompt-diff.ts';

interface AgentItem {
  id: number;
  name: string;
  voiceLabel: string;
  language: string;
  firstMessage: string;
  activePromptText: string | null;
  activeVersion: number;
  status: string;
  updatedAt: string;
}

interface AgentAdminMeta {
  id: number;
  name: string;
  activeVersion: number;
  sourceOfTruth: 'platform' | 'provider';
  syncStatus: 'synced' | 'pending' | 'failed';
  lastSyncedAt: string | null;
}

interface PromptVersion {
  id: number;
  version: number;
  promptText: string;
  firstMessage: string;
  sourceOfTruth: string;
  changeNote: string;
  syncStatus?: string;
  syncedAt?: string | null;
  createdAt: string;
}

export const AgentsView: React.FC = () => {
  const { apiFetch, profile } = useAuth();
  const isPlatformOwner =
    profile?.user.systemRole === 'SUPER_ADMIN' || profile?.user.systemRole === 'PLATFORM_ADMIN';

  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [selected, setSelected] = useState<AgentItem | null>(null);
  const [adminMeta, setAdminMeta] = useState<AgentAdminMeta | null>(null);
  const [versions, setVersions] = useState<PromptVersion[]>([]);

  // Admin Prompt Editor & Diff State (strictly Super/Platform Admin)
  const [editPrompt, setEditPrompt] = useState('');
  const [editFirstMsg, setEditFirstMsg] = useState('');
  const [editSourceOfTruth, setEditSourceOfTruth] = useState<'platform' | 'provider'>('platform');
  const [changeNote, setChangeNote] = useState('');
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [diffVersions, setDiffVersions] = useState<{ from: number; to: number } | null>(null);
  const [promptBanner, setPromptBanner] = useState<string | null>(null);

  // Interactive Browser Web Test Call State (non-billable)
  const [chatHistory, setChatHistory] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([]);
  const [testInput, setTestInput] = useState('');
  const [testing, setTesting] = useState(false);
  const [lastAudioUrl, setLastAudioUrl] = useState<string | null>(null);
  const [listeningMic, setListeningMic] = useState(false);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const loadAgentVersions = async (agentId: number) => {
    if (!isPlatformOwner) return;
    const vRes = await apiFetch<{ agentMeta: AgentAdminMeta; versions: PromptVersion[] }>(
      `/api/admin/agents/${agentId}/versions`
    );
    setVersions(vRes.versions);
    setAdminMeta(vRes.agentMeta);
    setEditSourceOfTruth(vRes.agentMeta.sourceOfTruth || 'platform');
    if (vRes.versions.length >= 2) {
      setDiffVersions({ from: vRes.versions[1].version, to: vRes.versions[0].version });
    } else if (vRes.versions.length === 1) {
      setDiffVersions({ from: vRes.versions[0].version, to: vRes.versions[0].version });
    } else {
      setDiffVersions(null);
    }
  };

  const load = async () => {
    const res = await apiFetch<{ agents: AgentItem[] }>('/api/agents');
    setAgents(res.agents);
    if (res.agents[0]) {
      const first = selected ? res.agents.find((a) => a.id === selected.id) || res.agents[0] : res.agents[0];
      setSelected(first);
      setEditPrompt(first.activePromptText || '');
      setEditFirstMsg(first.firstMessage);
      setChatHistory([{ role: 'assistant', text: first.firstMessage }]);
      await loadAgentVersions(first.id);
    }
  };

  useEffect(() => {
    void load();
  }, [profile?.tenant.id]);

  const selectAgent = async (agent: AgentItem) => {
    setSelected(agent);
    setEditPrompt(agent.activePromptText || '');
    setEditFirstMsg(agent.firstMessage);
    setChatHistory([{ role: 'assistant', text: agent.firstMessage }]);
    setLastAudioUrl(null);
    setPromptBanner(null);
    await loadAgentVersions(agent.id);
  };

  const handleSavePrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !isPlatformOwner) return;
    setSavingPrompt(true);
    setPromptBanner(null);
    try {
      await apiFetch(`/api/admin/agents/${selected.id}/prompt`, {
        method: 'POST',
        body: JSON.stringify({
          promptText: editPrompt,
          firstMessage: editFirstMsg,
          sourceOfTruth: editSourceOfTruth,
          changeNote: changeNote || 'Admin revision',
          syncToProvider: true,
        }),
      });
      setChangeNote('');
      setPromptBanner('Saved new prompt version and pushed configuration to the active voice engine.');
      await load();
    } finally {
      setSavingPrompt(false);
    }
  };

  const handleExplicitSync = async () => {
    if (!selected || !isPlatformOwner) return;
    setSyncingNow(true);
    setPromptBanner(null);
    try {
      const res = await apiFetch<{ syncStatus: string; sourceOfTruth: string }>(
        `/api/admin/agents/${selected.id}/sync`,
        {
          method: 'POST',
          body: JSON.stringify({ sourceOfTruth: editSourceOfTruth }),
        }
      );
      setPromptBanner(`Engine sync status: ${res.syncStatus.toUpperCase()} (Source of truth: ${res.sourceOfTruth}).`);
      await loadAgentVersions(selected.id);
    } finally {
      setSyncingNow(false);
    }
  };

  const handleRollback = async (ver: number) => {
    if (!selected || !isPlatformOwner) return;
    await apiFetch(`/api/admin/agents/${selected.id}/rollback/${ver}`, { method: 'POST' });
    setPromptBanner(`Rolled back prompt to v${ver} and synced with the voice engine.`);
    await load();
  };

  const computedDiff = useMemo(() => {
    if (!diffVersions || versions.length === 0) return null;
    const fromVer = versions.find((v) => v.version === diffVersions.from);
    const toVer = versions.find((v) => v.version === diffVersions.to);
    if (!fromVer || !toVer) return null;
    return {
      fromVer,
      toVer,
      ...computePromptLineDiff(fromVer.promptText, toVer.promptText),
    };
  }, [diffVersions, versions]);

  const sendTestTurn = async (text: string, saveLog = false) => {
    if (!selected || !text.trim()) return;
    setTesting(true);
    setTestNotice(null);
    const nextHistory = [...chatHistory, { role: 'user' as const, text: text.trim() }];
    setChatHistory(nextHistory);
    setTestInput('');
    try {
      const res = await apiFetch<{
        replyText: string;
        audioBase64?: string;
        audioMime?: string;
        excludedFromBilling?: boolean;
      }>(`/api/agents/${selected.id}/web-test-call`, {
        method: 'POST',
        body: JSON.stringify({
          userMessage: text.trim(),
          history: chatHistory,
          saveLog,
        }),
      });
      setChatHistory([...nextHistory, { role: 'assistant', text: res.replyText }]);
      if (saveLog) {
        setTestNotice('Web test call log saved (tagged as Test Call; 0s billable & excluded from reports).');
      }
      if (res.audioBase64) {
        const url = `data:${res.audioMime || 'audio/wav'};base64,${res.audioBase64}`;
        setLastAudioUrl(url);
        if (audioRef.current) {
          audioRef.current.src = url;
          void audioRef.current.play().catch(() => {});
        }
      }
    } finally {
      setTesting(false);
    }
  };

  const handleMicCapture = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (!SpeechRec) {
      setTestInput('Yes, I am interested. Please explain the process.');
      return;
    }

    const rec = new SpeechRec() as {
      lang: string;
      start: () => void;
      onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
    };
    rec.lang = 'en-IN';
    setListeningMic(true);
    rec.onresult = (ev) => {
      const spoken = ev.results?.[0]?.[0]?.transcript || '';
      if (spoken) void sendTestTurn(spoken);
    };
    rec.onerror = () => setListeningMic(false);
    rec.onend = () => setListeningMic(false);
    rec.start();
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
          Voice Agents &amp; Browser Test Call
        </h1>
        <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
          Inspect active voice agents, review governed prompts, and test conversations without billing impact
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Agent List */}
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
          <div className="border-b border-[var(--border-subtle)] px-4 py-3 text-xs font-semibold text-[var(--text-primary)]">
            Configured Agents ({agents.length})
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {agents.map((a) => {
              const active = selected?.id === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => void selectAgent(a)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    active ? 'bg-[var(--bg-subtle)]' : 'hover:bg-[var(--bg-subtle)]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">{a.name}</span>
                    <StatusLabel label={a.status} />
                  </div>
                  <div className="mt-1 text-[11px] text-[var(--text-secondary)]">
                    {a.voiceLabel} · {a.language} · v{a.activeVersion}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Prompt Governance + Live Web Test Call */}
        {selected && (
          <div className="lg:col-span-2 space-y-6">
            {/* Prompt Governance Card */}
            <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">{selected.name}</h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    Version v{selected.activeVersion} · {selected.voiceLabel}
                    {isPlatformOwner && adminMeta
                      ? ` · Source: ${adminMeta.sourceOfTruth === 'platform' ? 'Platform Master' : 'Engine Upstream'} · Sync: ${adminMeta.syncStatus}`
                      : ''}
                  </p>
                </div>
                {isPlatformOwner ? (
                  <button
                    type="button"
                    disabled={syncingNow}
                    onClick={() => void handleExplicitSync()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncingNow ? 'animate-spin' : ''}`} />
                    <span>{syncingNow ? 'Syncing...' : 'Sync / Push to Engine'}</span>
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
                    <Lock className="h-3.5 w-3.5" />
                    <span>Read-only for tenant workspace</span>
                  </span>
                )}
              </div>

              {promptBanner && (
                <div
                  className="rounded-md px-3.5 py-2 text-xs font-medium"
                  style={{ backgroundColor: 'var(--status-info-bg)', color: 'var(--status-info-text)' }}
                >
                  {promptBanner}
                </div>
              )}

              {selected.activePromptText === null ? (
                <div className="rounded-md bg-[var(--bg-subtle)] p-4 text-xs text-[var(--text-secondary)]">
                  Prompt viewing is restricted by your workspace permission settings.
                </div>
              ) : isPlatformOwner ? (
                <form onSubmit={(e) => void handleSavePrompt(e)} className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                        First Greeting Message
                      </label>
                      <input
                        value={editFirstMsg}
                        onChange={(e) => setEditFirstMsg(e.target.value)}
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                        Source of Truth
                      </label>
                      <select
                        value={editSourceOfTruth}
                        onChange={(e) => setEditSourceOfTruth(e.target.value as 'platform' | 'provider')}
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs"
                      >
                        <option value="platform">Platform Governed</option>
                        <option value="provider">Voice Engine Upstream</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      System Prompt (Super / Platform Admin Editable)
                    </label>
                    <textarea
                      rows={5}
                      value={editPrompt}
                      onChange={(e) => setEditPrompt(e.target.value)}
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs leading-relaxed font-mono"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <input
                      value={changeNote}
                      onChange={(e) => setChangeNote(e.target.value)}
                      placeholder="Change note (e.g. Refined compliance closing)"
                      className="flex-1 min-w-[200px] rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
                    />
                    <span className="text-[11px] text-[var(--text-secondary)]">
                      {adminMeta?.lastSyncedAt ? `Last synced ${formatDateTimeIst(adminMeta.lastSyncedAt)}` : 'Not synced yet'}
                    </span>
                    <button
                      type="submit"
                      disabled={savingPrompt}
                      className="rounded-md px-4 py-1.5 text-xs font-medium text-white"
                      style={{ backgroundColor: 'var(--brand-primary)' }}
                    >
                      {savingPrompt ? 'Syncing...' : 'Save Version & Sync'}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-3">
                  <div>
                    <div className="text-[11px] font-medium text-[var(--text-secondary)]">Opening Message</div>
                    <p className="mt-1 rounded-md bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]">
                      {selected.firstMessage}
                    </p>
                  </div>
                  <div>
                    <div className="text-[11px] font-medium text-[var(--text-secondary)]">Agent Prompt</div>
                    <p className="mt-1 rounded-md bg-[var(--bg-subtle)] px-3 py-2.5 text-xs leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                      {selected.activePromptText}
                    </p>
                  </div>
                </div>
              )}

              {isPlatformOwner && versions.length > 0 && (
                <div className="border-t border-[var(--border-subtle)] pt-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                      <History className="h-3.5 w-3.5" />
                      <span>Prompt Version History &amp; Diff</span>
                    </div>
                    {versions.length >= 2 && diffVersions && (
                      <div className="flex items-center gap-2 text-xs">
                        <GitCompare className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
                        <select
                          value={diffVersions.from}
                          onChange={(e) => setDiffVersions({ ...diffVersions, from: Number(e.target.value) })}
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[11px]"
                        >
                          {versions.map((v) => (
                            <option key={v.id} value={v.version}>
                              From v{v.version}
                            </option>
                          ))}
                        </select>
                        <span className="text-[var(--text-secondary)]">to</span>
                        <select
                          value={diffVersions.to}
                          onChange={(e) => setDiffVersions({ ...diffVersions, to: Number(e.target.value) })}
                          className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-1 font-mono text-[11px]"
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
                          {v.version !== selected.activeVersion && (
                            <>
                              <button
                                type="button"
                                onClick={() => setDiffVersions({ from: v.version, to: selected.activeVersion })}
                                className="text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                              >
                                Diff vs Active
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleRollback(v.version)}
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
                    <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-hidden">
                      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                        <span>
                          Comparing v{computedDiff.fromVer.version} &rarr; v{computedDiff.toVer.version}
                        </span>
                        <span className="font-mono tabular-nums">
                          +{computedDiff.addedCount} added · -{computedDiff.removedCount} removed
                        </span>
                      </div>
                      <div className="max-h-44 overflow-y-auto font-mono text-[11px] leading-relaxed">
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
            </section>

            {/* Browser Voice Test Call */}
            <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <PhoneCall className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    Browser Web Test Call
                  </h2>
                </div>
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  Non-billable · Excluded from billing &amp; production reports
                </span>
              </div>

              {testNotice && (
                <div
                  className="rounded-md px-3 py-2 text-xs font-medium"
                  style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
                >
                  {testNotice}
                </div>
              )}

              <div className="max-h-56 overflow-y-auto space-y-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
                {chatHistory.map((m, idx) => (
                  <div
                    key={idx}
                    className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[82%] rounded-md px-3 py-2 text-xs leading-relaxed ${
                        m.role === 'user'
                          ? 'text-white'
                          : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
                      }`}
                      style={m.role === 'user' ? { backgroundColor: 'var(--brand-primary)' } : undefined}
                    >
                      {m.text}
                    </div>
                  </div>
                ))}
              </div>

              <audio ref={audioRef} controls className={`w-full h-9 ${lastAudioUrl ? '' : 'hidden'}`} />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleMicCapture}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap"
                >
                  <Mic className="h-3.5 w-3.5" style={{ color: listeningMic ? 'var(--status-danger-text)' : 'var(--brand-accent)' }} />
                  <span>{listeningMic ? 'Listening...' : 'Speak'}</span>
                </button>
                <input
                  value={testInput}
                  onChange={(e) => setTestInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void sendTestTurn(testInput);
                    }
                  }}
                  placeholder="Type a simulated customer response..."
                  className="flex-1 min-w-[200px] rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
                <button
                  type="button"
                  disabled={testing || !testInput.trim()}
                  onClick={() => void sendTestTurn(testInput)}
                  className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-medium text-white disabled:opacity-50 whitespace-nowrap"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{testing ? 'Synthesizing...' : 'Send Turn'}</span>
                </button>
                <button
                  type="button"
                  disabled={testing || chatHistory.length < 2}
                  onClick={() => void sendTestTurn('Thank you, goodbye.', true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] px-3 py-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  <span>Save Test Log</span>
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
