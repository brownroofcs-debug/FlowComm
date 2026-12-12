import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { GoogleGenAI, Type, type FunctionDeclaration, type Schema } from '@google/genai';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { agentKnowledgeFiles, callLogs } from '../../db/schema.ts';
import {
  ActionsConfig,
  BehaviorConfig,
  DictionaryEntry,
  ExtractionFieldDef,
  normalizeActionsConfig,
  normalizeBehaviorConfig,
  normalizeDictionary,
  normalizePostCallExtraction,
} from '../../shared/agent-studio.ts';
import { sanitizeStringForWhiteLabel } from '../../shared/error-codes.ts';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  if (normalized.startsWith('::ffff:')) {
    return isPrivateOrReservedIpv4(normalized.slice(7));
  }
  if (net.isIPv4(normalized)) {
    return isPrivateOrReservedIpv4(normalized);
  }
  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
      return true;
    }
    return false;
  }
  return true;
}

/**
 * Fast synchronous URL syntax & literal private-host validation (for config saving).
 */
export function validateConfiguredExternalUrlSyntax(rawUrl: string): {
  ok: boolean;
  error?: string;
  parsed?: URL;
} {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Webhook or endpoint URL cannot be empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Please enter a valid http:// or https:// URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// endpoints are permitted.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Embedded URL credentials are not permitted.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    return { ok: false, error: 'Internal, loopback, or local hostnames cannot be used for webhooks.' };
  }
  const cleanHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (net.isIP(cleanHost) && isPrivateOrReservedIp(cleanHost)) {
    return { ok: false, error: 'Private, loopback, or link-local IP addresses are not permitted.' };
  }
  return { ok: true, parsed };
}

/**
 * Full DNS-resolving outbound URL validation right before dispatch.
 */
export async function validateExternalHttpUrlForDispatch(rawUrl: string): Promise<{
  ok: boolean;
  error?: string;
  url?: URL;
}> {
  const syntax = validateConfiguredExternalUrlSyntax(rawUrl);
  if (!syntax.ok || !syntax.parsed) {
    return { ok: false, error: syntax.error };
  }
  const host = syntax.parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      return { ok: false, error: 'Private or reserved IP targets are blocked.' };
    }
    return { ok: true, url: syntax.parsed };
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (records.length === 0) {
      return { ok: false, error: 'Could not resolve target hostname.' };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return { ok: false, error: 'Resolved endpoint points to a blocked internal network address.' };
      }
    }
    return { ok: true, url: syntax.parsed };
  } catch {
    return { ok: false, error: 'Unable to resolve external webhook hostname.' };
  }
}

