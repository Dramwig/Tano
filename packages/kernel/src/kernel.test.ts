// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  createKernel, KERNEL_ABI_VERSION, STORAGE_CAPABILITY,
  type KernelModule, type ModuleContext, type ModuleManifest, type StorageCapability, type StorageDriver,
} from './index';

function moduleWith(
  id: string,
  activate: KernelModule['activate'] = () => {},
  manifest: Partial<ModuleManifest> = {},
): KernelModule {
  return {
    manifest: { id, version: '1.0.0', abi: KERNEL_ABI_VERSION, origin: 'factory', domain: 'trusted', ...manifest },
    activate,
  };
}

afterEach(() => document.body.replaceChildren());

it.each([
  [{ abi: 2 as typeof KERNEL_ABI_VERSION }, /Unsupported kernel ABI/],
  [{ id: 'a..broken' }, /Invalid module id/],
  [{ domain: 'sandboxed' }, /Sandbox executor is unavailable/],
  [{ domain: 'unknown' as ModuleManifest['domain'] }, /Invalid execution domain/],
  [{ requires: [{ name: 'files' }, { name: 'files' }] }, /Invalid manifest requires/],
] satisfies Array<[Partial<ModuleManifest>, RegExp]>)('rejects invalid manifests (%j)', async (manifest, error) => {
  const kernel = createKernel();
  const activate = vi.fn();
  await expect(kernel.load(moduleWith('example', activate, manifest))).rejects.toThrow(error);
  expect(activate).not.toHaveBeenCalled();
  expect(kernel.inspect().modules).toEqual([]);
});

it('reserves a module id before async activation and releases it after unload', async () => {
  const kernel = createKernel();
  let activate!: () => void;
  const module = moduleWith('example', () => new Promise<void>(resolve => { activate = resolve; }));
  const loading = kernel.load(module);
  expect(kernel.inspect().modules[0].state).toBe('registered');
  await expect(kernel.load(module)).rejects.toThrow('already loaded');
  activate();
  await loading;
  await expect(kernel.load(module)).rejects.toThrow('already loaded');
  await kernel.unload('example');
  await kernel.load(moduleWith('example'));
  expect(kernel.inspect().modules[0].state).toBe('active');
});

it('reloads a failed module after its aborted scope releases the root', async () => {
  const kernel = createKernel();
  const root = document.createElement('div');
  kernel.attachRoot(root);
  let signal!: AbortSignal;
  let finishCleanup!: () => void;
  const cleanup = new Promise<void>(resolve => { finishCleanup = resolve; });
  const failed = expect(kernel.load(moduleWith('example', ctx => {
    signal = ctx.signal;
    ctx.mount('root', host => {
      host.textContent = 'failed module';
      return () => cleanup;
    });
    throw new Error('Activation failed');
  }, { surfaces: ['root'] }))).rejects.toThrow('Activation failed');
  expect(signal.aborted).toBe(true);
  expect(kernel.inspect().modules[0].state).toBe('failed');

  const activate = vi.fn((ctx: ModuleContext) => ctx.mount('root', host => { host.textContent = 'replacement'; }));
  const retry = expect(kernel.load(moduleWith('example', activate, { surfaces: ['root'] }))).resolves.toBeUndefined();
  expect(activate).not.toHaveBeenCalled();
  finishCleanup();
  await failed;
  await retry;

  expect(activate).toHaveBeenCalledOnce();
  expect(kernel.inspect().modules).toMatchObject([{ state: 'active' }]);
  expect(root.textContent).toBe('replacement');
});

it('aborts a loading scope and rejects late use of its context', async () => {
  const kernel = createKernel();
  let resume!: () => void;
  const dispose = vi.fn();
  const loading = kernel.load(moduleWith('example', async ctx => {
    ctx.onDispose(dispose);
    await new Promise<void>(resolve => { resume = resolve; });
    ctx.provide('late', 'value');
  }, { provides: ['late'] }));
  const rejected = expect(loading).rejects.toMatchObject({ name: 'AbortError' });
  await kernel.unload('example');
  resume();
  await rejected;
  expect(dispose).toHaveBeenCalledOnce();
  expect(kernel.inspect()).toMatchObject({ capabilities: {}, modules: [{ state: 'disposed' }] });
});

