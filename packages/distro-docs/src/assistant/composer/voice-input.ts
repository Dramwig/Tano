import { computed, onBeforeUnmount, onMounted, ref, type ComputedRef, type Ref } from 'vue';
import { isElement } from '@tano.page/editor/dom-realm';
import type { AssistantTranscriptionRequest } from '@tano.page/protocol';
import {
  shortcutBindingFromEvent,
  shortcutKeys,
  type ShortcutBinding,
} from '@tano.page/workbench/shell/navigation/shortcuts';

export type VoiceInputState = 'idle' | 'requesting' | 'recording' | 'transcribing';
export type VoiceInputMode = 'api' | 'speech';
export type VoiceTranscribeFn = (
  request: AssistantTranscriptionRequest,
  signal: AbortSignal,
) => Promise<string>;

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0?: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionErrorEventLike {
  error: string;
}
interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

const DEFAULT_BAR_COUNT = 32;
const IDLE_LEVEL = 0.14;
const DEFAULT_LIVE_TRANSCRIBE_INTERVAL_MS = 2000;
const LIVE_AUDIO_ACTIVITY_RMS = 0.008;
const MAX_LIVE_TRANSCRIBE_BYTES = 4 * 1024 * 1024;

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  const scope = globalThis as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
}

export function canRecordMediaAudio(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined'
  );
}

export function preferredAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return 'audio/webm';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find(type => MediaRecorder.isTypeSupported(type)) ?? 'audio/webm';
}

export function audioFileExtension(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('wav')) return 'wav';
  return 'webm';
}

export function formatRecordingDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function insertTranscriptAtCaret(
  current: string,
  transcript: string,
  selectionStart?: number | null,
  selectionEnd?: number | null,
  maxLength?: number,
): { text: string; caret: number } {
  const piece = transcript.trim();
  if (!piece) {
    const pos = selectionEnd ?? selectionStart ?? current.length;
    return { text: current, caret: Math.min(pos, current.length) };
  }
  const start = Math.max(0, Math.min(selectionStart ?? current.length, current.length));
  const end = Math.max(start, Math.min(selectionEnd ?? start, current.length));
  const before = current.slice(0, start);
  const after = current.slice(end);
  const needsLeadingSpace = before.length > 0 && /[A-Za-z0-9]$/.test(before) && /^[A-Za-z0-9]/.test(piece);
  const needsTrailingSpace = after.length > 0 && /[A-Za-z0-9]$/.test(piece) && /^[A-Za-z0-9]/.test(after);
  let insertion = `${needsLeadingSpace ? ' ' : ''}${piece}${needsTrailingSpace ? ' ' : ''}`;
  if (maxLength !== undefined) {
    const budget = Math.max(0, maxLength - (before.length + after.length));
    insertion = insertion.slice(0, budget);
  }
  const text = before + insertion + after;
  const caret = before.length + insertion.length;
  return { text, caret };
}

