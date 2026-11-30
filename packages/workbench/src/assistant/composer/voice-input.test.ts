// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent } from 'vue';
import type { AssistantTranscriptionRequest } from '@tano/protocol';
import {
  audioFileExtension,
  detectVoiceCapabilities,
  formatRecordingDuration,
  insertTranscriptAtCaret,
  useVoiceInput,
  type VoiceInputController,
} from './voice-input';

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
});
