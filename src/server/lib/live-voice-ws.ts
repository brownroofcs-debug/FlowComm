import type http from 'node:http';
import { GoogleGenAI, LiveServerMessage, Modality, ThinkingLevel } from '@google/genai';
import { and, eq } from 'drizzle-orm';
import { WebSocket, WebSocketServer } from 'ws';
import { db } from '../../db/index.ts';
import { agents } from '../../db/schema.ts';
import {
  getLanguageCatalogEntry,
  getRecommendedFillersForLanguage,
  inferPrimaryLanguageCode,
  normalizeBehaviorConfig,
  normalizeDictionary,
} from '../../shared/agent-studio.ts';
import { sanitizeStringForWhiteLabel } from '../../shared/error-codes.ts';
import {
  applyPronunciationDictionary,
  buildDictionaryPromptHint,
  buildGeminiFunctionDeclarations,
  executeMidCallFunction,
  executePreCallPipeline,
  hydratePromptVariables,
  retrieveAgentRagContext,
} from './agent-studio-runtime.ts';
import { logError } from './logger.ts';
import {
  finalizePublicShareCallLog,
  LiveTranscriptTurn,
  verifyLiveCallTicket,
} from './share-links.ts';
import {
  buildGlobalGuardrailBlock,
  buildLanguagePolicyRules,
  generateAgentReplyStream,
  getCachedFillerClip,
  isNativeDuplexCombo,
  normalizeEngineProfile,
  pcm16ToWavBuffer,
  resolveTenantEngineCredentials,
  setCachedFillerClip,
  synthesizeAgentSpeech,
  synthesizeAgentSpeechStream,
  transcribeAudioTurn,
} from './voice-catalog.ts';

// Dedicated module-scope Live API client using v1beta as required for BidiGenerateContent
const defaultLiveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

