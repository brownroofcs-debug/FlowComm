import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import {
  AdapterContext,
  HealthCheckResult,
  NativeEngineProfile,
  NormalizedAgent,
  NormalizedAgentInput,
  NormalizedCallRecord,
  NormalizedCampaignInput,
  NormalizedLeadInput,
  NormalizedWebhookEvent,
  VoiceProviderAdapter,
  WebCallTurnResult,
} from './types.ts';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

export class NativeVoicebotAdapter implements VoiceProviderAdapter {
  readonly code = 'native_voicebot';
  readonly displayName = 'Flow Comm Native Voicebot';
  readonly kind = 'native' as const;

  private resolveProfile(
    ctx: AdapterContext,
    override?: Partial<NativeEngineProfile>
  ): NativeEngineProfile {
    const cfg = (ctx.engineConfig || {}) as Partial<NativeEngineProfile>;
    return {
      sttDriver: override?.sttDriver || cfg.sttDriver || 'gemini_transcribe',
      llmDriver: override?.llmDriver || cfg.llmDriver || 'gemini_4_hydrogen',
      ttsDriver: override?.ttsDriver || cfg.ttsDriver || 'gemini_38_tts',
      telephonyDriver: override?.telephonyDriver || cfg.telephonyDriver || 'webrtc',
      voiceName: override?.voiceName || cfg.voiceName || 'Kore',
      languageCode: override?.languageCode || cfg.languageCode || 'en-IN',
    };
  }

  async createAgent(_ctx: AdapterContext, input: NormalizedAgentInput): Promise<NormalizedAgent> {
    return {
      externalAgentRef: `nv_agent_${crypto.randomBytes(6).toString('hex')}`,
      name: input.name,
      voiceLabel: input.voiceLabel,
      language: input.language,
      firstMessage: input.firstMessage,
      promptText: input.promptText,
      status: 'active',
    };
  }

  async updateAgent(
    _ctx: AdapterContext,
    externalAgentRef: string,
    input: Partial<NormalizedAgentInput>
  ): Promise<NormalizedAgent> {
    return {
      externalAgentRef,
      name: input.name || 'Updated Voice Agent',
      voiceLabel: input.voiceLabel || 'Kore',
      language: input.language || 'en-IN / hi-IN',
      firstMessage: input.firstMessage || 'Hello, calling from our team.',
      promptText: input.promptText || '',
      status: 'active',
    };
  }

  async listAgents(_ctx: AdapterContext): Promise<NormalizedAgent[]> {
    return [];
  }

  async pushLeadBatch(
    _ctx: AdapterContext,
    _campaignId: number,
    leads: NormalizedLeadInput[]
  ): Promise<{ accepted: number; batchRef: string }> {
    return {
      accepted: leads.length,
      batchRef: `nv_batch_${crypto.randomBytes(5).toString('hex')}`,
    };
  }

  async startCampaign(_ctx: AdapterContext, _campaign: NormalizedCampaignInput) {
    return { started: true };
  }

  async pauseCampaign(_ctx: AdapterContext, _campaignId: number) {
    return { paused: true };
  }

  async stopCampaign(_ctx: AdapterContext, _campaignId: number) {
    return { stopped: true };
  }

  async fetchCalls(_ctx: AdapterContext, _sinceIso: string): Promise<NormalizedCallRecord[]> {
    return [];
  }

  async fetchRecording(_ctx: AdapterContext, _externalCallRef: string) {
    return null;
  }

  async fetchTranscript(_ctx: AdapterContext, _externalCallRef: string) {
    return [];
  }

  async handleWebhook(
    _ctx: AdapterContext,
    rawBody: string
  ): Promise<NormalizedWebhookEvent> {
    const parsed = JSON.parse(rawBody || '{}');
    return {
      eventType: parsed.eventType || 'call.completed',
      externalCallRef: parsed.externalCallRef || `nv_call_${Date.now()}`,
      status: parsed.status || 'completed',
      durationSec: Number(parsed.durationSec || 0),
      transcript: Array.isArray(parsed.transcript) ? parsed.transcript : [],
      extractedVars: parsed.extractedVars || {},
    };
  }

