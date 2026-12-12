import crypto from 'node:crypto';
import { GoogleGenAI, Modality, ThinkingLevel, type FunctionDeclaration } from '@google/genai';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { tenantProviderConfigs, voiceProviders } from '../../db/schema.ts';
import {
  DEFAULT_BEHAVIOR_CONFIG,
  LANGUAGE_CATALOG,
  getLanguageCatalogEntry,
  resolveCanonicalLanguageCode,
  type GuardrailsConfig,
  type LanguagePolicyConfig,
} from '../../shared/agent-studio.ts';
import type {
  LlmDriver,
  NativeEngineProfile,
  SttDriver,
  TelephonyDriver,
  TtsDriver,
} from '../adapters/types.ts';
import { decryptField } from './crypto.ts';

const defaultAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

const defaultTtsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

function getGeminiClient(apiKey?: string): GoogleGenAI {
  if (!apiKey || apiKey === process.env.GEMINI_API_KEY) return defaultAi;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

function getGeminiTtsClient(apiKey?: string): GoogleGenAI {
  if (!apiKey || apiKey === process.env.GEMINI_API_KEY) return defaultTtsAi;
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const ttsModelCooldownUntil = new Map<string, number>();
const llmModelCooldownUntil = new Map<string, number>();

function isTtsModelInCooldown(model: string): boolean {
  const until = ttsModelCooldownUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    ttsModelCooldownUntil.delete(model);
    return false;
  }
  return true;
}

function noteTtsModelError(model: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.toLowerCase().includes('quota')) {
    const isDaily = msg.includes('PerDay') || msg.includes('per day');
    ttsModelCooldownUntil.set(model, Date.now() + (isDaily ? 10 * 60_000 : 60_000));
  } else if (msg.includes('503') || msg.toLowerCase().includes('unavailable')) {
    ttsModelCooldownUntil.set(model, Date.now() + 20_000);
  }
}

function isLlmModelInCooldown(model: string): boolean {
  const until = llmModelCooldownUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    llmModelCooldownUntil.delete(model);
    return false;
  }
  return true;
}

function noteLlmModelError(model: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.toLowerCase().includes('quota')) {
    const isDaily = msg.includes('PerDay') || msg.includes('per day');
    llmModelCooldownUntil.set(model, Date.now() + (isDaily ? 10 * 60_000 : 90_000));
  } else if (msg.includes('503') || msg.toLowerCase().includes('unavailable')) {
    llmModelCooldownUntil.set(model, Date.now() + 20_000);
  }
}

export interface CachedFillerAudio {
  text: string;
  pcmMono: Buffer;
  sampleRate: number;
}

const globalFillerPcmCache = new Map<string, CachedFillerAudio>();

export function getCachedFillerClip(key: string): CachedFillerAudio | undefined {
  return globalFillerPcmCache.get(key);
}

export function setCachedFillerClip(key: string, clip: CachedFillerAudio): void {
  if (globalFillerPcmCache.size >= 80) {
    const oldestKey = globalFillerPcmCache.keys().next().value;
    if (oldestKey) globalFillerPcmCache.delete(oldestKey);
  }
  globalFillerPcmCache.set(key, clip);
}

const GEMINI_LIVE_SUPPORTED_VOICES = new Set([
  'Puck',
  'Charon',
  'Kore',
  'Fenrir',
  'Zephyr',
  'Aoede',
  'Orus',
  'Leda',
]);

async function synthesizeViaGeminiLiveTts(params: {
  apiKey: string;
  voiceName: string;
  text: string;
  onPcmChunk?: (pcm: Buffer, sampleRate: number) => void;
  isCancelled?: () => boolean;
}): Promise<{ pcmMono: Buffer; sampleRate: number } | null> {
  const cleanText = params.text.trim();
  if (!cleanText || !params.apiKey || params.isCancelled?.()) return null;

  const liveVoice = GEMINI_LIVE_SUPPORTED_VOICES.has(params.voiceName) ? params.voiceName : 'Kore';
  const liveClient = getGeminiTtsClient(params.apiKey);

  return await new Promise<{ pcmMono: Buffer; sampleRate: number } | null>((resolve) => {
    let settled = false;
    const collected: Buffer[] = [];
    let sessionRef: Awaited<ReturnType<typeof liveClient.live.connect>> | null = null;
    let oddRemainder: Buffer | null = null;

    const finish = (result: { pcmMono: Buffer; sampleRate: number } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (sessionRef) {
        try {
          sessionRef.close();
        } catch {
          // Ignore close errors
        }
        sessionRef = null;
      }
      resolve(result);
    };

    const timer = setTimeout(() => {
      if (collected.length > 0) {
        finish({ pcmMono: Buffer.concat(collected), sampleRate: 24000 });
      } else {
        finish(null);
      }
    }, 9000);

    void liveClient.live
      .connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: liveVoice },
            },
          },
          systemInstruction:
            'You are a voice synthesizer. Speak ONLY the exact text provided by the user aloud verbatim, naturally and warmly. Do not add words, greetings, or commentary.',
        },
        callbacks: {
          onmessage: (msg) => {
            if (params.isCancelled?.()) {
              finish(null);
              return;
            }
            const content = msg.serverContent;
            if (!content) return;
            for (const part of content.modelTurn?.parts ?? []) {
              if (!part.inlineData?.data) continue;
              let buf: Buffer = Buffer.from(part.inlineData.data, 'base64');
              if (oddRemainder) {
                buf = Buffer.concat([oddRemainder, buf]);
                oddRemainder = null;
              }
              if (buf.length % 2 !== 0) {
                oddRemainder = buf.subarray(buf.length - 1);
                buf = buf.subarray(0, buf.length - 1);
              }
              if (buf.length >= 2) {
                collected.push(buf);
                params.onPcmChunk?.(buf, 24000);
              }
            }
            if (content.turnComplete) {
              finish(collected.length > 0 ? { pcmMono: Buffer.concat(collected), sampleRate: 24000 } : null);
            }
          },
          onerror: () => {
            finish(collected.length > 0 ? { pcmMono: Buffer.concat(collected), sampleRate: 24000 } : null);
          },
          onclose: () => {
            finish(collected.length > 0 ? { pcmMono: Buffer.concat(collected), sampleRate: 24000 } : null);
          },
        },
      })
      .then((session) => {
        if (settled || params.isCancelled?.()) {
          try {
            session.close();
          } catch {
            // Ignore
          }
          finish(null);
          return;
        }
        sessionRef = session;
        session.sendRealtimeInput({ text: cleanText });
      })
      .catch(() => {
        finish(null);
      });
  });
}

export interface VoiceOption {
  id: string;
  label: string;
  ttsDriver: TtsDriver;
  locale: string;
  gender: string;
  style: string;
  model?: string;
  source: 'live' | 'preset';
  available: boolean;
}

export interface EngineDriverOption<T extends string> {
  code: T;
  providerCode: string;
  providerName: string;
  modelName: string;
  label: string;
  category: 'India & Bilingual' | 'Realtime Duplex' | 'Ultra-Low Latency' | 'Global Standard' | 'High Reasoning';
  description: string;
  configured: boolean;
  envKeyHint: string;
  latencyMs: number;
  costPerMinInr: number;
  costPerMinUsd: number;
  supportsRealtimeLive?: boolean;
}

export interface StackEstimateSummary {
  mode: 'native_duplex' | 'modular_pipeline';
  totalLatencyMs: number;
  totalCostPerMinInr: number;
  totalCostPerMinUsd: number;
  allConfigured: boolean;
  missingKeyHints: string[];
}

export const SUPPORTED_STT_DRIVERS: SttDriver[] = [
  'gemini_transcribe',
  'gemini_transcribe_live',
  'sarvam_saarika',
  'deepgram_nova3',
  'deepgram_flux',
  'groq_whisper_turbo',
  'openai_gpt4o_transcribe',
  'openai_whisper',
  'assemblyai_streaming',
  'azure_speech_stt',
];

export const SUPPORTED_LLM_DRIVERS: LlmDriver[] = [
  'gemini_4_live',
  'gemini_4_hydrogen',
  'gemini_35_flash_lite',
  'gemini_4_neon',
  'groq_llama33_70b',
  'groq_llama4_scout',
  'openai_gpt4o_mini',
  'openai_gpt41_mini',
  'anthropic_claude_haiku',
  'anthropic_claude_sonnet',
  'sarvam_m',
];

export const SUPPORTED_TTS_DRIVERS: TtsDriver[] = [
  'gemini_38_tts',
  'gemini_38_flash_tts',
  'sarvam_bulbul',
  'sarvam_bulbul_v4',
  'murf_studio',
  'murf_falcon',
  'elevenlabs_flash_v25',
  'elevenlabs_multilingual_v2',
  'cartesia_sonic2',
  'deepgram_aura2',
  'openai_gpt4o_mini_tts',
  'azure_neural_tts',
];

const USD_TO_INR = 85;
const MODULAR_VAD_DISPATCH_OVERHEAD_MS = 70;
const NATIVE_DUPLEX_TOTAL_LATENCY_MS = 310;
const NATIVE_DUPLEX_COST_INR = 1.25;
const NATIVE_DUPLEX_COST_USD = 0.0147;

const DEFAULT_VOICE_BY_TTS: Record<TtsDriver, string> = {
  gemini_38_tts: 'Kore',
  gemini_38_flash_tts: 'Kore',
  sarvam_bulbul: 'priya',
  sarvam_bulbul_v4: 'priya',
  murf_studio: 'en-IN-aarav',
  murf_falcon: 'en-IN-aarav',
  elevenlabs_flash_v25: '21m00Tcm4TlvDq8ikWAM',
  elevenlabs_multilingual_v2: '21m00Tcm4TlvDq8ikWAM',
  cartesia_sonic2: '79a125e8-cd45-4c13-8a67-188112f4dd22',
  deepgram_aura2: 'aura-2-thalia-en',
  openai_gpt4o_mini_tts: 'coral',
  azure_neural_tts: 'en-IN-NeerjaNeural',
};

const GEMINI_PRESET_VOICES: Array<{
  id: string;
  label: string;
  locale: string;
  gender: string;
  style: string;
}> = [
  { id: 'Kore', label: 'Kore', locale: 'en-IN / Multilingual', gender: 'Female', style: 'Firm & Clear Advisor' },
  { id: 'Puck', label: 'Puck', locale: 'en-US / Multilingual', gender: 'Male', style: 'Upbeat & Approachable' },
  { id: 'Charon', label: 'Charon', locale: 'en-US / Multilingual', gender: 'Male', style: 'Calm & Authoritative' },
  { id: 'Fenrir', label: 'Fenrir', locale: 'en-US / Multilingual', gender: 'Male', style: 'Excitable & Energetic' },
  { id: 'Zephyr', label: 'Zephyr', locale: 'en-IN / Multilingual', gender: 'Female', style: 'Bright & Polite' },
  { id: 'Aoede', label: 'Aoede', locale: 'en-US / Multilingual', gender: 'Female', style: 'Warm & Conversational' },
  { id: 'Orus', label: 'Orus', locale: 'en-US / Multilingual', gender: 'Male', style: 'Steady & Crisp' },
  { id: 'Leda', label: 'Leda', locale: 'en-US / Multilingual', gender: 'Female', style: 'Youthful & Articulate' },
];

const SARVAM_BULBUL_PRESET_VOICES: Array<{
  id: string;
  label: string;
  locale: string;
  gender: string;
  style: string;
  model: string;
}> = [
  { id: 'priya', label: 'Priya', locale: 'hi-IN / en-IN', gender: 'Female', style: 'Warm Conversational Advisor', model: 'bulbul:v3' },
  { id: 'shubh', label: 'Shubh', locale: 'hi-IN / en-IN', gender: 'Male', style: 'Clear Indian Advisory', model: 'bulbul:v3' },
  { id: 'ritu', label: 'Ritu', locale: 'hi-IN / en-IN', gender: 'Female', style: 'Friendly Customer Support', model: 'bulbul:v3' },
  { id: 'aditya', label: 'Aditya', locale: 'en-IN / hi-IN', gender: 'Male', style: 'Professional BFSI Specialist', model: 'bulbul:v3' },
  { id: 'neha', label: 'Neha', locale: 'hi-IN / en-IN', gender: 'Female', style: 'Natural Sales & Screening', model: 'bulbul:v3' },
  { id: 'rahul', label: 'Rahul', locale: 'hi-IN / en-IN', gender: 'Male', style: 'Calm Helpdesk Executive', model: 'bulbul:v3' },
  { id: 'pooja', label: 'Pooja', locale: 'hi-IN / mr-IN', gender: 'Female', style: 'Courteous Policy Guide', model: 'bulbul:v3' },
  { id: 'rohan', label: 'Rohan', locale: 'hi-IN / en-IN', gender: 'Male', style: 'Upbeat Follow-up Host', model: 'bulbul:v3' },
  { id: 'simran', label: 'Simran', locale: 'pa-IN / hi-IN', gender: 'Female', style: 'Crisp Consultative Voice', model: 'bulbul:v3' },
  { id: 'amit', label: 'Amit', locale: 'hi-IN / en-IN', gender: 'Male', style: 'Measured Trustworthy Tone', model: 'bulbul:v3' },
  { id: 'kavya', label: 'Kavya', locale: 'en-IN / ta-IN', gender: 'Female', style: 'Soft Reassuring Advisor', model: 'bulbul:v3' },
  { id: 'dev', label: 'Dev', locale: 'en-IN / hi-IN', gender: 'Male', style: 'Direct Concise Specialist', model: 'bulbul:v3' },
  { id: 'ishita', label: 'Ishita', locale: 'bn-IN / hi-IN', gender: 'Female', style: 'Expressive Onboarding Voice', model: 'bulbul:v3' },
  { id: 'varun', label: 'Varun', locale: 'en-IN / hi-IN', gender: 'Male', style: 'Corporate Insurance Agent', model: 'bulbul:v3' },
  { id: 'shreya', label: 'Shreya', locale: 'hi-IN / gu-IN', gender: 'Female', style: 'Empathetic Claims Desk', model: 'bulbul:v3' },
  { id: 'kabir', label: 'Kabir', locale: 'hi-IN / en-IN', gender: 'Male', style: 'Relaxed Relationship Lead', model: 'bulbul:v3' },
  { id: 'tanya', label: 'Tanya', locale: 'en-IN / hi-IN', gender: 'Female', style: 'Modern Urban English-Hindi', model: 'bulbul:v3' },
  { id: 'tarun', label: 'Tarun', locale: 'te-IN / en-IN', gender: 'Male', style: 'South & Pan-India Clear', model: 'bulbul:v3' },
  { id: 'shruti', label: 'Shruti', locale: 'kn-IN / en-IN', gender: 'Female', style: 'Polite Multilingual Reception', model: 'bulbul:v3' },
  { id: 'ashutosh', label: 'Ashutosh', locale: 'hi-IN / mr-IN', gender: 'Male', style: 'Grounded Documentary Tone', model: 'bulbul:v3' },
  { id: 'suhani', label: 'Suhani', locale: 'hi-IN / en-IN', gender: 'Female', style: 'Bright Concierge Style', model: 'bulbul:v3' },
  { id: 'advait', label: 'Advait', locale: 'mr-IN / hi-IN', gender: 'Male', style: 'Confident Product Advisor', model: 'bulbul:v3' },
  { id: 'kavitha', label: 'Kavitha', locale: 'ta-IN / ml-IN', gender: 'Female', style: 'Articulate Regional Desk', model: 'bulbul:v3' },
  { id: 'manan', label: 'Manan', locale: 'hi-IN / gu-IN', gender: 'Male', style: 'Warm Financial Guide', model: 'bulbul:v3' },
  { id: 'rupali', label: 'Rupali', locale: 'od-IN / hi-IN', gender: 'Female', style: 'Clear Explanatory Tone', model: 'bulbul:v3' },
  { id: 'sumit', label: 'Sumit', locale: 'hi-IN / bn-IN', gender: 'Male', style: 'Steady Tele-advisor', model: 'bulbul:v3' },
  { id: 'niharika', label: 'Niharika', locale: 'en-IN / hi-IN', gender: 'Female', style: 'Executive Concierge', model: 'bulbul:v3' },
  { id: 'anand', label: 'Anand', locale: 'te-IN / hi-IN', gender: 'Male', style: 'Patient Verification Voice', model: 'bulbul:v3' },
];

