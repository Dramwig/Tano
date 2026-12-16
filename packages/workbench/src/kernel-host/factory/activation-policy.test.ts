// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { afterEditorPaint } from './activation-policy';

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('waits for editor DOM and schedules one module per idle callback, skipping cancelled work', async () => {
  const turns: Array<() => void> = [];
  vi.stubGlobal('requestIdleCallback', (run: () => void) => turns.push(run));
  const cancelled = new AbortController();
  const task = vi.fn();
  afterEditorPaint(new AbortController().signal, task);
  afterEditorPaint(cancelled.signal, task);
  expect(turns).toHaveLength(0);
  const editor = document.createElement('div');
  editor.className = 'cm-content';
  document.body.append(editor);
  await Promise.resolve();
  expect(turns).toHaveLength(1);
  expect(task).not.toHaveBeenCalled();
  turns.shift()!();
  expect(task).toHaveBeenCalledOnce();
  cancelled.abort();
  turns.shift()!();
  expect(task).toHaveBeenCalledOnce();
});

it('allows non-editor workspaces to progress with bounded timers', () => {
  vi.useFakeTimers();
  vi.stubGlobal('requestIdleCallback', undefined);
  const task = vi.fn();
  afterEditorPaint(new AbortController().signal, task);
  vi.advanceTimersByTime(2999);
  expect(task).not.toHaveBeenCalled();
  vi.advanceTimersByTime(100);
  expect(task).toHaveBeenCalledOnce();
});