it('aborts then disposes in reverse registration order and records every cleanup error', async () => {
  const kernel = createKernel();
  const root = document.createElement('div');
  document.body.append(root);
  kernel.attachRoot(root);
  const order: string[] = [];
  let signal!: AbortSignal;
  await kernel.load(moduleWith('example', ctx => {
    signal = ctx.signal;
    signal.addEventListener('abort', () => order.push('abort'));
    ctx.onDispose(() => {
      expect(kernel.inspect().capabilities).toEqual({});
      order.push('first');
    });
    ctx.provide('counter', 1);
    ctx.mount('root', host => {
      host.textContent = 'hello';
      return () => {
        expect(host.parentElement).toBe(root);
        expect(kernel.inspect().capabilities).toEqual({ counter: 'example' });
        order.push('unmount');
        throw new Error('unmount failed');
      };
    });
    ctx.onDispose(async () => {
      await Promise.resolve();
      order.push('last');
      throw new Error('last failed');
    });
  }, { provides: ['counter'], surfaces: ['root'] }));

  await kernel.unload('example');
  expect(signal.aborted).toBe(true);
  expect(order).toEqual(['abort', 'last', 'unmount', 'first']);
  expect(root.childElementCount).toBe(0);
  expect(kernel.inspect()).toMatchObject({
    modules: [{ state: 'disposed', activatedAt: expect.any(Number), lastError: 'Cleanup: unmount failed' }],
    capabilities: {},
    surfaces: {},
    recentErrors: [
      { moduleId: 'example', message: 'Cleanup: last failed' },
      { moduleId: 'example', message: 'Cleanup: unmount failed' },
    ],
  });
});

it.each([
  [(ctx: ModuleContext) => ctx.capability('counter'), /did not declare required capability/],
  [(ctx: ModuleContext) => ctx.optionalCapability('counter'), /did not declare required capability/],
  [(ctx: ModuleContext) => ctx.provide('counter', 1), /did not declare provided capability/],
  [(ctx: ModuleContext) => ctx.mount('root', () => {}), /did not declare surface/],
] as const)('rejects undeclared context access (%s)', async (use, message) => {
  const kernel = createKernel();
  await expect(kernel.load(moduleWith('example', ctx => { use(ctx); }))).rejects.toThrow(message);
  expect(kernel.inspect().modules[0].state).toBe('failed');
});

it('refuses to activate a consumer whose required capability is missing', async () => {
  const kernel = createKernel();
  const activate = vi.fn();
  await expect(kernel.load(moduleWith('consumer', activate, { requires: [{ name: 'counter' }] })))
    .rejects.toThrow('Missing required capability "counter"');
  expect(activate).not.toHaveBeenCalled();
  expect(kernel.inspect().modules[0].lastError).toContain('counter');
});

it('makes optional capabilities visible as providers come and go and fails required consumers on withdrawal', async () => {
  const kernel = createKernel();
  let optional!: ModuleContext;
  let required!: ModuleContext;
  await kernel.load(moduleWith('optional', ctx => { optional = ctx; }, {
    requires: [{ name: 'counter', optional: true }],
  }));
  expect(optional.optionalCapability('counter')).toBeUndefined();
  await kernel.load(moduleWith('provider', ctx => ctx.provide('counter', 2), { provides: ['counter'] }));
  expect(optional.optionalCapability<number>('counter')).toBe(2);
  await kernel.load(moduleWith('required', ctx => {
    required = ctx;
    expect(ctx.capability<number>('counter')).toBe(2);
  }, { requires: [{ name: 'counter' }] }));
  await expect(kernel.load(moduleWith('duplicate', ctx => ctx.provide('counter', 3), { provides: ['counter'] })))
    .rejects.toThrow('already provided by provider');
  expect(kernel.inspect().capabilities).toEqual({ counter: 'provider' });

  await kernel.unload('provider');
  expect(optional.optionalCapability('counter')).toBeUndefined();
  expect(() => required.capability('counter')).toThrow('Missing capability "counter"');
  expect(kernel.inspect().modules).toEqual(expect.arrayContaining([
    expect.objectContaining({ manifest: optional.manifest, state: 'active' }),
    expect.objectContaining({ manifest: required.manifest, state: 'failed', lastError: expect.stringContaining('withdrawn by provider') }),
  ]));
});