const MURF_PRESET_VOICES: Array<{
  id: string;
  label: string;
  locale: string;
  gender: string;
  style: string;
  model: string;
}> = [
  { id: 'en-IN-aarav', label: 'Aarav', locale: 'en-IN', gender: 'Male', style: 'Conversational Indian English', model: 'GEN2' },
  { id: 'en-IN-alia', label: 'Alia', locale: 'en-IN', gender: 'Female', style: 'Warm Enterprise Support', model: 'GEN2' },
  { id: 'en-IN-rohan', label: 'Rohan', locale: 'en-IN', gender: 'Male', style: 'Professional Advisory', model: 'GEN2' },
  { id: 'en-IN-priya', label: 'Priya', locale: 'en-IN', gender: 'Female', style: 'Polite Insurance & BFSI', model: 'GEN2' },
  { id: 'hi-IN-kabir', label: 'Kabir', locale: 'hi-IN', gender: 'Male', style: 'Natural Hindi Conversational', model: 'GEN2' },
  { id: 'hi-IN-shweta', label: 'Shweta', locale: 'hi-IN', gender: 'Female', style: 'Clear Hindi Helpline', model: 'GEN2' },
  { id: 'en-US-natalie', label: 'Natalie', locale: 'en-US', gender: 'Female', style: 'Promo & Friendly Advisor', model: 'GEN2' },
  { id: 'en-US-matthew', label: 'Matthew', locale: 'en-US', gender: 'Male', style: 'Calm Narration & Desk', model: 'GEN2' },
  { id: 'en-UK-ruby', label: 'Ruby', locale: 'en-GB', gender: 'Female', style: 'Refined British Concierge', model: 'GEN2' },
  { id: 'en-UK-theo', label: 'Theo', locale: 'en-GB', gender: 'Male', style: 'Confident Product Specialist', model: 'GEN2' },
];

const ELEVENLABS_PRESET_VOICES: Array<{
  id: string;
  label: string;
  locale: string;
  gender: string;
  style: string;
}> = [
  { id: '21m00Tcm4TlvDq8ikWAM', label: 'Rachel', locale: 'en-US', gender: 'Female', style: 'Calm & Articulate Advisor' },
  { id: 'EXAVITQu4vr4xnSDxMaL', label: 'Sarah', locale: 'en-US / Multilingual', gender: 'Female', style: 'Soft Conversational Support' },
  { id: 'JBFqnCBsd6RMkjVDRZzb', label: 'George', locale: 'en-GB', gender: 'Male', style: 'Warm Authoritative Guide' },
  { id: 'TX3LPaxmHKxFdv7VOQHJ', label: 'Liam', locale: 'en-US', gender: 'Male', style: 'Clear Concierge Host' },
  { id: 'Xb7hH8MSUJpSbSDYk0k2', label: 'Alice', locale: 'en-GB', gender: 'Female', style: 'Confident Corporate Desk' },
  { id: 'pNInz6obpgDQGcFmaJgB', label: 'Adam', locale: 'en-US', gender: 'Male', style: 'Steady Narration Voice' },
  { id: 'cgSgspJ2msm6clMCkdW9', label: 'Jessica', locale: 'en-US', gender: 'Female', style: 'Expressive Sales Advisor' },
  { id: 'iP95p4xoKVk53GoZ742B', label: 'Chris', locale: 'en-US', gender: 'Male', style: 'Natural Everyday Caller' },
];

const CARTESIA_PRESET_VOICES: Array<{
  id: string;
  label: string;
  locale: string;
  gender: string;
  style: string;
}> = [
  { id: '79a125e8-cd45-4c13-8a67-188112f4dd22', label: 'British Lady', locale: 'en-GB', gender: 'Female', style: 'Sub-90ms Crisp Advisor' },
  { id: 'a0e99841-438c-4a64-b679-ae501e7d6091', label: 'Barbershop Man', locale: 'en-US', gender: 'Male', style: 'Warm Friendly Agent' },
  { id: 'f786b574-daa5-4673-aa0c-cbe3e8534c02', label: 'Katie', locale: 'en-US', gender: 'Female', style: 'Fast Customer Concierge' },
  { id: '95856005-0332-41b0-935f-352e296aa0df', label: 'Classy British Man', locale: 'en-GB', gender: 'Male', style: 'Refined Executive Desk' },
  { id: '694f9389-aac1-45b6-b726-9d9369183238', label: 'Sarah Calm', locale: 'en-US', gender: 'Female', style: 'Soothing Helpline Guide' },
];

const DEEPGRAM_AURA2_VOICES: Array<{
  id: string;
  label: string;
  locale: string;
  gender: string;
  style: string;
}> = [
  { id: 'aura-2-thalia-en', label: 'Thalia', locale: 'en-US', gender: 'Female', style: 'Clear & Energetic Desk' },
  { id: 'aura-2-apollo-en', label: 'Apollo', locale: 'en-US', gender: 'Male', style: 'Confident & Casual' },
  { id: 'aura-2-helena-en', label: 'Helena', locale: 'en-US', gender: 'Female', style: 'Caring Empathy Tone' },
  { id: 'aura-2-orion-en', label: 'Orion', locale: 'en-US', gender: 'Male', style: 'Steady Verification Lead' },
  { id: 'aura-2-arcas-en', label: 'Arcas', locale: 'en-US', gender: 'Male', style: 'Natural Low-Latency' },
  { id: 'aura-2-andromeda-en', label: 'Andromeda', locale: 'en-US', gender: 'Female', style: 'Polite Enterprise Host' },
];

const OPENAI_TTS_VOICES: Array<{
  id: string;
  label: string;
  locale: string;
  gender: string;
  style: string;
}> = [
  { id: 'coral', label: 'Coral', locale: 'Multilingual', gender: 'Female', style: 'Warm & Conversational' },
  { id: 'alloy', label: 'Alloy', locale: 'Multilingual', gender: 'Neutral', style: 'Balanced & Crisp' },
  { id: 'ash', label: 'Ash', locale: 'Multilingual', gender: 'Male', style: 'Direct & Steady' },
  { id: 'ballad', label: 'Ballad', locale: 'Multilingual', gender: 'Male', style: 'Expressive Storytelling' },
  { id: 'echo', label: 'Echo', locale: 'Multilingual', gender: 'Male', style: 'Warm Advisory' },
  { id: 'sage', label: 'Sage', locale: 'Multilingual', gender: 'Female', style: 'Calm & Measured' },
  { id: 'shimmer', label: 'Shimmer', locale: 'Multilingual', gender: 'Female', style: 'Bright Concierge' },
  { id: 'verse', label: 'Verse', locale: 'Multilingual', gender: 'Male', style: 'Dynamic Follow-up' },
];

