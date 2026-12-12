import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Lock,
  Mic,
  MicOff,
  Moon,
  PhoneCall,
  PhoneOff,
  RotateCcw,
  Star,
  Sun,
  Volume2,
} from 'lucide-react';
import { BrandMark } from '../components/BrandMark.tsx';
import { isSafeMediaUrl, TenantThemeConfig } from '../context/AuthContext.tsx';

interface PublicSharePayload {
  status: 'active' | 'revoked' | 'expired' | 'limit_reached';
  theme: TenantThemeConfig;
  agent: {
    name: string;
    voiceLabel: string;
    language: string;
    firstMessage: string;
  };
  link: {
    label: string;
    requiresPasscode: boolean;
    maxCalls: number | null;
    usedCalls: number;
    remainingCalls: number | null;
    expiresAt: string | null;
  };
}

interface TranscriptBubble {
  id: string;
  speaker: 'agent' | 'customer';
  text: string;
  atSec: number;
}

type CallStage = 'ready' | 'connecting' | 'live' | 'ended';

function darkenHex(hex: string, factor = 0.85): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return '#312E81';
  const r = Math.max(0, Math.floor(parseInt(clean.slice(0, 2), 16) * factor));
  const g = Math.max(0, Math.floor(parseInt(clean.slice(2, 4), 16) * factor));
  const b = Math.max(0, Math.floor(parseInt(clean.slice(4, 6), 16) * factor));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function downsampleTo16k(input: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === 16000 || sourceRate <= 0) return input;
  const ratio = sourceRate / 16000;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const result = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
      count++;
    }
    result[i] = count > 0 ? sum / count : input[start] || 0;
  }
  return result;
}

function float32ToPcm16Base64(samples: Float32Array): string {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const sampleCount = Math.floor(len / 2);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const floats = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    floats[i] = view.getInt16(i * 2, true) / 32768;
  }
  return floats;
}

