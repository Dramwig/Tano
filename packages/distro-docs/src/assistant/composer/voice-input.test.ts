// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, createApp, defineComponent, ref } from 'vue';
import type { AssistantTranscriptionRequest } from '@tano.page/protocol';
import {
  audioFileExtension,
  detectVoiceCapabilities,
  formatRecordingDuration,
  insertTranscriptAtCaret,
  useVoiceInput,
  useVoiceInputShortcuts,
  type VoiceInputController,
  type VoiceInputState,
} from './voice-input';
import type { ShortcutBinding } from '@tano.page/workbench/shell/navigation/shortcuts';

describe('voice input utilities', () => {
  it('inserts transcripts at caret with smart ASCII spacing and maxLength bounds', () => {
    expect(insertTranscriptAtCaret('Hello', 'world', 5, 5)).toEqual({ text: 'Hello world', caret: 11 });
    expect(insertTranscriptAtCaret('你好', '世界', 2, 2)).toEqual({ text: '你好世界', caret: 4 });
    expect(insertTranscriptAtCaret('Hello there', 'brave', 6, 11)).toEqual({ text: 'Hello brave', caret: 11 });
    expect(insertTranscriptAtCaret('abc', 'defghi', 3, 3, 6)).toEqual({ text: 'abc de', caret: 6 });
  });

  it('formats durations and file extensions', () => {
    expect(formatRecordingDuration(0)).toBe('0:00');
    expect(formatRecordingDuration(9_500)).toBe('0:09');
    expect(formatRecordingDuration(75_000)).toBe('1:15');
    expect(audioFileExtension('audio/webm;codecs=opus')).toBe('webm');
    expect(audioFileExtension('audio/mp4')).toBe('m4a');
    expect(audioFileExtension('audio/ogg')).toBe('ogg');
  });
});

