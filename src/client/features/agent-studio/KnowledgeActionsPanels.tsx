import React, { useRef, useState } from 'react';
import {
  BookOpen,
  FileText,
  Globe,
  Languages,
  Play,
  Plus,
  Sigma,
  Trash2,
  Upload,
  Webhook,
  Workflow,
} from 'lucide-react';
import type {
  ActionsConfig,
  AgentFunctionToolDef,
  DictionaryEntry,
  KnowledgeFileSummary,
} from '../../../shared/agent-studio.ts';
import type { ActionEndpointTestResult, AgentStudioDraft } from './types.ts';

interface KnowledgeStepPanelProps {
  agentId: number;
  draft: AgentStudioDraft;
  onChange: (updater: (prev: AgentStudioDraft) => AgentStudioDraft) => void;
  knowledgeFiles: KnowledgeFileSummary[];
  onKnowledgeFilesChange: (next: KnowledgeFileSummary[]) => void;
  canEditStudio: boolean;
  apiFetch: <T>(path: string, options?: RequestInit) => Promise<T>;
}

export const KnowledgeStepPanel: React.FC<KnowledgeStepPanelProps> = ({
  agentId,
  draft,
  onChange,
  knowledgeFiles,
  onKnowledgeFilesChange,
  canEditStudio,
  apiFetch,
}) => {
  const [subTab, setSubTab] = useState<'kb' | 'dictionary'>('kb');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileUpload = async (file: File | undefined) => {
    if (!file || !canEditStudio) return;
    setUploadError(null);
    setUploadNotice(null);
    if (file.size > 2 * 1024 * 1024) {
      setUploadError('File exceeds the 2 MB upload limit.');
      return;
    }
    setUploading(true);
    try {
      const contentBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const raw = String(reader.result || '');
          const comma = raw.indexOf(',');
          resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
        };
        reader.onerror = () => reject(new Error('Could not read file in browser.'));
        reader.readAsDataURL(file);
      });

      const res = await apiFetch<{ file: KnowledgeFileSummary }>(
        `/api/agents/${agentId}/knowledge-files`,
        {
          method: 'POST',
          body: JSON.stringify({
            fileName: file.name,
            mimeType: file.type || 'text/plain',
            contentBase64,
          }),
        }
      );

      onKnowledgeFilesChange([res.file, ...knowledgeFiles]);
      setUploadNotice(`Indexed "${res.file.fileName}" (${res.file.chunkCount} chunks ready for grounding).`);
      if (!draft.enableRag) {
        onChange((prev) => ({ ...prev, enableRag: true }));
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to upload knowledge file.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const toggleKnowledgeFile = async (file: KnowledgeFileSummary) => {
    if (!canEditStudio) return;
    setUploadError(null);
    try {
      const res = await apiFetch<{ file: KnowledgeFileSummary }>(
        `/api/agents/${agentId}/knowledge-files/${file.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ enabled: !file.enabled }),
        }
      );
      onKnowledgeFilesChange(
        knowledgeFiles.map((f) => (f.id === file.id ? res.file : f))
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not update file state.');
    }
  };

  const deleteKnowledgeFile = async (file: KnowledgeFileSummary) => {
    if (!canEditStudio) return;
    setUploadError(null);
    try {
      await apiFetch(`/api/agents/${agentId}/knowledge-files/${file.id}`, {
        method: 'DELETE',
      });
      onKnowledgeFilesChange(knowledgeFiles.filter((f) => f.id !== file.id));
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Could not delete knowledge file.');
    }
  };

  const addDictionaryEntry = () => {
    const next: DictionaryEntry = {
      id: `dict_${Date.now()}`,
      term: '',
      pronunciation: '',
      caseSensitive: false,
    };
    onChange((prev) => ({ ...prev, dictionary: [...prev.dictionary, next] }));
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-6 border-b border-[var(--border-subtle)] pb-px">
        <button
          type="button"
          onClick={() => setSubTab('kb')}
          className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
            subTab === 'kb'
              ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <BookOpen className="h-3.5 w-3.5" />
          <span>Knowledge Base ({knowledgeFiles.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setSubTab('dictionary')}
          className={`inline-flex items-center gap-1.5 border-b-2 pb-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
            subTab === 'dictionary'
              ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]'
              : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Languages className="h-3.5 w-3.5" />
          <span>Dictionary ({draft.dictionary.length})</span>
        </button>
      </div>

      {subTab === 'kb' && (
        <div className="space-y-4">
          <p className="text-xs text-[var(--text-secondary)]">
            Ground the agent&apos;s answers in uploaded documents (RAG). Indexed snippets are retrieved automatically on every live turn.
          </p>

          <label className="flex items-center justify-between gap-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3.5 cursor-pointer">
            <div>
              <div className="text-xs font-semibold text-[var(--text-primary)]">Enable RAG</div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Let the agent search attached files to ground its answers.
              </div>
            </div>
            <input
              type="checkbox"
              disabled={!canEditStudio}
              checked={draft.enableRag}
              onChange={(e) =>
                onChange((prev) => ({ ...prev, enableRag: e.target.checked }))
              }
              className="h-4 w-4 accent-[var(--brand-primary)]"
            />
          </label>

          {uploadNotice && (
            <div
              className="rounded-md px-3.5 py-2 text-xs font-medium"
              style={{ backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success-text)' }}
            >
              {uploadNotice}
            </div>
          )}

          {uploadError && (
            <div
              className="rounded-md px-3.5 py-2 text-xs font-medium"
              style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
            >
              {uploadError}
            </div>
          )}

          {canEditStudio && (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void handleFileUpload(e.dataTransfer.files?.[0]);
              }}
              className="rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-5 py-6 text-center space-y-2.5"
            >
              <Upload className="mx-auto h-5 w-5 text-[var(--text-secondary)]" />
              <div className="text-xs font-medium text-[var(--text-primary)]">
                Upload knowledge files (.txt, .md, .csv, .json, .pdf up to 2 MB)
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Drag and drop a file here or browse from your computer to create searchable RAG chunks.
              </p>
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.md,.csv,.json,.pdf"
                  className="hidden"
                  onChange={(e) => void handleFileUpload(e.target.files?.[0])}
                />
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{uploading ? 'Indexing file...' : 'Browse File'}</span>
                </button>
              </div>
            </div>
          )}

          {knowledgeFiles.length === 0 ? (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-8 text-center space-y-1">
              <FileText className="mx-auto h-5 w-5 text-[var(--text-secondary)]" />
              <div className="text-xs font-medium text-[var(--text-primary)]">No files uploaded yet</div>
              <div className="text-[11px] text-[var(--text-secondary)]">
                Upload product brochures, FAQs, clinic timings, or pricing sheets above.
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              {knowledgeFiles.map((file) => (
                <div
                  key={file.id}
                  className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <FileText className="h-3.5 w-3.5 text-[var(--brand-primary)] shrink-0" />
                      <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {file.fileName}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                        {Math.max(1, Math.round(file.sizeBytes / 1024))} KB · {file.chunkCount} chunks
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2">
                      {file.previewText}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canEditStudio}
                        checked={file.enabled}
                        onChange={() => void toggleKnowledgeFile(file)}
                        className="h-3.5 w-3.5 accent-[var(--brand-primary)]"
                      />
                      <span>{file.enabled ? 'Active' : 'Muted'}</span>
                    </label>
                    {canEditStudio && (
                      <button
                        type="button"
                        onClick={() => void deleteKnowledgeFile(file)}
                        className="rounded-md p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                        style={{ color: 'var(--status-danger-text)' }}
                        title="Delete knowledge file"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'dictionary' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                Pronunciation &amp; Acronym Dictionary
              </h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Normalize brand names, medical abbreviations, or acronyms before speech synthesis.
              </p>
            </div>
            {canEditStudio && (
              <button
                type="button"
                onClick={addDictionaryEntry}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Entry</span>
              </button>
            )}
          </div>

          {draft.dictionary.length === 0 ? (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-8 text-center text-xs text-[var(--text-secondary)]">
              No custom pronunciation rules yet. Add rules like &ldquo;HbA1c&rdquo; &rarr; &ldquo;H B A 1 C&rdquo;.
            </div>
          ) : (
            <div className="space-y-2.5">
              {draft.dictionary.map((entry, idx) => (
                <div
                  key={entry.id}
                  className="grid grid-cols-1 gap-2.5 sm:grid-cols-12 items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
                >
                  <div className="sm:col-span-4">
                    <input
                      disabled={!canEditStudio}
                      value={entry.term}
                      onChange={(e) =>
                        onChange((prev) => ({
                          ...prev,
                          dictionary: prev.dictionary.map((d, i) =>
                            i === idx ? { ...d, term: e.target.value } : d
                          ),
                        }))
                      }
                      placeholder="Written term (e.g. BFSI)"
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <input
                      disabled={!canEditStudio}
                      value={entry.pronunciation}
                      onChange={(e) =>
                        onChange((prev) => ({
                          ...prev,
                          dictionary: prev.dictionary.map((d, i) =>
                            i === idx ? { ...d, pronunciation: e.target.value } : d
                          ),
                        }))
                      }
                      placeholder="Spoken pronunciation (e.g. B F S I)"
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                    />
                  </div>
                  <div className="sm:col-span-2 flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      disabled={!canEditStudio}
                      checked={Boolean(entry.caseSensitive)}
                      onChange={(e) =>
                        onChange((prev) => ({
                          ...prev,
                          dictionary: prev.dictionary.map((d, i) =>
                            i === idx ? { ...d, caseSensitive: e.target.checked } : d
                          ),
                        }))
                      }
                      className="h-3.5 w-3.5 accent-[var(--brand-primary)]"
                    />
                    <span className="text-[11px] text-[var(--text-secondary)]">Exact case</span>
                  </div>
                  <div className="sm:col-span-1 flex justify-end">
                    {canEditStudio && (
                      <button
                        type="button"
                        onClick={() =>
                          onChange((prev) => ({
                            ...prev,
                            dictionary: prev.dictionary.filter((_, i) => i !== idx),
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
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

interface ActionsStepPanelProps {
  agentId: number;
  draft: AgentStudioDraft;
  onChange: (updater: (prev: AgentStudioDraft) => AgentStudioDraft) => void;
  canEditStudio: boolean;
  apiFetch: <T>(path: string, options?: RequestInit) => Promise<T>;
}

export const ActionsStepPanel: React.FC<ActionsStepPanelProps> = ({
  agentId,
  draft,
  onChange,
  canEditStudio,
  apiFetch,
}) => {
  const [subTab, setSubTab] = useState<'functions' | 'pre_call' | 'webhook' | 'post_request'>(
    'functions'
  );
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ActionEndpointTestResult>>({});

  const updateActions = (updater: (a: ActionsConfig) => ActionsConfig) => {
    onChange((prev) => ({
      ...prev,
      actionsConfig: updater(prev.actionsConfig),
    }));
  };

  const runEndpointTest = async (
    key: string,
    payload: { url: string; method: 'GET' | 'POST' | 'PUT'; headersJson?: Record<string, string>; body?: string }
  ) => {
    setTestingKey(key);
    try {
      const res = await apiFetch<ActionEndpointTestResult>(`/api/agents/${agentId}/actions/test`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setTestResults((prev) => ({ ...prev, [key]: res }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [key]: {
          ok: false,
          status: 0,
          responseText: '',
          error: err instanceof Error ? err.message : 'Endpoint test failed.',
        },
      }));
    } finally {
      setTestingKey(null);
    }
  };

  const addFunctionTool = () => {
    const nextTool: AgentFunctionToolDef = {
      id: `fn_${Date.now()}`,
      name: `lookup_record_${draft.actionsConfig.functions.length + 1}`,
      description: 'Lookup customer record or appointment availability from CRM.',
      method: 'POST',
      url: '',
      headersJson: {},
      parametersSchemaJson: '{"type":"object","properties":{"query":{"type":"string"}}}',
      enabled: true,
    };
    updateActions((a) => ({ ...a, functions: [...a.functions, nextTool] }));
  };

  const renderTestBanner = (key: string) => {
    const res = testResults[key];
    if (!res) return null;
    return (
      <div
        className="rounded-md border px-3 py-2 text-[11px] font-mono space-y-1"
        style={{
          backgroundColor: res.ok ? 'var(--status-success-bg)' : 'var(--status-danger-bg)',
          color: res.ok ? 'var(--status-success-text)' : 'var(--status-danger-text)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div>
          {res.ok ? `HTTP ${res.status} OK` : res.error || `HTTP ${res.status} Failed`}
        </div>
        {res.responseText && (
          <div className="truncate opacity-85">{res.responseText}</div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-5 overflow-x-auto border-b border-[var(--border-subtle)] pb-px">
        {[
          { id: 'functions', label: `Functions (${draft.actionsConfig.functions.length})`, icon: Sigma },
          { id: 'pre_call', label: 'Pre-call Pipeline', icon: Workflow },
          { id: 'webhook', label: 'Post-call Webhook', icon: Webhook },
          { id: 'post_request', label: 'Post-call Request', icon: Globe },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id as typeof subTab)}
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

      {/* Sub-Tab 1: Mid-Call Functions */}
      {subTab === 'functions' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Mid-Call Functions</h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Configure HTTP API tools the voice agent can execute live during a conversation.
              </p>
            </div>
            {canEditStudio && (
              <button
                type="button"
                onClick={addFunctionTool}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Function</span>
              </button>
            )}
          </div>

          {draft.actionsConfig.functions.length === 0 ? (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-8 text-center space-y-2">
              <div className="text-xs font-medium text-[var(--text-primary)]">
                No mid-call functions configured
              </div>
              <p className="text-[11px] text-[var(--text-secondary)]">
                Add a function to let callers check slots, look up order statuses, or book appointments mid-call.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {draft.actionsConfig.functions.map((fn, idx) => (
                <div
                  key={fn.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        disabled={!canEditStudio}
                        checked={fn.enabled}
                        onChange={(e) =>
                          updateActions((a) => ({
                            ...a,
                            functions: a.functions.map((item, i) =>
                              i === idx ? { ...item, enabled: e.target.checked } : item
                            ),
                          }))
                        }
                        className="h-3.5 w-3.5 accent-[var(--brand-primary)]"
                      />
                      <span className="text-xs font-semibold text-[var(--text-primary)] font-mono">
                        {fn.name || 'unnamed_function'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {canEditStudio && fn.url.trim() && (
                        <button
                          type="button"
                          disabled={testingKey === fn.id}
                          onClick={() =>
                            void runEndpointTest(fn.id, {
                              url: fn.url,
                              method: fn.method,
                              headersJson: fn.headersJson,
                              body: fn.method === 'GET' ? undefined : '{"test":true}',
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-primary)]"
                        >
                          <Play className="h-3 w-3" />
                          <span>{testingKey === fn.id ? 'Testing...' : 'Test Endpoint'}</span>
                        </button>
                      )}
                      {canEditStudio && (
                        <button
                          type="button"
                          onClick={() =>
                            updateActions((a) => ({
                              ...a,
                              functions: a.functions.filter((_, i) => i !== idx),
                            }))
                          }
                          className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                          style={{ color: 'var(--status-danger-text)' }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                    <div className="sm:col-span-4">
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                        Function Name (snake_case)
                      </label>
                      <input
                        disabled={!canEditStudio}
                        value={fn.name}
                        onChange={(e) =>
                          updateActions((a) => ({
                            ...a,
                            functions: a.functions.map((item, i) =>
                              i === idx ? { ...item, name: e.target.value } : item
                            ),
                          }))
                        }
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-mono text-[var(--text-primary)]"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                        Method
                      </label>
                      <select
                        disabled={!canEditStudio}
                        value={fn.method}
                        onChange={(e) =>
                          updateActions((a) => ({
                            ...a,
                            functions: a.functions.map((item, i) =>
                              i === idx
                                ? { ...item, method: e.target.value as 'GET' | 'POST' | 'PUT' }
                                : item
                            ),
                          }))
                        }
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                      >
                        <option value="POST">POST</option>
                        <option value="GET">GET</option>
                        <option value="PUT">PUT</option>
                      </select>
                    </div>
                    <div className="sm:col-span-6">
                      <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                        Public HTTPS Endpoint URL
                      </label>
                      <input
                        disabled={!canEditStudio}
                        value={fn.url}
                        onChange={(e) =>
                          updateActions((a) => ({
                            ...a,
                            functions: a.functions.map((item, i) =>
                              i === idx ? { ...item, url: e.target.value } : item
                            ),
                          }))
                        }
                        placeholder="https://api.example.com/booking-slot"
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs font-mono text-[var(--text-primary)]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      Description (Instructs model when to call this tool)
                    </label>
                    <input
                      disabled={!canEditStudio}
                      value={fn.description}
                      onChange={(e) =>
                        updateActions((a) => ({
                          ...a,
                          functions: a.functions.map((item, i) =>
                            i === idx ? { ...item, description: e.target.value } : item
                          ),
                        }))
                      }
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                      Parameters JSON Schema
                    </label>
                    <textarea
                      rows={2}
                      disabled={!canEditStudio}
                      value={fn.parametersSchemaJson || ''}
                      onChange={(e) =>
                        updateActions((a) => ({
                          ...a,
                          functions: a.functions.map((item, i) =>
                            i === idx ? { ...item, parametersSchemaJson: e.target.value } : item
                          ),
                        }))
                      }
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[11px] font-mono text-[var(--text-primary)]"
                    />
                  </div>

                  {renderTestBanner(fn.id)}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Sub-Tab 2: Pre-call Pipeline */}
      {subTab === 'pre_call' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Pre-call CRM Pipeline</h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Fetch dynamic caller context from your CRM before greeting the caller. Returned JSON keys hydrate prompt variables.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEditStudio}
                checked={draft.actionsConfig.preCallPipeline.enabled}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    preCallPipeline: { ...a.preCallPipeline, enabled: e.target.checked },
                  }))
                }
                className="h-4 w-4 accent-[var(--brand-primary)]"
              />
              <span>{draft.actionsConfig.preCallPipeline.enabled ? 'Enabled' : 'Disabled'}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">Method</label>
              <select
                disabled={!canEditStudio}
                value={draft.actionsConfig.preCallPipeline.method}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    preCallPipeline: {
                      ...a.preCallPipeline,
                      method: e.target.value as 'GET' | 'POST',
                    },
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="POST">POST</option>
                <option value="GET">GET</option>
              </select>
            </div>
            <div className="sm:col-span-9">
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">
                Endpoint URL
              </label>
              <input
                disabled={!canEditStudio}
                value={draft.actionsConfig.preCallPipeline.url}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    preCallPipeline: { ...a.preCallPipeline, url: e.target.value },
                  }))
                }
                placeholder="https://api.example.com/crm/lookup"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
          </div>

          {draft.actionsConfig.preCallPipeline.method !== 'GET' && (
            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">
                Request Body Template
              </label>
              <textarea
                rows={3}
                disabled={!canEditStudio}
                value={draft.actionsConfig.preCallPipeline.bodyTemplate || ''}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    preCallPipeline: { ...a.preCallPipeline, bodyTemplate: e.target.value },
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
          )}

          {canEditStudio && draft.actionsConfig.preCallPipeline.url.trim() && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={testingKey === 'pre_call'}
                onClick={() =>
                  void runEndpointTest('pre_call', {
                    url: draft.actionsConfig.preCallPipeline.url,
                    method: draft.actionsConfig.preCallPipeline.method,
                    headersJson: draft.actionsConfig.preCallPipeline.headersJson,
                    body:
                      draft.actionsConfig.preCallPipeline.method === 'GET'
                        ? undefined
                        : draft.actionsConfig.preCallPipeline.bodyTemplate,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{testingKey === 'pre_call' ? 'Testing...' : 'Test Pipeline Endpoint'}</span>
              </button>
            </div>
          )}

          {renderTestBanner('pre_call')}
        </div>
      )}

      {/* Sub-Tab 3: Post-call Webhook */}
      {subTab === 'webhook' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Signed Post-call Webhook</h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Deliver HMAC-signed call summaries, transcripts, and extracted fields right when each call finishes.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEditStudio}
                checked={draft.actionsConfig.postCallWebhook.enabled}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    postCallWebhook: { ...a.postCallWebhook, enabled: e.target.checked },
                  }))
                }
                className="h-4 w-4 accent-[var(--brand-primary)]"
              />
              <span>{draft.actionsConfig.postCallWebhook.enabled ? 'Enabled' : 'Disabled'}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-8">
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">
                Webhook Destination URL
              </label>
              <input
                disabled={!canEditStudio}
                value={draft.actionsConfig.postCallWebhook.url}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    postCallWebhook: { ...a.postCallWebhook, url: e.target.value },
                  }))
                }
                placeholder="https://hooks.example.com/voice-events"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">
                HMAC Signature Header
              </label>
              <input
                disabled={!canEditStudio}
                value={draft.actionsConfig.postCallWebhook.secretHeaderName || 'X-FlowComm-Signature'}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    postCallWebhook: {
                      ...a.postCallWebhook,
                      secretHeaderName: e.target.value,
                    },
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-6">
            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEditStudio}
                checked={draft.actionsConfig.postCallWebhook.includeTranscript}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    postCallWebhook: {
                      ...a.postCallWebhook,
                      includeTranscript: e.target.checked,
                    },
                  }))
                }
                className="h-3.5 w-3.5 accent-[var(--brand-primary)]"
              />
              <span>Include Full Transcript</span>
            </label>
            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEditStudio}
                checked={draft.actionsConfig.postCallWebhook.includeExtraction}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    postCallWebhook: {
                      ...a.postCallWebhook,
                      includeExtraction: e.target.checked,
                    },
                  }))
                }
                className="h-3.5 w-3.5 accent-[var(--brand-primary)]"
              />
              <span>Include Extracted Data</span>
            </label>
          </div>

          {canEditStudio && draft.actionsConfig.postCallWebhook.url.trim() && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={testingKey === 'webhook'}
                onClick={() =>
                  void runEndpointTest('webhook', {
                    url: draft.actionsConfig.postCallWebhook.url,
                    method: 'POST',
                    body: JSON.stringify({ event: 'call.test_ping', callId: 0 }),
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{testingKey === 'webhook' ? 'Sending...' : 'Send Test Webhook'}</span>
              </button>
            </div>
          )}

          {renderTestBanner('webhook')}
        </div>
      )}

      {/* Sub-Tab 4: Post-call Request */}
      {subTab === 'post_request' && (
        <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">Custom Post-call HTTP Request</h3>
              <p className="text-xs text-[var(--text-secondary)]">
                Send a custom formatted payload using <span className="font-mono">{'{{call_id}}'}</span>,{' '}
                <span className="font-mono">{'{{disposition}}'}</span>, and{' '}
                <span className="font-mono">{'{{extracted_json}}'}</span>.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                disabled={!canEditStudio}
                checked={draft.actionsConfig.postCallRequest.enabled}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    postCallRequest: { ...a.postCallRequest, enabled: e.target.checked },
                  }))
                }
                className="h-4 w-4 accent-[var(--brand-primary)]"
              />
              <span>{draft.actionsConfig.postCallRequest.enabled ? 'Enabled' : 'Disabled'}</span>
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">Method</label>
              <select
                disabled={!canEditStudio}
                value={draft.actionsConfig.postCallRequest.method}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    postCallRequest: {
                      ...a.postCallRequest,
                      method: e.target.value as 'GET' | 'POST',
                    },
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)]"
              >
                <option value="POST">POST</option>
                <option value="GET">GET</option>
              </select>
            </div>
            <div className="sm:col-span-9">
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">
                Endpoint URL
              </label>
              <input
                disabled={!canEditStudio}
                value={draft.actionsConfig.postCallRequest.url}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    postCallRequest: { ...a.postCallRequest, url: e.target.value },
                  }))
                }
                placeholder="https://api.example.com/crm/post-call"
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
          </div>

          {draft.actionsConfig.postCallRequest.method !== 'GET' && (
            <div>
              <label className="block text-xs font-medium text-[var(--text-primary)] mb-1">
                Body Template
              </label>
              <textarea
                rows={3}
                disabled={!canEditStudio}
                value={draft.actionsConfig.postCallRequest.bodyTemplate || ''}
                onChange={(e) =>
                  updateActions((a) => ({
                    ...a,
                    postCallRequest: { ...a.postCallRequest, bodyTemplate: e.target.value },
                  }))
                }
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs font-mono text-[var(--text-primary)]"
              />
            </div>
          )}

          {canEditStudio && draft.actionsConfig.postCallRequest.url.trim() && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={testingKey === 'post_request'}
                onClick={() =>
                  void runEndpointTest('post_request', {
                    url: draft.actionsConfig.postCallRequest.url,
                    method: draft.actionsConfig.postCallRequest.method,
                    headersJson: draft.actionsConfig.postCallRequest.headersJson,
                    body:
                      draft.actionsConfig.postCallRequest.method === 'GET'
                        ? undefined
                        : draft.actionsConfig.postCallRequest.bodyTemplate,
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)]"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{testingKey === 'post_request' ? 'Testing...' : 'Test Request'}</span>
              </button>
            </div>
          )}

          {renderTestBanner('post_request')}
        </div>
      )}
    </div>
  );
};