export function detectVoiceCapabilities(hasApiTranscribe: boolean): {
  supported: boolean;
  apiAvailable: boolean;
  speechAvailable: boolean;
  defaultMode: VoiceInputMode | null;
} {
  const apiAvailable = hasApiTranscribe && canRecordMediaAudio();
  const speechAvailable = !!getSpeechRecognitionCtor();
  const defaultMode: VoiceInputMode | null = apiAvailable ? 'api' : speechAvailable ? 'speech' : null;
  return {
    supported: defaultMode !== null,
    apiAvailable,
    speechAvailable,
    defaultMode,
  };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function normalizeLanguageCode(locale?: string): string | undefined {
  if (!locale) return undefined;
  const trimmed = locale.trim();
  if (!trimmed) return undefined;
  return trimmed.split(/[-_]/)[0]?.toLowerCase() || undefined;
}

function formatMicError(reason: unknown): string {
  const name = (reason as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return '未授予麦克风权限，请在系统或浏览器设置中允许麦克风访问';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '未检测到可用的麦克风设备';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风正被其他应用占用，无法开始录音';
  }
  return reason instanceof Error ? reason.message : String(reason);
}

export interface UseVoiceInputOptions {
  canUseApi?: () => boolean;
  transcribe?: VoiceTranscribeFn;
  language?: () => string | undefined;
  onInterim?: (text: string) => void;
  onTranscript: (text: string) => void;
  onError?: (message: string) => void;
  barCount?: number;
  /** Interval in ms for periodic live API transcription while recording (0 disables). */
  liveTranscribeIntervalMs?: number;
}

export interface VoiceInputController {
  state: Ref<VoiceInputState>;
  mode: Ref<VoiceInputMode | null>;
  supported: ComputedRef<boolean>;
  elapsedMs: Ref<number>;
  levels: Ref<number[]>;
  interimText: Ref<string>;
  error: Ref<string>;
  start: () => Promise<void>;
  confirm: () => Promise<void>;
  cancel: () => void;
  dispose: () => void;
}

export function useVoiceInput(options: UseVoiceInputOptions): VoiceInputController {
  const barCount = options.barCount ?? DEFAULT_BAR_COUNT;
  const liveIntervalMs = options.liveTranscribeIntervalMs ?? DEFAULT_LIVE_TRANSCRIBE_INTERVAL_MS;
  const state = ref<VoiceInputState>('idle');
  const mode = ref<VoiceInputMode | null>(null);
  const elapsedMs = ref(0);
  const levels = ref<number[]>(Array.from({ length: barCount }, () => IDLE_LEVEL));
  const interimText = ref('');
  const error = ref('');

  const supported = computed(() => {
    const hasApi = !!(options.transcribe && (options.canUseApi ? options.canUseApi() : true));
    return detectVoiceCapabilities(hasApi).supported;
  });

  let disposed = false;
  let pendingMic: symbol | undefined;
  let mediaStream: MediaStream | undefined;
  let mediaRecorder: MediaRecorder | undefined;
  let audioChunks: Blob[] = [];
  let audioContext: AudioContext | undefined;
  let analyser: AnalyserNode | undefined;
  let sampleTimer: ReturnType<typeof setInterval> | undefined;
  let clockTimer: ReturnType<typeof setInterval> | undefined;
  let startedAt = 0;
  let transcribeAbort: AbortController | undefined;
  let liveTimer: ReturnType<typeof setInterval> | undefined;
  let liveAbort: AbortController | undefined;
  let liveInFlight = false;
  let liveDisabled = false;
  let liveErrorCount = 0;
  let lastLiveChunkCount = 0;
  let peakRmsSinceLastLive = 0;
  let recordedMimeType = 'audio/webm';
  let recognition: SpeechRecognitionLike | undefined;
  let speechFinalText = '';
  let speechConfirming = false;
  let speechCancelling = false;
  let speechFatalError = false;
  let recordAction: 'confirm' | 'cancel' | null = null;

  function reportError(message: string) {
    error.value = message;
    options.onError?.(message);
  }

  function resetLevels() {
    levels.value = Array.from({ length: barCount }, () => IDLE_LEVEL);
  }

  function stopTimers() {
    if (sampleTimer !== undefined) {
      clearInterval(sampleTimer);
      sampleTimer = undefined;
    }
    if (clockTimer !== undefined) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  }

  function stopLiveApiTranscriber() {
    if (liveTimer !== undefined) {
      clearInterval(liveTimer);
      liveTimer = undefined;
    }
    liveAbort?.abort();
    liveAbort = undefined;
    liveInFlight = false;
  }

  function stopTracks(stream: MediaStream) {
    for (const track of stream.getTracks()) {
      try { track.stop(); } catch { /* release the remaining tracks */ }
    }
  }

  function releaseMedia() {
    stopLiveApiTranscriber();
    stopTimers();
    if (mediaStream) {
      stopTracks(mediaStream);
      mediaStream = undefined;
    }
    if (audioContext) {
      void audioContext.close().catch(() => {});
      audioContext = undefined;
    }
    analyser = undefined;
    mediaRecorder = undefined;
    audioChunks = [];
  }

  function startClock() {
    startedAt = Date.now();
    elapsedMs.value = 0;
    clockTimer = setInterval(() => {
      elapsedMs.value = Date.now() - startedAt;
    }, 200);
  }

  function startWaveformSampler(liveAnalyser?: AnalyserNode) {
    resetLevels();
    const data = liveAnalyser ? new Uint8Array(liveAnalyser.fftSize) : undefined;
    let phase = 0;
    sampleTimer = setInterval(() => {
      let amplitude = IDLE_LEVEL;
      if (liveAnalyser && data) {
        liveAnalyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const centered = (data[i]! - 128) / 128;
          sum += centered * centered;
        }
        const rms = Math.sqrt(sum / data.length);
        if (rms > peakRmsSinceLastLive) peakRmsSinceLastLive = rms;
        amplitude = Math.max(IDLE_LEVEL, Math.min(1, rms * 3.4));
      } else {
        phase += 0.55;
        amplitude = Math.max(IDLE_LEVEL, Math.min(0.85, 0.28 + Math.abs(Math.sin(phase)) * 0.42));
      }
      levels.value = [...levels.value.slice(1), amplitude];
    }, 70);
  }

  async function runLiveApiTranscription() {
    if (
      state.value !== 'recording' ||
      mode.value !== 'api' ||
      !options.transcribe ||
      liveInFlight ||
      liveDisabled
    ) {
      return;
    }
    const chunkCount = audioChunks.length;
    if (chunkCount <= lastLiveChunkCount) return;
    if (analyser && peakRmsSinceLastLive < LIVE_AUDIO_ACTIVITY_RMS) return;

    const mimeType = mediaRecorder?.mimeType || recordedMimeType || 'audio/webm';
    const blob = new Blob(audioChunks, { type: mimeType });
    if (!blob.size || blob.size > MAX_LIVE_TRANSCRIBE_BYTES) return;

    liveInFlight = true;
    const abort = new AbortController();
    liveAbort = abort;
    const consumedRms = peakRmsSinceLastLive;
    peakRmsSinceLastLive = 0;
    try {
      const audioBase64 = await blobToBase64(blob);
      if (abort.signal.aborted || state.value !== 'recording') return;
      const text = await options.transcribe(
        {
          audioBase64,
          mimeType,
          fileName: `voice.${audioFileExtension(mimeType)}`,
          language: normalizeLanguageCode(options.language?.()),
        },
        abort.signal,
      );
      if (abort.signal.aborted || state.value !== 'recording') return;
      lastLiveChunkCount = chunkCount;
      liveErrorCount = 0;
      const trimmed = text.trim();
      if (trimmed) {
        interimText.value = trimmed;
        options.onInterim?.(trimmed);
      }
    } catch (reason) {
      if (abort.signal.aborted) return;
      peakRmsSinceLastLive = Math.max(peakRmsSinceLastLive, consumedRms);
      liveErrorCount += 1;
      const message = reason instanceof Error ? reason.message : String(reason);
      if (
        liveErrorCount >= 2 ||
        /\b(401|403|404|405|501)\b|不支持|无权|密钥无效/.test(message)
      ) {
        liveDisabled = true;
      }
    } finally {
      if (liveAbort === abort) {
        liveAbort = undefined;
        liveInFlight = false;
      }
    }
  }

  function startApiRecording(stream: MediaStream) {
    mediaStream = stream;
    const mimeType = preferredAudioMimeType();
    recordedMimeType = mimeType;
    audioChunks = [];
    recordAction = null;
    liveDisabled = false;
    liveErrorCount = 0;
    lastLiveChunkCount = 0;
    peakRmsSinceLastLive = 0;
    try {
      const AudioCtx = (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
        ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        audioContext = new AudioCtx();
        const source = audioContext.createMediaStreamSource(stream);
        analyser = audioContext.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
      }
    } catch {
      /* AudioContext is optional for visual waveform; recording still works without it. */
    }
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    mediaRecorder = recorder;
    recorder.ondataavailable = event => {
      if (mediaRecorder !== recorder) return;
      if (event.data && event.data.size > 0) audioChunks.push(event.data);
    };
    recorder.onstop = () => {
      if (mediaRecorder !== recorder) return;
      const action = recordAction;
      const recordedMime = recorder.mimeType || mimeType || 'audio/webm';
      const chunks = [...audioChunks];
      releaseMedia();
      if (action !== 'confirm') {
        state.value = 'idle';
        mode.value = null;
        elapsedMs.value = 0;
        interimText.value = '';
        resetLevels();
        return;
      }
      const blob = new Blob(chunks, { type: recordedMime });
      if (!blob.size) {
        state.value = 'idle';
        mode.value = null;
        interimText.value = '';
        reportError('未录到有效语音，请重试');
        return;
      }
      void transcribeRecordedBlob(blob, recordedMime);
    };
    recorder.start(150);
    mode.value = 'api';
    state.value = 'recording';
    interimText.value = '';
    error.value = '';
    startClock();
    startWaveformSampler(analyser);
    if (liveIntervalMs > 0 && options.transcribe) {
      liveTimer = setInterval(() => {
        void runLiveApiTranscription();
      }, liveIntervalMs);
    }
  }

  async function transcribeRecordedBlob(blob: Blob, mimeType: string) {
    if (!options.transcribe) {
      state.value = 'idle';
      mode.value = null;
      return;
    }
    state.value = 'transcribing';
    const abort = new AbortController();
    transcribeAbort = abort;
    try {
      const audioBase64 = await blobToBase64(blob);
      abort.signal.throwIfAborted();
      const text = await options.transcribe(
        {
          audioBase64,
          mimeType,
          fileName: `voice.${audioFileExtension(mimeType)}`,
          language: normalizeLanguageCode(options.language?.()),
        },
        abort.signal,
      );
      if (abort.signal.aborted) return;
      const trimmed = text.trim() || interimText.value.trim();
      if (trimmed) options.onTranscript(trimmed);
      else reportError('未识别到有效语音内容');
    } catch (reason) {
      if (!abort.signal.aborted) {
        const fallback = interimText.value.trim();
        if (fallback) {
          options.onTranscript(fallback);
        } else {
          reportError(reason instanceof Error ? reason.message : String(reason));
        }
      }
    } finally {
      if (transcribeAbort === abort) {
        transcribeAbort = undefined;
        state.value = 'idle';
        mode.value = null;
        elapsedMs.value = 0;
        interimText.value = '';
        resetLevels();
      }
    }
  }

  function startSpeechRecognition() {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      reportError('当前环境不支持麦克风录音或语音识别');
      return;
    }
    const instance = new Ctor();
    recognition = instance;
    speechFinalText = '';
    speechConfirming = false;
    speechCancelling = false;
    speechFatalError = false;
    instance.continuous = true;
    instance.interimResults = true;
    instance.lang = options.language?.() || 'zh-CN';
    instance.onresult = event => {
      if (recognition !== instance || speechCancelling) return;
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript ?? '';
        if (result?.isFinal) speechFinalText += transcript;
        else interim += transcript;
      }
      const combined = (speechFinalText + interim).trim();
      interimText.value = combined;
      options.onInterim?.(combined);
    };
    instance.onerror = event => {
      if (recognition !== instance || speechCancelling || event.error === 'aborted') return;
      if (event.error !== 'no-speech') speechFatalError = true;
      const message =
        event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? '未授予麦克风权限，请在系统或浏览器设置中允许麦克风访问'
          : event.error === 'no-speech'
            ? '未检测到语音，请重试'
            : event.error === 'network'
              ? '浏览器语音识别服务不可用，请检查网络或配置 API 模型连接'
              : `语音识别失败（${event.error}）`;
      reportError(message);
    };
    instance.onend = () => {
      if (recognition !== instance) return;
      if (!speechConfirming && !speechCancelling && !speechFatalError && state.value === 'recording') {
        speechFinalText = (interimText.value || speechFinalText).trim();
        try {
          instance.start();
          return;
        } catch {
          /* Fall through to clean up if the browser refuses to restart recognition. */
        }
      }
      stopTimers();
      const shouldCommit = speechConfirming && !speechCancelling;
      const text = (interimText.value || speechFinalText).trim();
      recognition = undefined;
      speechConfirming = false;
      speechCancelling = false;
      speechFatalError = false;
      state.value = 'idle';
      mode.value = null;
      elapsedMs.value = 0;
      interimText.value = '';
      resetLevels();
      if (shouldCommit && text) options.onTranscript(text);
    };
    mode.value = 'speech';
    state.value = 'recording';
    interimText.value = '';
    error.value = '';
    startClock();
    startWaveformSampler();
    try { instance.start(); }
    catch (reason) {
      cancel();
      reportError(formatMicError(reason));
    }
  }

  async function start() {
    if (disposed || state.value !== 'idle') return;
    error.value = '';
    const hasApi = !!(options.transcribe && (options.canUseApi ? options.canUseApi() : true));
    const caps = detectVoiceCapabilities(hasApi);
    if (!caps.supported) {
      reportError('当前环境不支持麦克风录音或语音识别');
      return;
    }
    if (caps.apiAvailable) {
      // A browser prompt can resolve after cancellation or a later recording.
      const request = Symbol();
      pendingMic = request;
      state.value = 'requesting';
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (pendingMic !== request) {
          stopTracks(stream);
          return;
        }
        startApiRecording(stream);
      } catch (reason) {
        if (pendingMic !== request) return;
        releaseMedia();
        state.value = 'idle';
        mode.value = null;
        reportError(formatMicError(reason));
      } finally {
        if (pendingMic === request) pendingMic = undefined;
      }
      return;
    }
    startSpeechRecognition();
  }

  async function confirm() {
    if (state.value !== 'recording') return;
    if (mode.value === 'api' && mediaRecorder) {
      stopLiveApiTranscriber();
      recordAction = 'confirm';
      try { mediaRecorder.stop(); } catch { releaseMedia(); state.value = 'idle'; mode.value = null; interimText.value = ''; }
      return;
    }
    if (mode.value === 'speech' && recognition) {
      speechConfirming = true;
      try { recognition.stop(); } catch { /* onend will clean up */ }
    }
  }

  function cancel() {
    pendingMic = undefined;
    if (state.value === 'requesting') {
      state.value = 'idle';
      return;
    }
    if (state.value === 'transcribing') {
      transcribeAbort?.abort();
      transcribeAbort = undefined;
      state.value = 'idle';
      mode.value = null;
      elapsedMs.value = 0;
      interimText.value = '';
      resetLevels();
      return;
    }
    if (state.value === 'recording') {
      if (mode.value === 'api' && mediaRecorder) {
        stopLiveApiTranscriber();
        recordAction = 'cancel';
        try { mediaRecorder.stop(); } catch { /* already stopped */ }
        releaseMedia();
        state.value = 'idle';
        mode.value = null;
        elapsedMs.value = 0;
        interimText.value = '';
        resetLevels();
        return;
      }
      if (mode.value === 'speech' && recognition) {
        speechCancelling = true;
        try { recognition.abort(); } catch { /* ignore */ }
        stopTimers();
        recognition = undefined;
        state.value = 'idle';
        mode.value = null;
        elapsedMs.value = 0;
        interimText.value = '';
        resetLevels();
      }
    }
  }

  function dispose() {
    disposed = true;
    cancel();
    releaseMedia();
  }

  onBeforeUnmount(dispose);

  return {
    state,
    mode,
    supported,
    elapsedMs,
    levels,
    interimText,
    error,
    start,
    confirm,
    cancel,
    dispose,
  };
}