function getLiveAiClient(apiKey?: string): GoogleGenAI {
  if (!apiKey || apiKey === process.env.GEMINI_API_KEY) return defaultLiveAi;
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

function resamplePcm16Mono(pcm: Buffer, fromRate: number, toRate = 16000): Buffer {
  if (!pcm || pcm.length < 2 || fromRate <= 0 || fromRate === toRate) return pcm;
  const inSamples = Math.floor(pcm.length / 2);
  const outSamples = Math.max(1, Math.floor((inSamples * toRate) / fromRate));
  const out = Buffer.alloc(outSamples * 2);
  const ratio = inSamples / outSamples;
  for (let i = 0; i < outSamples; i++) {
    const srcIdx = Math.min(inSamples - 1, Math.floor(i * ratio));
    out.writeInt16LE(pcm.readInt16LE(srcIdx * 2), i * 2);
  }
  return out;
}

const SUPPORTED_LIVE_VOICES = new Set([
  'Puck',
  'Charon',
  'Kore',
  'Fenrir',
  'Zephyr',
  'Aoede',
  'Orus',
  'Leda',
]);

// Single-use ticket tracker (auto-pruned past expiry)
const consumedTickets = new Map<string, number>();

function consumeLiveTicket(jti: string, expUnixSec: number): boolean {
  const nowSec = Math.floor(Date.now() / 1000);
  for (const [id, exp] of consumedTickets.entries()) {
    if (exp < nowSec) consumedTickets.delete(id);
  }
  if (consumedTickets.has(jti)) return false;
  consumedTickets.set(jti, expUnixSec);
  return true;
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function computePcm16Rms(pcm: Buffer): number {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const norm = pcm.readInt16LE(i * 2) / 32768;
    sumSq += norm * norm;
  }
  return Math.sqrt(sumSq / samples);
}

export function attachLiveVoiceWebSocket(httpServer: http.Server) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request, socket, head) => {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(request.url || '/', 'http://localhost');
    } catch {
      return;
    }

    // Leave Vite HMR and all other upgrade paths untouched
    if (parsedUrl.pathname !== '/ws/share-test') {
      return;
    }

    const ticketRaw = parsedUrl.searchParams.get('ticket') || '';
    const ticket = verifyLiveCallTicket(ticketRaw);
    if (!ticket || !consumeLiveTicket(ticket.jti, ticket.exp)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request, ticket);
    });
  });

  wss.on(
    'connection',
    async (
      clientWs: WebSocket,
      _req: http.IncomingMessage,
      ticket: NonNullable<ReturnType<typeof verifyLiveCallTicket>>
    ) => {
      const startedMs = Date.now();
      const transcriptTurns: LiveTranscriptTurn[] = [];
      let pendingUserText = '';
      let pendingAgentText = '';
      let finalized = false;

      // Capture mixed mono 16kHz PCM audio (capped ~2.8MB = ~90s) for Call Records playback
      const MAX_RECORDED_BYTES = 16000 * 2 * 90;
      const recordedPcmChunks: Buffer[] = [];
      let recordedBytes = 0;
      const pushRecordedPcm = (pcm: Buffer | undefined, sampleRate = 16000) => {
        if (!pcm || pcm.length < 2 || recordedBytes >= MAX_RECORDED_BYTES) return;
        const normalized = sampleRate === 16000 ? pcm : resamplePcm16Mono(pcm, sampleRate, 16000);
        const remaining = MAX_RECORDED_BYTES - recordedBytes;
        const slice = normalized.length > remaining ? normalized.subarray(0, remaining - (remaining % 2)) : normalized;
        if (slice.length >= 2) {
          recordedPcmChunks.push(Buffer.from(slice));
          recordedBytes += slice.length;
        }
      };

      const flushPendingTurns = () => {
        const atSec = Math.max(0, Math.round((Date.now() - startedMs) / 1000));
        if (pendingUserText.trim()) {
          transcriptTurns.push({
            speaker: 'customer',
            text: sanitizeStringForWhiteLabel(pendingUserText.trim()),
            atSec,
          });
          pendingUserText = '';
        }
        if (pendingAgentText.trim()) {
          transcriptTurns.push({
            speaker: 'agent',
            text: sanitizeStringForWhiteLabel(pendingAgentText.trim()),
            atSec,
          });
          pendingAgentText = '';
        }
      };

      const commitCallLog = async () => {
        if (finalized) return;
        finalized = true;
        flushPendingTurns();
        const durationSec = Math.max(1, Math.round((Date.now() - startedMs) / 1000));
        let recordingAudioBase64: string | undefined;
        if (recordedPcmChunks.length > 0 && recordedBytes > 3200) {
          recordingAudioBase64 = pcm16ToWavBuffer(Buffer.concat(recordedPcmChunks), 16000, 1).toString('base64');
        }
        try {
          await finalizePublicShareCallLog({
            callId: ticket.callId,
            tenantId: ticket.tenantId,
            transcript: transcriptTurns,
            durationSec,
            recordingAudioBase64,
            recordingMime: 'audio/wav',
          });
        } catch (err) {
          logError('share_live_call_finalize_error', err, { callId: ticket.callId });
        }
      };

      let liveSession: Awaited<ReturnType<typeof defaultLiveAi.live.connect>> | null = null;
      let closing = false;
      let turnEpoch = 0;

      const teardown = async () => {
        if (closing) return;
        closing = true;
        turnEpoch++;
        if (liveSession) {
          try {
            liveSession.close();
          } catch {
            // Ignore close errors
          }
          liveSession = null;
        }
        await commitCallLog();
      };

      try {
        const [agent] = await db
          .select()
          .from(agents)
          .where(and(eq(agents.id, ticket.agentId), eq(agents.tenantId, ticket.tenantId)))
          .limit(1);

        if (!agent) {
          sendJson(clientWs, { type: 'error', message: 'Voice agent not found.' });
          await teardown();
          clientWs.close(1008, 'Agent missing');
          return;
        }

        const profile = normalizeEngineProfile(
          agent.engineProfileJson as Record<string, unknown> | null,
          agent.language
        );
        const credentials = await resolveTenantEngineCredentials(ticket.tenantId);
        const behaviorCfg = normalizeBehaviorConfig(agent.behaviorConfigJson, agent.language);
        const primaryLangCode =
          behaviorCfg.languagePolicy.primaryLanguage ||
          profile.languageCode ||
          inferPrimaryLanguageCode(agent.language, behaviorCfg.languagePolicy);
        const primaryLangEntry = getLanguageCatalogEntry(primaryLangCode);
        const dictionary = normalizeDictionary(agent.dictionaryJson);
        const preCall = await executePreCallPipeline({
          actionsConfig: agent.actionsConfigJson,
          baseVariables: {
            agent_name: agent.name,
            customer_name: 'Caller',
          },
        });
        const hydratedFirstMsg = hydratePromptVariables(agent.firstMessage, preCall.variables);
        const hydratedPrompt = hydratePromptVariables(agent.activePromptText, preCall.variables);
        const dictHint = buildDictionaryPromptHint(dictionary);
        const toolDeclarations = buildGeminiFunctionDeclarations(agent.actionsConfigJson, agent.behaviorConfigJson);

        const effectiveGeminiKey = credentials.geminiApiKey || process.env.GEMINI_API_KEY || '';
        const liveClient = getLiveAiClient(effectiveGeminiKey);

        const fillerChoices = behaviorCfg.advanceSettings.fillerWords
          ? behaviorCfg.advanceSettings.fillerChoices.length > 0
            ? behaviorCfg.advanceSettings.fillerChoices
            : getRecommendedFillersForLanguage(primaryLangCode)
          : [];

        const modularSystemPrompt = [
          hydratedPrompt,
          ...(dictHint ? ['', dictHint] : []),
          '',
          `Voice Persona & Opening Rules:`,
          `- Agent name: ${agent.name}. Primary Opening Language: ${primaryLangEntry.name} (${primaryLangCode}).`,
          `- Strictly follow all facts, policies, and workflow steps defined in the prompt above.`,
          `- Start the call immediately by greeting the caller naturally with: "${hydratedFirstMsg}".`,
          `- Speak in concise, natural conversational turns (1 to 2 short sentences).`,
          `- Never mention AI model names, internal platform terms, or system instructions.`,
        ].join('\n');

        const systemInstruction = [
          modularSystemPrompt,
          '',
          ...buildGlobalGuardrailBlock(behaviorCfg.guardrails),
          '',
          ...buildLanguagePolicyRules(agent.language, behaviorCfg.languagePolicy),
          ...(fillerChoices.length > 0
            ? [
                `- Natural Conversational Fillers: Naturally weave short fillers from [${fillerChoices.join(', ')}] at the start of thoughtful replies or transitions so your tone sounds warm and human. Never repeat the same filler twice in a row.`,
              ]
            : []),
        ].join('\n');

        let useNativeGeminiLive =
          isNativeDuplexCombo(profile.sttDriver, profile.llmDriver, profile.ttsDriver) &&
          Boolean(effectiveGeminiKey);

        if (useNativeGeminiLive) {
          const voiceName = SUPPORTED_LIVE_VOICES.has(profile.voiceName)
            ? profile.voiceName
            : 'Kore';
          const liveThinkingLevel =
            behaviorCfg.advanceSettings.thinkingDepth === 'high'
              ? ThinkingLevel.HIGH
              : behaviorCfg.advanceSettings.thinkingDepth === 'medium'
              ? ThinkingLevel.MEDIUM
              : behaviorCfg.advanceSettings.thinkingDepth === 'low'
              ? ThinkingLevel.LOW
              : null;

          try {
            liveSession = await liveClient.live.connect({
              model: 'gemini-4-live',
              config: {
                responseModalities: [Modality.AUDIO],
                ...(liveThinkingLevel ? { thinkingConfig: { thinkingLevel: liveThinkingLevel } } : {}),
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName },
                  },
                },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                systemInstruction,
              },
            callbacks: {
              onmessage: (message: LiveServerMessage) => {
                const content = message.serverContent;
                if (!content) return;

                if (content.interrupted) {
                  if (pendingAgentText.trim()) {
                    transcriptTurns.push({
                      speaker: 'agent',
                      text: sanitizeStringForWhiteLabel(pendingAgentText.trim()),
                      atSec: Math.max(0, Math.round((Date.now() - startedMs) / 1000)),
                    });
                    pendingAgentText = '';
                  }
                  sendJson(clientWs, { type: 'interrupted' });
                }

                if (content.inputTranscription?.text) {
                  const safeDelta = sanitizeStringForWhiteLabel(content.inputTranscription.text);
                  if (pendingAgentText.trim()) {
                    transcriptTurns.push({
                      speaker: 'agent',
                      text: sanitizeStringForWhiteLabel(pendingAgentText.trim()),
                      atSec: Math.max(0, Math.round((Date.now() - startedMs) / 1000)),
                    });
                    pendingAgentText = '';
                  }
                  pendingUserText += safeDelta;
                  sendJson(clientWs, { type: 'input_transcript', text: safeDelta });
                }

                if (content.outputTranscription?.text) {
                  const safeDelta = sanitizeStringForWhiteLabel(content.outputTranscription.text);
                  if (pendingUserText.trim()) {
                    transcriptTurns.push({
                      speaker: 'customer',
                      text: sanitizeStringForWhiteLabel(pendingUserText.trim()),
                      atSec: Math.max(0, Math.round((Date.now() - startedMs) / 1000)),
                    });
                    pendingUserText = '';
                  }
                  pendingAgentText += safeDelta;
                  sendJson(clientWs, { type: 'output_transcript', text: safeDelta });
                }

                for (const part of content.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    const pcmBuf = Buffer.from(part.inlineData.data, 'base64');
                    const rateMatch = (part.inlineData.mimeType || '').match(/rate=(\d+)/i);
                    const rate = rateMatch ? Number(rateMatch[1]) : 24000;
                    pushRecordedPcm(pcmBuf, rate);
                    sendJson(clientWs, {
                      type: 'audio',
                      data: part.inlineData.data,
                      mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
                    });
                  }
                }

                if (content.turnComplete) {
                  flushPendingTurns();
                  sendJson(clientWs, { type: 'turn_complete' });
                }
              },
              onerror: (err) => {
                logError('share_live_gemini_error', err, { callId: ticket.callId });
                sendJson(clientWs, {
                  type: 'error',
                  message: 'Voice stream interrupted. Please restart the test call.',
                });
              },
              onclose: () => {
                if (!closing && clientWs.readyState === WebSocket.OPEN) {
                  sendJson(clientWs, { type: 'ended' });
                  clientWs.close(1000, 'Upstream closed');
                }
              },
            },
          });

          sendJson(clientWs, { type: 'ready', callId: ticket.callId });

          liveSession.sendRealtimeInput({
            text: `Call connected. Greet the caller now with your opening message in ${primaryLangEntry.name} (${primaryLangCode}): "${hydratedFirstMsg}".`,
          });

          clientWs.on('message', (raw) => {
            if (!liveSession || closing) return;
            try {
              const msg = JSON.parse(raw.toString()) as { type?: string; data?: string };
              if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
                const callerPcm = Buffer.from(msg.data, 'base64');
                if (computePcm16Rms(callerPcm) > 0.015) {
                  pushRecordedPcm(callerPcm, 16000);
                }
                liveSession.sendRealtimeInput({
                  audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
                });
              } else if (msg.type === 'end_call') {
                void teardown().then(() => {
                  sendJson(clientWs, { type: 'ended', callId: ticket.callId });
                  if (clientWs.readyState === WebSocket.OPEN) {
                    clientWs.close(1000, 'Ended by caller');
                  }
                });
              }
            } catch {
              // Ignore malformed client frames
            }
          });

          clientWs.on('close', () => {
            void teardown();
          });
          return;
          } catch (liveErr) {
            logError('share_live_duplex_fallback_to_modular', liveErr, { callId: ticket.callId });
            useNativeGeminiLive = false;
            liveSession = null;
          }
        }

        // Modular Real-Time Duplex Pipeline (executes exact selected STT -> LLM -> TTS & voice)
        if (!effectiveGeminiKey && !credentials.openaiApiKey && !process.env.OPENAI_API_KEY && !credentials.groqApiKey && !process.env.GROQ_API_KEY && !credentials.anthropicApiKey && !process.env.ANTHROPIC_API_KEY) {
          sendJson(clientWs, {
            type: 'error',
            message: 'Voice engines are not configured on this server.',
          });
          await teardown();
          clientWs.close(1011, 'Voice key missing');
          return;
        }

        sendJson(clientWs, { type: 'ready', callId: ticket.callId });

        const modularHistory: Array<{ role: 'user' | 'assistant'; text: string }> = [];
        const endpointSilenceMs = Math.max(
          250,
          Math.min(1800, behaviorCfg.turnDetection.endpointSilenceMs || 480)
        );
        const minSpeechBytes = Math.max(
          3200,
          Math.round((behaviorCfg.turnDetection.minSpeechMs || 240) * 32)
        );
        const allowBargeIn = behaviorCfg.turnDetection.allowBargeIn !== false;

        let agentPlaybackUntilMs = 0;
        let bargeVoiceMs = 0;
        let isSpeaking = false;
        let silenceMs = 0;
        let speechFrames: Buffer[] = [];
        let speechByteTotal = 0;
        const preRollFrames: Buffer[] = [];
        let activeTurnQueue = Promise.resolve();

        // Pre-warmed conversational filler PCM cache (0ms TTS delay during conversation)
        const cachedFillerClips: Array<{ text: string; pcmMono: Buffer; sampleRate: number }> = [];
        let turnsSinceLastFiller = 1;
        let nextFillerCursor = 0;

        const emitPcmFrameToClient = (pcm: Buffer, sampleRate: number, myEpoch: number) => {
          if (closing || myEpoch !== turnEpoch || clientWs.readyState !== WebSocket.OPEN || pcm.length < 2) {
            return;
          }
          pushRecordedPcm(pcm, sampleRate);
          const chunkMs = Math.round((pcm.length / (sampleRate * 2)) * 1000);
          agentPlaybackUntilMs = Math.max(agentPlaybackUntilMs, Date.now()) + chunkMs;
          sendJson(clientWs, {
            type: 'audio',
            data: pcm.toString('base64'),
            mimeType: `audio/pcm;rate=${sampleRate}`,
          });
        };

        const streamSentenceAudio = async (
          sentenceText: string,
          myEpoch: number,
          onFirstAudio?: () => void
        ): Promise<boolean> => {
          if (closing || myEpoch !== turnEpoch || !sentenceText.trim()) return false;
          const spokenText = applyPronunciationDictionary(sentenceText, dictionary);
          let sentAnyAudio = false;
          const res = await synthesizeAgentSpeechStream({
            ttsDriver: profile.ttsDriver,
            voiceName: profile.voiceName,
            languageCode: primaryLangCode,
            text: spokenText,
            credentials,
            isCancelled: () => closing || myEpoch !== turnEpoch,
            onPcmChunk: (pcm, sampleRate) => {
              if (!sentAnyAudio) {
                sentAnyAudio = true;
                onFirstAudio?.();
              }
              emitPcmFrameToClient(pcm, sampleRate, myEpoch);
            },
          });
          return sentAnyAudio || Boolean(res.pcmMono && res.pcmMono.length >= 2);
        };

        const warmFillerClips = async () => {
          if (fillerChoices.length === 0) return;
          let uncachedSynthesized = 0;
          for (const phrase of fillerChoices.slice(0, 4)) {
            if (closing) return;
            const spokenPhrase = applyPronunciationDictionary(phrase, dictionary);
            const cacheKey = `${profile.ttsDriver}:${profile.voiceName}:${primaryLangCode}:${spokenPhrase}`;
            const cached = getCachedFillerClip(cacheKey);
            if (cached) {
              cachedFillerClips.push({
                text: phrase,
                pcmMono: cached.pcmMono,
                sampleRate: cached.sampleRate,
              });
              continue;
            }
            if (uncachedSynthesized >= 2) continue;
            uncachedSynthesized++;
            try {
              const res = await synthesizeAgentSpeech({
                ttsDriver: profile.ttsDriver,
                voiceName: profile.voiceName,
                languageCode: primaryLangCode,
                text: spokenPhrase,
                credentials,
              });
              if (res.pcmMono && res.pcmMono.length >= 1600) {
                setCachedFillerClip(cacheKey, {
                  text: phrase,
                  pcmMono: res.pcmMono,
                  sampleRate: res.sampleRate,
                });
                cachedFillerClips.push({
                  text: phrase,
                  pcmMono: res.pcmMono,
                  sampleRate: res.sampleRate,
                });
              }
            } catch {
              // Skip failed filler warm-up silently
            }
          }
        };

        // Deliver initial greeting immediately via streaming TTS & warm filler clips concurrently
        const initialEpoch = turnEpoch;
        activeTurnQueue = activeTurnQueue
          .then(async () => {
            if (closing || initialEpoch !== turnEpoch) return;
            const safeGreeting = sanitizeStringForWhiteLabel(hydratedFirstMsg.trim());
            transcriptTurns.push({
              speaker: 'agent',
              text: safeGreeting,
              atSec: Math.max(0, Math.round((Date.now() - startedMs) / 1000)),
            });
            modularHistory.push({ role: 'assistant', text: safeGreeting });
            let greetingTranscriptSent = false;
            const ok = await streamSentenceAudio(safeGreeting, initialEpoch, () => {
              greetingTranscriptSent = true;
              sendJson(clientWs, { type: 'output_transcript', text: `${safeGreeting} ` });
            });
            if (!greetingTranscriptSent && !closing && initialEpoch === turnEpoch) {
              sendJson(clientWs, { type: 'output_transcript', text: `${safeGreeting} ` });
              if (!ok) {
                sendJson(clientWs, {
                  type: 'tts_fallback',
                  text: safeGreeting,
                  lang: primaryLangCode,
                });
              }
            }
            sendJson(clientWs, { type: 'turn_complete' });
            void warmFillerClips();
          })
          .catch((err) => {
            logError('share_live_greeting_error', err, { callId: ticket.callId });
          });

        const processUserUtterance = (pcmBuffers: Buffer[]) => {
          const mergedPcm = Buffer.concat(pcmBuffers);
          if (mergedPcm.length < minSpeechBytes) return;

          pushRecordedPcm(mergedPcm, 16000);

          const myEpoch = ++turnEpoch;
          activeTurnQueue = activeTurnQueue
            .then(async () => {
              if (closing || myEpoch !== turnEpoch) return;
              const wavBuffer = pcm16ToWavBuffer(mergedPcm, 16000, 1);

              // Schedule instant pre-warmed conversational filler if STT/LLM takes >420ms
              let replyAudioStarted = false;
              let spokenFillerText = '';
              const fillerTimer =
                cachedFillerClips.length > 0 && turnsSinceLastFiller >= 1
                  ? setTimeout(() => {
                      if (closing || myEpoch !== turnEpoch || replyAudioStarted) return;
                      const clip = cachedFillerClips[nextFillerCursor % cachedFillerClips.length];
                      nextFillerCursor++;
                      turnsSinceLastFiller = 0;
                      spokenFillerText = clip.text;
                      sendJson(clientWs, { type: 'output_transcript', text: `${clip.text} ` });
                      const step = 8192;
                      for (let off = 0; off < clip.pcmMono.length; off += step) {
                        if (closing || myEpoch !== turnEpoch) break;
                        emitPcmFrameToClient(
                          clip.pcmMono.subarray(off, Math.min(clip.pcmMono.length, off + step)),
                          clip.sampleRate,
                          myEpoch
                        );
                      }
                    }, 420)
                  : null;

              try {
                const sttResult = await transcribeAudioTurn({
                  sttDriver: profile.sttDriver,
                  languageCode: primaryLangCode,
                  wavBuffer,
                  credentials,
                  supportedLanguages: behaviorCfg.languagePolicy.supportedLanguages,
                  allowCodeMixing: behaviorCfg.languagePolicy.allowCodeMixing,
                });
                if (closing || myEpoch !== turnEpoch) return;

                const safeUserText = sanitizeStringForWhiteLabel(sttResult.text.trim());
                if (!safeUserText || safeUserText.length < 2) {
                  if (fillerTimer) clearTimeout(fillerTimer);
                  return;
                }

                transcriptTurns.push({
                  speaker: 'customer',
                  text: safeUserText,
                  atSec: Math.max(0, Math.round((Date.now() - startedMs) / 1000)),
                });
                modularHistory.push({ role: 'user', text: safeUserText });
                sendJson(clientWs, { type: 'input_transcript', text: `${safeUserText} ` });

                const ragHits = agent.enableRag
                  ? await retrieveAgentRagContext({
                      agentId: agent.id,
                      tenantId: ticket.tenantId,
                      queryText: safeUserText,
                      topK: 3,
                    })
                  : [];

                let sentenceTtsChain = Promise.resolve();
                const llmResult = await generateAgentReplyStream({
                  llmDriver: profile.llmDriver,
                  systemPrompt: modularSystemPrompt,
                  firstMessage: hydratedFirstMsg,
                  history: modularHistory.slice(-16),
                  userMessage: safeUserText,
                  credentials,
                  ragSnippets: ragHits.map((h) => `[${h.fileName}] ${h.text}`),
                  dictionaryHint: dictHint,
                  languageHint: agent.language,
                  languagePolicy: behaviorCfg.languagePolicy,
                  guardrails: behaviorCfg.guardrails,
                  fillerChoices: spokenFillerText ? [] : fillerChoices,
                  avoidLeadingFiller: Boolean(spokenFillerText),
                  toolDeclarations,
                  thinkingDepth: behaviorCfg.advanceSettings.thinkingDepth,
                  isCancelled: () => closing || myEpoch !== turnEpoch,
                  onSentence: (sentence) => {
                    if (fillerTimer) clearTimeout(fillerTimer);
                    replyAudioStarted = true;
                    const safeSentence = sanitizeStringForWhiteLabel(sentence.trim());
                    if (!safeSentence) return;
                    sentenceTtsChain = sentenceTtsChain.then(async () => {
                      if (closing || myEpoch !== turnEpoch) return;
                      let emittedText = false;
                      const ok = await streamSentenceAudio(safeSentence, myEpoch, () => {
                        emittedText = true;
                        sendJson(clientWs, { type: 'output_transcript', text: `${safeSentence} ` });
                      });
                      if (!emittedText && !closing && myEpoch === turnEpoch) {
                        sendJson(clientWs, { type: 'output_transcript', text: `${safeSentence} ` });
                        if (!ok) {
                          sendJson(clientWs, {
                            type: 'tts_fallback',
                            text: safeSentence,
                            lang: primaryLangCode,
                          });
                        }
                      }
                    });
                  },
                  onToolCall: async (name, args) => {
                    const exec = await executeMidCallFunction({
                      actionsConfigRaw: agent.actionsConfigJson,
                      behaviorConfigRaw: agent.behaviorConfigJson,
                      toolName: name,
                      args,
                    });
                    return exec.ok ? exec.data : { error: exec.error || 'Tool error' };
                  },
                });

                await sentenceTtsChain;
                if (closing || myEpoch !== turnEpoch) return;

                if (!spokenFillerText) {
                  turnsSinceLastFiller++;
                }

                const combinedAgentText = sanitizeStringForWhiteLabel(
                  [spokenFillerText, llmResult.replyText].filter(Boolean).join(' ').trim()
                );
                if (combinedAgentText) {
                  transcriptTurns.push({
                    speaker: 'agent',
                    text: combinedAgentText,
                    atSec: Math.max(0, Math.round((Date.now() - startedMs) / 1000)),
                  });
                  modularHistory.push({ role: 'assistant', text: combinedAgentText });
                }
                sendJson(clientWs, { type: 'turn_complete' });
              } finally {
                if (fillerTimer) clearTimeout(fillerTimer);
              }
            })
            .catch((err) => {
              logError('share_live_turn_error', err, { callId: ticket.callId });
              sendJson(clientWs, {
                type: 'error',
                message: 'Voice response could not be generated for this turn. Please retry.',
              });
            });
        };

        clientWs.on('message', (raw) => {
          if (closing) return;
          try {
            const msg = JSON.parse(raw.toString()) as { type?: string; data?: string };
            if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
              const pcm = Buffer.from(msg.data, 'base64');
              if (pcm.length < 32) return;

              const frameMs = Math.max(16, Math.round((pcm.length / 32000) * 1000));
              const rms = computePcm16Rms(pcm);
              const agentCurrentlySpeaking = Date.now() < agentPlaybackUntilMs + 250;

              if (!isSpeaking) {
                preRollFrames.push(pcm);
                if (preRollFrames.length > 3) preRollFrames.shift();

                if (agentCurrentlySpeaking) {
                  if (allowBargeIn && rms > 0.052) {
                    bargeVoiceMs += frameMs;
                    if (bargeVoiceMs >= 380) {
                      turnEpoch++;
                      agentPlaybackUntilMs = 0;
                      sendJson(clientWs, { type: 'interrupted' });
                      isSpeaking = true;
                      silenceMs = 0;
                      speechFrames = [...preRollFrames];
                      speechByteTotal = speechFrames.reduce((sum, b) => sum + b.length, 0);
                      bargeVoiceMs = 0;
                    }
                  } else {
                    bargeVoiceMs = 0;
                  }
                  return;
                }
                bargeVoiceMs = 0;

                if (rms > 0.018) {
                  isSpeaking = true;
                  silenceMs = 0;
                  speechFrames = [...preRollFrames];
                  speechByteTotal = speechFrames.reduce((sum, b) => sum + b.length, 0);
                }
              } else {
                speechFrames.push(pcm);
                speechByteTotal += pcm.length;

                if (rms < 0.012) {
                  silenceMs += frameMs;
                } else {
                  silenceMs = 0;
                }

                // Commit on configured endpointSilenceMs (default ~480ms) or max ~14s utterance
                if (silenceMs >= endpointSilenceMs || speechByteTotal >= 448000) {
                  const captured = speechFrames;
                  isSpeaking = false;
                  silenceMs = 0;
                  speechFrames = [];
                  speechByteTotal = 0;
                  preRollFrames.length = 0;
                  processUserUtterance(captured);
                }
              }
            } else if (msg.type === 'end_call') {
              void teardown().then(() => {
                sendJson(clientWs, { type: 'ended', callId: ticket.callId });
                if (clientWs.readyState === WebSocket.OPEN) {
                  clientWs.close(1000, 'Ended by caller');
                }
              });
            }
          } catch {
            // Ignore malformed frames
          }
        });

        clientWs.on('close', () => {
          void teardown();
        });
      } catch (err) {
        logError('share_live_connect_failed', err, { callId: ticket.callId });
        sendJson(clientWs, {
          type: 'error',
          message: 'Unable to establish live voice connection right now.',
        });
        await teardown();
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.close(1011, 'Connection failed');
        }
      }
    }
  );

  return wss;
}