function formatTimer(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const PublicVoiceTestView: React.FC<{ shareToken: string }> = ({ shareToken }) => {
  const [loading, setLoading] = useState(true);
  const [notFoundError, setNotFoundError] = useState<string | null>(null);
  const [payload, setPayload] = useState<PublicSharePayload | null>(null);
  const [darkMode, setDarkMode] = useState(false);

  // Passcode verification state
  const [passcodeInput, setPasscodeInput] = useState('');
  const [verifyingPasscode, setVerifyingPasscode] = useState(false);
  const [passcodeError, setPasscodeError] = useState<string | null>(null);
  const [unlockToken, setUnlockToken] = useState<string | null>(null);

  // Voice call & live transcript state
  const [testerName, setTesterName] = useState('');
  const [callStage, setCallStage] = useState<CallStage>('ready');
  const [callId, setCallId] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [muted, setMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [agentSpeaking, setAgentSpeaking] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<TranscriptBubble[]>([]);

  // Post-call feedback state
  const [rating, setRating] = useState<number>(0);
  const [feedbackComment, setFeedbackComment] = useState('');
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const [feedbackSubmitted, setFeedbackSubmitted] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  // Mutable refs for audio pipeline callbacks
  const wsRef = useRef<WebSocket | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const mutedRef = useRef<boolean>(false);
  const callStartedAtRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  useEffect(() => {
    let active = true;
    const loadShare = async () => {
      setLoading(true);
      setNotFoundError(null);
      try {
        const res = await fetch(`/api/public/share/${encodeURIComponent(shareToken)}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (active) setNotFoundError(data.error || 'This shareable voice test link is unavailable.');
          return;
        }
        if (active) {
          const typed = data as PublicSharePayload;
          setPayload(typed);
          if (typed.theme?.defaultMode === 'dark') {
            setDarkMode(true);
          }
        }
      } catch {
        if (active) setNotFoundError('Unable to load voice test workspace right now.');
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadShare();
    return () => {
      active = false;
    };
  }, [shareToken]);

  // Apply tenant white-label CSS tokens, title, and favicon dynamically
  useEffect(() => {
    if (!payload) return;
    const root = document.documentElement;
    const t = payload.theme;
    const primary = darkMode ? t.darkPrimaryColor || '#6366F1' : t.primaryColor || '#3730A3';
    const accent = darkMode ? t.darkAccentColor || '#14B8A6' : t.accentColor || '#0D9488';

    root.style.setProperty('--brand-primary', primary);
    root.style.setProperty('--brand-primary-hover', darkenHex(primary));
    root.style.setProperty('--brand-accent', accent);
    document.title = `${payload.agent.name} — ${t.productName || 'Voice Test'}`;

    if (isSafeMediaUrl(t.faviconUrl || '')) {
      let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
      }
      link.href = t.faviconUrl;
    }
  }, [payload, darkMode]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [transcript]);

  const stopAudioAndSocket = useCallback((notifyServerEnd = false) => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }

    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already stopped sources
      }
    }
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // Ignore
    }

    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {
        // Ignore
      }
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }

    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }

    if (inputAudioCtxRef.current) {
      void inputAudioCtxRef.current.close().catch(() => {});
      inputAudioCtxRef.current = null;
    }

    if (outputAudioCtxRef.current) {
      void outputAudioCtxRef.current.close().catch(() => {});
      outputAudioCtxRef.current = null;
    }

    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      try {
        if (notifyServerEnd && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'end_call' }));
        }
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // Ignore
      }
    }

    setAgentSpeaking(false);
    setMicLevel(0);
  }, []);

  useEffect(() => {
    return () => {
      stopAudioAndSocket(false);
    };
  }, [stopAudioAndSocket]);

  const appendTranscriptDelta = useCallback((speaker: 'agent' | 'customer', delta: string) => {
    if (!delta) return;
    const atSec = Math.max(0, Math.round((Date.now() - callStartedAtRef.current) / 1000));
    setTranscript((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.speaker === speaker) {
        const updated = [...prev];
        updated[updated.length - 1] = { ...last, text: `${last.text}${delta}` };
        return updated;
      }
      return [
        ...prev,
        {
          id: `${speaker}_${Date.now()}_${prev.length}`,
          speaker,
          text: delta.trimStart(),
          atSec,
        },
      ];
    });
  }, []);

  const scheduleAgentAudio = useCallback((base64Data: string, mimeType?: string) => {
    const outCtx = outputAudioCtxRef.current;
    if (!outCtx) return;
    if (outCtx.state === 'suspended') {
      void outCtx.resume().catch(() => {});
    }

    let sampleRate = 24000;
    const rateMatch = mimeType?.match(/rate=(\d+)/i);
    if (rateMatch) {
      const parsedRate = Number(rateMatch[1]);
      if (parsedRate >= 8000 && parsedRate <= 48000) sampleRate = parsedRate;
    }

    const floats = base64Pcm16ToFloat32(base64Data);
    if (floats.length === 0) return;

    const audioBuffer = outCtx.createBuffer(1, floats.length, sampleRate);
    audioBuffer.getChannelData(0).set(floats);

    const src = outCtx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(outCtx.destination);

    const leadMargin = nextStartTimeRef.current <= outCtx.currentTime + 0.004 ? 0.032 : 0;
    const startAt = Math.max(outCtx.currentTime + leadMargin, nextStartTimeRef.current);
    activeSourcesRef.current.add(src);
    setAgentSpeaking(true);

    src.onended = () => {
      activeSourcesRef.current.delete(src);
      if (activeSourcesRef.current.size === 0) {
        setAgentSpeaking(false);
      }
    };

    src.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration;
  }, []);

  const handlePasscodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcodeInput.trim()) return;
    setVerifyingPasscode(true);
    setPasscodeError(null);
    try {
      const res = await fetch(`/api/public/share/${encodeURIComponent(shareToken)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: passcodeInput }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPasscodeError(data.error || 'Incorrect passcode.');
        return;
      }
      setUnlockToken(data.unlockToken);
    } catch {
      setPasscodeError('Unable to verify passcode right now.');
    } finally {
      setVerifyingPasscode(false);
    }
  };

  const handleStartCall = async () => {
    if (!payload) return;
    setCallError(null);
    setCallStage('connecting');
    setTranscript([]);
    setElapsedSec(0);
    setRating(0);
    setFeedbackComment('');
    setFeedbackSubmitted(false);
    setFeedbackError(null);
    setMuted(false);

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Your browser does not support live microphone access.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;

      const inputCtx = new AudioContext({ sampleRate: 16000 });
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      await inputCtx.resume();
      await outputCtx.resume();
      inputAudioCtxRef.current = inputCtx;
      outputAudioCtxRef.current = outputCtx;
      nextStartTimeRef.current = 0;

      const sessionRes = await fetch(`/api/public/share/${encodeURIComponent(shareToken)}/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(unlockToken ? { unlockToken } : {}),
          ...(testerName.trim() ? { testerName: testerName.trim() } : {}),
        }),
      });
      const sessionData = await sessionRes.json().catch(() => ({}));
      if (!sessionRes.ok) {
        throw new Error(sessionData.error || 'Unable to start voice test session.');
      }

      setCallId(sessionData.callId);
      setPayload((prev) =>
        prev
          ? {
              ...prev,
              link: {
                ...prev.link,
                usedCalls: sessionData.usedCalls ?? prev.link.usedCalls + 1,
                remainingCalls:
                  sessionData.remainingCalls !== undefined
                    ? sessionData.remainingCalls
                    : prev.link.remainingCalls,
              },
            }
          : prev
      );

      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${wsProtocol}//${window.location.host}/ws/share-test?ticket=${encodeURIComponent(
        sessionData.wsTicket
      )}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            type?: string;
            data?: string;
            mimeType?: string;
            text?: string;
            lang?: string;
            message?: string;
          };

          if (msg.type === 'ready') {
            setCallStage('live');
            callStartedAtRef.current = Date.now();
            timerRef.current = window.setInterval(() => {
              setElapsedSec(Math.floor((Date.now() - callStartedAtRef.current) / 1000));
            }, 1000);
          } else if (msg.type === 'audio' && msg.data) {
            scheduleAgentAudio(msg.data, msg.mimeType);
          } else if (msg.type === 'tts_fallback' && msg.text) {
            try {
              if ('speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined') {
                const utter = new SpeechSynthesisUtterance(msg.text);
                if (msg.lang) utter.lang = msg.lang;
                utter.onstart = () => setAgentSpeaking(true);
                utter.onend = () => {
                  if (activeSourcesRef.current.size === 0) setAgentSpeaking(false);
                };
                window.speechSynthesis.speak(utter);
              }
            } catch {
              // Ignore browser SpeechSynthesis errors
            }
          } else if (msg.type === 'input_transcript' && msg.text) {
            appendTranscriptDelta('customer', msg.text);
          } else if (msg.type === 'output_transcript' && msg.text) {
            appendTranscriptDelta('agent', msg.text);
          } else if (msg.type === 'interrupted') {
            for (const src of activeSourcesRef.current) {
              try {
                src.stop();
                src.disconnect();
              } catch {
                // Ignore
              }
            }
            activeSourcesRef.current.clear();
            nextStartTimeRef.current = 0;
            try {
              window.speechSynthesis?.cancel();
            } catch {
              // Ignore
            }
            setAgentSpeaking(false);
          } else if (msg.type === 'error') {
            setCallError(msg.message || 'Voice stream error.');
            stopAudioAndSocket(false);
            setCallStage('ended');
          } else if (msg.type === 'ended') {
            stopAudioAndSocket(false);
            setCallStage('ended');
          }
        } catch {
          // Ignore invalid JSON frames
        }
      };

      ws.onerror = () => {
        setCallError('Live voice connection interrupted.');
        stopAudioAndSocket(false);
        setCallStage('ended');
      };

      ws.onclose = () => {
        if (wsRef.current === ws) {
          stopAudioAndSocket(false);
          setCallStage((curr) => (curr === 'live' || curr === 'connecting' ? 'ended' : curr));
        }
      };

      // Wire 16 kHz microphone PCM capture once AudioContext & WebSocket exist
      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(1024, 1, 1);
      processorRef.current = processor;
      source.connect(processor);
      processor.connect(inputCtx.destination);

      processor.onaudioprocess = (ev) => {
        const channel = ev.inputBuffer.getChannelData(0);
        let sumSq = 0;
        for (let i = 0; i < channel.length; i++) {
          sumSq += channel[i] * channel[i];
        }
        const rms = Math.sqrt(sumSq / Math.max(1, channel.length));
        setMicLevel(mutedRef.current ? 0 : Math.min(1, rms * 6));

        if (mutedRef.current) return;
        const activeWs = wsRef.current;
        if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;

        const downsampled = downsampleTo16k(channel, inputCtx.sampleRate);
        const base64Audio = float32ToPcm16Base64(downsampled);
        activeWs.send(JSON.stringify({ type: 'audio', data: base64Audio }));
      };
    } catch (err) {
      stopAudioAndSocket(false);
      setCallStage('ready');
      const message =
        err instanceof Error
          ? err.name === 'NotAllowedError'
            ? 'Microphone permission was denied. Please allow microphone access to start a voice call.'
            : err.message
          : 'Unable to start voice call.';
      setCallError(message);
    }
  };

  const handleEndCall = () => {
    stopAudioAndSocket(true);
    setCallStage('ended');
  };

  const handleSubmitFeedback = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!callId) return;
    setSubmittingFeedback(true);
    setFeedbackError(null);
    try {
      const res = await fetch(
        `/api/public/share/${encodeURIComponent(shareToken)}/calls/${callId}/feedback`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(testerName.trim() ? { testerName: testerName.trim() } : {}),
            ...(rating > 0 ? { rating } : {}),
            ...(feedbackComment.trim() ? { comment: feedbackComment.trim() } : {}),
          }),
        }
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || 'Could not save feedback.');
      }
      setFeedbackSubmitted(true);
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : 'Could not save feedback.');
    } finally {
      setSubmittingFeedback(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg-canvas)] text-xs text-[var(--text-secondary)]">
        Loading shared voice test room...
      </div>
    );
  }

  if (notFoundError || !payload) {
    return (
      <div className="min-h-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <header className="flex items-center justify-between gap-8 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-3.5">
          <BrandMark title="Voice Test Room" />
          <div />
          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
          >
            {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            <span>{darkMode ? 'Light' : 'Dark'}</span>
          </button>
        </header>
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-md rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center space-y-2">
            <h1 className="text-base font-semibold text-[var(--text-primary)]">
              Voice Test Link Unavailable
            </h1>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {notFoundError || 'This test link does not exist or is no longer active.'}
            </p>
          </div>
        </main>
      </div>
    );
  }

  const brandTitle = payload.theme.productName || 'Flow Comm';
  const safeLogoUrl = isSafeMediaUrl(payload.theme.logoUrl || '') ? payload.theme.logoUrl : '';
  const needsPasscode = payload.link.requiresPasscode && !unlockToken;
  const isBlockedStatus = payload.status !== 'active';
  const canStartAnother =
    payload.link.remainingCalls === null || payload.link.remainingCalls > 0;

  const waveformHeights = [0.45, 0.75, 1, 0.8, 0.55].map((mult, idx) => {
    if (callStage !== 'live') return 8;
    const base = agentSpeaking ? 16 + ((idx * 7) % 14) : Math.max(8, Math.round(micLevel * 34 * mult));
    return Math.min(36, base);
  });

  return (
    <div className="min-h-screen flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Three-Zone Top Bar Contract */}
      <header className="flex items-center justify-between gap-8 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-3.5">
        <div className="min-w-0 shrink-0">
          {safeLogoUrl ? (
            <div className="flex items-center gap-2.5">
              <img
                src={safeLogoUrl}
                alt={brandTitle}
                referrerPolicy="no-referrer"
                className="h-7 w-7 rounded object-contain shrink-0"
              />
              <span className="text-sm font-semibold text-[var(--text-primary)] whitespace-nowrap shrink-0">
                {brandTitle}
              </span>
            </div>
          ) : (
            <BrandMark title={brandTitle} />
          )}
        </div>

        <div className="hidden sm:flex items-center gap-2 text-xs text-[var(--text-secondary)] truncate">
          <span className="truncate font-medium text-[var(--text-primary)]">{payload.agent.name}</span>
          <span aria-hidden="true">·</span>
          <span className="whitespace-nowrap">
            {callStage === 'live' ? (
              <span className="font-mono tabular-nums">{formatTimer(elapsedSec)}</span>
            ) : (
              'Interactive Voice Preview'
            )}
          </span>
        </div>

        <button
          type="button"
          onClick={() => setDarkMode((d) => !d)}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap shrink-0"
        >
          {darkMode ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          <span>{darkMode ? 'Light' : 'Dark'}</span>
        </button>
      </header>

      <main className="flex-1 mx-auto w-full max-w-5xl px-6 py-8 flex flex-col justify-center">
        {isBlockedStatus ? (
          <div className="mx-auto w-full max-w-md rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center space-y-2.5">
            <h1 className="text-base font-semibold text-[var(--text-primary)]">
              {payload.status === 'expired'
                ? 'Test Link Expired'
                : payload.status === 'limit_reached'
                ? 'Test Call Limit Reached'
                : 'Test Link Revoked'}
            </h1>
            <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
              {payload.status === 'expired'
                ? 'The scheduled testing window for this link has closed. Request a fresh link from your contact.'
                : payload.status === 'limit_reached'
                ? 'All allotted test calls on this shareable link have been used.'
                : 'This shareable link was revoked by the workspace administrator.'}
            </p>
          </div>
        ) : needsPasscode ? (
          <form
            onSubmit={(e) => void handlePasscodeSubmit(e)}
            className="mx-auto w-full max-w-md rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                <Lock className="h-4 w-4" style={{ color: 'var(--brand-primary)' }} />
                <span>Passcode Required</span>
              </div>
              <p className="text-xs text-[var(--text-secondary)]">
                Enter the access passcode shared with you to unlock voice testing for{' '}
                <span className="font-medium text-[var(--text-primary)]">{payload.agent.name}</span>.
              </p>
            </div>

            {passcodeError && (
              <div
                className="rounded-md px-3 py-2 text-xs font-medium"
                style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
              >
                {passcodeError}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                Access Passcode
              </label>
              <input
                type="password"
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                placeholder="Enter passcode"
                autoFocus
                className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-sm text-[var(--text-primary)]"
              />
            </div>

            <button
              type="submit"
              disabled={verifyingPasscode || !passcodeInput.trim()}
              className="w-full rounded-md px-4 py-2.5 text-xs font-medium text-white disabled:opacity-50 whitespace-nowrap"
              style={{ backgroundColor: 'var(--brand-primary)' }}
            >
              {verifyingPasscode ? 'Verifying...' : 'Unlock Voice Test'}
            </button>
          </form>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-stretch">
            {/* Left Stage: Hands-Free Voice Control & Visualizer */}
            <section className="lg:col-span-5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 flex flex-col justify-between space-y-6">
              <div className="space-y-3">
                <div className="text-xs text-[var(--text-secondary)]">
                  {payload.link.label}
                </div>
                <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] text-balance">
                  {payload.agent.name}
                </h1>
                <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                  <span>{payload.agent.voiceLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>{payload.agent.language}</span>
                  {payload.link.remainingCalls !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {payload.link.remainingCalls} test{' '}
                        {payload.link.remainingCalls === 1 ? 'call' : 'calls'} left
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Real-time Audio Waveform Stage */}
              <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-5 py-7 flex flex-col items-center justify-center space-y-4">
                <div className="flex items-center justify-center gap-2 h-10" aria-hidden="true">
                  {waveformHeights.map((h, i) => (
                    <span
                      key={i}
                      className="w-1.5 rounded-full transition-all duration-100"
                      style={{
                        height: `${h}px`,
                        backgroundColor:
                          callStage === 'live'
                            ? agentSpeaking
                              ? 'var(--brand-accent)'
                              : 'var(--brand-primary)'
                            : 'var(--border-subtle)',
                      }}
                    />
                  ))}
                </div>

                <div className="text-center space-y-1">
                  <div className="text-xs font-medium text-[var(--text-primary)]">
                    {callStage === 'ready' && 'Ready for hands-free voice call'}
                    {callStage === 'connecting' && 'Connecting microphone and voice session...'}
                    {callStage === 'live' &&
                      (muted
                        ? 'Microphone muted'
                        : agentSpeaking
                        ? 'Agent speaking (speak anytime to interrupt)'
                        : 'Listening hands-free...')}
                    {callStage === 'ended' && 'Voice test call completed'}
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-[var(--text-secondary)]">
                    {callStage === 'live' || callStage === 'ended'
                      ? `Duration ${formatTimer(elapsedSec)}`
                      : 'Microphone required for live voice'}
                  </div>
                </div>
              </div>

              {callError && (
                <div
                  className="rounded-md px-3.5 py-2.5 text-xs font-medium"
                  style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}
                >
                  {callError}
                </div>
              )}

              {/* Call Controls / Optional Tester Info */}
              {callStage === 'ready' && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                      Your Name (optional)
                    </label>
                    <input
                      value={testerName}
                      onChange={(e) => setTesterName(e.target.value)}
                      placeholder="e.g. Priya Sharma"
                      maxLength={80}
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={!canStartAnother}
                    onClick={() => void handleStartCall()}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-md px-4 py-2.5 text-xs font-medium text-white disabled:opacity-50 whitespace-nowrap"
                    style={{ backgroundColor: 'var(--brand-primary)' }}
                  >
                    <PhoneCall className="h-4 w-4" />
                    <span>{canStartAnother ? 'Start Voice Call' : 'Call Limit Reached'}</span>
                  </button>
                </div>
              )}

              {(callStage === 'connecting' || callStage === 'live') && (
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={callStage !== 'live'}
                    onClick={() => setMuted((m) => !m)}
                    className="inline-flex items-center justify-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 py-2.5 text-xs font-medium text-[var(--text-primary)] disabled:opacity-50 whitespace-nowrap"
                  >
                    {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                    <span>{muted ? 'Unmute Mic' : 'Mute Mic'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleEndCall}
                    className="inline-flex items-center justify-center gap-2 rounded-md px-4 py-2.5 text-xs font-medium text-white whitespace-nowrap"
                    style={{ backgroundColor: 'var(--status-danger-text)' }}
                  >
                    <PhoneOff className="h-4 w-4" />
                    <span>End Call</span>
                  </button>
                </div>
              )}

              {callStage === 'ended' && (
                <div className="space-y-4 border-t border-[var(--border-subtle)] pt-4">
                  <div className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--status-success-text)' }}>
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>Test transcript saved (non-billable test log)</span>
                  </div>

                  {!feedbackSubmitted ? (
                    <form onSubmit={(e) => void handleSubmitFeedback(e)} className="space-y-3">
                      <div className="text-xs font-medium text-[var(--text-primary)]">
                        Optional Call Feedback
                      </div>
                      <div className="flex items-center gap-1.5">
                        {[1, 2, 3, 4, 5].map((score) => (
                          <button
                            key={score}
                            type="button"
                            onClick={() => setRating(score)}
                            aria-label={`Rate ${score} out of 5`}
                            className="inline-flex items-center justify-center h-9 w-9 rounded-md border border-[var(--border-subtle)] transition-colors"
                            style={{
                              backgroundColor: rating >= score ? 'var(--bg-subtle)' : 'transparent',
                              color: rating >= score ? 'var(--brand-primary)' : 'var(--text-secondary)',
                            }}
                          >
                            <Star
                              className="h-4 w-4"
                              fill={rating >= score ? 'currentColor' : 'none'}
                            />
                          </button>
                        ))}
                      </div>
                      <textarea
                        rows={2}
                        value={feedbackComment}
                        onChange={(e) => setFeedbackComment(e.target.value)}
                        placeholder="Share quick feedback on voice clarity, tone, or accuracy..."
                        maxLength={600}
                        className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--text-primary)]"
                      />
                      {feedbackError && (
                        <div className="text-xs" style={{ color: 'var(--status-danger-text)' }}>
                          {feedbackError}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          disabled={submittingFeedback || (rating === 0 && !feedbackComment.trim())}
                          className="rounded-md px-3.5 py-2 text-xs font-medium text-white disabled:opacity-50 whitespace-nowrap"
                          style={{ backgroundColor: 'var(--brand-primary)' }}
                        >
                          {submittingFeedback ? 'Saving...' : 'Submit Feedback'}
                        </button>
                        {canStartAnother && (
                          <button
                            type="button"
                            onClick={() => void handleStartCall()}
                            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>Start New Call</span>
                          </button>
                        )}
                      </div>
                    </form>
                  ) : (
                    <div className="space-y-3">
                      <div className="text-xs text-[var(--text-secondary)]">
                        Thank you. Your feedback has been attached to this test call record.
                      </div>
                      {canStartAnother && (
                        <button
                          type="button"
                          onClick={() => void handleStartCall()}
                          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] whitespace-nowrap"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          <span>Start Another Call</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Right Panel: Live Streaming Transcript */}
            <section className="lg:col-span-7 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 flex flex-col justify-between space-y-4">
              <div className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-3">
                <div className="flex items-center gap-2">
                  <Volume2 className="h-4 w-4" style={{ color: 'var(--brand-accent)' }} />
                  <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                    Live Call Transcript
                  </h2>
                </div>
                <span className="text-[11px] text-[var(--text-secondary)] whitespace-nowrap">
                  Non-billable preview
                </span>
              </div>

              <div className="flex-1 min-h-[300px] max-h-[420px] overflow-y-auto space-y-3 pr-1">
                {transcript.length === 0 ? (
                  <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center px-4 space-y-2">
                    <div className="text-xs font-medium text-[var(--text-primary)]">
                      Opening Greeting
                    </div>
                    <p className="max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                      &ldquo;{payload.agent.firstMessage}&rdquo;
                    </p>
                    <p className="pt-2 text-[11px] text-[var(--text-secondary)]">
                      Press Start Voice Call to speak directly with the agent. Both sides of the conversation stream here live.
                    </p>
                  </div>
                ) : (
                  transcript.map((item) => (
                    <div
                      key={item.id}
                      className={`flex flex-col ${
                        item.speaker === 'customer' ? 'items-end' : 'items-start'
                      } space-y-1`}
                    >
                      <div className="text-[11px] text-[var(--text-secondary)]">
                        {item.speaker === 'customer'
                          ? testerName.trim() || 'You'
                          : payload.agent.name}{' '}
                        · <span className="font-mono tabular-nums">{formatTimer(item.atSec)}</span>
                      </div>
                      <div
                        className={`max-w-[85%] rounded-md px-3.5 py-2.5 text-xs leading-relaxed ${
                          item.speaker === 'customer'
                            ? 'text-white'
                            : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
                        }`}
                        style={
                          item.speaker === 'customer'
                            ? { backgroundColor: 'var(--brand-primary)' }
                            : undefined
                        }
                      >
                        {item.text}
                      </div>
                    </div>
                  ))
                )}
                <div ref={transcriptEndRef} />
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
};