const AZURE_NEURAL_VOICES: Array<{
  id: string;
  label: string;
  locale: string;
  gender: string;
  style: string;
}> = [
  { id: 'en-IN-NeerjaNeural', label: 'Neerja', locale: 'en-IN', gender: 'Female', style: 'Expressive Indian English' },
  { id: 'en-IN-PrabhatNeural', label: 'Prabhat', locale: 'en-IN', gender: 'Male', style: 'Clear Indian English' },
  { id: 'hi-IN-SwaraNeural', label: 'Swara', locale: 'hi-IN', gender: 'Female', style: 'Natural Hindi Advisory' },
  { id: 'hi-IN-MadhurNeural', label: 'Madhur', locale: 'hi-IN', gender: 'Male', style: 'Polite Hindi Support' },
  { id: 'en-US-AvaMultilingualNeural', label: 'Ava Multilingual', locale: 'en-US / Multilingual', gender: 'Female', style: 'Global Adaptive Voice' },
  { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew Multilingual', locale: 'en-US / Multilingual', gender: 'Male', style: 'Executive Global Desk' },
];

// Short in-memory cache for live voice discovery
const voiceDiscoveryCache = new Map<string, { expiresAt: number; voices: VoiceOption[] }>();

function fingerprintKey(val: string): string {
  if (!val) return 'none';
  return crypto.createHash('sha256').update(val).digest('hex').slice(0, 12);
}

function getEffectiveCredentials(creds: Record<string, string> = {}) {
  return {
    geminiKey: creds.geminiApiKey || process.env.GEMINI_API_KEY || '',
    sarvamKey: creds.sarvamApiKey || process.env.SARVAM_API_KEY || '',
    murfKey: creds.murfApiKey || process.env.MURF_API_KEY || '',
    openaiKey: creds.openaiApiKey || process.env.OPENAI_API_KEY || '',
    deepgramKey: creds.deepgramApiKey || process.env.DEEPGRAM_API_KEY || '',
    groqKey: creds.groqApiKey || process.env.GROQ_API_KEY || '',
    anthropicKey: creds.anthropicApiKey || process.env.ANTHROPIC_API_KEY || '',
    elevenlabsKey: creds.elevenlabsApiKey || process.env.ELEVENLABS_API_KEY || '',
    cartesiaKey: creds.cartesiaApiKey || process.env.CARTESIA_API_KEY || '',
    assemblyaiKey: creds.assemblyaiApiKey || process.env.ASSEMBLYAI_API_KEY || '',
    azureSpeechKey: creds.azureSpeechKey || process.env.AZURE_SPEECH_KEY || '',
    azureSpeechRegion: creds.azureSpeechRegion || process.env.AZURE_SPEECH_REGION || 'centralindia',
  };
}

export async function resolveTenantEngineCredentials(tenantId: number): Promise<Record<string, string>> {
  const [nativeProvider] = await db
    .select({ id: voiceProviders.id })
    .from(voiceProviders)
    .where(eq(voiceProviders.code, 'native_voicebot'))
    .limit(1);

  if (!nativeProvider) return {};

  const [cfg] = await db
    .select({ credentialsEnc: tenantProviderConfigs.credentialsEnc })
    .from(tenantProviderConfigs)
    .where(and(eq(tenantProviderConfigs.tenantId, tenantId), eq(tenantProviderConfigs.providerId, nativeProvider.id)))
    .limit(1);

  if (!cfg?.credentialsEnc) return {};
  try {
    return JSON.parse(decryptField(cfg.credentialsEnc) || '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

export function normalizeEngineProfile(
  raw: Record<string, unknown> | null | undefined,
  agentLanguage = 'en-IN / hi-IN'
): NativeEngineProfile {
  const rec = (raw || {}) as Record<string, unknown>;
  const sttDriver = SUPPORTED_STT_DRIVERS.includes(rec.sttDriver as SttDriver)
    ? (rec.sttDriver as SttDriver)
    : ((process.env.NATIVE_VOICEBOT_DEFAULT_STT as SttDriver) || 'gemini_transcribe');
  const llmDriver = SUPPORTED_LLM_DRIVERS.includes(rec.llmDriver as LlmDriver)
    ? (rec.llmDriver as LlmDriver)
    : ((process.env.NATIVE_VOICEBOT_DEFAULT_LLM as LlmDriver) || 'gemini_4_live');
  const ttsDriver = SUPPORTED_TTS_DRIVERS.includes(rec.ttsDriver as TtsDriver)
    ? (rec.ttsDriver as TtsDriver)
    : ((process.env.NATIVE_VOICEBOT_DEFAULT_TTS as TtsDriver) || 'gemini_38_tts');
  const telephonyDriver: TelephonyDriver =
    rec.telephonyDriver === 'sip_trunk' || rec.telephonyDriver === 'webrtc'
      ? rec.telephonyDriver
      : 'webrtc';

  const defaultVoice = DEFAULT_VOICE_BY_TTS[ttsDriver] || 'Kore';
  const voiceName =
    typeof rec.voiceName === 'string' && rec.voiceName.trim() ? rec.voiceName.trim() : defaultVoice;

  const inferredLang = normalizeSarvamLanguageCode(agentLanguage);
  const languageCode =
    typeof rec.languageCode === 'string' && rec.languageCode.trim()
      ? rec.languageCode.trim()
      : inferredLang;

  return {
    sttDriver,
    llmDriver,
    ttsDriver,
    telephonyDriver,
    voiceName,
    languageCode,
  };
}

export function normalizeSarvamLanguageCode(langHint?: string): string {
  const lower = (langHint || '').toLowerCase();
  if (lower.includes('hi-in') || lower === 'hi' || lower.includes('hindi')) return 'hi-IN';
  if (lower.includes('ta-in') || lower.includes('tamil')) return 'ta-IN';
  if (lower.includes('te-in') || lower.includes('telugu')) return 'te-IN';
  if (lower.includes('kn-in') || lower.includes('kannada')) return 'kn-IN';
  if (lower.includes('ml-in') || lower.includes('malayalam')) return 'ml-IN';
  if (lower.includes('mr-in') || lower.includes('marathi')) return 'mr-IN';
  if (lower.includes('bn-in') || lower.includes('bengali')) return 'bn-IN';
  if (lower.includes('gu-in') || lower.includes('gujarati')) return 'gu-IN';
  if (lower.includes('pa-in') || lower.includes('punjabi')) return 'pa-IN';
  if (lower.includes('od-in') || lower.includes('or-in') || lower.includes('odia')) return 'od-IN';
  return 'en-IN';
}

export function isNativeDuplexCombo(
  sttDriver: string,
  llmDriver: string,
  ttsDriver: string
): boolean {
  return (
    llmDriver === 'gemini_4_live' &&
    (ttsDriver === 'gemini_38_tts' || ttsDriver === 'gemini_38_flash_tts') &&
    (sttDriver === 'gemini_transcribe' || sttDriver === 'gemini_transcribe_live')
  );
}

export function buildAdminDriverCatalog(credentials: Record<string, string> = {}) {
  const keys = getEffectiveCredentials(credentials);
  const hasGemini = Boolean(keys.geminiKey);
  const hasSarvam = Boolean(keys.sarvamKey);
  const hasMurf = Boolean(keys.murfKey);
  const hasOpenAi = Boolean(keys.openaiKey);
  const hasDeepgram = Boolean(keys.deepgramKey);
  const hasGroq = Boolean(keys.groqKey);
  const hasAnthropic = Boolean(keys.anthropicKey);
  const hasElevenLabs = Boolean(keys.elevenlabsKey);
  const hasCartesia = Boolean(keys.cartesiaKey);
  const hasAssemblyAi = Boolean(keys.assemblyaiKey);
  const hasAzureSpeech = Boolean(keys.azureSpeechKey);

  const stt: EngineDriverOption<SttDriver>[] = [
    {
      code: 'gemini_transcribe',
      providerCode: 'google_gemini',
      providerName: 'Google Gemini',
      modelName: 'Gemini 3.5 Transcribe',
      label: 'Gemini 3.5 Transcribe',
      category: 'India & Bilingual',
      description: 'Multilingual conversational speech recognition (Indian & global)',
      configured: hasGemini,
      envKeyHint: 'GEMINI_API_KEY',
      latencyMs: 260,
      costPerMinInr: 0.16,
      costPerMinUsd: Number((0.16 / USD_TO_INR).toFixed(4)),
      supportsRealtimeLive: true,
    },
    {
      code: 'gemini_transcribe_live',
      providerCode: 'google_gemini',
      providerName: 'Google Gemini',
      modelName: 'Gemini 3.5 Transcribe Live (Streaming)',
      label: 'Gemini 3.5 Transcribe Live (Streaming)',
      category: 'Realtime Duplex',
      description: 'Continuous streaming speech recognition tuned for interactive turns',
      configured: hasGemini,
      envKeyHint: 'GEMINI_API_KEY',
      latencyMs: 150,
      costPerMinInr: 0.22,
      costPerMinUsd: Number((0.22 / USD_TO_INR).toFixed(4)),
      supportsRealtimeLive: true,
    },
    {
      code: 'sarvam_saarika',
      providerCode: 'sarvam_ai',
      providerName: 'Sarvam AI',
      modelName: 'Saaras v4 / Saarika STT',
      label: 'Sarvam AI (Saaras v4 / Saarika STT)',
      category: 'India & Bilingual',
      description: 'Specialized Indian English, Hindi & regional code-mixed speech recognition',
      configured: hasSarvam,
      envKeyHint: 'SARVAM_API_KEY',
      latencyMs: 220,
      costPerMinInr: 0.50,
      costPerMinUsd: Number((0.50 / USD_TO_INR).toFixed(4)),
    },
    {
      code: 'deepgram_nova3',
      providerCode: 'deepgram',
      providerName: 'Deepgram',
      modelName: 'Nova-3 Streaming',
      label: 'Deepgram Nova-3',
      category: 'Ultra-Low Latency',
      description: 'High-accuracy multilingual streaming STT with sub-150ms endpointing',
      configured: hasDeepgram,
      envKeyHint: 'DEEPGRAM_API_KEY',
      latencyMs: 140,
      costPerMinInr: 0.37,
      costPerMinUsd: 0.0043,
    },
    {
      code: 'deepgram_flux',
      providerCode: 'deepgram',
      providerName: 'Deepgram',
      modelName: 'Flux (Turn-Aware)',
      label: 'Deepgram Flux (Turn-Aware STT)',
      category: 'Ultra-Low Latency',
      description: 'End-of-turn conversational speech model eliminating awkward pauses',
      configured: hasDeepgram,
      envKeyHint: 'DEEPGRAM_API_KEY',
      latencyMs: 110,
      costPerMinInr: 0.46,
      costPerMinUsd: 0.0054,
    },
    {
      code: 'groq_whisper_turbo',
      providerCode: 'groq',
      providerName: 'Groq',
      modelName: 'Whisper Large v3 Turbo',
      label: 'Groq Whisper Large v3 Turbo',
      category: 'Ultra-Low Latency',
      description: 'LPU-accelerated ultra-fast & low-cost Whisper transcription',
      configured: hasGroq,
      envKeyHint: 'GROQ_API_KEY',
      latencyMs: 160,
      costPerMinInr: 0.06,
      costPerMinUsd: 0.0007,
    },
    {
      code: 'openai_gpt4o_transcribe',
      providerCode: 'openai',
      providerName: 'OpenAI',
      modelName: 'GPT-4o Transcribe',
      label: 'OpenAI GPT-4o Transcribe',
      category: 'Global Standard',
      description: 'High-accuracy conversational noise-resilient transcription',
      configured: hasOpenAi,
      envKeyHint: 'OPENAI_API_KEY',
      latencyMs: 310,
      costPerMinInr: 0.38,
      costPerMinUsd: 0.0045,
    },
    {
      code: 'openai_whisper',
      providerCode: 'openai',
      providerName: 'OpenAI',
      modelName: 'Whisper (whisper-1)',
      label: 'OpenAI Whisper (whisper-1)',
      category: 'Global Standard',
      description: 'General-purpose multilingual speech transcription',
      configured: hasOpenAi,
      envKeyHint: 'OPENAI_API_KEY',
      latencyMs: 520,
      costPerMinInr: 0.51,
      costPerMinUsd: 0.006,
    },
    {
      code: 'assemblyai_streaming',
      providerCode: 'assemblyai',
      providerName: 'AssemblyAI',
      modelName: 'Universal-Streaming',
      label: 'AssemblyAI Universal-Streaming',
      category: 'Global Standard',
      description: 'Enterprise streaming speech-to-text with punctuation & formatting',
      configured: hasAssemblyAi,
      envKeyHint: 'ASSEMBLYAI_API_KEY',
      latencyMs: 210,
      costPerMinInr: 0.38,
      costPerMinUsd: 0.0045,
    },
    {
      code: 'azure_speech_stt',
      providerCode: 'azure_speech',
      providerName: 'Azure AI Speech',
      modelName: 'Regional Neural STT',
      label: 'Azure AI Speech STT (Regional Neural)',
      category: 'India & Bilingual',
      description: 'Enterprise compliance speech recognition across Indian & global locales',
      configured: hasAzureSpeech,
      envKeyHint: 'AZURE_SPEECH_KEY',
      latencyMs: 240,
      costPerMinInr: 1.42,
      costPerMinUsd: 0.0167,
    },
  ];

  const llm: EngineDriverOption<LlmDriver>[] = [
    {
      code: 'gemini_4_live',
      providerCode: 'google_gemini',
      providerName: 'Google Gemini',
      modelName: 'Gemini 4 Live Audio (Native Duplex)',
      label: 'Gemini 4 Live Audio (Native Duplex)',
      category: 'Realtime Duplex',
      description: 'End-to-end audio duplex (~310ms total loop when paired with Gemini speech)',
      configured: hasGemini,
      envKeyHint: 'GEMINI_API_KEY',
      latencyMs: 260,
      costPerMinInr: 0.95,
      costPerMinUsd: Number((0.95 / USD_TO_INR).toFixed(4)),
      supportsRealtimeLive: true,
    },
    {
      code: 'gemini_4_hydrogen',
      providerCode: 'google_gemini',
      providerName: 'Google Gemini',
      modelName: 'Gemini 4 Hydrogen (Fast Reasoning)',
      label: 'Gemini 4 Hydrogen (Fast Reasoning)',
      category: 'Global Standard',
      description: 'Rapid instruction-following LLM tuned for voice turn dialogue',
      configured: hasGemini,
      envKeyHint: 'GEMINI_API_KEY',
      latencyMs: 280,
      costPerMinInr: 0.14,
      costPerMinUsd: Number((0.14 / USD_TO_INR).toFixed(4)),
    },
    {
      code: 'gemini_35_flash_lite',
      providerCode: 'google_gemini',
      providerName: 'Google Gemini',
      modelName: 'Gemini 3.5 Flash-Lite (Ultra Economy)',
      label: 'Gemini 3.5 Flash-Lite (Ultra Economy)',
      category: 'Ultra-Low Latency',
      description: 'Lowest-cost Gemini turn model for high-volume tele-calling & qualification',
      configured: hasGemini,
      envKeyHint: 'GEMINI_API_KEY',
      latencyMs: 190,
      costPerMinInr: 0.06,
      costPerMinUsd: Number((0.06 / USD_TO_INR).toFixed(4)),
    },
    {
      code: 'gemini_4_neon',
      providerCode: 'google_gemini',
      providerName: 'Google Gemini',
      modelName: 'Gemini 4 Neon (Deep Policy & BFSI)',
      label: 'Gemini 4 Neon (Deep Policy & BFSI Reasoning)',
      category: 'High Reasoning',
      description: 'Higher-depth reasoning for complex underwriting, compliance & objections',
      configured: hasGemini,
      envKeyHint: 'GEMINI_API_KEY',
      latencyMs: 480,
      costPerMinInr: 0.68,
      costPerMinUsd: Number((0.68 / USD_TO_INR).toFixed(4)),
    },
    {
      code: 'groq_llama4_scout',
      providerCode: 'groq',
      providerName: 'Groq',
      modelName: 'Llama 4 Scout 17B (LPU Fastest)',
      label: 'Groq Llama 4 Scout 17B (LPU Fastest)',
      category: 'Ultra-Low Latency',
      description: 'Ultra-fast LPU inference for sub-second modular voice pipelines',
      configured: hasGroq,
      envKeyHint: 'GROQ_API_KEY',
      latencyMs: 115,
      costPerMinInr: 0.03,
      costPerMinUsd: 0.0004,
    },
    {
      code: 'groq_llama33_70b',
      providerCode: 'groq',
      providerName: 'Groq',
      modelName: 'Llama 3.3 70B Versatile',
      label: 'Groq Llama 3.3 70B Versatile',
      category: 'Ultra-Low Latency',
      description: 'High-intelligence 70B model running on Groq LPUs (~390+ tok/sec)',
      configured: hasGroq,
      envKeyHint: 'GROQ_API_KEY',
      latencyMs: 140,
      costPerMinInr: 0.05,
      costPerMinUsd: 0.0006,
    },
    {
      code: 'openai_gpt4o_mini',
      providerCode: 'openai',
      providerName: 'OpenAI',
      modelName: 'GPT-4o Mini',
      label: 'OpenAI GPT-4o Mini',
      category: 'Global Standard',
      description: 'Fast conversational dialogue model for balanced cost & accuracy',
      configured: hasOpenAi,
      envKeyHint: 'OPENAI_API_KEY',
      latencyMs: 260,
      costPerMinInr: 0.08,
      costPerMinUsd: 0.0009,
    },
    {
      code: 'openai_gpt41_mini',
      providerCode: 'openai',
      providerName: 'OpenAI',
      modelName: 'GPT-4.1 Mini',
      label: 'OpenAI GPT-4.1 Mini',
      category: 'Global Standard',
      description: 'Crisp instruction following & low latency structured dialogue',
      configured: hasOpenAi,
      envKeyHint: 'OPENAI_API_KEY',
      latencyMs: 250,
      costPerMinInr: 0.11,
      costPerMinUsd: 0.0013,
    },
    {
      code: 'anthropic_claude_haiku',
      providerCode: 'anthropic',
      providerName: 'Anthropic',
      modelName: 'Claude 3.5 Haiku',
      label: 'Anthropic Claude 3.5 Haiku',
      category: 'Global Standard',
      description: 'Natural empathetic phrasing and low latency customer conversations',
      configured: hasAnthropic,
      envKeyHint: 'ANTHROPIC_API_KEY',
      latencyMs: 290,
      costPerMinInr: 0.18,
      costPerMinUsd: 0.0021,
    },
    {
      code: 'anthropic_claude_sonnet',
      providerCode: 'anthropic',
      providerName: 'Anthropic',
      modelName: 'Claude Sonnet 4',
      label: 'Anthropic Claude Sonnet 4',
      category: 'High Reasoning',
      description: 'Nuanced consultative advisor for complex insurance & enterprise deals',
      configured: hasAnthropic,
      envKeyHint: 'ANTHROPIC_API_KEY',
      latencyMs: 490,
      costPerMinInr: 0.62,
      costPerMinUsd: 0.0073,
    },
    {
      code: 'sarvam_m',
      providerCode: 'sarvam_ai',
      providerName: 'Sarvam AI',
      modelName: 'Sarvam M (24B Indic Bilingual)',
      label: 'Sarvam M (24B Indic Bilingual)',
      category: 'India & Bilingual',
      description: 'Tuned for natural Hindi, Hinglish, and Indian regional workflows',
      configured: hasSarvam,
      envKeyHint: 'SARVAM_API_KEY',
      latencyMs: 270,
      costPerMinInr: 0.10,
      costPerMinUsd: Number((0.10 / USD_TO_INR).toFixed(4)),
    },
  ];

  const tts: EngineDriverOption<TtsDriver>[] = [
    {
      code: 'gemini_38_tts',
      providerCode: 'google_gemini',
      providerName: 'Google Gemini',
      modelName: 'Gemini 3.8 Flash-Lite TTS / Live',
      label: 'Gemini 3.8 Flash-Lite TTS / Live Voices',
      category: 'Realtime Duplex',
      description: 'Low-latency prebuilt expressive voices with native duplex barge-in',
      configured: hasGemini,
      envKeyHint: 'GEMINI_API_KEY',
      latencyMs: 210,
      costPerMinInr: 0.25,
      costPerMinUsd: Number((0.25 / USD_TO_INR).toFixed(4)),
      supportsRealtimeLive: true,
    },
    {
      code: 'gemini_38_flash_tts',
      providerCode: 'google_gemini',
      providerName: 'Google Gemini',
      modelName: 'Gemini 3.8 Flash TTS (Expressive)',
      label: 'Gemini 3.8 Flash TTS (Expressive Prosody)',
      category: 'Global Standard',
      description: 'Rich conversational cadence & vocal backchanneling dialogue synthesis',
      configured: hasGemini,
      envKeyHint: 'GEMINI_API_KEY',
      latencyMs: 280,
      costPerMinInr: 0.45,
      costPerMinUsd: Number((0.45 / USD_TO_INR).toFixed(4)),
      supportsRealtimeLive: true,
    },
    {
      code: 'sarvam_bulbul',
      providerCode: 'sarvam_ai',
      providerName: 'Sarvam AI',
      modelName: 'Bulbul v3 (28 Indian Voices)',
      label: 'Sarvam AI (Bulbul v3 Indian Voices)',
      category: 'India & Bilingual',
      description: '28 natural Indian-accent English, Hindi, and regional speakers',
      configured: hasSarvam,
      envKeyHint: 'SARVAM_API_KEY',
      latencyMs: 290,
      costPerMinInr: 1.12,
      costPerMinUsd: Number((1.12 / USD_TO_INR).toFixed(4)),
    },
    {
      code: 'sarvam_bulbul_v4',
      providerCode: 'sarvam_ai',
      providerName: 'Sarvam AI',
      modelName: 'Bulbul v4 Flash Low-Latency',
      label: 'Sarvam AI (Bulbul v4 Flash Low-Latency)',
      category: 'India & Bilingual',
      description: 'Distilled <250ms Indian multilingual voice engine for regional & Hinglish calls',
      configured: hasSarvam,
      envKeyHint: 'SARVAM_API_KEY',
      latencyMs: 185,
      costPerMinInr: 1.50,
      costPerMinUsd: Number((1.50 / USD_TO_INR).toFixed(4)),
    },
    {
      code: 'murf_studio',
      providerCode: 'murf_ai',
      providerName: 'Murf AI',
      modelName: 'Studio Gen2',
      label: 'Murf AI Studio (Gen2)',
      category: 'India & Bilingual',
      description: 'Studio-grade custom & expressive voices loaded live from Murf API',
      configured: hasMurf,
      envKeyHint: 'MURF_API_KEY',
      latencyMs: 340,
      costPerMinInr: 1.25,
      costPerMinUsd: Number((1.25 / USD_TO_INR).toFixed(4)),
    },
    {
      code: 'murf_falcon',
      providerCode: 'murf_ai',
      providerName: 'Murf AI',
      modelName: 'Falcon High-Concurrency',
      label: 'Murf AI Falcon (High-Concurrency Streaming)',
      category: 'Ultra-Low Latency',
      description: 'Cost-effective low-latency streaming voices for high-volume voicebots',
      configured: hasMurf,
      envKeyHint: 'MURF_API_KEY',
      latencyMs: 145,
      costPerMinInr: 0.64,
      costPerMinUsd: 0.0075,
    },
    {
      code: 'elevenlabs_flash_v25',
      providerCode: 'elevenlabs',
      providerName: 'ElevenLabs',
      modelName: 'Flash v2.5 (~110ms Emotive)',
      label: 'ElevenLabs Flash v2.5 (~110ms Emotive)',
      category: 'Ultra-Low Latency',
      description: 'Hyper-realistic real-time conversational voices + live voice directory',
      configured: hasElevenLabs,
      envKeyHint: 'ELEVENLABS_API_KEY',
      latencyMs: 110,
      costPerMinInr: 2.55,
      costPerMinUsd: 0.03,
    },
    {
      code: 'elevenlabs_multilingual_v2',
      providerCode: 'elevenlabs',
      providerName: 'ElevenLabs',
      modelName: 'Multilingual v2 (29 Languages)',
      label: 'ElevenLabs Multilingual v2 (29 Languages)',
      category: 'Global Standard',
      description: 'Rich emotive voice cloning & global accent fidelity',
      configured: hasElevenLabs,
      envKeyHint: 'ELEVENLABS_API_KEY',
      latencyMs: 380,
      costPerMinInr: 5.10,
      costPerMinUsd: 0.06,
    },
    {
      code: 'cartesia_sonic2',
      providerCode: 'cartesia',
      providerName: 'Cartesia',
      modelName: 'Sonic 2 (<90ms SSM)',
      label: 'Cartesia Sonic 2 (<90ms SSM Streaming)',
      category: 'Ultra-Low Latency',
      description: 'State-Space Model ultra-low-latency voice synthesis with instant TTFB',
      configured: hasCartesia,
      envKeyHint: 'CARTESIA_API_KEY',
      latencyMs: 85,
      costPerMinInr: 1.95,
      costPerMinUsd: 0.0229,
    },
    {
      code: 'deepgram_aura2',
      providerCode: 'deepgram',
      providerName: 'Deepgram',
      modelName: 'Aura-2 Streaming',
      label: 'Deepgram Aura-2 (Low-Latency Pay-As-You-Go)',
      category: 'Ultra-Low Latency',
      description: 'Sub-100ms conversational voices with zero monthly minimums',
      configured: hasDeepgram,
      envKeyHint: 'DEEPGRAM_API_KEY',
      latencyMs: 95,
      costPerMinInr: 1.91,
      costPerMinUsd: 0.0225,
    },
    {
      code: 'openai_gpt4o_mini_tts',
      providerCode: 'openai',
      providerName: 'OpenAI',
      modelName: 'GPT-4o Mini TTS',
      label: 'OpenAI GPT-4o Mini TTS',
      category: 'Global Standard',
      description: 'Instruction-steerable conversational voices tuned for assistants',
      configured: hasOpenAi,
      envKeyHint: 'OPENAI_API_KEY',
      latencyMs: 230,
      costPerMinInr: 1.02,
      costPerMinUsd: 0.012,
    },
    {
      code: 'azure_neural_tts',
      providerCode: 'azure_speech',
      providerName: 'Azure AI Speech',
      modelName: 'Regional Neural TTS',
      label: 'Azure AI Neural TTS (en-IN / hi-IN)',
      category: 'India & Bilingual',
      description: 'Enterprise neural voices across Indian English, Hindi, and global locales',
      configured: hasAzureSpeech,
      envKeyHint: 'AZURE_SPEECH_KEY',
      latencyMs: 220,
      costPerMinInr: 1.02,
      costPerMinUsd: 0.012,
    },
  ];

  return {
    credentialsStatus: {
      geminiConfigured: hasGemini,
      sarvamConfigured: hasSarvam,
      murfConfigured: hasMurf,
      openaiConfigured: hasOpenAi,
      deepgramConfigured: hasDeepgram,
      groqConfigured: hasGroq,
      anthropicConfigured: hasAnthropic,
      elevenlabsConfigured: hasElevenLabs,
      cartesiaConfigured: hasCartesia,
      assemblyaiConfigured: hasAssemblyAi,
      azureSpeechConfigured: hasAzureSpeech,
    },
    estimationConfig: {
      usdToInr: USD_TO_INR,
      modularOverheadMs: MODULAR_VAD_DISPATCH_OVERHEAD_MS,
      nativeDuplexLatencyMs: NATIVE_DUPLEX_TOTAL_LATENCY_MS,
      nativeDuplexCostPerMinInr: NATIVE_DUPLEX_COST_INR,
      nativeDuplexCostPerMinUsd: NATIVE_DUPLEX_COST_USD,
    },
    stt,
    llm,
    tts,
    languages: ['en-IN / hi-IN', ...LANGUAGE_CATALOG.map((l) => l.code)],
  };
}

export function estimateVoiceStackPerformance(params: {
  sttDriver: SttDriver;
  llmDriver: LlmDriver;
  ttsDriver: TtsDriver;
  credentials?: Record<string, string>;
}): StackEstimateSummary {
  const cat = buildAdminDriverCatalog(params.credentials);
  const sttOpt = cat.stt.find((d) => d.code === params.sttDriver) || cat.stt[0];
  const llmOpt = cat.llm.find((d) => d.code === params.llmDriver) || cat.llm[0];
  const ttsOpt = cat.tts.find((d) => d.code === params.ttsDriver) || cat.tts[0];

  const missingKeyHints = Array.from(
    new Set(
      [sttOpt, llmOpt, ttsOpt]
        .filter((opt) => !opt.configured)
        .map((opt) => opt.envKeyHint)
    )
  );

  if (isNativeDuplexCombo(sttOpt.code, llmOpt.code, ttsOpt.code)) {
    return {
      mode: 'native_duplex',
      totalLatencyMs: NATIVE_DUPLEX_TOTAL_LATENCY_MS,
      totalCostPerMinInr: NATIVE_DUPLEX_COST_INR,
      totalCostPerMinUsd: NATIVE_DUPLEX_COST_USD,
      allConfigured: missingKeyHints.length === 0,
      missingKeyHints,
    };
  }

  const totalLatencyMs =
    sttOpt.latencyMs + llmOpt.latencyMs + ttsOpt.latencyMs + MODULAR_VAD_DISPATCH_OVERHEAD_MS;
  const totalCostPerMinInr = Number(
    (sttOpt.costPerMinInr + llmOpt.costPerMinInr + ttsOpt.costPerMinInr).toFixed(2)
  );
  const totalCostPerMinUsd = Number(
    (sttOpt.costPerMinUsd + llmOpt.costPerMinUsd + ttsOpt.costPerMinUsd).toFixed(4)
  );

  return {
    mode: 'modular_pipeline',
    totalLatencyMs,
    totalCostPerMinInr,
    totalCostPerMinUsd,
    allConfigured: missingKeyHints.length === 0,
    missingKeyHints,
  };
}

export function getCostTariffsForDriverProfile(profile: NativeEngineProfile): {
  sttPerMinInr: number;
  llmPerMinInr: number;
  ttsPerMinInr: number;
} {
  const cat = buildAdminDriverCatalog({});
  const sttOpt = cat.stt.find((d) => d.code === profile.sttDriver);
  const llmOpt = cat.llm.find((d) => d.code === profile.llmDriver);
  const ttsOpt = cat.tts.find((d) => d.code === profile.ttsDriver);
  return {
    sttPerMinInr: sttOpt?.costPerMinInr ?? 0.20,
    llmPerMinInr: llmOpt?.costPerMinInr ?? 0.12,
    ttsPerMinInr: ttsOpt?.costPerMinInr ?? 0.30,
  };
}

export async function getVoicesForTtsDriver(params: {
  ttsDriver: TtsDriver;
  credentials?: Record<string, string>;
  refresh?: boolean;
}): Promise<{ voices: VoiceOption[]; liveFetched: boolean; configured: boolean; note?: string }> {
  const keys = getEffectiveCredentials(params.credentials);

  if (params.ttsDriver === 'murf_studio' || params.ttsDriver === 'murf_falcon') {
    const murfKey = keys.murfKey;
    const modelTag = params.ttsDriver === 'murf_falcon' ? 'FALCON' : 'GEN2';
    const cacheKey = `murf:${params.ttsDriver}:${fingerprintKey(murfKey)}`;
    const cached = !params.refresh ? voiceDiscoveryCache.get(cacheKey) : undefined;
    if (cached && cached.expiresAt > Date.now()) {
      return {
        voices: cached.voices,
        liveFetched: cached.voices.some((v) => v.source === 'live'),
        configured: Boolean(murfKey),
      };
    }

    const liveVoices: VoiceOption[] = [];
    let liveFetched = false;
    let note: string | undefined;

    if (murfKey) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        const resp = await fetch('https://api.murf.ai/v1/speech/voices', {
          method: 'GET',
          headers: { 'api-key': murfKey },
          signal: controller.signal,
        });
        clearTimeout(timeout);

        if (resp.ok) {
          const data = (await resp.json()) as
            | Array<Record<string, unknown>>
            | { voices?: Array<Record<string, unknown>> };
          const list = Array.isArray(data) ? data : data.voices || [];
          for (const item of list.slice(0, 120)) {
            const voiceId = String(item.voiceId || item.voice_id || item.id || '').trim();
            if (!voiceId) continue;
            const displayName = String(item.displayName || item.name || voiceId).trim();
            const locale = String(item.locale || item.language || 'en-US').trim();
            const gender = String(item.gender || 'Neutral').trim();
            const styles = Array.isArray(item.availableStyles)
              ? item.availableStyles.slice(0, 2).join(', ')
              : String(item.style || item.description || 'Studio').slice(0, 40);
            liveVoices.push({
              id: voiceId,
              label: `${displayName} (${locale})`,
              ttsDriver: params.ttsDriver,
              locale,
              gender,
              style: styles || 'Studio Voice',
              model: String(item.modelVersion || item.model || modelTag),
              source: 'live',
              available: true,
            });
          }
          if (liveVoices.length > 0) liveFetched = true;
        } else {
          note = `Murf voice directory returned HTTP ${resp.status}; showing built-in Murf presets.`;
        }
      } catch {
        note = 'Murf API request timed out or was unreachable; showing built-in Murf presets.';
      }
    } else {
      note = 'Configure MURF_API_KEY in secrets or tenant credentials to enable live Murf audio synthesis and full voice discovery.';
    }

    const seenIds = new Set(liveVoices.map((v) => v.id));
    const merged: VoiceOption[] = [
      ...liveVoices,
      ...MURF_PRESET_VOICES.filter((p) => !seenIds.has(p.id)).map((p) => ({
        id: p.id,
        label: `${p.label} (${p.locale})`,
        ttsDriver: params.ttsDriver,
        locale: p.locale,
        gender: p.gender,
        style: p.style,
        model: modelTag,
        source: 'preset' as const,
        available: Boolean(murfKey),
      })),
    ];

    voiceDiscoveryCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60_000, voices: merged });
    return { voices: merged, liveFetched, configured: Boolean(murfKey), note };
  }

  if (params.ttsDriver === 'sarvam_bulbul' || params.ttsDriver === 'sarvam_bulbul_v4') {
    const sarvamKey = keys.sarvamKey;
    const modelVer = params.ttsDriver === 'sarvam_bulbul_v4' ? 'bulbul:v4-flash' : 'bulbul:v3';
    const voices: VoiceOption[] = SARVAM_BULBUL_PRESET_VOICES.map((p) => ({
      id: p.id,
      label: `${p.label} (${p.locale})`,
      ttsDriver: params.ttsDriver,
      locale: p.locale,
      gender: p.gender,
      style: p.style,
      model: modelVer,
      source: 'preset',
      available: Boolean(sarvamKey),
    }));
    return {
      voices,
      liveFetched: false,
      configured: Boolean(sarvamKey),
      ...(sarvamKey
        ? {}
        : {
            note: `Configure SARVAM_API_KEY in secrets or tenant credentials to synthesize live audio via Sarvam (${modelVer}).`,
          }),
    };
  }

  if (
    params.ttsDriver === 'elevenlabs_flash_v25' ||
    params.ttsDriver === 'elevenlabs_multilingual_v2'
  ) {
    const elKey = keys.elevenlabsKey;
    const modelName =
      params.ttsDriver === 'elevenlabs_flash_v25' ? 'eleven_flash_v2_5' : 'eleven_multilingual_v2';
    const cacheKey = `eleven:${params.ttsDriver}:${fingerprintKey(elKey)}`;
    const cached = !params.refresh ? voiceDiscoveryCache.get(cacheKey) : undefined;
    if (cached && cached.expiresAt > Date.now()) {
      return {
        voices: cached.voices,
        liveFetched: cached.voices.some((v) => v.source === 'live'),
        configured: Boolean(elKey),
      };
    }

    const liveVoices: VoiceOption[] = [];
    let liveFetched = false;
    let note: string | undefined;

    if (elKey) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        const resp = await fetch('https://api.elevenlabs.io/v1/voices', {
          method: 'GET',
          headers: { 'xi-api-key': elKey },
          signal: controller.signal,
        });
        clearTimeout(timeout);
        if (resp.ok) {
          const data = (await resp.json()) as { voices?: Array<Record<string, unknown>> };
          for (const item of (data.voices || []).slice(0, 80)) {
            const voiceId = String(item.voice_id || '').trim();
            if (!voiceId) continue;
            const labels = (item.labels || {}) as Record<string, unknown>;
            liveVoices.push({
              id: voiceId,
              label: String(item.name || voiceId).trim(),
              ttsDriver: params.ttsDriver,
              locale: String(labels.accent || 'Multilingual'),
              gender: String(labels.gender || 'Neutral'),
              style: String(labels.description || labels.use_case || 'Expressive').slice(0, 42),
              model: modelName,
              source: 'live',
              available: true,
            });
          }
          if (liveVoices.length > 0) liveFetched = true;
        }
      } catch {
        note = 'ElevenLabs voice directory timed out; showing built-in presets.';
      }
    } else {
      note = 'Configure ELEVENLABS_API_KEY in secrets or tenant credentials to enable live ElevenLabs voices & synthesis.';
    }

    const seen = new Set(liveVoices.map((v) => v.id));
    const merged: VoiceOption[] = [
      ...liveVoices,
      ...ELEVENLABS_PRESET_VOICES.filter((p) => !seen.has(p.id)).map((p) => ({
        id: p.id,
        label: p.label,
        ttsDriver: params.ttsDriver,
        locale: p.locale,
        gender: p.gender,
        style: p.style,
        model: modelName,
        source: 'preset' as const,
        available: Boolean(elKey),
      })),
    ];
    voiceDiscoveryCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60_000, voices: merged });
    return { voices: merged, liveFetched, configured: Boolean(elKey), note };
  }

  if (params.ttsDriver === 'cartesia_sonic2') {
    const cartesiaKey = keys.cartesiaKey;
    const cacheKey = `cartesia:${fingerprintKey(cartesiaKey)}`;
    const cached = !params.refresh ? voiceDiscoveryCache.get(cacheKey) : undefined;
    if (cached && cached.expiresAt > Date.now()) {
      return {
        voices: cached.voices,
        liveFetched: cached.voices.some((v) => v.source === 'live'),
        configured: Boolean(cartesiaKey),
      };
    }

    const liveVoices: VoiceOption[] = [];
    let liveFetched = false;
    let note: string | undefined;

    if (cartesiaKey) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 5000);
        const resp = await fetch('https://api.cartesia.ai/voices?limit=60', {
          method: 'GET',
          headers: {
            'X-API-Key': cartesiaKey,
            'Cartesia-Version': '2024-06-10',
          },
          signal: controller.signal,
        });
        clearTimeout(timeout);
        if (resp.ok) {
          const data = (await resp.json()) as
            | Array<Record<string, unknown>>
            | { data?: Array<Record<string, unknown>> };
          const list = Array.isArray(data) ? data : data.data || [];
          for (const item of list.slice(0, 60)) {
            const voiceId = String(item.id || '').trim();
            if (!voiceId) continue;
            liveVoices.push({
              id: voiceId,
              label: String(item.name || voiceId).trim(),
              ttsDriver: 'cartesia_sonic2',
              locale: String(item.language || 'en'),
              gender: String(item.gender || 'Neutral'),
              style: String(item.description || 'Sonic 2 Low-Latency').slice(0, 42),
              model: 'sonic-2',
              source: 'live',
              available: true,
            });
          }
          if (liveVoices.length > 0) liveFetched = true;
        }
      } catch {
        note = 'Cartesia voice directory timed out; showing built-in Sonic 2 presets.';
      }
    } else {
      note = 'Configure CARTESIA_API_KEY in secrets or tenant credentials to enable live Cartesia Sonic 2 voices.';
    }

    const seen = new Set(liveVoices.map((v) => v.id));
    const merged: VoiceOption[] = [
      ...liveVoices,
      ...CARTESIA_PRESET_VOICES.filter((p) => !seen.has(p.id)).map((p) => ({
        id: p.id,
        label: p.label,
        ttsDriver: 'cartesia_sonic2' as const,
        locale: p.locale,
        gender: p.gender,
        style: p.style,
        model: 'sonic-2',
        source: 'preset' as const,
        available: Boolean(cartesiaKey),
      })),
    ];
    voiceDiscoveryCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60_000, voices: merged });
    return { voices: merged, liveFetched, configured: Boolean(cartesiaKey), note };
  }

  if (params.ttsDriver === 'deepgram_aura2') {
    const dgKey = keys.deepgramKey;
    return {
      voices: DEEPGRAM_AURA2_VOICES.map((p) => ({
        ...p,
        ttsDriver: 'deepgram_aura2' as const,
        model: 'aura-2',
        source: 'preset' as const,
        available: Boolean(dgKey),
      })),
      liveFetched: false,
      configured: Boolean(dgKey),
      ...(dgKey
        ? {}
        : { note: 'Configure DEEPGRAM_API_KEY in secrets or tenant credentials to synthesize via Deepgram Aura-2.' }),
    };
  }

  if (params.ttsDriver === 'openai_gpt4o_mini_tts') {
    const openaiKey = keys.openaiKey;
    return {
      voices: OPENAI_TTS_VOICES.map((p) => ({
        ...p,
        ttsDriver: 'openai_gpt4o_mini_tts' as const,
        model: 'gpt-4o-mini-tts',
        source: 'preset' as const,
        available: Boolean(openaiKey),
      })),
      liveFetched: false,
      configured: Boolean(openaiKey),
      ...(openaiKey
        ? {}
        : { note: 'Configure OPENAI_API_KEY in secrets or tenant credentials to synthesize via OpenAI TTS.' }),
    };
  }

  if (params.ttsDriver === 'azure_neural_tts') {
    const azureKey = keys.azureSpeechKey;
    return {
      voices: AZURE_NEURAL_VOICES.map((p) => ({
        ...p,
        ttsDriver: 'azure_neural_tts' as const,
        model: 'azure-neural',
        source: 'preset' as const,
        available: Boolean(azureKey),
      })),
      liveFetched: false,
      configured: Boolean(azureKey),
      ...(azureKey
        ? {}
        : { note: 'Configure AZURE_SPEECH_KEY (and optional AZURE_SPEECH_REGION) to synthesize Azure Neural voices.' }),
    };
  }

  // Gemini prebuilt live + TTS voices (gemini_38_tts & gemini_38_flash_tts)
  const hasGemini = Boolean(keys.geminiKey);
  const cacheKey = `gemini:${params.ttsDriver}:${hasGemini ? 'key' : 'nokey'}`;
  const cached = !params.refresh ? voiceDiscoveryCache.get(cacheKey) : undefined;
  if (cached && cached.expiresAt > Date.now()) {
    return {
      voices: cached.voices,
      liveFetched: cached.voices.some((v) => v.source === 'live'),
      configured: hasGemini,
    };
  }

  const liveVoices: VoiceOption[] = [];
  let liveFetched = false;
  if (hasGemini) {
    try {
      const voicesApi = (getGeminiTtsClient(keys.geminiKey) as unknown as {
        voices?: {
          list?: (args: { type?: string[]; page_size?: number }) => Promise<unknown>;
        };
      }).voices;
      if (voicesApi?.list) {
        const pager = (await voicesApi.list({ type: ['prebuilt'], page_size: 100 })) as
          | AsyncIterable<Record<string, unknown>>
          | { voices?: Array<Record<string, unknown>> };
        const entries: Array<Record<string, unknown>> = [];
        if (pager && Symbol.asyncIterator in pager) {
          for await (const v of pager) {
            entries.push(v);
            if (entries.length >= 60) break;
          }
        } else if (pager && Array.isArray((pager as { voices?: Array<Record<string, unknown>> }).voices)) {
          entries.push(...(pager as { voices: Array<Record<string, unknown>> }).voices);
        }
        for (const v of entries) {
          const id = String(v.voiceName || v.name || v.id || '').trim();
          if (!id) continue;
          liveVoices.push({
            id,
            label: id,
            ttsDriver: params.ttsDriver,
            locale: String(v.languageCode || 'Multilingual'),
            gender: String(v.gender || 'Neutral'),
            style: String(v.description || 'Prebuilt Neural Voice').slice(0, 48),
            source: 'live',
            available: true,
          });
        }
        if (liveVoices.length > 0) liveFetched = true;
      }
    } catch {
      // Fall back to curated Gemini presets below
    }
  }

  const seenGemini = new Set(liveVoices.map((v) => v.id));
  const mergedGemini: VoiceOption[] = [
    ...liveVoices,
    ...GEMINI_PRESET_VOICES.filter((p) => !seenGemini.has(p.id)).map((p) => ({
      id: p.id,
      label: p.label,
      ttsDriver: params.ttsDriver,
      locale: p.locale,
      gender: p.gender,
      style: p.style,
      source: 'preset' as const,
      available: hasGemini,
    })),
  ];

  voiceDiscoveryCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60_000, voices: mergedGemini });
  return { voices: mergedGemini, liveFetched, configured: hasGemini };
}

