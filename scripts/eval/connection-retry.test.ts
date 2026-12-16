// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';
import { AssistantStream } from '@tano.page/protocol/assistant-engine';
import { requestBeforeFirstTool } from './connection-retry.mjs';

const encode = (s: string) => new TextEncoder().encode(s);
const terminal = encode('data: [DONE]\n\n');
function options(request: (push: (bytes: Uint8Array) => void) => Promise<void>) {
  return { request, stream: () => new AssistantStream(() => {}), chunk: vi.fn(), signal: new AbortController().signal,
    canRetry: () => true, onRetry: vi.fn() };
}
it('delivers only a completed replay after a first connection breaks', async () => {
  let count = 0;
  const test = options(async push => {
    if (!count++) { push(encode('data: {"choices":[]}\n\n')); throw Error('ECONNRESET'); }
    push(terminal);
  });
  await expect(requestBeforeFirstTool(test)).resolves.toEqual([]);
  expect(test.onRetry).toHaveBeenCalledOnce();
  expect(test.chunk.mock.calls).toEqual([[terminal]]);
});
it.each(['"tool_calls":[{', '"type":"function_call"'])('preserves an interrupted announced tool %s', async start => {
  const test = options(async push => {
    for (const c of 'data: {' + start) push(encode(c));
    throw Error('socket closed');
  });
  await expect(requestBeforeFirstTool(test)).rejects.toThrow('socket closed');
  expect(test.onRetry).not.toHaveBeenCalled();
});
it('stops after the second connection failure and after an earlier tool', async () => {
  const test = options(async () => { throw Error('network'); });
  await expect(requestBeforeFirstTool(test)).rejects.toThrow('network');
  expect(test.onRetry).toHaveBeenCalledOnce();
  test.onRetry.mockClear(); test.canRetry = () => false;
  await expect(requestBeforeFirstTool(test)).rejects.toThrow('network');
  expect(test.onRetry).not.toHaveBeenCalled();
});