export async function executeSafeExternalHttp(params: {
  url: string;
  method?: 'GET' | 'POST' | 'PUT';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  statusCode?: number;
  responseText?: string;
  responseJson?: Record<string, unknown>;
  error?: string;
}> {
  const check = await validateExternalHttpUrlForDispatch(params.url);
  if (!check.ok || !check.url) {
    return { ok: false, error: check.error || 'Blocked external URL.' };
  }

  const method = params.method || 'POST';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 5000);
  try {
    const headers: Record<string, string> = {
      'User-Agent': 'FlowComm-AgentRuntime/1.0',
      ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
      ...(params.headers || {}),
    };
    const resp = await fetch(check.url.toString(), {
      method,
      headers,
      ...(method !== 'GET' && params.body !== undefined ? { body: params.body } : {}),
      redirect: 'manual',
      signal: controller.signal,
    });
    const rawText = (await resp.text()).slice(0, 32_000);
    let parsedJson: Record<string, unknown> | undefined;
    try {
      const j = JSON.parse(rawText);
      if (j && typeof j === 'object' && !Array.isArray(j)) {
        parsedJson = j as Record<string, unknown>;
      }
    } catch {
      // Text response is fine
    }
    return {
      ok: resp.ok,
      statusCode: resp.status,
      responseText: sanitizeStringForWhiteLabel(rawText.slice(0, 2000)),
      responseJson: parsedJson,
      ...(!resp.ok ? { error: `Remote endpoint returned HTTP ${resp.status}.` } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error && err.name === 'AbortError' ? 'External request timed out.' : 'External request failed.',
    };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Knowledge Base Document Parsing & Hybrid RAG Retrieval
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'and', 'a', 'an', 'of', 'to', 'in', 'for', 'with',
  'that', 'this', 'from', 'are', 'be', 'by', 'or', 'as', 'it', 'you', 'we', 'your', 'can',
]);

export function tokenizeText(text: string): string[] {
  return Array.from(
    new Set(
      (text || '')
        .toLowerCase()
        .replace(/[^a-z0-9\u0900-\u0d7f\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 2 && !STOPWORDS.has(w))
    )
  ).slice(0, 120);
}

function extractReadableTextFromPdfBuffer(buf: Buffer): string {
  const latin = buf.toString('latin1');
  const runs: string[] = [];
  const parenRegex = /\(([^()\\]{3,300})\)/g;
  let match: RegExpExecArray | null;
  while ((match = parenRegex.exec(latin)) !== null && runs.length < 3000) {
    const cleaned = match[1]
      .replace(/\\n/g, ' ')
      .replace(/\\r/g, ' ')
      .replace(/[^\x20-\x7e\u00a0-\u00ff]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length >= 3 && /[a-zA-Z0-9]/.test(cleaned)) {
      runs.push(cleaned);
    }
  }
  if (runs.length > 0) {
    return runs.join(' ');
  }
  const utf = buf.toString('utf8').replace(/[^\x20-\x7e\n\r\t\u0900-\u0d7f]/g, ' ');
  return utf.replace(/\s+/g, ' ').trim();
}

export function extractTextFromUploadedDocument(params: {
  fileName: string;
  mimeType?: string;
  contentText?: string;
  contentBase64?: string;
}): { ok: true; text: string; sizeBytes: number } | { ok: false; error: string } {
  const cleanName = (params.fileName || '').trim();
  const extMatch = cleanName.toLowerCase().match(/\.(txt|md|csv|json|pdf)$/);
  if (!extMatch) {
    return {
      ok: false,
      error: 'Unsupported file format. Upload .txt, .md, .csv, .json, or .pdf files.',
    };
  }
  const ext = extMatch[1];

  let rawBuffer: Buffer;
  if (params.contentBase64 && params.contentBase64.trim()) {
    const stripped = params.contentBase64.replace(/^data:[^;]+;base64,/, '');
    rawBuffer = Buffer.from(stripped, 'base64');
  } else if (typeof params.contentText === 'string') {
    rawBuffer = Buffer.from(params.contentText, 'utf8');
  } else {
    return { ok: false, error: 'Uploaded file payload is empty.' };
  }

  if (rawBuffer.length === 0) {
    return { ok: false, error: 'Uploaded file is empty.' };
  }
  if (rawBuffer.length > 2 * 1024 * 1024) {
    return { ok: false, error: 'Knowledge file exceeds the 2 MB maximum file size.' };
  }

  let extracted = '';
  if (ext === 'pdf' || (params.mimeType || '').includes('pdf')) {
    extracted = extractReadableTextFromPdfBuffer(rawBuffer);
  } else {
    extracted = rawBuffer.toString('utf8');
    if (ext === 'json') {
      try {
        const parsed = JSON.parse(extracted);
        extracted = JSON.stringify(parsed, null, 2);
      } catch {
        // Keep raw UTF-8 text
      }
    }
  }

  const cleanText = extracted.replace(/\u0000/g, '').trim().slice(0, 250_000);
  if (cleanText.length < 10) {
    return {
      ok: false,
      error: 'Could not extract readable text from the uploaded file. Please upload a text-selectable document.',
    };
  }

  return { ok: true, text: cleanText, sizeBytes: rawBuffer.length };
}

export interface KnowledgeChunk {
  index: number;
  text: string;
  tokens: string[];
  embedding?: number[];
}

export async function buildKnowledgeChunks(text: string): Promise<KnowledgeChunk[]> {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  const paragraphs = normalized.split(/\n{2,}/);
  const rawChunks: string[] = [];

  let current = '';
  for (const para of paragraphs) {
    const cleanPara = para.trim();
    if (!cleanPara) continue;
    if ((current + '\n\n' + cleanPara).length <= 720) {
      current = current ? `${current}\n\n${cleanPara}` : cleanPara;
    } else {
      if (current) rawChunks.push(current);
      if (cleanPara.length <= 720) {
        current = cleanPara;
      } else {
        for (let i = 0; i < cleanPara.length && rawChunks.length < 150; i += 600) {
          rawChunks.push(cleanPara.slice(i, i + 720));
        }
        current = '';
      }
    }
    if (rawChunks.length >= 150) break;
  }
  if (current && rawChunks.length < 150) {
    rawChunks.push(current);
  }

  const chunks: KnowledgeChunk[] = rawChunks.map((chunkText, index) => ({
    index,
    text: chunkText,
    tokens: tokenizeText(chunkText),
  }));

  if (process.env.GEMINI_API_KEY && chunks.length > 0 && chunks.length <= 16) {
    try {
      const resp = await ai.models.embedContent({
        model: 'gemini-embedding-2',
        contents: chunks.map((c) => c.text),
      });
      const embeddings = resp.embeddings || [];
      for (let i = 0; i < Math.min(chunks.length, embeddings.length); i++) {
        const vals = embeddings[i]?.values;
        if (Array.isArray(vals) && vals.length > 0) {
          chunks[i].embedding = vals;
        }
      }
    } catch {
      // Lexical chunk retrieval remains active when embeddings are unavailable
    }
  }

  return chunks;
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export async function retrieveAgentRagContext(params: {
  agentId: number;
  tenantId: number;
  queryText: string;
  topK?: number;
}): Promise<Array<{ fileName: string; text: string; score: number }>> {
  const files = await db
    .select({
      fileName: agentKnowledgeFiles.fileName,
      chunksJson: agentKnowledgeFiles.chunksJson,
    })
    .from(agentKnowledgeFiles)
    .where(
      and(
        eq(agentKnowledgeFiles.agentId, params.agentId),
        eq(agentKnowledgeFiles.tenantId, params.tenantId),
        eq(agentKnowledgeFiles.enabled, true)
      )
    );

  if (files.length === 0) return [];

  const queryTokens = new Set(tokenizeText(params.queryText));
  const queryLower = (params.queryText || '').toLowerCase();
  let queryEmbedding: number[] | undefined;

  const hasAnyEmbeddings = files.some((f) =>
    (f.chunksJson || []).some((c) => Array.isArray(c.embedding) && c.embedding.length > 0)
  );
  if (hasAnyEmbeddings && process.env.GEMINI_API_KEY && params.queryText.trim()) {
    let embTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const embResp = await Promise.race([
        ai.models.embedContent({
          model: 'gemini-embedding-2',
          contents: params.queryText.trim().slice(0, 1000),
        }),
        new Promise<null>((resolve) => {
          embTimer = setTimeout(() => resolve(null), 900);
        }),
      ]);
      const vals = embResp?.embeddings?.[0]?.values;
      if (Array.isArray(vals) && vals.length > 0) queryEmbedding = vals;
    } catch {
      // Ignore and use lexical score
    } finally {
      if (embTimer) clearTimeout(embTimer);
    }
  }

  const scored: Array<{ fileName: string; text: string; score: number }> = [];
  for (const f of files) {
    for (const chunk of f.chunksJson || []) {
      const chunkTokens = chunk.tokens || tokenizeText(chunk.text);
      let overlap = 0;
      for (const tok of queryTokens) {
        if (chunkTokens.includes(tok) || chunk.text.toLowerCase().includes(tok)) {
          overlap += 1;
        }
      }
      const lexicalScore = queryTokens.size > 0 ? overlap / queryTokens.size : 0;
      const phraseBonus = queryLower.length >= 6 && chunk.text.toLowerCase().includes(queryLower) ? 0.45 : 0;
      const vectorScore =
        queryEmbedding && chunk.embedding ? Math.max(0, cosineSimilarity(queryEmbedding, chunk.embedding)) : 0;
      const totalScore = lexicalScore * 0.65 + vectorScore * 0.8 + phraseBonus;

      if (totalScore > 0 || scored.length < (params.topK ?? 3)) {
        scored.push({
          fileName: f.fileName,
          text: chunk.text,
          score: Number((totalScore || 0.01).toFixed(4)),
        });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, params.topK ?? 3);
}

// ---------------------------------------------------------------------------
// Prompt Hydration, Dictionary & Speech Rules
// ---------------------------------------------------------------------------

export function hydratePromptVariables(
  template: string,
  variables: Record<string, unknown>
): string {
  if (!template) return '';
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key) => {
    const cleanKey = String(key).trim();
    if (Object.prototype.hasOwnProperty.call(variables, cleanKey)) {
      const v = variables[cleanKey];
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        return String(v).trim().slice(0, 400);
      }
    }
    return match;
  });
}

export function applyPronunciationDictionary(text: string, dictionary: DictionaryEntry[]): string {
  if (!text || !Array.isArray(dictionary) || dictionary.length === 0) return text;
  let result = text;
  for (const entry of dictionary) {
    const term = (entry.term || '').trim();
    const pron = (entry.pronunciation || '').trim();
    if (!term || !pron) continue;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const boundaryPrefix = /^[a-zA-Z0-9]/.test(term) ? '\\b' : '';
    const boundarySuffix = /[a-zA-Z0-9]$/.test(term) ? '\\b' : '';
    const flags = entry.caseSensitive ? 'g' : 'gi';
    try {
      const rx = new RegExp(`${boundaryPrefix}${escaped}${boundarySuffix}`, flags);
      result = result.replace(rx, pron);
    } catch {
      // Skip malformed pattern
    }
  }
  return result;
}

export function buildDictionaryPromptHint(dictionary: DictionaryEntry[]): string {
  if (!dictionary || dictionary.length === 0) return '';
  const lines = dictionary
    .slice(0, 30)
    .map((d) => `- "${d.term}" -> pronounce/write naturally as "${d.pronunciation}"`);
  return `Pronunciation & Terminology Guide:\n${lines.join('\n')}`;
}

// ---------------------------------------------------------------------------
// Pre-call Pipeline, Mid-call Functions, Post-call Extraction & Webhooks
// ---------------------------------------------------------------------------

export async function executePreCallPipeline(params: {
  actionsConfig: unknown;
  baseVariables: Record<string, unknown>;
}): Promise<{ variables: Record<string, unknown>; executed: boolean; error?: string }> {
  const actions = normalizeActionsConfig(params.actionsConfig);
  const pre = actions.preCallPipeline;
  if (!pre.enabled || !pre.url) {
    return { variables: params.baseVariables, executed: false };
  }
  const renderedBody =
    pre.method === 'POST'
      ? hydratePromptVariables(pre.bodyTemplate || '{}', params.baseVariables)
      : undefined;

  const result = await executeSafeExternalHttp({
    url: pre.url,
    method: pre.method,
    headers: pre.headersJson,
    body: renderedBody,
    timeoutMs: 4000,
  });

  if (result.ok && result.responseJson) {
    const merged: Record<string, unknown> = { ...params.baseVariables };
    for (const [k, v] of Object.entries(result.responseJson).slice(0, 30)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        merged[k] = v;
      }
    }
    return { variables: merged, executed: true };
  }

  return { variables: params.baseVariables, executed: true, error: result.error };
}

