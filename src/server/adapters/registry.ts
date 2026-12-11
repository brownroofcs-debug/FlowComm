import { ClaritelAdapter } from './claritel.ts';
import { NativeVoicebotAdapter } from './native-voicebot.ts';
import { AurexionAdapter, CustomPartnerStubAdapter, VoxketAdapter } from './stubs.ts';
import { VoiceProviderAdapter } from './types.ts';

const ADAPTERS: Record<string, VoiceProviderAdapter> = {
  native_voicebot: new NativeVoicebotAdapter(),
  claritel: new ClaritelAdapter(),
  voxket: new VoxketAdapter(),
  aurexion: new AurexionAdapter(),
};

export function registerPartnerAdapter(code: string, displayName: string): VoiceProviderAdapter {
  const cleanCode = code.trim().toLowerCase();
  if (ADAPTERS[cleanCode]) return ADAPTERS[cleanCode];
  const stub = new CustomPartnerStubAdapter(cleanCode, displayName);
  ADAPTERS[cleanCode] = stub;
  return stub;
}

export function getVoiceAdapter(providerCode: string): VoiceProviderAdapter {
  return ADAPTERS[providerCode] || ADAPTERS.native_voicebot;
}

export function listRegisteredAdapters(): Array<{
  code: string;
  displayName: string;
  kind: 'native' | 'external';
}> {
  return Object.values(ADAPTERS).map((a) => ({
    code: a.code,
    displayName: a.displayName,
    kind: a.kind,
  }));
}