it('requires unload before reloading a failed consumer with a live scope', async () => {
  const kernel = createKernel();
  const provider = moduleWith('provider', ctx => ctx.provide('counter', 1), { provides: ['counter'] });
  let signal!: AbortSignal;
  const cleanup = vi.fn();
  const activate = vi.fn((ctx: ModuleContext) => {
    signal = ctx.signal;
    ctx.onDispose(cleanup);
  });
  const consumer = moduleWith('consumer', activate, { requires: [{ name: 'counter' }] });
  await kernel.load(provider);
  await kernel.load(consumer);
  await kernel.unload('provider');
  expect(kernel.inspect().modules.find(record => record.manifest.id === 'consumer')?.state).toBe('failed');
  expect(signal.aborted).toBe(false);

  await kernel.load(provider);
  await expect(kernel.load(consumer)).rejects.toThrow('Module consumer is already loaded');
  expect(activate).toHaveBeenCalledOnce();
  expect(cleanup).not.toHaveBeenCalled();

  await kernel.unload('consumer');
  expect(signal.aborted).toBe(true);
  expect(cleanup).toHaveBeenCalledOnce();
  await kernel.load(consumer);
  expect(activate).toHaveBeenCalledTimes(2);
  expect(kernel.inspect().modules.find(record => record.manifest.id === 'consumer')?.state).toBe('active');
});

it('mounts in a separate root container and reserves each named slot for one module', async () => {
  const kernel = createKernel();
  const root = document.createElement('div');
  root.textContent = 'startup';
  document.body.append(root);
  kernel.attachRoot(root);
  const namedRenderer = vi.fn();
  const disposer = vi.fn();
  await kernel.load(moduleWith('example', ctx => {
    ctx.mount('root', host => {
      expect(host).not.toBe(root);
      expect(host.parentElement).toBe(root);
      expect(host.isConnected).toBe(true);
      host.textContent = 'module';
      return disposer;
    });
    ctx.mount('panel', namedRenderer);
  }, { surfaces: ['root', 'panel'] }));
  expect(root.textContent).toBe('module');
  expect(namedRenderer).not.toHaveBeenCalled();
  expect(kernel.inspect().surfaces).toEqual({ root: 'example', panel: 'example' });
  for (const slot of ['root', 'panel']) {
    await expect(kernel.load(moduleWith(`second-${slot}`, ctx => ctx.mount(slot, vi.fn()), { surfaces: [slot] })))
      .rejects.toThrow(`Surface "${slot}" is already mounted`);
  }
  expect(root.textContent).toBe('module');
  await kernel.unload('example');
  expect(disposer).toHaveBeenCalledOnce();
  expect(root.childNodes).toHaveLength(0);
  expect(kernel.inspect().surfaces).toEqual({});
});

it('returns plain inspection data even when capabilities and diagnostics carry live objects', async () => {
  const kernel = createKernel();
  const provides = ['call'];
  const manifest = { provides, undocumentedField: document.body };
  await kernel.load(moduleWith('example', ctx => {
    ctx.provide('call', () => document.body);
    ctx.log('error', 'diagnostic', { root: document.body });
  }, manifest));
  provides.push('unexpected');
  const snapshot = kernel.inspect();
  expect(snapshot.modules[0].manifest.provides).toEqual(['call']);
  expect(snapshot.modules[0].manifest).not.toHaveProperty('undocumentedField');
  expect(snapshot.capabilities).toEqual({ call: 'example' });
  expect(snapshot.recentErrors).toEqual([{ moduleId: 'example', message: 'diagnostic' }]);
  expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
});

