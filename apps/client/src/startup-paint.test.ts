// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { nativeStartupPaint, startupPaint } from './startup-paint';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('gives a visible browser page a frame without treating elapsed time as a paint', async () => {
  vi.useFakeTimers();
  const painted = vi.fn();
  const ready = startupPaint().then(painted);
  vi.advanceTimersToNextFrame();
  await Promise.resolve();
  expect(painted).not.toHaveBeenCalled();
  vi.advanceTimersToNextFrame();
  await ready;
  expect(painted).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('does not wait for animation frames in a hidden page', async () => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(123);
  await startupPaint();
  expect(window.requestAnimationFrame).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('continues when a visible page becomes hidden before its frame arrives', async () => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(123);
  const cancel = vi.spyOn(window, 'cancelAnimationFrame');
  const ready = startupPaint();
  visibility.mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  await ready;
  expect(cancel).toHaveBeenCalledWith(123);
  expect(vi.getTimerCount()).toBe(0);
});

it('unblocks after a bounded fallback if animation frames stall on a visible page', async () => {
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(456);
  const cancel = vi.spyOn(window, 'cancelAnimationFrame');
  const painted = vi.fn();
  const ready = startupPaint().then(painted);
  vi.advanceTimersByTime(500);
  await Promise.resolve();
  expect(painted).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  await ready;
  expect(painted).toHaveBeenCalledOnce();
  expect(cancel).toHaveBeenCalledWith(456);
  expect(vi.getTimerCount()).toBe(0);
});

function observeNativePaint() {
  vi.useFakeTimers();
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT');
  vi.stubGlobal('performance', { getEntriesByName: () => [] });
  const disconnect = vi.fn();
  let report!: (name: string) => void;
  vi.stubGlobal('PerformanceObserver', class {
    static supportedEntryTypes = ['paint'];
    disconnect = disconnect;
    observe() {}
    constructor(callback: (list: { getEntriesByName: (key: string) => unknown[] }) => void) {
      report = name => callback({ getEntriesByName: key => name === key ? [{}] : [] });
    }
  });
  const reveal = vi.fn();
  const ready = nativeStartupPaint().then(reveal);
  return { ready, reveal, report, disconnect };
}

it('waits for content rather than only a background paint before revealing WebView2', async () => {
  const { ready, reveal, report } = observeNativePaint();
  report('first-paint');
  vi.advanceTimersToNextFrame();
  await Promise.resolve();
  expect(reveal).not.toHaveBeenCalled();
  report('first-contentful-paint');
  vi.advanceTimersToNextFrame();
  await ready;
  expect(reveal).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds the native paint wait if the hidden controller suspends painting', async () => {
  const { ready, disconnect } = observeNativePaint();
  vi.advanceTimersByTime(300);
  await ready;
  expect(disconnect).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
