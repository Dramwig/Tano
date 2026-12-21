// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createPinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';
import { harnessContribution } from './harness';
import { assistantInvoker } from './native';

let lose: () => void;
const tick = vi.fn();
const cancel = vi.fn();
vi.mock('@tano.page/workbench/platform/native-bridge', () => ({
  isNativeRuntime: () => true,
  claimNativeActivation: (_id: string, lost: () => void) => {
    lose = lost;
    return { ready: Promise.resolve(), release: vi.fn(), invoke: async () => 'active' };
  },
}));
vi.mock('./ports/document-ports', () => ({ attachDocumentPorts: vi.fn() }));
vi.mock('@tano.page/workbench/distro/composition', () => ({ resolveCompositionSession: vi.fn() }));
vi.mock('../agents/agent-controller', async () => {
  const { onScopeDispose } = await import('vue');
  return { useAgentInboxController() {
    const timer = setInterval(tick, 2000);
    onScopeDispose(() => clearInterval(timer));
    return { cancelTask: cancel, settle: vi.fn(), resume: vi.fn() };
  } };
});

it('stops the harness before queued deactivation and never rebinds old commands or tasks', async () => {
  const pinia = createPinia();
  const previous = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  const show = vi.fn();
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: show });
  vi.useFakeTimers();
  const stops: AbortController[] = [];
  function start() {
    const context = { native: true, mobile: false, pinia, store: {} };
    const controller = new AbortController();
    stops.push(controller);
    const requestDeactivation = vi.fn();
    const provide = vi.fn();
    const ctx = { signal: controller.signal, provide, onDispose: vi.fn(), optionalCapability: vi.fn(),
      requestDeactivation, reportFailure: vi.fn() } as unknown as FactoryCapabilityContext;
    const command = harnessContribution.create(context, ctx.signal)!.commands![0]!;
    if (!('run' in command)) throw Error('missing gateway command');
    harnessContribution.activate!(context, ctx);
    const tasks = provide.mock.calls.find(([id]) => id === 'agent.tasks')![1].forCaller({
      manifest: { id: 'tano.assistant', domain: 'trusted', origin: 'factory' },
    });
    return { run: () => command.run(), tasks, lost: lose, requestDeactivation };
  }
  try {
    const first = start();
    const retained = assistantInvoker(pinia);
    await vi.advanceTimersByTimeAsync(2000);
    expect(tick).toHaveBeenCalledOnce();
    first.tasks.cancelTask('first');
    const loading = first.run();
    first.lost();
    await loading;
    expect(first.requestDeactivation).toHaveBeenCalledOnce();
    expect(show).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(8000);
    expect(tick).toHaveBeenCalledOnce();
    const second = start();
    first.lost();
    expect(first.requestDeactivation).toHaveBeenCalledOnce();
    expect(second.requestDeactivation).not.toHaveBeenCalled();
    await first.run();
    expect(show).not.toHaveBeenCalled();
    expect(() => first.tasks.cancelTask('second')).toThrow();
    expect(cancel).toHaveBeenCalledOnce();
    await expect(retained('assistant_request')).rejects.toThrow('retired');
    await expect(assistantInvoker(pinia)('assistant_request')).resolves.toBe('active');
    await second.run();
    expect(show).toHaveBeenCalledOnce();
    expect(document.querySelector('dialog')).not.toBeNull();
    second.lost();
    expect(document.querySelector('dialog')).toBeNull();
  } finally {
    stops.forEach(c => c.abort());
    vi.useRealTimers();
    if (previous) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', previous);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  }
});
