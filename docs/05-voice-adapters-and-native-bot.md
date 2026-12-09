# Voice Adapters, Native Voicebot & Add-a-Provider Guide

## Unified Interface (`src/server/adapters/types.ts`)
Every voice provider implements `VoiceProviderAdapter`:
- `createAgent`, `updateAgent`, `listAgents`
- `pushLeadBatch`
- `startCampaign`, `pauseCampaign`, `stopCampaign`
- `fetchCalls`, `fetchRecording`, `fetchTranscript`
- `handleWebhook`, `startWebCall`, `sendMessage`, `checkHealth`

## Native Voicebot Modular Drivers (`src/server/adapters/native-voicebot.ts`)
Per-project drivers are configured in **Platform Admin -> Partners & Native Engine**:
- **STT**: `gemini_transcribe`, `sarvam_saarika`, `openai_whisper`
- **LLM**: `gemini_4_hydrogen`, `gemini_4_live`, `openai_gpt4o_mini`
- **TTS**: `gemini_38_tts`, `sarvam_bulbul`, `murf_studio`

## Add a New Voice Provider in < 1 Day
1. Create `src/server/adapters/<provider>.ts` implementing `VoiceProviderAdapter`.
2. Map all upstream errors to safe exceptions without exposing provider names to tenant callers.
3. Verify webhook authenticity using `crypto.timingSafeEqual` inside `handleWebhook()`.
4. Register the new adapter in `src/server/adapters/registry.ts`.
5. Insert a row in `voice_providers` (or seed via Super Admin) and assign a tenant via `Platform Admin -> Partners`.