export function buildGeminiFunctionDeclarations(
  actionsConfigRaw: unknown,
  behaviorConfigRaw: unknown
): FunctionDeclaration[] {
  const actions = normalizeActionsConfig(actionsConfigRaw);
  const behavior = normalizeBehaviorConfig(behaviorConfigRaw);
  const declarations: FunctionDeclaration[] = [];

  for (const fn of actions.functions) {
    if (!fn.enabled || !fn.name) continue;
    let properties: Record<string, Schema> = {
      query: { type: Type.STRING, description: 'Relevant details or lookup value from the caller.' },
    };
    let required: string[] = [];
    if (fn.parametersSchemaJson) {
      try {
        const parsed = JSON.parse(fn.parametersSchemaJson) as {
          properties?: Record<string, { type?: string; description?: string }>;
          required?: string[];
        };
        if (parsed.properties && typeof parsed.properties === 'object') {
          const nextProps: Record<string, Schema> = {};
          for (const [k, v] of Object.entries(parsed.properties).slice(0, 12)) {
            const t = (v?.type || 'string').toLowerCase();
            nextProps[k] = {
              type: t === 'number' ? Type.NUMBER : t === 'boolean' ? Type.BOOLEAN : Type.STRING,
              description: v?.description || k,
            };
          }
          if (Object.keys(nextProps).length > 0) properties = nextProps;
        }
        if (Array.isArray(parsed.required)) {
          required = parsed.required.map(String);
        }
      } catch {
        // Use fallback schema
      }
    }
    declarations.push({
      name: fn.name,
      description: fn.description || `Invoke external workflow action ${fn.name}.`,
      parameters: {
        type: Type.OBJECT,
        properties,
        ...(required.length > 0 ? { required } : {}),
      },
    });
  }

  if (behavior.transfer.enabled && behavior.transfer.targetNumber) {
    declarations.push({
      name: 'transfer_to_human',
      description:
        'Initiate a call transfer to a human specialist when the caller requests escalation or matches a transfer trigger.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          reason: { type: Type.STRING, description: 'Short reason for handing over to a human agent.' },
        },
      },
    });
  }

  return declarations;
}

