// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createPinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import type { FactoryCapabilityContext } from '@tano.page/workbench/shell/contributions/types';
import { modelsContribution } from './models';

let lose: () => void;
vi.mock('@tano.page/workbench/platform/native-bridge', () => ({
  isNativeRuntime: () => true,
  claimNativeActivation: (_id: string, lost: () => void) => {
    lose = lost;
    return { ready: Promise.resolve(), release: vi.fn(), invoke: vi.fn() };
  },
}));

it('isolates model dialogs across loss during load, replacement and loss while open', async () => {
  const pinia = createPinia();
  const show = vi.fn();
  const previous = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: show });
  const stops: (() => void)[] = [];
  function start(native = true) {
    const context = { native, mobile: false, pinia, store: {} };
    const controller = new AbortController();
    const requestDeactivation = vi.fn();
    const ctx = { signal: controller.signal, provide: vi.fn(), onDispose: vi.fn(),
      requestDeactivation, reportFailure: vi.fn() } as unknown as FactoryCapabilityContext;
    const command = modelsContribution.create(context, ctx.signal)!.commands![0]!;
    if (!('run' in command)) throw Error('Expected a directly runnable command');
    const dispose = modelsContribution.activate!(context, ctx);
    const stop = () => { controller.abort(); if (typeof dispose === 'function') dispose(); };
    stops.push(stop);
    return { run: () => command.run(), stop, requestDeactivation, lost: lose };
  }
  try {
    const first = start();
    const loading = first.run();
    first.lost();
    await loading;
    expect(show).not.toHaveBeenCalled();
    expect(first.requestDeactivation).toHaveBeenCalledOnce();
    first.stop();
    const second = start();
    await first.run();
    expect(show).not.toHaveBeenCalled();
    await second.run();
    expect(show).toHaveBeenCalledOnce();
    first.lost();
    expect(document.querySelector('dialog')).toBeTruthy();
    second.lost();
    second.lost();
    expect(second.requestDeactivation).toHaveBeenCalledOnce();
    expect(document.querySelector('dialog')).toBeNull();
    await second.run();
    expect(show).toHaveBeenCalledOnce();
    second.stop();
    const browser = start(false);
    await browser.run();
    expect(show).toHaveBeenCalledTimes(2);
    browser.stop();
    expect(document.querySelector('dialog')).toBeNull();
  } finally {
    stops.forEach(stop => stop());
    if (previous) Object.defineProperty(HTMLDialogElement.prototype, 'showModal', previous);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  }
});