export function pcm16ToWavBuffer(pcmBuffer: Buffer, sampleRate = 16000, channels = 1): Buffer {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

export function extractWavPcmInfo(audioBuffer: Buffer): { sampleRate: number; pcmMono: Buffer } {
  if (
    audioBuffer.length < 44 ||
    audioBuffer.toString('ascii', 0, 4) !== 'RIFF' ||
    audioBuffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    return { sampleRate: 24000, pcmMono: audioBuffer };
  }

  let sampleRate = 24000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataStart = 44;
  let dataLength = audioBuffer.length - 44;

  let offset = 12;
  while (offset + 8 <= audioBuffer.length) {
    const chunkId = audioBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = audioBuffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ' && chunkSize >= 16 && bodyStart + 16 <= audioBuffer.length) {
      channels = Math.max(1, audioBuffer.readUInt16LE(bodyStart + 2));
      sampleRate = audioBuffer.readUInt32LE(bodyStart + 4) || 24000;
      bitsPerSample = audioBuffer.readUInt16LE(bodyStart + 14) || 16;
    } else if (chunkId === 'data') {
      dataStart = bodyStart;
      dataLength = Math.min(chunkSize, audioBuffer.length - bodyStart);
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  const rawPcm = audioBuffer.subarray(dataStart, dataStart + dataLength);
  if (channels === 1 && bitsPerSample === 16) {
    return { sampleRate, pcmMono: rawPcm };
  }

  if (bitsPerSample === 16 && channels >= 2) {
    const frameCount = Math.floor(rawPcm.length / (channels * 2));
    const mono = Buffer.alloc(frameCount * 2);
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      for (let ch = 0; ch < channels; ch++) {
        sum += rawPcm.readInt16LE((i * channels + ch) * 2);
      }
      mono.writeInt16LE(Math.round(sum / channels), i * 2);
    }
    return { sampleRate, pcmMono: mono };
  }

  return { sampleRate, pcmMono: rawPcm };
}

export async function transcribeAudioTurn(params: {
  sttDriver: SttDriver;
  languageCode: string;
  wavBuffer: Buffer;
  credentials?: Record<string, string>;
  supportedLanguages?: string[];
  allowCodeMixing?: boolean;
}): Promise<{ text: string; sttUsed: SttDriver }> {
  const keys = getEffectiveCredentials(params.credentials);

  if (params.sttDriver === 'sarvam_saarika' && keys.sarvamKey) {
    for (const model of ['saaras:v4', 'saarika:v2.5'] as const) {
      try {
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(params.wavBuffer)], { type: 'audio/wav' }), 'turn.wav');
        form.append('model', model);
        form.append('language_code', normalizeSarvamLanguageCode(params.languageCode));
        const resp = await fetch('https://api.sarvam.ai/speech-to-text', {
          method: 'POST',
          headers: { 'api-subscription-key': keys.sarvamKey },
          body: form,
        });
        if (resp.ok) {
          const data = (await resp.json()) as { transcript?: string; text?: string };
          const text = (data.transcript || data.text || '').trim();
          if (text) return { text, sttUsed: 'sarvam_saarika' };
        }
      } catch {
        // Fallback below
      }
    }
  }

  if ((params.sttDriver === 'deepgram_nova3' || params.sttDriver === 'deepgram_flux') && keys.deepgramKey) {
    try {
      const dgModel = params.sttDriver === 'deepgram_flux' ? 'flux-general-en' : 'nova-3';
      const dgLang = params.languageCode.toLowerCase().startsWith('hi') ? 'hi' : 'en-IN';
      const resp = await fetch(
        `https://api.deepgram.com/v1/listen?model=${encodeURIComponent(dgModel)}&language=${encodeURIComponent(dgLang)}&smart_format=true`,
        {
          method: 'POST',
          headers: {
            Authorization: `Token ${keys.deepgramKey}`,
            'Content-Type': 'audio/wav',
          },
          body: new Uint8Array(params.wavBuffer),
        }
      );
      if (resp.ok) {
        const data = (await resp.json()) as {
          results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> };
        };
        const text = data.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() || '';
        if (text) return { text, sttUsed: params.sttDriver };
      }
    } catch {
      // Fallback below
    }
  }

  if (params.sttDriver === 'groq_whisper_turbo' && keys.groqKey) {
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(params.wavBuffer)], { type: 'audio/wav' }), 'turn.wav');
      form.append('model', 'whisper-large-v3-turbo');
      const resp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${keys.groqKey}` },
        body: form,
      });
      if (resp.ok) {
        const data = (await resp.json()) as { text?: string };
        const text = (data.text || '').trim();
        if (text) return { text, sttUsed: 'groq_whisper_turbo' };
      }
    } catch {
      // Fallback below
    }
  }

  if (
    (params.sttDriver === 'openai_whisper' || params.sttDriver === 'openai_gpt4o_transcribe') &&
    keys.openaiKey
  ) {
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(params.wavBuffer)], { type: 'audio/wav' }), 'turn.wav');
      form.append(
        'model',
        params.sttDriver === 'openai_gpt4o_transcribe' ? 'gpt-4o-transcribe' : 'whisper-1'
      );
      const resp = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${keys.openaiKey}` },
        body: form,
      });
      if (resp.ok) {
        const data = (await resp.json()) as { text?: string };
        const text = (data.text || '').trim();
        if (text) return { text, sttUsed: params.sttDriver };
      }
    } catch {
      // Fallback below
    }
  }

  if (params.sttDriver === 'azure_speech_stt' && keys.azureSpeechKey) {
    try {
      const locale = normalizeSarvamLanguageCode(params.languageCode);
      const resp = await fetch(
        `https://${keys.azureSpeechRegion}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=${encodeURIComponent(locale)}`,
        {
          method: 'POST',
          headers: {
            'Ocp-Apim-Subscription-Key': keys.azureSpeechKey,
            'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
          },
          body: new Uint8Array(params.wavBuffer),
        }
      );
      if (resp.ok) {
        const data = (await resp.json()) as { DisplayText?: string };
        const text = (data.DisplayText || '').trim();
        if (text) return { text, sttUsed: 'azure_speech_stt' };
      }
    } catch {
      // Fallback below
    }
  }

  if (keys.geminiKey) {
    const primaryLocale = resolveCanonicalLanguageCode(params.languageCode);
    const enabledCodes = Array.from(
      new Set([
        primaryLocale,
        ...(params.supportedLanguages || []).map((c) => resolveCanonicalLanguageCode(c)),
      ])
    ).slice(0, 12);
    const enabledNames = enabledCodes.map((c) => {
      const entry = getLanguageCatalogEntry(c);
      return `${entry.name} (${entry.code})`;
    });
    const codeMixHint =
      params.allowCodeMixing !== false
        ? 'Preserve natural bilingual code-mixing (e.g., regional language mixed with English words) accurately without translating.'
        : 'Preserve exact spoken words in native script accurately without translating.';
    const sttInstruction = `Transcribe the spoken caller utterance verbatim in plain text. Expected languages: ${enabledNames.join(', ')}. ${codeMixHint} If there is no intelligible speech, output an empty string.`;

    // gemini-3.5-transcribe requires v1beta; fallback to gemini-4-hydrogen (LOW thinking) if transcribe hits 429/timeout
    const geminiBeta = getGeminiTtsClient(keys.geminiKey);
    const geminiDefault = getGeminiClient(keys.geminiKey);

    try {
      const resp = await withTimeout(
        geminiBeta.models.generateContent({
          model: 'gemini-3.5-transcribe',
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: 'audio/wav',
                    data: params.wavBuffer.toString('base64'),
                  },
                },
                {
                  text: sttInstruction,
                },
              ],
            },
          ],
        }),
        4500,
        'stt_gemini-3.5-transcribe'
      );
      const text = (resp.text || '').trim();
      return { text, sttUsed: 'gemini_transcribe' };
    } catch (err) {
      console.warn('Gemini STT (gemini-3.5-transcribe v1beta) failed:', err instanceof Error ? err.message : err);
    }

    try {
      const fallbackResp = await withTimeout(
        geminiDefault.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: 'audio/wav',
                    data: params.wavBuffer.toString('base64'),
                  },
                },
                {
                  text: sttInstruction,
                },
              ],
            },
          ],
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        }),
        6000,
        'stt_gemini-4-hydrogen'
      );
      const text = (fallbackResp.text || '').trim();
      return { text, sttUsed: 'gemini_transcribe' };
    } catch (err) {
      console.warn('Gemini STT fallback (gemini-4-hydrogen) failed:', err instanceof Error ? err.message : err);
    }
    return { text: '', sttUsed: 'gemini_transcribe' };
  }

  return { text: '', sttUsed: params.sttDriver };
}

