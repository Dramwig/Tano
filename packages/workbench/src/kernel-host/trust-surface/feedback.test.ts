// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { presentTrustedDecision } from './decision-dialog';

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

it.each(['timeout', 'cancel', 'abort', 'escape'])('discards unsubmitted feedback on %s', async mode => {
  vi.useFakeTimers();
  const lifetime = new AbortController();
  const submit = vi.fn();
  const decision = presentTrustedDecision(document, { title: 'test', timeoutMs: 500 }, lifetime.signal, {
    feedback: { label: 'feedback', submit },
  });
  const dialog = document.querySelector('dialog')!;
  const input = dialog.querySelector('textarea')!;
  expect(input.maxLength).toBe(512);
  input.value = 'not submitted';
  const buttons = dialog.querySelectorAll('button');
  expect(buttons).toHaveLength(2);
  for (const button of buttons) button.click();
  expect(dialog.isConnected).toBe(true);
  if (mode === 'timeout') await vi.advanceTimersByTimeAsync(500);
  if (mode === 'abort') lifetime.abort();
  if (mode === 'escape') dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  if (mode === 'cancel') dialog.dispatchEvent(new Event('cancel'));
  expect(await decision).toBe(false);
  expect(dialog.isConnected).toBe(false);
  expect(submit).not.toHaveBeenCalled();
});

it('offers no feedback channel to decisions that did not request one', async () => {
  const decision = presentTrustedDecision(document, { title: 'test' });
  expect(document.querySelector('textarea')).toBeNull();
  document.querySelector('dialog')!.dispatchEvent(new Event('cancel'));
  expect(await decision).toBe(false);
});