export async function executeMidCallFunction(params: {
  actionsConfigRaw: unknown;
  behaviorConfigRaw: unknown;
  toolName: string;
  args: Record<string, unknown>;
}): Promise<{ ok: boolean; data: Record<string, unknown>; error?: string }> {
  const actions: ActionsConfig = normalizeActionsConfig(params.actionsConfigRaw);
  const behavior: BehaviorConfig = normalizeBehaviorConfig(params.behaviorConfigRaw);

  if (params.toolName === 'transfer_to_human' && behavior.transfer.enabled) {
    return {
      ok: true,
      data: {
        transferred: true,
        mode: behavior.transfer.transferMode,
        targetNumberMasked: behavior.transfer.targetNumber.slice(-4).padStart(behavior.transfer.targetNumber.length, '*'),
        reason: String(params.args.reason || 'Caller requested human specialist'),
      },
    };
  }

  const matched = actions.functions.find((f) => f.enabled && f.name === params.toolName);
  if (!matched) {
    return { ok: false, data: {}, error: `Function "${params.toolName}" is not enabled on this agent.` };
  }
  if (!matched.url) {
    return {
      ok: true,
      data: { simulated: true, functionName: matched.name, receivedArgs: params.args },
    };
  }

  const targetUrl =
    matched.method === 'GET'
      ? `${matched.url}${matched.url.includes('?') ? '&' : '?'}${new URLSearchParams(
          Object.entries(params.args).map(([k, v]) => [k, String(v ?? '')])
        ).toString()}`
      : matched.url;

  const res = await executeSafeExternalHttp({
    url: targetUrl,
    method: matched.method,
    headers: matched.headersJson,
    body: matched.method === 'GET' ? undefined : JSON.stringify(params.args),
    timeoutMs: 5000,
  });

  if (!res.ok) {
    return { ok: false, data: {}, error: res.error || 'Tool invocation failed.' };
  }
  return {
    ok: true,
    data: res.responseJson || { result: res.responseText || 'ok' },
  };
}

