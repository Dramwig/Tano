// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { FactoryCapabilityContext } from '@tano.page/workbench/protocol-registry';
import { bindDirectoryRenderer } from './contribution';
import { parseDirectoryLayout, standaloneLayout as valid } from './layout';

describe('directory collection renderer', () => {
  it('rejects rows, actions, unbounded columns, hidden names and arbitrary icon references', () => {
    expect(parseDirectoryLayout(valid)).toEqual(valid);
    for (const patch of [
      { entries: [] }, { run: 'open' }, { columns: ['size'] }, { columns: ['name', 'name'] },
      { columns: ['name', 'secret'] }, { columns: Array(100).fill('name') }, { contract: 2 },
      { sort: { ...valid.sort, by: 'content' } },
      { icons: { ...valid.icons, directoryCover: '../.tano/config.json' } },
      { parent: 'true' },
    ]) expect(() => parseDirectoryLayout({ ...valid, ...patch })).toThrow('Invalid directory layout');
  });

  it('ignores a retired response, rejects a malformed replacement, and drops the handler on workspace teardown', async () => {
    const controller = new AbortController();
    const withdraw = vi.fn(async () => {});
    const register = vi.fn(() => withdraw);
    const stop = vi.fn();
    const log = vi.fn();
    let publish!: (owner?: string) => Promise<void>;
    let dispose!: () => void;
    let late!: (v: unknown) => void;
    const provider = { describe: vi.fn()
      .mockReturnValueOnce(new Promise(resolve => { late = resolve; }))
      .mockResolvedValueOnce({ ...valid, action: 'delete' })
      .mockResolvedValueOnce(valid) };
    bindDirectoryRenderer({
      signal: controller.signal, log, onDispose(fn: () => void) { dispose = fn; },
      optionalCapability(name: string) {
        return name === 'workbench.collections' ? {
          observe(slot: string, fn: typeof publish) { expect(slot).toBe('directory'); publish = fn; return stop; },
        } : provider;
      },
      capability: () => ({ register }),
    } as unknown as FactoryCapabilityContext, false);
    const stale = publish('old');
    await publish();
    late(valid);
    await stale;
    expect(register).not.toHaveBeenCalled();
    await publish('invalid');
    expect(log).toHaveBeenCalledWith('warn', expect.stringContaining('Invalid directory layout'));
    expect(register).not.toHaveBeenCalled();
    await publish('approved');
    expect(register).toHaveBeenCalledOnce();
    expect(provider.describe.mock.calls).toEqual([[], [], []]);
    controller.abort();
    dispose();
    expect(withdraw).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('waits for collection.directory provider when slot binding precedes sandboxed worker provide()', async () => {
    const controller = new AbortController();
    const withdraw = vi.fn(async () => {});
    const register = vi.fn(() => withdraw);
    const stop = vi.fn();
    const log = vi.fn();
    let publish!: (owner?: string) => Promise<void>;
    let dispose!: () => void;
    let provider: { describe: ReturnType<typeof vi.fn> } | undefined;

    bindDirectoryRenderer({
      signal: controller.signal, log, onDispose(fn: () => void) { dispose = fn; },
      optionalCapability(name: string) {
        return name === 'workbench.collections' ? {
          observe(slot: string, fn: typeof publish) { expect(slot).toBe('directory'); publish = fn; return stop; },
        } : provider;
      },
      capability: () => ({ register }),
    } as unknown as FactoryCapabilityContext, false);

    // Slot binds before the sandboxed worker has called kernel.provide('collection.directory', ...).
    const pending = publish('tano.folder-home');
    setTimeout(() => {
      provider = { describe: vi.fn().mockResolvedValue(valid) };
    }, 30);
    await pending;

    expect(register).toHaveBeenCalledOnce();
    expect(provider?.describe).toHaveBeenCalledOnce();
    controller.abort();
    dispose();
    expect(withdraw).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
  });
});