describe('useVoiceInput controller', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function mountController(factory: () => VoiceInputController) {
    let controller!: VoiceInputController;
    const app = createApp(defineComponent({
      setup() {
        controller = factory();
        return () => null;
      },
    }));
    const root = document.createElement('div');
    app.mount(root);
    return { controller, unmount: () => app.unmount() };
  }

  it('releases a microphone granted after unmount and ignores calls from the retired controller', async () => {
    const stop = vi.fn(), start = vi.fn();
    let grant!: (value: MediaStream) => void;
    const getUserMedia = vi.fn(() => new Promise<MediaStream>(resolve => { grant = resolve; }));
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('MediaRecorder', class { start = start; });
    const { controller, unmount } = mountController(() => useVoiceInput({
      transcribe: vi.fn(), onTranscript: vi.fn(),
    }));
    const request = controller.start();
    unmount();
    grant({ getTracks: () => [{ stop }] } as unknown as MediaStream);
    await request;
    await controller.start();
    expect(stop).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(controller.state.value).toBe('idle');
  });

  it('keeps the next recording alive when cancelled requests or stop events arrive late', async () => {
    let reject!: (reason: Error) => void;
    const pending = new Promise<MediaStream>((_, fail) => { reject = fail; });
    const stop = vi.fn(), onError = vi.fn();
    const getUserMedia = vi.fn().mockReturnValueOnce(pending)
      .mockResolvedValue({ getTracks: () => [{ stop }] });
    const instances: Recorder[] = [];
    class Recorder {
      constructor() { instances.push(this); }
      onstop?: () => void;
      start() {}
      stop() {}
    }
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
    vi.stubGlobal('MediaRecorder', Recorder);
    const { controller, unmount } = mountController(() => useVoiceInput({
      transcribe: vi.fn(), onTranscript: vi.fn(), onError,
    }));
    try {
      const old = controller.start();
      const duplicate = controller.start();
      controller.cancel();
      await controller.start();
      reject(Error('late'));
      await Promise.all([old, duplicate]);
      expect(onError).not.toHaveBeenCalled();
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(controller.state.value).toBe('recording');
      const late = instances[0]!.onstop!;
      controller.cancel();
      expect(stop).toHaveBeenCalledOnce();
      await controller.start();
      late();
      expect(controller.state.value).toBe('recording');
      expect(stop).toHaveBeenCalledOnce();
    } finally { unmount(); }
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('ignores results and completion from a previous speech recognizer', async () => {
    const instances: Recognition[] = [];
    class Recognition {
      constructor() { instances.push(this); }
      onresult?: (event: unknown) => void;
      onend?: () => void;
      start() {}
      abort() {}
    }
    vi.stubGlobal('SpeechRecognition', Recognition);
    const onInterim = vi.fn();
    const { controller, unmount } = mountController(() => useVoiceInput({ onTranscript: vi.fn(), onInterim }));
    try {
      await controller.start();
      const { onresult, onend } = instances[0]!;
      controller.cancel();
      await controller.start();
      onresult!({ resultIndex: 0, results: [[{ transcript: '旧结果' }]] });
      onend!();
      expect(onInterim).not.toHaveBeenCalled();
      expect(controller.state.value).toBe('recording');
    } finally { unmount(); }
  });

  it('does not reset a new recording when a cancelled transcription completes', async () => {
    vi.stubGlobal('navigator', {
      mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) },
    });
    vi.stubGlobal('MediaRecorder', class {
      ondataavailable?: (event: { data: Blob }) => void;
      onstop?: () => void;
      start() {}
      stop() {
        this.ondataavailable?.({ data: new Blob(['fixture']) });
        this.onstop?.();
      }
    });
    let finish!: (text: string) => void;
    const transcribe = vi.fn((_input: AssistantTranscriptionRequest, _signal: AbortSignal) =>
      new Promise<string>(resolve => { finish = resolve; }));
    const onTranscript = vi.fn();
    const { controller, unmount } = mountController(() => useVoiceInput({ transcribe, onTranscript }));
    try {
      await controller.start();
      await controller.confirm();
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalledOnce());
      controller.cancel();
      expect(transcribe.mock.calls[0]![1].aborted).toBe(true);
      await controller.start();
      finish('前一段录音');
      await Promise.resolve();
      expect(onTranscript).not.toHaveBeenCalled();
      expect(controller.state.value).toBe('recording');
    } finally { unmount(); }
  });

  it('disposes the clock and waveform if speech recognition fails to start', async () => {
    vi.stubGlobal('SpeechRecognition', class {
      start() { throw Error('cannot start'); }
      abort() {}
    });
    const onError = vi.fn();
    const { controller, unmount } = mountController(() => useVoiceInput({ onTranscript: vi.fn(), onError }));
    vi.useFakeTimers();
    try {
      await controller.start();
      expect(controller.state.value).toBe('idle');
      expect(onError).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    } finally { unmount(); vi.useRealTimers(); }
  });

  it('records audio and transcribes via API when available', async () => {
    const stopTrack = vi.fn();
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })),
      },
    });
    class FakeMediaRecorder {
      static isTypeSupported = () => true;
      mimeType = 'audio/webm';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() {}
      stop() {
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);

    const onTranscript = vi.fn();
    const transcribe = vi.fn(async (_request: AssistantTranscriptionRequest, _signal: AbortSignal) => '整理一下今天的会议纪要');
    const { controller, unmount } = mountController(() =>
      useVoiceInput({
        canUseApi: () => true,
        transcribe,
        language: () => 'zh-CN',
        onTranscript,
      }),
    );

    expect(detectVoiceCapabilities(true).defaultMode).toBe('api');
    await controller.start();
    expect(controller.state.value).toBe('recording');
    expect(controller.mode.value).toBe('api');

    await controller.confirm();
    await vi.waitFor(() => expect(controller.state.value).toBe('idle'));
    expect(stopTrack).toHaveBeenCalled();
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(transcribe.mock.calls[0]![0]).toMatchObject({
      mimeType: 'audio/webm',
      fileName: 'voice.webm',
      language: 'zh',
    });
    expect(onTranscript).toHaveBeenCalledWith('整理一下今天的会议纪要');
    unmount();
  });

  it('falls back to Web Speech API when API transcription is unavailable', async () => {
    let instance!: FakeSpeechRecognition;
    class FakeSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((event: any) => void) | null = null;
      onerror: ((event: any) => void) | null = null;
      onend: (() => void) | null = null;
      constructor() { instance = this; }
      start() {}
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
    }
    vi.stubGlobal('SpeechRecognition', FakeSpeechRecognition);

    const onTranscript = vi.fn();
    const { controller, unmount } = mountController(() =>
      useVoiceInput({
        canUseApi: () => false,
        language: () => 'zh-CN',
        onTranscript,
      }),
    );

    expect(controller.supported.value).toBe(true);
    await controller.start();
    expect(controller.mode.value).toBe('speech');
    instance.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: '帮我润色这段话' } }],
    });
    expect(controller.interimText.value).toBe('帮我润色这段话');

    await controller.confirm();
    expect(controller.state.value).toBe('idle');
    expect(onTranscript).toHaveBeenCalledWith('帮我润色这段话');
    unmount();
  });

  it('streams periodic live API transcription while recording and commits final text on confirm', async () => {
    vi.useFakeTimers();
    const stopTrack = vi.fn();
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })),
      },
    });
    let recorder!: FakeMediaRecorder;
    class FakeMediaRecorder {
      static isTypeSupported = () => true;
      mimeType = 'audio/webm';
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor() { recorder = this; }
      start() {}
      stop() {
        this.ondataavailable?.({ data: new Blob([new Uint8Array([5, 6, 7, 8])], { type: 'audio/webm' }) });
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder);

    const onInterim = vi.fn();
    const onTranscript = vi.fn();
    let callCount = 0;
    const transcribe = vi.fn(async (_request: AssistantTranscriptionRequest, _signal: AbortSignal) => {
      callCount += 1;
      return callCount === 1 ? '帮我总结' : '帮我总结这篇文档';
    });
    const { controller, unmount } = mountController(() =>
      useVoiceInput({
        canUseApi: () => true,
        transcribe,
        language: () => 'zh-CN',
        liveTranscribeIntervalMs: 500,
        onInterim,
        onTranscript,
      }),
    );

    await controller.start();
    recorder.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' }) });
    await vi.advanceTimersByTimeAsync(550);
    expect(controller.interimText.value).toBe('帮我总结');
    expect(onInterim).toHaveBeenCalledWith('帮我总结');

    await controller.confirm();
    await vi.waitFor(() => expect(controller.state.value).toBe('idle'));
    expect(transcribe).toHaveBeenCalledTimes(2);
    expect(onTranscript).toHaveBeenCalledWith('帮我总结这篇文档');
    expect(controller.interimText.value).toBe('');
    unmount();
    vi.useRealTimers();
  });

  it('restarts Web Speech recognition if the browser stops spontaneously mid-recording', async () => {
    let instance!: FakeSpeechRecognition;
    const startSpy = vi.fn();
    class FakeSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: ((event: any) => void) | null = null;
      onerror: ((event: any) => void) | null = null;
      onend: (() => void) | null = null;
      constructor() { instance = this; }
      start() { startSpy(); }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
    }
    vi.stubGlobal('SpeechRecognition', FakeSpeechRecognition);

    const onInterim = vi.fn();
    const onTranscript = vi.fn();
    const { controller, unmount } = mountController(() =>
      useVoiceInput({
        canUseApi: () => false,
        language: () => 'zh-CN',
        onInterim,
        onTranscript,
      }),
    );

    await controller.start();
    expect(startSpy).toHaveBeenCalledTimes(1);
    instance.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: '第一句' } }],
    });
    expect(onInterim).toHaveBeenCalledWith('第一句');

    // Spontaneous end before confirm should restart and preserve accumulated text.
    instance.onend?.();
    expect(controller.state.value).toBe('recording');
    expect(startSpy).toHaveBeenCalledTimes(2);
    instance.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: '第二句' } }],
    });
    expect(controller.interimText.value).toBe('第一句第二句');

    await controller.confirm();
    expect(controller.state.value).toBe('idle');
    expect(onTranscript).toHaveBeenCalledWith('第一句第二句');
    unmount();
  });
});