export function buildGlobalGuardrailBlock(guardrails?: GuardrailsConfig): string[] {
  const cfg = guardrails || DEFAULT_BEHAVIOR_CONFIG.guardrails;
  const fallback =
    cfg.fallbackResponse?.trim() || DEFAULT_BEHAVIOR_CONFIG.guardrails.fallbackResponse;

  const lines = [
    'Global Truthfulness & Anti-Hallucination Guardrails (MANDATORY):',
    '- Strictly grounded facts only: Only state numbers, lab/test readings, prices, schedules, clinic/company policies, URLs, phone numbers, or account records explicitly provided in the system prompt, pre-call caller variables, Knowledge Base snippets, or live tool execution outputs.',
    '- Zero fabrication: Never invent, guess, or extrapolate missing facts or claim a tool call, SMS/WhatsApp send, booking, or escalation occurred unless you invoked the tool in this session and received a success response.',
    '- Caller transcript fidelity: Repeat or acknowledge caller details accurately; never attribute unstated intent or unverified medical/financial diagnoses to the caller.',
  ];

  if (cfg.clarifyUnclearSpeech !== false) {
    lines.push(
      '- Unclear audio recovery: If the caller utterance is noisy, incomplete, or ambiguous, ask one brief polite clarification question instead of guessing or advancing blindly.'
    );
  }

  if (cfg.strictness === 'strict_grounded') {
    lines.push(
      `- Strict Grounded Enforcement: If a caller asks for any fact, fee, test value, or commitment outside your verified prompt, knowledge base, or tool results, do NOT speculate — respond concisely with: "${fallback}"`
    );
  } else {
    lines.push(
      `- Standard Verified Guidance: General orientation consistent with your role is permitted, but never fabricate specific numbers or commitments; if exact facts are unavailable, explain clearly: "${fallback}"`
    );
  }

  if (cfg.neverInventNotes?.trim()) {
    lines.push(`- Domain Never-Fabricate Rule: ${cfg.neverInventNotes.trim()}`);
  }

  return lines;
}