const VOICE_SHORTCUT_TARGET_BLOCKER_SELECTOR =
  '.shortcut-settings, .settings-dialog, .command-palette, .modal, .search-modal, .modal-backdrop, dialog[open], [aria-modal="true"]';
const VOICE_SHORTCUT_MODAL_SELECTOR =
  '.settings-backdrop, .command-palette, .modal, .search-modal, .modal-backdrop, dialog[open], [aria-modal="true"]';

export interface UseVoiceInputShortcutsOptions {
  targetWindow?: Window;
  targetDocument?: Document;
  voice: Pick<VoiceInputController, 'state' | 'supported' | 'confirm'>;
  binding: () => ShortcutBinding;
  canStart: (event: KeyboardEvent) => boolean;
  onStart: () => void;
  onCancel: () => void;
}

export function useVoiceInputShortcuts(options: UseVoiceInputShortcutsOptions) {
  function isPlainKey(event: KeyboardEvent, key: string): boolean {
    return event.key === key && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return;

    const keys = shortcutKeys(options.binding());
    const pressed = shortcutBindingFromEvent(event);
    const isVoiceShortcut = !!pressed && keys.includes(pressed);
    const currentState = options.voice.state.value;

    if (currentState === 'recording') {
      if (isPlainKey(event, 'Escape')) {
        event.preventDefault();
        event.stopPropagation();
        options.onCancel();
        return;
      }
      if (isVoiceShortcut) {
        event.preventDefault();
        event.stopPropagation();
        void options.voice.confirm();
        return;
      }
      if (isPlainKey(event, 'Enter')) {
        if (isElement(event.target) && event.target.closest('.voice-input-cancel, .chat-voice-cancel')) return;
        event.preventDefault();
        event.stopPropagation();
        void options.voice.confirm();
        return;
      }
      return;
    }

    if (currentState === 'transcribing' || currentState === 'requesting') {
      if (isPlainKey(event, 'Escape')) {
        event.preventDefault();
        event.stopPropagation();
        options.onCancel();
        return;
      }
      if (isVoiceShortcut) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    if (!isVoiceShortcut || !options.voice.supported.value) return;
    const doc = options.targetDocument ?? options.targetWindow?.document ?? (typeof document !== 'undefined' ? document : undefined);
    if (isElement(event.target) && event.target.closest(VOICE_SHORTCUT_TARGET_BLOCKER_SELECTOR)) return;
    if (doc?.querySelector(VOICE_SHORTCUT_MODAL_SELECTOR)) return;
    if (!options.canStart(event)) return;

    event.preventDefault();
    event.stopPropagation();
    options.onStart();
  }

  onMounted(() => {
    const win = options.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
    win?.addEventListener('keydown', handleKeydown, true);
  });

  onBeforeUnmount(() => {
    const win = options.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
    win?.removeEventListener('keydown', handleKeydown, true);
  });
}