it('keeps only the latest 50 errors across modules in chronological order', async () => {
  const kernel = createKernel();
  const errors = Array.from({ length: 55 }, (_, index) => ({
    moduleId: index < 40 ? 'first' : 'second',
    message: `Error ${index + 1}`,
  }));
  for (const id of ['first', 'second']) {
    await kernel.load(moduleWith(id, ctx => {
      for (const entry of errors.filter(error => error.moduleId === id)) ctx.log('error', entry.message);
    }));
  }
  expect(kernel.inspect().recentErrors).toEqual(errors.slice(-50));
});

it('exposes reads and conditional writes from a registered storage driver', async () => {
  class MemoryDriver implements StorageDriver {
    row = { content: 'first', hash: 'v1' };
    write = vi.fn();
    async read() { return { ...this.row }; }
    async writeIfMatch(id: string, content: string, baseHash: string) {
      if (id !== 'note') return { ok: false, reason: 'missing' } as const;
      if (this.row.hash !== baseHash) return { ok: false, reason: 'conflict', currentHash: this.row.hash } as const;
      this.row = { content, hash: 'v2' };
      return { ok: true, hash: this.row.hash } as const;
    }
  }
  const driver = new MemoryDriver();
  const kernel = createKernel({ storage: driver });
  await kernel.load(moduleWith('consumer', async ctx => {
    const storage = ctx.capability<StorageCapability>(STORAGE_CAPABILITY);
    expect(Object.keys(storage)).toEqual(['read', 'writeIfMatch']);
    const base = await storage.read('note');
    expect(base).toEqual({ content: 'first', hash: 'v1' });
    await expect(storage.writeIfMatch('note', 'second', base.hash)).resolves.toEqual({ ok: true, hash: 'v2' });
    await expect(storage.writeIfMatch('note', 'stale', base.hash)).resolves.toEqual({
      ok: false, reason: 'conflict', currentHash: 'v2',
    });
    await expect(storage.read('note')).resolves.toEqual({ content: 'second', hash: 'v2' });
  }, { requires: [{ name: STORAGE_CAPABILITY }] }));
  expect(driver.write).not.toHaveBeenCalled();
  expect(kernel.inspect().capabilities).toEqual({ [STORAGE_CAPABILITY]: 'kernel' });
});

it('requires a host driver before awarding storage and reserves the capability name', async () => {
  const kernel = createKernel();
  await expect(kernel.load(moduleWith('consumer', undefined, { requires: [{ name: STORAGE_CAPABILITY }] })))
    .rejects.toThrow('Missing required capability "kernel.storage"');
  await expect(kernel.load(moduleWith('pretender', ctx => ctx.provide(STORAGE_CAPABILITY, {}), {
    provides: [STORAGE_CAPABILITY],
  }))).rejects.toThrow('reserved for the kernel');
});

it('protects loaded factory modules and host-declared protectedModuleIds without hardcoding product IDs', async () => {
  const pkg = (id: string) => ({
    manifest: { id, version: '2', abi: KERNEL_ABI_VERSION, origin: 'user' as const, domain: 'sandboxed' as const },
    worker: '',
  });
  const kernel = createKernel({ protectedModuleIds: ['host.shell'] });

  // Protected host module ID is rejected even before it is loaded.
  await expect(kernel.stage(pkg('host.shell'))).resolves.toMatchObject({ ok: false, phase: 'stage' });

  // Any loaded trusted factory module cannot be replaced by a user package.
  await kernel.load(moduleWith('distro.core'));
  await expect(kernel.stage(pkg('distro.core'))).resolves.toMatchObject({ ok: false, phase: 'stage' });

  // Without host protection or a loaded factory module, no product-specific ID is hard-coded.
  await expect(kernel.stage(pkg('tano.workbench'))).resolves.toMatchObject({ ok: true });
});