export async function runPostCallExtractionAndWebhooks(params: {
  callId: number;
  tenantId: number;
  agentName: string;
  postCallExtractionRaw: unknown;
  actionsConfigRaw: unknown;
  transcript: Array<{ speaker: string; text: string; atSec?: number }>;
  leadName: string;
  disposition: string;
  durationSec: number;
}): Promise<{ extractedData: Record<string, unknown>; webhookStatus?: string }> {
  const schemaFields: ExtractionFieldDef[] = normalizePostCallExtraction(params.postCallExtractionRaw);
  const actions = normalizeActionsConfig(params.actionsConfigRaw);
  let extractedData: Record<string, unknown> = {};

  if (schemaFields.length > 0 && params.transcript.length > 0) {
    const transcriptText = params.transcript
      .map((t) => `${t.speaker === 'agent' ? 'Agent' : 'Caller'}: ${t.text}`)
      .join('\n');

    if (process.env.GEMINI_API_KEY) {
      try {
        const properties: Record<string, Schema> = {};
        for (const f of schemaFields) {
          if (f.type === 'number') {
            properties[f.key] = { type: Type.NUMBER, description: `${f.label}. ${f.description}` };
          } else if (f.type === 'boolean') {
            properties[f.key] = { type: Type.BOOLEAN, description: `${f.label}. ${f.description}` };
          } else if (f.type === 'enum' && f.enumValues && f.enumValues.length > 0) {
            properties[f.key] = {
              type: Type.STRING,
              enum: f.enumValues,
              description: `${f.label}. ${f.description}`,
            };
          } else {
            properties[f.key] = { type: Type.STRING, description: `${f.label}. ${f.description}` };
          }
        }
        const resp = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Extract structured post-call fields from this voice conversation transcript.\n\nTranscript:\n${transcriptText}`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties,
            },
          },
        });
        if (resp.text) {
          const parsed = JSON.parse(resp.text) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object') {
            extractedData = parsed;
          }
        }
      } catch {
        // Fall through to lightweight fallback
      }
    }

    if (Object.keys(extractedData).length === 0) {
      const lowerAll = transcriptText.toLowerCase();
      for (const f of schemaFields) {
        if (f.type === 'boolean') {
          extractedData[f.key] = /\b(yes|interested|confirmed|sure|agree)\b/i.test(lowerAll);
        } else if (f.type === 'enum' && f.enumValues && f.enumValues.length > 0) {
          const matchedEnum = f.enumValues.find((ev) => lowerAll.includes(ev.toLowerCase()));
          extractedData[f.key] = matchedEnum || f.enumValues[0];
        } else {
          extractedData[f.key] = '';
        }
      }
    }
  }

  let webhookStatus: string | undefined;
  const payload = {
    event: 'call.completed',
    callId: params.callId,
    agentName: params.agentName,
    leadName: params.leadName,
    disposition: params.disposition,
    durationSec: params.durationSec,
    ...(actions.postCallWebhook.includeExtraction ? { extractedData } : {}),
    ...(actions.postCallWebhook.includeTranscript ? { transcript: params.transcript } : {}),
    completedAt: new Date().toISOString(),
  };

  if (actions.postCallWebhook.enabled && actions.postCallWebhook.url) {
    const bodyStr = JSON.stringify(payload);
    const sig = crypto.createHmac('sha256', `tenant:${params.tenantId}`).update(bodyStr).digest('hex');
    const headerName = actions.postCallWebhook.secretHeaderName || 'X-FlowComm-Signature';
    const hookRes = await executeSafeExternalHttp({
      url: actions.postCallWebhook.url,
      method: 'POST',
      headers: { [headerName]: sig },
      body: bodyStr,
      timeoutMs: 5000,
    });
    webhookStatus = hookRes.ok ? `delivered:${hookRes.statusCode}` : `failed:${hookRes.error || 'err'}`;
  }

  if (actions.postCallRequest.enabled && actions.postCallRequest.url) {
    const renderedBody = hydratePromptVariables(actions.postCallRequest.bodyTemplate || '{}', {
      call_id: params.callId,
      disposition: params.disposition,
      lead_name: params.leadName,
      duration_sec: params.durationSec,
      extracted_json: JSON.stringify(extractedData),
    });
    await executeSafeExternalHttp({
      url: actions.postCallRequest.url,
      method: actions.postCallRequest.method,
      headers: actions.postCallRequest.headersJson,
      body: renderedBody,
      timeoutMs: 5000,
    });
  }

  if (Object.keys(extractedData).length > 0 || webhookStatus) {
    await db
      .update(callLogs)
      .set({
        extractedDataJson: {
          ...extractedData,
          ...(webhookStatus ? { _webhookStatus: webhookStatus } : {}),
        },
      })
      .where(and(eq(callLogs.id, params.callId), eq(callLogs.tenantId, params.tenantId)));
  }

  return { extractedData, webhookStatus };
}