export function buildLanguagePolicyRules(
  languageHint?: string,
  policy?: LanguagePolicyConfig
): string[] {
  if (!policy) {
    return [
      languageHint
        ? `- Primary Language: Respond in ${languageHint} matching the agent persona and opening greeting (unless the caller explicitly asks to switch).`
        : '- Respond in the exact language specified in the prompt and opening greeting.',
    ];
  }

  const primaryEntry = getLanguageCatalogEntry(policy.primaryLanguage);
  const enabledEntries = Array.from(
    new Map(
      [policy.primaryLanguage, ...(policy.supportedLanguages || [])].map((code) => {
        const e = getLanguageCatalogEntry(code);
        return [e.code, e] as const;
      })
    ).values()
  );
  const enabledSummary = enabledEntries.map((e) => `${e.name} (${e.code})`).join(', ');

  if (!policy.dynamicSwitchEnabled) {
    return [
      `- Language Lock (Dynamic Switch OFF): Speak ONLY in ${primaryEntry.name} (${primaryEntry.code}). Do NOT switch to another language even if the caller speaks a different language unless the call prompt explicitly mandates bilingual clarification.${
        policy.allowCodeMixing
          ? ' Natural English technical terms or common regional code-mixed phrasing may be kept when helpful.'
          : ' Respond strictly in clean, single-language phrasing without mid-sentence code-mixing.'
      }`,
    ];
  }

  const lines = [
    `- Primary Opening Language: Open and default to ${primaryEntry.name} (${primaryEntry.code}).`,
    `- Enabled Languages Allowlist: You may ONLY speak and respond in: [${enabledSummary}]. Never switch to any language outside this enabled list.`,
  ];

  if (policy.switchTrigger === 'auto_detect') {
    lines.push(
      '- Dynamic Language Switch (Auto-Detect Mode): Automatically detect the language the caller is speaking from their audio/transcript and immediately respond in that matching language whenever it is in the enabled languages allowlist.'
    );
  } else if (policy.switchTrigger === 'user_request') {
    lines.push(
      `- Dynamic Language Switch (Upon Caller Request Mode): Continue responding in ${primaryEntry.name} UNLESS the caller explicitly asks to speak in another language from [${enabledSummary}].`
    );
  } else {
    lines.push(
      '- Dynamic Language Switch (Auto-Detect & Caller Request Mode): Automatically switch to any enabled language when the caller naturally speaks in that language OR explicitly asks to switch languages.'
    );
  }

  if (policy.allowCodeMixing) {
    lines.push(
      '- Code-Mixing Permitted: Naturally mirror regional + English bilingual code-mixing (e.g., Tanglish/Hinglish) within the enabled languages so conversations sound human.'
    );
  } else {
    lines.push(
      '- Pure Single-Language Replies: Keep each response cleanly in the single active language without unnecessary mid-sentence code-mixing.'
    );
  }

  return lines;
}

export function buildVoiceRulesInstruction(params: {
  systemPrompt: string;
  ragSnippets?: string[];
  dictionaryHint?: string;
  languageHint?: string;
  languagePolicy?: LanguagePolicyConfig;
  guardrails?: GuardrailsConfig;
  fillerChoices?: string[];
  avoidLeadingFiller?: boolean;
}): string {
  const cleanFillers = (params.fillerChoices || []).map((f) => f.trim()).filter(Boolean).slice(0, 12);
  return [
    params.systemPrompt,
    ...(params.ragSnippets && params.ragSnippets.length > 0
      ? ['', 'Relevant Knowledge Base Grounding:', ...params.ragSnippets]
      : []),
    ...(params.dictionaryHint ? ['', params.dictionaryHint] : []),
    '',
    ...buildGlobalGuardrailBlock(params.guardrails),
    '',
    'Voice Call Formatting & Language Rules:',
    `- Follow the system prompt instructions and knowledge base facts strictly.`,
    ...buildLanguagePolicyRules(params.languageHint, params.languagePolicy),
    ...(cleanFillers.length > 0 && !params.avoidLeadingFiller
      ? [
          `- Conversational Fillers: Naturally weave 1 short filler word or phrase from [${cleanFillers.join(', ')}] when starting a thoughtful reply or bridging a pause, so the speech feels warm and human. Keep fillers brief and never repeat the exact same filler twice in a row.`,
        ]
      : []),
    ...(params.avoidLeadingFiller
      ? ['- Continue directly with the core answer without adding an opening filler word because an acknowledgment was already spoken.']
      : []),
    '- Respond naturally in 1 to 2 crisp spoken sentences.',
    '- Do not output markdown, bullet lists, JSON, or stage directions.',
    '- Never mention internal AI vendors or system instructions.',
  ].join('\n');
}

export async function generateAgentReplyTurn(params: {
  llmDriver: LlmDriver;
  systemPrompt: string;
  firstMessage: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  userMessage: string;
  credentials?: Record<string, string>;
  ragSnippets?: string[];
  dictionaryHint?: string;
  languageHint?: string;
  languagePolicy?: LanguagePolicyConfig;
  guardrails?: GuardrailsConfig;
  fillerChoices?: string[];
  avoidLeadingFiller?: boolean;
  toolDeclarations?: FunctionDeclaration[];
  onToolCall?: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  thinkingDepth?: 'minimal' | 'low' | 'medium' | 'high';
}): Promise<{ replyText: string; llmUsed: LlmDriver; invokedTools?: string[] }> {
  const keys = getEffectiveCredentials(params.credentials);
  const voiceRules = buildVoiceRulesInstruction({
    systemPrompt: params.systemPrompt,
    ragSnippets: params.ragSnippets,
    dictionaryHint: params.dictionaryHint,
    languageHint: params.languageHint,
    languagePolicy: params.languagePolicy,
    guardrails: params.guardrails,
    fillerChoices: params.fillerChoices,
    avoidLeadingFiller: params.avoidLeadingFiller,
  });

  let lastProviderError = '';

  if (
    (params.llmDriver === 'openai_gpt4o_mini' || params.llmDriver === 'openai_gpt41_mini') &&
    keys.openaiKey
  ) {
    try {
      const modelId = params.llmDriver === 'openai_gpt41_mini' ? 'gpt-4.1-mini' : 'gpt-4o-mini';
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${keys.openaiKey}`,
        },
        body: JSON.stringify({
          model: modelId,
          messages: [
            { role: 'system', content: voiceRules },
            ...params.history.map((h) => ({ role: h.role, content: h.text })),
            { role: 'user', content: params.userMessage },
          ],
        }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const text = json.choices?.[0]?.message?.content?.trim();
        if (text) return { replyText: text, llmUsed: params.llmDriver };
      } else {
        lastProviderError = `OpenAI HTTP ${resp.status}`;
      }
    } catch (err) {
      lastProviderError = err instanceof Error ? err.message : 'OpenAI call failed';
    }
  }

  if ((params.llmDriver === 'groq_llama33_70b' || params.llmDriver === 'groq_llama4_scout') && keys.groqKey) {
    try {
      const modelId =
        params.llmDriver === 'groq_llama4_scout'
          ? 'meta-llama/llama-4-scout-17b-16e-instruct'
          : 'llama-3.3-70b-versatile';
      const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${keys.groqKey}`,
        },
        body: JSON.stringify({
          model: modelId,
          messages: [
            { role: 'system', content: voiceRules },
            ...params.history.map((h) => ({ role: h.role, content: h.text })),
            { role: 'user', content: params.userMessage },
          ],
        }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const text = json.choices?.[0]?.message?.content?.trim();
        if (text) return { replyText: text, llmUsed: params.llmDriver };
      } else {
        lastProviderError = `Groq HTTP ${resp.status}`;
      }
    } catch (err) {
      lastProviderError = err instanceof Error ? err.message : 'Groq call failed';
    }
  }

  if (
    (params.llmDriver === 'anthropic_claude_haiku' ||
      params.llmDriver === 'anthropic_claude_sonnet') &&
    keys.anthropicKey
  ) {
    try {
      const modelId =
        params.llmDriver === 'anthropic_claude_sonnet'
          ? 'claude-sonnet-4-20250514'
          : 'claude-3-5-haiku-latest';
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': keys.anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: modelId,
          max_tokens: 240,
          system: voiceRules,
          messages: [
            ...params.history.map((h) => ({ role: h.role, content: h.text })),
            { role: 'user', content: params.userMessage },
          ],
        }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as { content?: Array<{ text?: string }> };
        const text = json.content?.[0]?.text?.trim();
        if (text) return { replyText: text, llmUsed: params.llmDriver };
      } else {
        lastProviderError = `Anthropic HTTP ${resp.status}`;
      }
    } catch (err) {
      lastProviderError = err instanceof Error ? err.message : 'Anthropic call failed';
    }
  }

  if (params.llmDriver === 'sarvam_m' && keys.sarvamKey) {
    try {
      const resp = await fetch('https://api.sarvam.ai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': keys.sarvamKey,
        },
        body: JSON.stringify({
          model: 'sarvam-m',
          messages: [
            { role: 'system', content: voiceRules },
            ...params.history.map((h) => ({ role: h.role, content: h.text })),
            { role: 'user', content: params.userMessage },
          ],
        }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const text = json.choices?.[0]?.message?.content?.trim();
        if (text) return { replyText: text, llmUsed: 'sarvam_m' };
      } else {
        lastProviderError = `Sarvam LLM HTTP ${resp.status}`;
      }
    } catch (err) {
      lastProviderError = err instanceof Error ? err.message : 'Sarvam LLM failed';
    }
  }

  if (keys.geminiKey) {
    const gemini = getGeminiClient(keys.geminiKey);
    const transcriptContext = params.history
      .map((h) => `${h.role === 'assistant' ? 'Agent' : 'Customer'}: ${h.text}`)
      .join('\n');
    const contents = `Conversation so far:\n${transcriptContext || `Agent: ${params.firstMessage}`}\nCustomer: ${params.userMessage}\n\nRespond naturally as the voice agent strictly following your system prompt instructions and language in 1-3 crisp spoken sentences.`;

    const modelDriverMap: Record<string, LlmDriver> = {
      'gemini-4-neon': 'gemini_4_neon',
      'gemini-4-hydrogen': 'gemini_4_hydrogen',
      'gemini-3.5-flash-lite': 'gemini_35_flash_lite',
    };

    const rawCandidates: string[] =
      params.llmDriver === 'gemini_35_flash_lite'
        ? ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']
        : params.llmDriver === 'gemini_4_neon'
        ? ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite']
        : ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];
    const nonCooled = rawCandidates.filter((m) => !isLlmModelInCooldown(m));
    const candidates = nonCooled.length > 0 ? nonCooled : rawCandidates;

    // Gemini 4 Hydrogen & Neon do not accept ThinkingLevel.MINIMAL; clamp 'minimal' -> LOW
    const depth =
      params.thinkingDepth === 'medium'
        ? ThinkingLevel.MEDIUM
        : params.thinkingDepth === 'high'
        ? ThinkingLevel.HIGH
        : ThinkingLevel.LOW;

    const toolsConfig =
      params.toolDeclarations && params.toolDeclarations.length > 0
        ? { tools: [{ functionDeclarations: params.toolDeclarations }] }
        : {};

    const primaryTimeoutMs = params.thinkingDepth === 'minimal' || params.thinkingDepth === 'low' ? 5000 : 12000;

    for (const modelName of candidates) {
      const isGemini4 = modelName.startsWith('gemini-4-');
      const modelTimeout = modelName === 'gemini-3.5-flash-lite' ? 8000 : primaryTimeoutMs;
      try {
        const resp = await withTimeout(
          gemini.models.generateContent({
            model: modelName,
            contents,
            config: {
              systemInstruction: voiceRules,
              ...(isGemini4 ? { thinkingConfig: { thinkingLevel: depth } } : {}),
              ...toolsConfig,
            },
          }),
          modelTimeout,
          `llm_${modelName}`
        );

        if (resp.functionCalls && resp.functionCalls.length > 0 && params.onToolCall) {
          const invokedTools: string[] = [];
          const toolResults: Array<{ name: string; result: Record<string, unknown> }> = [];
          for (const fc of resp.functionCalls) {
            if (!fc.name) continue;
            invokedTools.push(fc.name);
            const result = await params.onToolCall(fc.name, (fc.args || {}) as Record<string, unknown>);
            toolResults.push({ name: fc.name, result });
          }
          const followUp = await withTimeout(
            gemini.models.generateContent({
              model: modelName,
              contents: `${contents}\n\nTool Execution Results:\n${JSON.stringify(toolResults)}\nNow answer the caller clearly in 1-2 crisp spoken sentences.`,
              config: {
                systemInstruction: voiceRules,
                ...(isGemini4 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
              },
            }),
            modelTimeout,
            `llm_followup_${modelName}`
          );
          const finalText = followUp.text?.trim();
          if (finalText) {
            return {
              replyText: finalText,
              llmUsed: modelDriverMap[modelName] || 'gemini_4_hydrogen',
              invokedTools,
            };
          }
        }

        const text = resp.text?.trim();
        if (text) {
          return {
            replyText: text,
            llmUsed: modelDriverMap[modelName] || 'gemini_4_hydrogen',
          };
        }
      } catch (err) {
        noteLlmModelError(modelName, err);
        const msg = err instanceof Error ? err.message : String(err);
        lastProviderError = `${modelName}: ${msg}`;
        console.warn(`Gemini LLM (${modelName}) failed:`, msg);

        // Retry once without tools/thinking if it was a schema/config 400
        if (msg.includes('400') || msg.toLowerCase().includes('invalid')) {
          try {
            const plainResp = await withTimeout(
              gemini.models.generateContent({
                model: modelName,
                contents,
                config: { systemInstruction: voiceRules },
              }),
              modelTimeout,
              `llm_plain_${modelName}`
            );
            const plainText = plainResp.text?.trim();
            if (plainText) {
              return {
                replyText: plainText,
                llmUsed: modelDriverMap[modelName] || 'gemini_4_hydrogen',
              };
            }
          } catch (retryErr) {
            lastProviderError = `${modelName} retry: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`;
          }
        }
      }
    }
  }

  throw new Error(
    lastProviderError
      ? `Voice language model unavailable (${lastProviderError.slice(0, 140)})`
      : 'No configured language model API key is available to generate the voice response.'
  );
}

