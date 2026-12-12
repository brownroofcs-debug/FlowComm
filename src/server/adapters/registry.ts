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
  const existing = ADAPTERS[cleanCode];
  if (existing) {
    if (existing instanceof CustomPartnerStubAdapter && displayName.trim()) {
      const updated = new CustomPartnerStubAdapter(cleanCode, displayName.trim());
      ADAPTERS[cleanCode] = updated;
      return updated;
    }
    return existing;
  }
  const stub = new CustomPartnerStubAdapter(cleanCode, displayName.trim() || cleanCode);
  ADAPTERS[cleanCode] = stub;
  return stub;
}

export function unregisterPartnerAdapter(code: string): void {
  const cleanCode = code.trim().toLowerCase();
  if (cleanCode === 'native_voicebot') return;
  delete ADAPTERS[cleanCode];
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
