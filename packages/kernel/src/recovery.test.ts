// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createKernel, KERNEL_ABI_VERSION } from './index';

const manifest = { id: 'example', version: '1', abi: KERNEL_ABI_VERSION, origin: 'factory', domain: 'trusted' } as const;

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

it('unloads all modules, shows the reason and diagnostics, and wires restart and copy', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const restart = vi.fn();
  const kernel = createKernel({ restart, recoveryCopy: { title: 'Recovery', restart: 'Restart' } });
  kernel.attachRoot(root);
  const disposeRoot = vi.fn();
  const disposeProvider = vi.fn();
  await kernel.load({
    manifest: { ...manifest, surfaces: ['root'] },
    activate(ctx) {
      ctx.mount('root', host => {
        host.textContent = 'previous module';
        return disposeRoot;
      });
      ctx.reportFailure(new Error('module diagnostic'));
    },
  });
  await kernel.load({ manifest: { ...manifest, id: 'provider' }, activate: ctx => ctx.onDispose(disposeProvider) });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    await kernel.enterRecovery(new Error('boot failure'));
    expect(disposeRoot).toHaveBeenCalledOnce();
    expect(disposeProvider).toHaveBeenCalledOnce();
    expect(kernel.inspect().modules.map(module => module.state)).toEqual(['disposed', 'disposed']);
    expect(root.querySelector('h1')?.textContent).toBe('Recovery');
    const details = root.querySelector('pre')?.textContent;
    expect(details).toBe('boot failure\n\nRecent errors\nexample: module diagnostic');
    const [restartButton, copyButton] = root.querySelectorAll('button');
    expect(restartButton.textContent).toBe('Restart');
    expect(copyButton.textContent).toBe('Copy error details');
    restartButton.click();
    copyButton.click();
    expect(restart).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(details);
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('uses literal plain text if building the recovery shell fails', async () => {
  const root = document.createElement('div');
  const kernel = createKernel();
  kernel.attachRoot(root);
  vi.spyOn(root, 'replaceChildren').mockImplementationOnce(() => { throw new Error('DOM failed'); });
  await kernel.enterRecovery('<bad startup>');
  expect(root.childElementCount).toBe(0);
  expect(root.textContent).toBe('Startup failed\n<bad startup>');
});

it('does not replace the host fallback when recovery is aborted during cleanup', async () => {
  const root = document.createElement('div');
  const kernel = createKernel();
  kernel.attachRoot(root);
  let finish!: () => void;
  await kernel.load({
    manifest,
    activate(ctx) {
      ctx.onDispose(() => new Promise<void>(resolve => { finish = resolve; }));
    },
  });
  const controller = new AbortController();
  const entering = kernel.enterRecovery('boot failure', controller.signal);
  const rejected = expect(entering).rejects.toThrow('Startup timed out');
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  controller.abort(new Error('Startup timed out'));
  root.textContent = 'host timeout fallback';
  finish();
  await rejected;
  expect(root.textContent).toBe('host timeout fallback');
});