export function splitCompletedSpokenSentences(buffer: string): {
  sentences: string[];
  remainder: string;
} {
  const sentences: string[] = [];
  let cursor = buffer;
  const re = /^([\s\S]{14,}?[.?!।\n])(?=\s|$)/;
  while (true) {
    const match = re.exec(cursor);
    if (!match) break;
    const sentence = match[1].trim();
    if (sentence) sentences.push(sentence);
    cursor = cursor.slice(match[0].length).replace(/^\s+/, '');
  }
  return { sentences, remainder: cursor };
}

export async function generateAgentReplyStream(params: {
  llmDriver: LlmDriver;
  systemPrompt: string;
  firstMessage: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  userMessage: string;
  credentials?: Record<string, string>;
  ragSnippets?: string[];
  dictionaryHint?: string;
  languageHint?: string;
  languagePolicy?: LanguagePolicyConfig;
  guardrails?: GuardrailsConfig;
  fillerChoices?: string[];
  avoidLeadingFiller?: boolean;
  toolDeclarations?: FunctionDeclaration[];
  onToolCall?: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  thinkingDepth?: 'minimal' | 'low' | 'medium' | 'high';
  onSentence: (sentence: string) => Promise<void> | void;
  isCancelled?: () => boolean;
}): Promise<{ replyText: string; llmUsed: LlmDriver; invokedTools?: string[] }> {
  const keys = getEffectiveCredentials(params.credentials);
  const isExternalSelected =
    ((params.llmDriver === 'openai_gpt4o_mini' || params.llmDriver === 'openai_gpt41_mini') && keys.openaiKey) ||
    ((params.llmDriver === 'groq_llama33_70b' || params.llmDriver === 'groq_llama4_scout') && keys.groqKey) ||
    ((params.llmDriver === 'anthropic_claude_haiku' || params.llmDriver === 'anthropic_claude_sonnet') &&
      keys.anthropicKey) ||
    (params.llmDriver === 'sarvam_m' && keys.sarvamKey);

  if (!isExternalSelected && keys.geminiKey) {
    const voiceRules = buildVoiceRulesInstruction({
      systemPrompt: params.systemPrompt,
      ragSnippets: params.ragSnippets,
      dictionaryHint: params.dictionaryHint,
      languageHint: params.languageHint,
      languagePolicy: params.languagePolicy,
      guardrails: params.guardrails,
      fillerChoices: params.fillerChoices,
      avoidLeadingFiller: params.avoidLeadingFiller,
    });
    const gemini = getGeminiClient(keys.geminiKey);
    const transcriptContext = params.history
      .map((h) => `${h.role === 'assistant' ? 'Agent' : 'Customer'}: ${h.text}`)
      .join('\n');
    const contents = `Conversation so far:\n${transcriptContext || `Agent: ${params.firstMessage}`}\nCustomer: ${params.userMessage}\n\nRespond naturally as the voice agent strictly following your system prompt instructions and language in 1-2 crisp spoken sentences.`;

    const modelDriverMap: Record<string, LlmDriver> = {
      'gemini-4-neon': 'gemini_4_neon',
      'gemini-4-hydrogen': 'gemini_4_hydrogen',
      'gemini-3.5-flash-lite': 'gemini_35_flash_lite',
    };

    const rawCandidates: string[] =
      params.llmDriver === 'gemini_35_flash_lite' || params.thinkingDepth === 'minimal'
        ? ['gemini-3.5-flash-lite', 'gemini-4-hydrogen']
        : params.llmDriver === 'gemini_4_neon'
        ? ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite']
        : ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];
    const nonCooled = rawCandidates.filter((m) => !isLlmModelInCooldown(m));
    const candidates = nonCooled.length > 0 ? nonCooled : rawCandidates;

    const depth =
      params.thinkingDepth === 'medium'
        ? ThinkingLevel.MEDIUM
        : params.thinkingDepth === 'high'
        ? ThinkingLevel.HIGH
        : ThinkingLevel.LOW;

    const toolsConfig =
      params.toolDeclarations && params.toolDeclarations.length > 0
        ? { tools: [{ functionDeclarations: params.toolDeclarations }] }
        : {};

    let lastErr = '';
    for (const modelName of candidates) {
      if (params.isCancelled?.()) break;
      const isGemini4 = modelName.startsWith('gemini-4-');
      try {
        const stream = await withTimeout(
          gemini.models.generateContentStream({
            model: modelName,
            contents,
            config: {
              systemInstruction: voiceRules,
              ...(isGemini4 ? { thinkingConfig: { thinkingLevel: depth } } : {}),
              ...toolsConfig,
            },
          }),
          modelName === 'gemini-3.5-flash-lite' ? 7000 : 4500,
          `llm_stream_${modelName}`
        );

        let fullText = '';
        let pendingBuffer = '';
        let earlySplitsEmitted = 0;
        const pendingToolCalls: Array<{ name?: string; args?: Record<string, unknown> }> = [];

        for await (const chunk of stream) {
          if (params.isCancelled?.()) break;
          if (chunk.functionCalls && chunk.functionCalls.length > 0) {
            for (const fc of chunk.functionCalls) pendingToolCalls.push(fc);
          }
          const delta = chunk.text || '';
          if (!delta) continue;
          fullText += delta;
          pendingBuffer += delta;
          if (earlySplitsEmitted < 1 && pendingBuffer.length >= 42) {
            const { sentences, remainder } = splitCompletedSpokenSentences(pendingBuffer);
            if (sentences.length > 0) {
              const firstBatch = sentences[0];
              const extraSentences = sentences.slice(1).join(' ');
              pendingBuffer = [extraSentences, remainder].filter(Boolean).join(' ').trim();
              earlySplitsEmitted++;
              if (!params.isCancelled?.()) {
                await params.onSentence(firstBatch);
              }
            }
          }
        }

        if (pendingToolCalls.length > 0 && params.onToolCall && !params.isCancelled?.()) {
          const invokedTools: string[] = [];
          const toolResults: Array<{ name: string; result: Record<string, unknown> }> = [];
          for (const fc of pendingToolCalls) {
            if (!fc.name) continue;
            invokedTools.push(fc.name);
            const result = await params.onToolCall(fc.name, (fc.args || {}) as Record<string, unknown>);
            toolResults.push({ name: fc.name, result });
          }
          const followStream = await gemini.models.generateContentStream({
            model: modelName,
            contents: `${contents}\n\nTool Execution Results:\n${JSON.stringify(toolResults)}\nNow answer the caller clearly in 1-2 crisp spoken sentences.`,
            config: {
              systemInstruction: voiceRules,
              ...(isGemini4 ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
            },
          });
          let followFull = '';
          let followBuf = '';
          for await (const fChunk of followStream) {
            if (params.isCancelled?.()) break;
            const delta = fChunk.text || '';
            if (!delta) continue;
            followFull += delta;
            followBuf += delta;
            const { sentences, remainder } = splitCompletedSpokenSentences(followBuf);
            followBuf = remainder;
            for (const s of sentences) {
              if (params.isCancelled?.()) break;
              await params.onSentence(s);
            }
          }
          if (followBuf.trim() && !params.isCancelled?.()) {
            await params.onSentence(followBuf.trim());
          }
          const finalJoined = [fullText.trim(), followFull.trim()].filter(Boolean).join(' ').trim();
          if (finalJoined) {
            return {
              replyText: finalJoined,
              llmUsed: modelDriverMap[modelName] || 'gemini_35_flash_lite',
              invokedTools,
            };
          }
        }

        if (pendingBuffer.trim() && !params.isCancelled?.()) {
          await params.onSentence(pendingBuffer.trim());
        }
        const trimmed = fullText.trim();
        if (trimmed) {
          return {
            replyText: trimmed,
            llmUsed: modelDriverMap[modelName] || 'gemini_35_flash_lite',
          };
        }
      } catch (err) {
        noteLlmModelError(modelName, err);
        lastErr = `${modelName}: ${err instanceof Error ? err.message : String(err)}`;
        console.warn(`Gemini LLM stream (${modelName}) failed:`, lastErr);
      }
    }

    if (lastErr) {
      // Fall back to unary helper only if not already cancelled
      if (!params.isCancelled?.()) {
        const res = await generateAgentReplyTurn(params);
        if (res.replyText) await params.onSentence(res.replyText);
        return res;
      }
    }
  }

  const fallbackRes = await generateAgentReplyTurn(params);
  if (!params.isCancelled?.() && fallbackRes.replyText) {
    const { sentences, remainder } = splitCompletedSpokenSentences(fallbackRes.replyText);
    for (const s of sentences) await params.onSentence(s);
    if (remainder.trim()) await params.onSentence(remainder.trim());
  }
  return fallbackRes;
}