  async startWebCall(
    ctx: AdapterContext,
    params: {
      systemPrompt: string;
      firstMessage: string;
      history: Array<{ role: 'user' | 'assistant'; text: string }>;
      userMessage: string;
      engineProfile?: Partial<NativeEngineProfile>;
    }
  ): Promise<WebCallTurnResult> {
    const profile = this.resolveProfile(ctx, params.engineProfile);
    let replyText = '';

    // Route LLM turn based on project's selected LLM driver (supports Gemini & OpenAI driver slots)
    if (profile.llmDriver === 'openai_gpt4o_mini' && (ctx.credentials.openaiApiKey || process.env.OPENAI_API_KEY)) {
      const apiKey = ctx.credentials.openaiApiKey || process.env.OPENAI_API_KEY;
      const resp = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            { role: 'system', content: `${params.systemPrompt}\nKeep voice replies concise (2-3 natural spoken sentences).` },
            ...params.history.map((m) => ({ role: m.role, content: m.text })),
            { role: 'user', content: params.userMessage },
          ],
        }),
      });
      if (resp.ok) {
        const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
        replyText = json.choices?.[0]?.message?.content?.trim() || '';
      }
    }

    if (!replyText) {
      if (!process.env.GEMINI_API_KEY) {
        replyText =
          'Thank you for confirming. Our specialist will follow up with the requested details shortly.';
      } else {
        const transcriptContext = params.history
          .map((h) => `${h.role === 'assistant' ? 'Agent' : 'Customer'}: ${h.text}`)
          .join('\n');
        const contents = `Conversation so far:\n${transcriptContext || `Agent: ${params.firstMessage}`}\nCustomer: ${params.userMessage}\n\nRespond naturally as the voice agent in 1-3 crisp spoken sentences.`;
        const systemInstruction = `${params.systemPrompt}\nStay strictly in character as a polite enterprise voice agent. Do not output markdown, bullet lists, or stage directions.`;

        for (const modelName of ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const) {
          try {
            const response = await ai.models.generateContent({
              model: modelName,
              contents,
              config: { systemInstruction },
            });
            const text = response.text?.trim();
            if (text) {
              replyText = text;
              break;
            }
          } catch {
            // Try next fallback model or graceful response below
          }
        }

        if (!replyText) {
          replyText =
            'Thank you for sharing that. I have noted your request and our team will assist you right away.';
        }
      }
    }

    // Synthesize TTS audio using configured TTS driver (Gemini TTS active by default; Sarvam & Murf supported via configured API keys)
    let audioBase64: string | undefined;
    let audioMime: string | undefined;

    if (profile.ttsDriver === 'sarvam_bulbul' && (ctx.credentials.sarvamApiKey || process.env.SARVAM_API_KEY)) {
      try {
        const sarvamKey = ctx.credentials.sarvamApiKey || process.env.SARVAM_API_KEY || '';
        const sarvamResp = await fetch('https://api.sarvam.ai/text-to-speech', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'api-subscription-key': sarvamKey,
          },
          body: JSON.stringify({
            inputs: [replyText],
            target_language_code: profile.languageCode || 'hi-IN',
            speaker: 'anushka',
            model: 'bulbul:v2',
          }),
        });
        if (sarvamResp.ok) {
          const data = (await sarvamResp.json()) as { audios?: string[] };
          if (data.audios?.[0]) {
            audioBase64 = data.audios[0];
            audioMime = 'audio/wav';
          }
        }
      } catch {
        // Fallback to Gemini TTS below
      }
    } else if (profile.ttsDriver === 'murf_studio' && (ctx.credentials.murfApiKey || process.env.MURF_API_KEY)) {
      try {
        const murfKey = ctx.credentials.murfApiKey || process.env.MURF_API_KEY || '';
        const murfResp = await fetch('https://api.murf.ai/v1/speech/generate', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'api-key': murfKey,
          },
          body: JSON.stringify({
            text: replyText,
            voiceId: 'en-IN-aarav',
            format: 'WAV',
          }),
        });
        if (murfResp.ok) {
          const data = (await murfResp.json()) as { encodedAudio?: string };
          if (data.encodedAudio) {
            audioBase64 = data.encodedAudio;
            audioMime = 'audio/wav';
          }
        }
      } catch {
        // Fallback to Gemini TTS below
      }
    }

    if (!audioBase64 && process.env.GEMINI_API_KEY) {
      try {
        const voiceName = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'].includes(profile.voiceName)
          ? profile.voiceName
          : 'Kore';
        const ttsResp = await ttsAi.models.generateContent({
          model: 'gemini-3.8-flash-lite-tts',
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: replyText,
                  speechMetadata: { style: 'Calm, clear, polite Indian enterprise advisor' },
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
        });
        const inlineData = ttsResp.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (inlineData) {
          audioBase64 = inlineData;
          audioMime = 'audio/wav';
        }
      } catch {
        // Text reply still succeeds gracefully
      }
    }

    return {
      replyText,
      audioBase64,
      audioMime,
      engineSummary: `STT=${profile.sttDriver} | LLM=${profile.llmDriver} | TTS=${profile.ttsDriver}`,
    };
  }

  async sendMessage(
    _ctx: AdapterContext,
    params: { channel: 'whatsapp' | 'sms'; phoneE164: string; body: string; idempotencyKey: string }
  ) {
    return {
      sent: true,
      messageRef: `nv_msg_${params.channel}_${crypto.randomBytes(5).toString('hex')}`,
    };
  }

  async checkHealth(ctx: AdapterContext): Promise<HealthCheckResult> {
    const start = Date.now();
    const profile = this.resolveProfile(ctx);
    const hasGemini = Boolean(process.env.GEMINI_API_KEY);
    return {
      ok: hasGemini,
      mode: hasGemini ? 'live' : 'sandbox',
      latencyMs: Date.now() - start,
      capabilities: ['createAgent', 'startCampaign', 'pauseCampaign', 'stopCampaign', 'startWebCall', 'tts', 'stt'],
      details: `Active pipeline: STT(${profile.sttDriver}), LLM(${profile.llmDriver}), TTS(${profile.ttsDriver}), Transport(${profile.telephonyDriver})`,
    };
  }
}
