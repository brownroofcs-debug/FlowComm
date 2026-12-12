import React, { useRef, useState } from 'react';
import {
  Check,
  Copy,
  ExternalLink,
  Link2,
  Mic,
  PhoneCall,
  Send,
  Trash2,
  Volume2,
} from 'lucide-react';
import { StatusLabel } from '../../components/StatusBadge.tsx';
import { formatDateDdMmmYyyy } from '../../../shared/formatters.ts';
import type { AgentShareLinkItem } from './types.ts';

interface TestShareStepPanelProps {
  agentId: number;
  agentName: string;
  initialGreeting: string;
  initialSubTab: 'test' | 'share';
  canManageShareLinks: boolean;
  shareLinks: AgentShareLinkItem[];
  loadingShareLinks: boolean;
  onShareLinksChange: (updater: (prev: AgentShareLinkItem[]) => AgentShareLinkItem[]) => void;
  apiFetch: <T>(path: string, options?: RequestInit) => Promise<T>;
}

export const TestShareStepPanel: React.FC<TestShareStepPanelProps> = ({
  agentId,
  agentName,
  initialGreeting,
  initialSubTab,
  canManageShareLinks,
  shareLinks,
  loadingShareLinks,
  onShareLinksChange,
  apiFetch,
}) => {
  const [subTab, setSubTab] = useState<'test' | 'share'>(initialSubTab);
  const [chatHistory, setChatHistory] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([
    { role: 'assistant', text: initialGreeting || 'Hello! How may I assist you today?' },
  ]);
  const [testInput, setTestInput] = useState('');
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [lastAudioUrl, setLastAudioUrl] = useState<string | null>(null);
  const [listeningMic, setListeningMic] = useState(false);
  const [ragSources, setRagSources] = useState<Array<{ fileName: string; snippet: string }>>([]);
  const [invokedTools, setInvokedTools] = useState<string[]>([]);
  const [extractedData, setExtractedData] = useState<Record<string, unknown> | null>(null);
  const [simCustomerName, setSimCustomerName] = useState('');
  const [simCity, setSimCity] = useState('');
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // Share Links State
  const [shareLabel, setShareLabel] = useState('');
  const [shareExpiryHours, setShareExpiryHours] = useState('168');
  const [shareMaxCalls, setShareMaxCalls] = useState('25');
  const [sharePasscode, setSharePasscode] = useState('');
  const [creatingShareLink, setCreatingShareLink] = useState(false);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [copiedLinkId, setCopiedLinkId] = useState<number | null>(null);

  React.useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  React.useEffect(() => {
    setChatHistory([{ role: 'assistant', text: initialGreeting || 'Hello! How may I assist you today?' }]);
    setRagSources([]);
    setInvokedTools([]);
    setExtractedData(null);
    setLastAudioUrl(null);
    setTestNotice(null);
    setTestError(null);
  }, [agentId, initialGreeting]);

  const sendTestTurn = async (text: string, saveLog = false) => {
    if (!text.trim()) return;
    setTesting(true);
    setTestNotice(null);
    setTestError(null);
    const nextHistory = [...chatHistory, { role: 'user' as const, text: text.trim() }];
    setChatHistory(nextHistory);
    setTestInput('');

    const variables: Record<string, string> = {};
    if (simCustomerName.trim()) variables.customer_name = simCustomerName.trim();
    if (simCity.trim()) variables.city = simCity.trim();

    try {
      const res = await apiFetch<{
        replyText: string;
        audioBase64?: string;
        audioMime?: string;
        ragSources?: Array<{ fileName: string; snippet: string }>;
        invokedTools?: string[];
        extractedData?: Record<string, unknown>;
      }>(`/api/agents/${agentId}/web-test-call`, {
        method: 'POST',
        body: JSON.stringify({
          userMessage: text.trim(),
          history: chatHistory,
          saveLog,
          mode: 'chat',
          ...(Object.keys(variables).length > 0 ? { variables } : {}),
        }),
      });
      setChatHistory([...nextHistory, { role: 'assistant', text: res.replyText }]);
      if (res.ragSources) setRagSources(res.ragSources);
      if (res.invokedTools && res.invokedTools.length > 0) setInvokedTools(res.invokedTools);
      if (res.extractedData) setExtractedData(res.extractedData);
      if (saveLog) {
        setTestNotice(
          'Web test call log saved (tagged as Test Call; 0s billable & excluded from reports).'
        );
      }
      if (res.audioBase64) {
        const url = `data:${res.audioMime || 'audio/wav'};base64,${res.audioBase64}`;
        setLastAudioUrl(url);
        if (audioRef.current) {
          audioRef.current.src = url;
          void audioRef.current.play().catch(() => {});
        }
      }
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Unable to complete test call turn.');
    } finally {
      setTesting(false);
    }
  };

  const handleMicCapture = () => {
    const SpeechRec =
      (
        window as unknown as {
          SpeechRecognition?: new () => unknown;
          webkitSpeechRecognition?: new () => unknown;
        }
      ).SpeechRecognition ||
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

  const buildShareUrl = (token: string) => `${window.location.origin}/test/${token}`;

  const handleCopyShareUrl = async (link: AgentShareLinkItem) => {
    const url = buildShareUrl(link.shareToken);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLinkId(link.id);
      setShareNotice('Shareable test link copied to clipboard.');
      window.setTimeout(() => setCopiedLinkId((curr) => (curr === link.id ? null : curr)), 2000);
    } catch {
      setShareNotice(`Share link ready: ${url}`);
    }
  };

  const handleCreateShareLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageShareLinks) return;
    setCreatingShareLink(true);
    setShareError(null);
    setShareNotice(null);
    try {
      const parsedMaxCalls = shareMaxCalls.trim() ? Number(shareMaxCalls.trim()) : null;
      if (parsedMaxCalls !== null && (!Number.isInteger(parsedMaxCalls) || parsedMaxCalls < 1)) {
        throw new Error('Max calls must be a positive whole number or left blank for unlimited.');
      }
      if (sharePasscode.trim() && sharePasscode.trim().length < 4) {
        throw new Error('Optional passcode must be at least 4 characters.');
      }
      const expiresInHours = shareExpiryHours === 'never' ? null : Number(shareExpiryHours);
      const res = await apiFetch<{ link: AgentShareLinkItem }>(
        `/api/agents/${agentId}/share-links`,
        {
          method: 'POST',
          body: JSON.stringify({
            ...(shareLabel.trim() ? { label: shareLabel.trim() } : {}),
            expiresInHours,
            maxCalls: parsedMaxCalls,
            ...(sharePasscode.trim() ? { passcode: sharePasscode.trim() } : {}),
          }),
        }
      );
      onShareLinksChange((prev) => [res.link, ...prev]);
      setShareLabel('');
      setSharePasscode('');
      await handleCopyShareUrl(res.link);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : 'Unable to create share link.');
    } finally {
      setCreatingShareLink(false);
    }
  };

  const handleRevokeShareLink = async (linkId: number) => {
    if (!canManageShareLinks) return;
    setShareError(null);
    setShareNotice(null);
    try {
      const res = await apiFetch<{ link: AgentShareLinkItem }>(
        `/api/agents/${agentId}/share-links/${linkId}`,
        { method: 'DELETE' }
      );
      onShareLinksChange((prev) => prev.map((l) => (l.id === linkId ? res.link : l)));
      setShareNotice('Shareable link revoked immediately.');
    } catch (err) {
      setShareError(err instanceof Error ? err.message : 'Failed to revoke share link.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-6 border-b border-[var(--border-subtle)] pb-px">
        <button
          type="button"
          onClick={() => setSubTab('test')}
          className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
            subTab === 'test'
              ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <PhoneCall className="h-3.5 w-3.5" />
          <span>Browser Test Call</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('share')}
          className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
            subTab === 'share'
              ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Link2 className="h-3.5 w-3.5" />
          <span>Shareable Web Links ({shareLinks.length})</span>
        </button>
      </div>

      {subTab === 'test' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              Live Simulation (Save changes first to test unsaved edits)
            </span>
            <span className="text-[11px] text-[var(--text-secondary)]">
              Non-billable · Excluded from reports
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Simulated Customer Name (optional variable)
              </label>
              <input
                value={simCustomerName}
                onChange={(e) => setSimCustomerName(e.target.value)}
                placeholder="e.g. Karthik"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                Simulated City (optional variable)
              </label>
              <input
                value={simCity}
                onChange={(e) => setSimCity(e.target.value)}
                placeholder="e.g. Chennai"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)]"
              />
            </div>
          </div>

          {testNotice && (
            <div
              className="rounded-md px-3 py-2 text-xs font-medium"
              style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
            >
              {testNotice}
            </div>
          )}

          {testError && (
            <div
              className="rounded-md px-3 py-2 text-xs font-medium"
              style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
            >
              {testError}
            </div>
          )}

          <div className="max-h-72 overflow-y-auto space-y-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5">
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
              <Mic
                className="h-3.5 w-3.5"
                style={{ color: listeningMic ? 'var(--status-danger-text)' : 'var(--brand-accent)' }}
              />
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
              placeholder="Type a simulated caller message..."
              className="flex-1 min-w-[200px] rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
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

          {(ragSources.length > 0 || invokedTools.length > 0 || extractedData) && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-2.5 text-xs">
              <div className="font-semibold text-[var(--text-primary)]">Turn Runtime Diagnostics</div>
              {ragSources.length > 0 && (
                <div>
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    Knowledge Grounding Sources ({ragSources.length})
                  </div>
                  <div className="mt-1 space-y-1">
                    {ragSources.map((src, i) => (
                      <div key={i} className="text-[11px] text-[var(--text-primary)]">
                        <span className="font-semibold">{src.fileName}:</span> {src.snippet}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {invokedTools.length > 0 && (
                <div className="text-[11px] text-[var(--text-primary)]">
                  <span className="font-medium text-[var(--text-secondary)]">Invoked Functions: </span>
                  <span className="font-mono">{invokedTools.join(', ')}</span>
                </div>
              )}
              {extractedData && (
                <div>
                  <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                    Post-Call Extracted Fields
                  </div>
                  <pre className="mt-1 overflow-x-auto rounded bg-[var(--bg-canvas)] p-2 font-mono text-[11px] text-[var(--text-primary)]">
                    {JSON.stringify(extractedData, null, 2)}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {subTab === 'share' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              No-Login Interactive Web Test Links
            </span>
            <span className="text-[11px] text-[var(--text-secondary)]">
              Hands-free live audio · Workspace branded · Prompts hidden
            </span>
          </div>

          {shareNotice && (
            <div
              className="rounded-md px-3 py-2 text-xs font-medium"
              style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
            >
              {shareNotice}
            </div>
          )}

          {shareError && (
            <div
              className="rounded-md px-3 py-2 text-xs font-medium"
              style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
            >
              {shareError}
            </div>
          )}

          {canManageShareLinks && (
            <form
              onSubmit={(e) => void handleCreateShareLink(e)}
              className="grid grid-cols-1 gap-3 sm:grid-cols-12 items-end rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
            >
              <div className="sm:col-span-4">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  Link Label
                </label>
                <input
                  value={shareLabel}
                  onChange={(e) => setShareLabel(e.target.value)}
                  placeholder={`${agentName} Demo`}
                  maxLength={80}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  Expiry
                </label>
                <select
                  value={shareExpiryHours}
                  onChange={(e) => setShareExpiryHours(e.target.value)}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
                >
                  <option value="24">24 Hours</option>
                  <option value="168">7 Days</option>
                  <option value="720">30 Days</option>
                  <option value="never">No Expiry</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  Max Calls
                </label>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={shareMaxCalls}
                  onChange={(e) => setShareMaxCalls(e.target.value)}
                  placeholder="Unlimited"
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs font-mono tabular-nums text-[var(--text-primary)]"
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                  Passcode (Optional)
                </label>
                <input
                  type="password"
                  value={sharePasscode}
                  onChange={(e) => setSharePasscode(e.target.value)}
                  placeholder="Min 4 chars"
                  maxLength={32}
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs text-[var(--text-primary)]"
                />
              </div>
              <div className="sm:col-span-12 flex justify-end">
                <button
                  type="submit"
                  disabled={creatingShareLink}
                  className="inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-xs font-medium text-white disabled:opacity-50 whitespace-nowrap"
                  style={{ backgroundColor: 'var(--brand-primary)' }}
                >
                  <Link2 className="h-3.5 w-3.5" />
                  <span>{creatingShareLink ? 'Creating...' : 'Generate Share Link'}</span>
                </button>
              </div>
            </form>
          )}

          {loadingShareLinks ? (
            <div className="text-xs text-[var(--text-secondary)]">Loading shareable links...</div>
          ) : shareLinks.length === 0 ? (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-8 text-center text-xs text-[var(--text-secondary)]">
              No shareable test links generated for this agent yet.
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
              {shareLinks.map((link) => {
                const url = buildShareUrl(link.shareToken);
                const isActive = link.status === 'active';
                return (
                  <div
                    key={link.id}
                    className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                          {link.label}
                        </span>
                        <StatusLabel label={link.status} />
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                        <span className="font-mono tabular-nums">
                          {link.usedCalls}
                          {link.maxCalls !== null ? ` / ${link.maxCalls}` : ''} calls
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {link.expiresAt
                            ? `Expires ${formatDateDdMmmYyyy(link.expiresAt)}`
                            : 'No expiry'}
                        </span>
                        {link.hasPasscode && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Passcode protected</span>
                          </>
                        )}
                      </div>
                      <div className="truncate font-mono text-[11px] text-[var(--text-secondary)]">
                        {url}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleCopyShareUrl(link)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] whitespace-nowrap"
                      >
                        {copiedLinkId === link.id ? (
                          <Check className="h-3.5 w-3.5" style={{ color: 'var(--status-success-text)' }} />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>{copiedLinkId === link.id ? 'Copied' : 'Copy'}</span>
                      </button>
                      <a
                        href={`/test/${encodeURIComponent(link.shareToken)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        <span>Open</span>
                      </a>
                      {canManageShareLinks && isActive && (
                        <button
                          type="button"
                          onClick={() => void handleRevokeShareLink(link.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs font-medium whitespace-nowrap hover:bg-[var(--bg-subtle)]"
                          style={{ color: 'var(--status-danger-text)' }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Revoke</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