export async function synthesizeAgentSpeech(params: {
  ttsDriver: TtsDriver;
  voiceName: string;
  languageCode: string;
  text: string;
  credentials?: Record<string, string>;
}): Promise<{
  audioBase64?: string;
  audioMime?: string;
  sampleRate: number;
  pcmMono?: Buffer;
  ttsUsed: TtsDriver;
  voiceUsed: string;
  fallbackReason?: string;
}> {
  const keys = getEffectiveCredentials(params.credentials);
  const cleanText = params.text.trim().slice(0, 1500);
  if (!cleanText) {
    return { sampleRate: 24000, ttsUsed: params.ttsDriver, voiceUsed: params.voiceName };
  }

  let fallbackReason: string | undefined;

  if (params.ttsDriver === 'sarvam_bulbul' || params.ttsDriver === 'sarvam_bulbul_v4') {
    if (!keys.sarvamKey) {
      fallbackReason = 'SARVAM_API_KEY is not configured on this server; previewing with Gemini TTS fallback.';
    } else {
      const requestedSpeaker = params.voiceName.trim().toLowerCase() || 'priya';
      const sarvamModel = params.ttsDriver === 'sarvam_bulbul_v4' ? 'bulbul:v4-flash' : 'bulbul:v3';
      try {
        const sarvamResp = await fetch('https://api.sarvam.ai/text-to-speech', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'api-subscription-key': keys.sarvamKey,
          },
          body: JSON.stringify({
            inputs: [cleanText],
            target_language_code: normalizeSarvamLanguageCode(params.languageCode),
            speaker: requestedSpeaker,
            model: sarvamModel,
          }),
        });
        if (sarvamResp.ok) {
          const data = (await sarvamResp.json()) as { audios?: string[] };
          const b64 = data.audios?.[0];
          if (b64) {
            const wavBuf = Buffer.from(b64, 'base64');
            const parsed = extractWavPcmInfo(wavBuf);
            return {
              audioBase64: b64,
              audioMime: 'audio/wav',
              sampleRate: parsed.sampleRate,
              pcmMono: parsed.pcmMono,
              ttsUsed: params.ttsDriver,
              voiceUsed: requestedSpeaker,
            };
          }
        } else {
          fallbackReason = `Sarvam TTS returned HTTP ${sarvamResp.status}; previewing with Gemini TTS fallback.`;
        }
      } catch {
        fallbackReason = 'Sarvam TTS request timed out; previewing with Gemini TTS fallback.';
      }
    }
  } else if (params.ttsDriver === 'murf_studio' || params.ttsDriver === 'murf_falcon') {
    if (!keys.murfKey) {
      fallbackReason = 'MURF_API_KEY is not configured on this server; previewing with Gemini TTS fallback.';
    } else {
      const requestedVoice = params.voiceName.trim() || 'en-IN-aarav';
      const murfModel = params.ttsDriver === 'murf_falcon' ? 'FALCON' : 'GEN2';
      try {
        const murfResp = await fetch('https://api.murf.ai/v1/speech/generate', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'api-key': keys.murfKey,
          },
          body: JSON.stringify({
            text: cleanText,
            voiceId: requestedVoice,
            modelVersion: murfModel,
            format: 'WAV',
            sampleRate: 24000,
          }),
        });
        if (murfResp.ok) {
          const data = (await murfResp.json()) as { encodedAudio?: string; audioFile?: string };
          let wavBuf: Buffer | null = null;
          let b64 = data.encodedAudio;
          if (b64) {
            wavBuf = Buffer.from(b64, 'base64');
          } else if (data.audioFile && /^https:\/\/[^/]*murf\.ai\//i.test(data.audioFile)) {
            const audioDownload = await fetch(data.audioFile);
            if (audioDownload.ok) {
              wavBuf = Buffer.from(await audioDownload.arrayBuffer());
              b64 = wavBuf.toString('base64');
            }
          }
          if (wavBuf && b64) {
            const parsed = extractWavPcmInfo(wavBuf);
            return {
              audioBase64: b64,
              audioMime: 'audio/wav',
              sampleRate: parsed.sampleRate,
              pcmMono: parsed.pcmMono,
              ttsUsed: params.ttsDriver,
              voiceUsed: requestedVoice,
            };
          }
        } else {
          fallbackReason = `Murf TTS returned HTTP ${murfResp.status}; previewing with Gemini TTS fallback.`;
        }
      } catch {
        fallbackReason = 'Murf TTS request failed; previewing with Gemini TTS fallback.';
      }
    }
  } else if (
    params.ttsDriver === 'elevenlabs_flash_v25' ||
    params.ttsDriver === 'elevenlabs_multilingual_v2'
  ) {
    if (!keys.elevenlabsKey) {
      fallbackReason = 'ELEVENLABS_API_KEY is not configured; previewing with Gemini TTS fallback.';
    } else {
      const voiceId = params.voiceName.trim() || DEFAULT_VOICE_BY_TTS[params.ttsDriver];
      const modelId =
        params.ttsDriver === 'elevenlabs_flash_v25' ? 'eleven_flash_v2_5' : 'eleven_multilingual_v2';
      try {
        const resp = await fetch(
          `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=pcm_24000`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'xi-api-key': keys.elevenlabsKey,
            },
            body: JSON.stringify({
              text: cleanText,
              model_id: modelId,
            }),
          }
        );
        if (resp.ok) {
          const pcmBuf = Buffer.from(await resp.arrayBuffer());
          if (pcmBuf.length > 0) {
            const wavBuf = pcm16ToWavBuffer(pcmBuf, 24000, 1);
            return {
              audioBase64: wavBuf.toString('base64'),
              audioMime: 'audio/wav',
              sampleRate: 24000,
              pcmMono: pcmBuf,
              ttsUsed: params.ttsDriver,
              voiceUsed: voiceId,
            };
          }
        } else {
          fallbackReason = `ElevenLabs TTS returned HTTP ${resp.status}; previewing with Gemini TTS fallback.`;
        }
      } catch {
        fallbackReason = 'ElevenLabs TTS request failed; previewing with Gemini TTS fallback.';
      }
    }
  } else if (params.ttsDriver === 'cartesia_sonic2') {
    if (!keys.cartesiaKey) {
      fallbackReason = 'CARTESIA_API_KEY is not configured; previewing with Gemini TTS fallback.';
    } else {
      const voiceId = params.voiceName.trim() || DEFAULT_VOICE_BY_TTS.cartesia_sonic2;
      try {
        const resp = await fetch('https://api.cartesia.ai/tts/bytes', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': keys.cartesiaKey,
            'Cartesia-Version': '2024-06-10',
          },
          body: JSON.stringify({
            model_id: 'sonic-2',
            transcript: cleanText,
            voice: { mode: 'id', id: voiceId },
            output_format: {
              container: 'wav',
              encoding: 'pcm_s16le',
              sample_rate: 24000,
            },
          }),
        });
        if (resp.ok) {
          const wavBuf = Buffer.from(await resp.arrayBuffer());
          const parsed = extractWavPcmInfo(wavBuf);
          return {
            audioBase64: wavBuf.toString('base64'),
            audioMime: 'audio/wav',
            sampleRate: parsed.sampleRate,
            pcmMono: parsed.pcmMono,
            ttsUsed: 'cartesia_sonic2',
            voiceUsed: voiceId,
          };
        } else {
          fallbackReason = `Cartesia TTS returned HTTP ${resp.status}; previewing with Gemini TTS fallback.`;
        }
      } catch {
        fallbackReason = 'Cartesia TTS request failed; previewing with Gemini TTS fallback.';
      }
    }
  } else if (params.ttsDriver === 'deepgram_aura2') {
    if (!keys.deepgramKey) {
      fallbackReason = 'DEEPGRAM_API_KEY is not configured; previewing with Gemini TTS fallback.';
    } else {
      const modelVoice = params.voiceName.trim() || 'aura-2-thalia-en';
      try {
        const resp = await fetch(
          `https://api.deepgram.com/v1/speak?model=${encodeURIComponent(modelVoice)}&encoding=linear16&sample_rate=24000&container=wav`,
          {
            method: 'POST',
            headers: {
              Authorization: `Token ${keys.deepgramKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ text: cleanText }),
          }
        );
        if (resp.ok) {
          const wavBuf = Buffer.from(await resp.arrayBuffer());
          const parsed = extractWavPcmInfo(wavBuf);
          return {
            audioBase64: wavBuf.toString('base64'),
            audioMime: 'audio/wav',
            sampleRate: parsed.sampleRate,
            pcmMono: parsed.pcmMono,
            ttsUsed: 'deepgram_aura2',
            voiceUsed: modelVoice,
          };
        } else {
          fallbackReason = `Deepgram Aura-2 returned HTTP ${resp.status}; previewing with Gemini TTS fallback.`;
        }
      } catch {
        fallbackReason = 'Deepgram Aura-2 request failed; previewing with Gemini TTS fallback.';
      }
    }
  } else if (params.ttsDriver === 'openai_gpt4o_mini_tts') {
    if (!keys.openaiKey) {
      fallbackReason = 'OPENAI_API_KEY is not configured; previewing with Gemini TTS fallback.';
    } else {
      const voice = params.voiceName.trim() || 'coral';
      try {
        const resp = await fetch('https://api.openai.com/v1/audio/speech', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${keys.openaiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: 'gpt-4o-mini-tts',
            voice,
            input: cleanText,
            response_format: 'wav',
          }),
        });
        if (resp.ok) {
          const wavBuf = Buffer.from(await resp.arrayBuffer());
          const parsed = extractWavPcmInfo(wavBuf);
          return {
            audioBase64: wavBuf.toString('base64'),
            audioMime: 'audio/wav',
            sampleRate: parsed.sampleRate,
            pcmMono: parsed.pcmMono,
            ttsUsed: 'openai_gpt4o_mini_tts',
            voiceUsed: voice,
          };
        } else {
          fallbackReason = `OpenAI TTS returned HTTP ${resp.status}; previewing with Gemini TTS fallback.`;
        }
      } catch {
        fallbackReason = 'OpenAI TTS request failed; previewing with Gemini TTS fallback.';
      }
    }
  } else if (params.ttsDriver === 'azure_neural_tts') {
    if (!keys.azureSpeechKey) {
      fallbackReason = 'AZURE_SPEECH_KEY is not configured; previewing with Gemini TTS fallback.';
    } else {
      const voice = params.voiceName.trim() || 'en-IN-NeerjaNeural';
      const xmlLang = voice.split('-').slice(0, 2).join('-') || 'en-IN';
      const safeText = cleanText.replace(/[<>&'"]/g, ' ');
      const ssml = `<speak version='1.0' xml:lang='${xmlLang}'><voice name='${voice}'>${safeText}</voice></speak>`;
      try {
        const resp = await fetch(
          `https://${keys.azureSpeechRegion}.tts.speech.microsoft.com/cognitiveservices/v1`,
          {
            method: 'POST',
            headers: {
              'Ocp-Apim-Subscription-Key': keys.azureSpeechKey,
              'Content-Type': 'application/ssml+xml',
              'X-Microsoft-OutputFormat': 'riff-24khz-16bit-mono-pcm',
            },
            body: ssml,
          }
        );
        if (resp.ok) {
          const wavBuf = Buffer.from(await resp.arrayBuffer());
          const parsed = extractWavPcmInfo(wavBuf);
          return {
            audioBase64: wavBuf.toString('base64'),
            audioMime: 'audio/wav',
            sampleRate: parsed.sampleRate,
            pcmMono: parsed.pcmMono,
            ttsUsed: 'azure_neural_tts',
            voiceUsed: voice,
          };
        } else {
          fallbackReason = `Azure TTS returned HTTP ${resp.status}; previewing with Gemini TTS fallback.`;
        }
      } catch {
        fallbackReason = 'Azure TTS request failed; previewing with Gemini TTS fallback.';
      }
    }
  }

  // Gemini TTS (primary for gemini_38_tts / gemini_38_flash_tts, resilient cross-model + Live API fallback)
  if (keys.geminiKey) {
    const validGeminiIds = new Set(GEMINI_PRESET_VOICES.map((v) => v.id));
    const voiceName = validGeminiIds.has(params.voiceName) ? params.voiceName : 'Kore';
    const rawCandidates =
      params.ttsDriver === 'gemini_38_flash_tts'
        ? ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts']
        : ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
    const orderedCandidates = [
      ...rawCandidates.filter((m) => !isTtsModelInCooldown(m)),
      ...rawCandidates.filter((m) => isTtsModelInCooldown(m)),
    ];

    for (const geminiTtsModel of orderedCandidates) {
      try {
        const ttsResp = await withTimeout(
          getGeminiTtsClient(keys.geminiKey).models.generateContent({
            model: geminiTtsModel,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: cleanText,
                    speechMetadata: { style: 'Calm, clear, polite enterprise advisor' },
                  },
                ],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
            },
          }),
          7500,
          `tts_${geminiTtsModel}`
        );
        const audioParts = (ttsResp.candidates?.[0]?.content?.parts ?? []).filter(
          (p) => p.inlineData?.data
        );
        if (audioParts.length > 0) {
          const rawBuf = Buffer.concat(
            audioParts.map((p) => Buffer.from(p.inlineData!.data!, 'base64'))
          );
          const mime = audioParts[0].inlineData?.mimeType || 'audio/wav';
          const isWav =
            rawBuf.length >= 44 &&
            rawBuf.toString('ascii', 0, 4) === 'RIFF' &&
            rawBuf.toString('ascii', 8, 12) === 'WAVE';
          const parsed = isWav
            ? extractWavPcmInfo(rawBuf)
            : { sampleRate: 24000, pcmMono: rawBuf };
          const wavForHttp = isWav
            ? rawBuf.toString('base64')
            : pcm16ToWavBuffer(rawBuf, 24000).toString('base64');
          return {
            audioBase64: wavForHttp,
            audioMime: mime.includes('wav') || isWav ? 'audio/wav' : mime,
            sampleRate: parsed.sampleRate,
            pcmMono: parsed.pcmMono,
            ttsUsed:
              geminiTtsModel === 'gemini-3.8-flash-tts' ? 'gemini_38_flash_tts' : 'gemini_38_tts',
            voiceUsed: voiceName,
            ...(fallbackReason ? { fallbackReason } : {}),
          };
        }
      } catch (err) {
        noteTtsModelError(geminiTtsModel, err);
        console.warn(
          `Gemini unary TTS (${geminiTtsModel}) failed:`,
          err instanceof Error ? err.message.slice(0, 180) : err
        );
      }
    }

    // Last-resort audio fallback via Gemini Live API if both TTS models hit quota/transient failures
    const liveAudio = await synthesizeViaGeminiLiveTts({
      apiKey: keys.geminiKey,
      voiceName,
      text: cleanText,
    });
    if (liveAudio && liveAudio.pcmMono.length >= 2) {
      const wavForHttp = pcm16ToWavBuffer(liveAudio.pcmMono, liveAudio.sampleRate).toString('base64');
      return {
        audioBase64: wavForHttp,
        audioMime: 'audio/wav',
        sampleRate: liveAudio.sampleRate,
        pcmMono: liveAudio.pcmMono,
        ttsUsed: params.ttsDriver,
        voiceUsed: voiceName,
        ...(fallbackReason ? { fallbackReason } : {}),
      };
    }
  }

  return {
    sampleRate: 24000,
    ttsUsed: params.ttsDriver,
    voiceUsed: params.voiceName,
    fallbackReason: fallbackReason || 'Speech synthesis is currently unavailable.',
  };
}

export async function synthesizeAgentSpeechStream(params: {
  ttsDriver: TtsDriver;
  voiceName: string;
  languageCode: string;
  text: string;
  credentials?: Record<string, string>;
  onPcmChunk: (pcm: Buffer, sampleRate: number) => void;
  isCancelled?: () => boolean;
}): Promise<{
  sampleRate: number;
  pcmMono?: Buffer;
  ttsUsed: TtsDriver;
  voiceUsed: string;
}> {
  const keys = getEffectiveCredentials(params.credentials);
  const cleanText = params.text.trim().slice(0, 1500);
  if (!cleanText || params.isCancelled?.()) {
    return { sampleRate: 24000, ttsUsed: params.ttsDriver, voiceUsed: params.voiceName };
  }

  const isGeminiTtsPrimary =
    params.ttsDriver === 'gemini_38_tts' ||
    params.ttsDriver === 'gemini_38_flash_tts' ||
    (params.ttsDriver.startsWith('sarvam_') && !keys.sarvamKey) ||
    (params.ttsDriver.startsWith('murf_') && !keys.murfKey) ||
    (params.ttsDriver.startsWith('elevenlabs_') && !keys.elevenlabsKey) ||
    (params.ttsDriver === 'cartesia_sonic2' && !keys.cartesiaKey) ||
    (params.ttsDriver === 'deepgram_aura2' && !keys.deepgramKey) ||
    (params.ttsDriver === 'openai_gpt4o_mini_tts' && !keys.openaiKey) ||
    (params.ttsDriver === 'azure_neural_tts' && !keys.azureSpeechKey);

  if (isGeminiTtsPrimary && keys.geminiKey) {
    const validGeminiIds = new Set(GEMINI_PRESET_VOICES.map((v) => v.id));
    const voiceName = validGeminiIds.has(params.voiceName) ? params.voiceName : 'Kore';
    const rawCandidates =
      params.ttsDriver === 'gemini_38_flash_tts'
        ? ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts']
        : ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'];
    const orderedCandidates = rawCandidates.filter((m) => !isTtsModelInCooldown(m));
    const candidatesToTry = orderedCandidates.length > 0 ? orderedCandidates : rawCandidates;

    for (const geminiTtsModel of candidatesToTry) {
      if (params.isCancelled?.()) break;
      const collected: Buffer[] = [];
      let detectedSampleRate = 24000;
      try {
        const responseStream = await withTimeout(
          getGeminiTtsClient(keys.geminiKey).models.generateContentStream({
            model: geminiTtsModel,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: cleanText,
                    speechMetadata: { style: 'Calm, warm, natural conversational advisor' },
                  },
                ],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
            },
          }),
          6000,
          `tts_stream_init_${geminiTtsModel}`
        );

        let checkedHeader = false;
        let oddRemainder: Buffer | null = null;
        for await (const chunk of responseStream) {
          if (params.isCancelled?.()) break;
          for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
            const b64 = part.inlineData?.data;
            if (!b64) continue;
            let pcm: Buffer = Buffer.from(b64, 'base64');
            if (!checkedHeader) {
              checkedHeader = true;
              const rateMatch = (part.inlineData?.mimeType || '').match(/rate=(\d+)/i);
              if (rateMatch) {
                const parsedRate = Number(rateMatch[1]);
                if (parsedRate >= 8000 && parsedRate <= 48000) detectedSampleRate = parsedRate;
              }
              if (
                pcm.length >= 44 &&
                pcm.toString('ascii', 0, 4) === 'RIFF' &&
                pcm.toString('ascii', 8, 12) === 'WAVE'
              ) {
                const wavInfo = extractWavPcmInfo(pcm);
                pcm = wavInfo.pcmMono;
                detectedSampleRate = wavInfo.sampleRate;
              }
            }
            if (oddRemainder) {
              pcm = Buffer.concat([oddRemainder, pcm]);
              oddRemainder = null;
            }
            if (pcm.length % 2 !== 0) {
              oddRemainder = pcm.subarray(pcm.length - 1);
              pcm = pcm.subarray(0, pcm.length - 1);
            }
            if (pcm.length >= 2) {
              collected.push(pcm);
              params.onPcmChunk(pcm, detectedSampleRate);
            }
          }
        }

        if (collected.length > 0) {
          return {
            sampleRate: detectedSampleRate,
            pcmMono: Buffer.concat(collected),
            ttsUsed:
              geminiTtsModel === 'gemini-3.8-flash-tts' ? 'gemini_38_flash_tts' : 'gemini_38_tts',
            voiceUsed: voiceName,
          };
        }
      } catch (err) {
        noteTtsModelError(geminiTtsModel, err);
        console.warn(
          `Gemini streaming TTS (${geminiTtsModel}) failed:`,
          err instanceof Error ? err.message.slice(0, 180) : err
        );
        // Never duplicate audio if this stream already pushed partial PCM chunks
        if (collected.length > 0) {
          return {
            sampleRate: detectedSampleRate,
            pcmMono: Buffer.concat(collected),
            ttsUsed:
              geminiTtsModel === 'gemini-3.8-flash-tts' ? 'gemini_38_flash_tts' : 'gemini_38_tts',
            voiceUsed: voiceName,
          };
        }
      }
    }

    // Stream fallback via Gemini Live audio synthesis if both TTS streaming models were in cooldown or failed
    if (!params.isCancelled?.()) {
      const liveStreamed = await synthesizeViaGeminiLiveTts({
        apiKey: keys.geminiKey,
        voiceName,
        text: cleanText,
        isCancelled: params.isCancelled,
        onPcmChunk: params.onPcmChunk,
      });
      if (liveStreamed && liveStreamed.pcmMono.length >= 2) {
        return {
          sampleRate: liveStreamed.sampleRate,
          pcmMono: liveStreamed.pcmMono,
          ttsUsed: params.ttsDriver,
          voiceUsed: voiceName,
        };
      }
    }
  }

  if (params.isCancelled?.()) {
    return { sampleRate: 24000, ttsUsed: params.ttsDriver, voiceUsed: params.voiceName };
  }

  const unary = await synthesizeAgentSpeech(params);
  if (unary.pcmMono && unary.pcmMono.length > 0 && !params.isCancelled?.()) {
    const chunkSize = 16384;
    for (let offset = 0; offset < unary.pcmMono.length; offset += chunkSize) {
      if (params.isCancelled?.()) break;
      params.onPcmChunk(
        unary.pcmMono.subarray(offset, Math.min(unary.pcmMono.length, offset + chunkSize)),
        unary.sampleRate
      );
    }
  }
  return {
    sampleRate: unary.sampleRate,
    pcmMono: unary.pcmMono,
    ttsUsed: unary.ttsUsed,
    voiceUsed: unary.voiceUsed,
  };
}