describe('useVoiceInputShortcuts', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  function mountShortcuts(options?: { binding?: ShortcutBinding; supported?: boolean; canStart?: () => boolean }) {
    const state = ref<VoiceInputState>('idle');
    const binding = ref<ShortcutBinding>(options?.binding !== undefined ? options.binding : 'Mod+Shift+D');
    const supported = computed(() => options?.supported ?? true);
    const onStart = vi.fn(() => { state.value = 'recording'; });
    const confirm = vi.fn(async () => { state.value = 'idle'; });
    const onCancel = vi.fn(() => { state.value = 'idle'; });

    const app = createApp(defineComponent({
      setup() {
        useVoiceInputShortcuts({
          voice: { state, supported, confirm },
          binding: () => binding.value,
          canStart: () => options?.canStart?.() ?? true,
          onStart,
          onCancel,
        });
        return () => null;
      },
    }));
    const root = document.createElement('div');
    document.body.append(root);
    app.mount(root);
    return {
      state,
      binding,
      onStart,
      confirm,
      onCancel,
      unmount: () => {
        app.unmount();
        root.remove();
      },
    };
  }

  it('starts on shortcut, finishes on toggle shortcut or Enter, and cancels on Escape', () => {
    const harness = mountShortcuts();

    const startEvent = new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, shiftKey: true, cancelable: true, bubbles: true });
    window.dispatchEvent(startEvent);
    expect(startEvent.defaultPrevented).toBe(true);
    expect(harness.onStart).toHaveBeenCalledTimes(1);
    expect(harness.state.value).toBe('recording');

    // Toggle shortcut again confirms recording.
    const toggleConfirmEvent = new KeyboardEvent('keydown', { key: 'D', ctrlKey: true, shiftKey: true, cancelable: true, bubbles: true });
    window.dispatchEvent(toggleConfirmEvent);
    expect(toggleConfirmEvent.defaultPrevented).toBe(true);
    expect(harness.confirm).toHaveBeenCalledTimes(1);
    expect(harness.state.value).toBe('idle');

    // Start again, then confirm with Enter.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', metaKey: true, shiftKey: true, cancelable: true, bubbles: true }));
    expect(harness.state.value).toBe('recording');
    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true });
    window.dispatchEvent(enterEvent);
    expect(enterEvent.defaultPrevented).toBe(true);
    expect(harness.confirm).toHaveBeenCalledTimes(2);

    // Start again, then cancel with Escape (even while transcribing).
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, shiftKey: true, cancelable: true, bubbles: true }));
    harness.state.value = 'transcribing';
    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
    window.dispatchEvent(escEvent);
    expect(escEvent.defaultPrevented).toBe(true);
    expect(harness.onCancel).toHaveBeenCalledTimes(1);

    harness.unmount();
  });

  it('does not hijack Enter on cancel button, ignores shortcut recording UI, and honors cleared bindings', () => {
    const harness = mountShortcuts({ binding: 'Alt+V' });

    // Inside ShortcutSettings, Alt+V must not trigger voice input.
    const settingsBox = document.createElement('div');
    settingsBox.className = 'shortcut-settings';
    const recordBtn = document.createElement('button');
    settingsBox.append(recordBtn);
    document.body.append(settingsBox);
    const settingsEvent = new KeyboardEvent('keydown', { key: 'v', altKey: true, cancelable: true, bubbles: true });
    recordBtn.dispatchEvent(settingsEvent);
    expect(harness.onStart).not.toHaveBeenCalled();
    settingsBox.remove();

    // Outside settings, Alt+V starts recording.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', altKey: true, cancelable: true, bubbles: true }));
    expect(harness.onStart).toHaveBeenCalledTimes(1);

    // Pressing Enter while focused on cancel button lets the button cancel instead of confirming.
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'voice-input-cancel';
    document.body.append(cancelBtn);
    const cancelEnter = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true });
    cancelBtn.dispatchEvent(cancelEnter);
    expect(harness.confirm).not.toHaveBeenCalled();
    cancelBtn.remove();

    // Cleared binding does not start recording.
    harness.state.value = 'idle';
    harness.binding.value = null;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', altKey: true, cancelable: true, bubbles: true }));
    expect(harness.onStart).toHaveBeenCalledTimes(1);

    harness.unmount();
  });
});
