// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import {
  createKernel,
  KERNEL_ABI_VERSION,
  type ModuleVersion,
  type SandboxExecutor,
  type SandboxHost,
} from '@tano.page/kernel';
import { parsePluginPackage, type PluginPackage } from '@tano.page/protocol';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '../../shell/contributions';
import { buildKernelApprovalRequestForPlugin } from '../../plugins/runtime/kernel-plugin-bridge';
import { createPinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import { CapabilityBridgeError, createCapabilityBridge } from './capability-bridge';
import { DISTRO_MANIFEST_VERSION, type DistroManifest } from './distro-manifest-schema';
import { createKernelDistroSandboxLoader, createPluginV2DistroSandboxLoader } from './sandbox-loader';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from './modules';

function fixture() {
  const kernel = createKernel();
  const registry = createWorkbenchContributionRegistry();
  const context = { pinia: createPinia(), native: false, mobile: false } as FactoryContributionContext;
  const shell = kernel.load({
    manifest: {
      id: 'tano.workbench', version: '1', abi: KERNEL_ABI_VERSION,
      origin: 'factory', domain: 'trusted', provides: factoryCapabilityNames,
    },
    activate(ctx) { provideFactoryContributionCapabilities(ctx, registry); },
  });
  return { kernel, registry, context, shell };
}

it('records a failed factory group and keeps loading the remaining groups in order', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  const broken = new Error('fixture failed');
  const onError = vi.fn();
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    onError,
    definitions: [{
      id: 'broken',
      create() { throw broken; },
    }, {
      id: 'healthy',
      create: () => ({ regions: [{ id: 'healthy', component: { render: () => null } }] }),
    }],
  });
  await loader.start();
  expect(onError).toHaveBeenCalledExactlyOnceWith('tano.broken', broken);
  expect(registry.get('regions', 'healthy')).toBeDefined();
  expect(kernel.inspect().modules.find(module => module.manifest.id === 'tano.healthy')?.state).toBe('active');
});

it('refuses to dispose a factory module when its active file handler fails to flush', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  const save = vi.fn(async () => false);
  registry.setFileHandlerFlush(save);
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    onError: vi.fn(),
    definitions: [{
      id: 'editor.markdown',
      create: () => ({
        fileHandlers: [{ id: 'markdown', component: { render: () => null }, matches: () => true }],
      }),
    }],
  });
  const tab = { tabId: 'note' };
  await loader.start();
  await expect(loader.unload('tano.editor.markdown')).rejects.toThrow('未保存');
  expect(registry.resolveFileHandler(tab)?.id).toBe('markdown');
  expect(kernel.inspect().modules.find(module => module.manifest.id === 'tano.editor.markdown')?.state).toBe('active');
  save.mockResolvedValue(true);
  const release = kernel.onBeforeDeactivate(() => { throw new Error('later veto'); });
  await expect(loader.unload('tano.editor.markdown')).rejects.toThrow('later veto');
  expect(registry.resolveFileHandler(tab)?.id).toBe('markdown');
  expect(registry.unavailableFileOwner(tab)).toBeUndefined();
  expect(loader.list().find(m => m.id === 'tano.editor.markdown')?.active).toBe(true);
  release();
  await loader.unload('tano.editor.markdown');
  expect(save).toHaveBeenCalledTimes(3);
  expect(registry.unavailableFileOwner(tab)).toBe('editor.markdown');
  expect(registry.resolveFileHandler(tab)).toBeUndefined();
  await loader.load('tano.editor.markdown');
  expect(registry.unavailableFileOwner(tab)).toBeUndefined();
  expect(registry.resolveFileHandler(tab)?.id).toBe('markdown');
});

it('finishes withdrawing other contributions and releasing the instance when one observer fails', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  const dispose = vi.fn();
  const register = registry.registerPoint;
  const failure = new Error('observer failed during removal');
  vi.spyOn(registry, 'registerPoint').mockImplementation((...args) => {
    const remove = register(...args);
    if (args[1] !== 'commands') return remove;
    return async () => {
      await remove();
      throw failure;
    };
  });
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    onError: vi.fn(),
    definitions: [{
      id: 'withdraw',
      create: () => ({
        regions: [{ id: 'withdraw-region', component: { render: () => null } }],
        commands: [{ id: 'withdraw-command', resolve: () => { throw new Error('not invoked'); } }],
      }),
      activate: () => dispose,
    }],
  });
  await loader.start();
  expect(registry.get('regions', 'withdraw-region')).toBeDefined();
  expect(registry.get('commands', 'withdraw-command')).toBeDefined();
  await loader.unload('tano.withdraw');
  expect.soft(registry.get('regions', 'withdraw-region')).toBeUndefined();
  expect(dispose).toHaveBeenCalledOnce();
});

it('runs factory module activate and dispose hooks across unload and reload', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  const activated = vi.fn();
  const disposed = vi.fn();
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    onError: vi.fn(),
    definitions: [{
      id: 'lifecycle',
      create: () => ({ regions: [{ id: 'lifecycle-region', component: { render: () => null } }] }),
      activate() {
        activated();
        return disposed;
      },
    }],
  });
  await loader.start();
  expect(activated).toHaveBeenCalledTimes(1);
  expect(disposed).not.toHaveBeenCalled();

  await loader.unload('tano.lifecycle');
  expect(disposed).toHaveBeenCalledTimes(1);
  expect(registry.get('regions', 'lifecycle-region')).toBeUndefined();

  await loader.load('tano.lifecycle');
  expect(activated).toHaveBeenCalledTimes(2);
  expect(registry.get('regions', 'lifecycle-region')).toBeDefined();

  await kernel.unload('tano.lifecycle');
  expect(disposed).toHaveBeenCalledTimes(2);
});

it('retires cached single tools and providers even when the next activation reuses their definitions', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  const execute = vi.fn(() => 7);
  const run = vi.fn(async () => ({ kind: 'result' as const, data: 9 }));
  const apply = vi.fn(async () => ({ before: '', after: '', hash: '', fileId: '' }));
  const contributions = { agentTools: [
    { id: 'one', name: 'one', description: 'fixture', execute },
    { id: 'many', namespace: 'fixture', summary: 'fixture', listTools: () => [], executeTool: run, applyProposal: apply },
  ] };
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    onError: vi.fn(), definitions: [{ id: 'instruments', create: () => contributions }],
  });
  await loader.start();
  const tools = () => {
    const one = registry.get('agentTools', 'one');
    const many = registry.get('agentTools', 'many');
    if (!one || !('execute' in one) || !many || !('executeTool' in many)) throw Error('tools absent');
    return { one, many };
  };
  const ctx = { workspaceId: 'w', runId: 'r', readOnly: false, signal: new AbortController().signal };
  const old = tools();
  expect(old.one.execute({})).toEqual(7);
  await loader.unload('tano.instruments');
  await loader.load('tano.instruments');
  const next = tools();
  expect(() => old.one.execute({})).toThrow();
  await expect(old.many.executeTool('read', {}, ctx)).rejects.toThrow();
  await expect(old.many.applyProposal!('write', {}, {} as never)).rejects.toThrow();
  expect(next.one.execute({})).toEqual(7);
  expect(await next.many.executeTool('read', {}, ctx)).toEqual({ kind: 'result', data: 9 });
  expect(execute).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledOnce();
  expect(apply).not.toHaveBeenCalled();
  await loader.stop();
});

it('withdraws pending tool results and forwards run and module cancellation independently', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const calls: AbortSignal[] = [];
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    onError: vi.fn(), definitions: [{
      id: 'delayed',
      create: () => ({ agentTools: [
        { id: 'single', name: 'single', description: 'fixture', execute: () => wait },
        { id: 'group', namespace: 'fixture', summary: 'test', listTools: () => [],
          async executeTool(_, __, context) {
            calls.push(context.signal);
            await wait;
            return { kind: 'result', data: 9 };
          } },
      ] }),
    }],
  });
  await loader.start();
  const single = registry.get('agentTools', 'single');
  const group = registry.get('agentTools', 'group');
  if (!single || !('execute' in single) || !group || !('executeTool' in group)) throw Error('tools absent');
  const run = (signal: AbortSignal) => group.executeTool('read', {}, { workspaceId: 'w', runId: 'r', readOnly: true, signal });
  const cancel = new AbortController();
  const pending = [single.execute({}), run(cancel.signal), run(new AbortController().signal)];
  cancel.abort();
  expect(calls.map(s => s.aborted)).toEqual([true, false]);
  await expect(run(cancel.signal)).rejects.toThrow();
  await loader.stop();
  expect(calls.map(s => s.aborted)).toEqual([true, true]);
  finish();
  expect((await Promise.allSettled(pending)).map(r => r.status)).toEqual(['rejected', 'rejected', 'rejected']);
});

it('supports generic trusted module provides and withdraws capabilities on unload', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  const manifest: DistroManifest = {
    manifestVersion: DISTRO_MANIFEST_VERSION,
    id: 'tano.cap-test',
    name: 'Cap Test',
    version: '1.0.0',
    shell: ['tano.workbench'],
    modules: [
      { id: 'tano.alpha', groupId: 'alpha', order: 10, provides: ['alpha.greeter'] },
      {
        id: 'tano.beta',
        groupId: 'beta',
        order: 20,
        requires: [{ name: 'alpha.greeter', optional: true }],
      },
    ],
  };

  let greeted = '';
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    manifest,
    onError: vi.fn(),
    loaders: {
      'tano.alpha': async () => ({
        id: 'alpha',
        provides: ['alpha.greeter'],
        create: () => ({}),
        activate(_ctx, moduleCtx) {
          moduleCtx?.provide('alpha.greeter', { greet: (name: string) => `你好，${name}` });
        },
      }),
      'tano.beta': async () => ({
        id: 'beta',
        create: () => ({}),
        activate(_ctx, moduleCtx) {
          const greeter = moduleCtx?.optionalCapability<{ greet(name: string): string }>('alpha.greeter');
          greeted = greeter?.greet('同页') ?? 'unavailable';
        },
      }),
    },
  });

  await loader.start();
  expect(greeted).toBe('你好，同页');
  expect(kernel.inspect().capabilities['alpha.greeter']).toBe('tano.alpha');

  await loader.unload('tano.alpha');
  expect(kernel.inspect().capabilities['alpha.greeter']).toBeUndefined();
  expect(loader.capabilityBridge.listTrustedCapabilities()).toHaveLength(0);

  await loader.unload('tano.beta');
  await loader.load('tano.beta');
  expect(greeted).toBe('unavailable');
});

it('loads and unloads factory sandboxed distro entries lazily with locked SHA-256 digests', async () => {
  const history = new Map<string, readonly ModuleVersion[]>();
  const started: string[] = [];
  const terminated: string[] = [];
  const sandboxExecutor: SandboxExecutor = {
    start(pkg) {
      started.push(pkg.manifest.id);
      return {
        ready: Promise.resolve(),
        call: async () => null,
        ping: async () => {},
        probe: async () => undefined,
        terminate() {
          terminated.push(pkg.manifest.id);
        },
      };
    },
  };
  const kernel = createKernel({
    sandboxExecutor,
    sandboxObserveMs: 0,
    bootGuard: { read: () => [], setPending() {} },
    moduleStore: {
      ids: () => [...history.keys()],
      history: (id) => history.get(id) ?? [],
      save: (id, versions) => {
        history.set(id, versions);
      },
    },
    approve: async () => true,
  });
  const registry = createWorkbenchContributionRegistry();
  const context = { pinia: createPinia(), native: false, mobile: false } as FactoryContributionContext;
  await kernel.load({
    manifest: {
      id: 'tano.workbench',
      version: '1',
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      provides: factoryCapabilityNames,
    },
    activate(ctx) {
      provideFactoryContributionCapabilities(ctx, registry);
    },
  });

  let kernelSandboxLoads = 0;
  let pluginV2Loads = 0;
  const pluginLoaded: string[] = [];
  const pluginUnloaded: string[] = [];

  const manifest: DistroManifest = {
    manifestVersion: DISTRO_MANIFEST_VERSION,
    id: 'tano.sandbox-distro',
    name: 'Sandbox Distro',
    version: '1.0.0',
    shell: ['tano.workbench'],
    modules: [
      {
        id: 'factory.chat',
        origin: 'factory',
        domain: 'sandboxed',
        enabledByDefault: false,
        sandboxLoader: createKernelDistroSandboxLoader({
          id: 'factory.chat',
          loadPackage: async () => {
            kernelSandboxLoads++;
            return {
              manifest: {
                id: 'factory.chat',
                version: '1.0.0',
                abi: KERNEL_ABI_VERSION,
                origin: 'factory',
                domain: 'sandboxed',
              },
              worker: 'export default {}',
            };
          },
        }),
      },
      {
        id: 'factory-preview',
        origin: 'factory',
        domain: 'sandboxed',
        enabledByDefault: true,
        sandboxLoader: createPluginV2DistroSandboxLoader({
          id: 'factory-preview',
          system: true,
          loadBundle: async () => {
            pluginV2Loads++;
            return {
              packageVersion: 1,
              manifest: {
                manifestVersion: 2,
                apiVersion: 1,
                id: 'factory-preview',
                name: '出厂预览',
                version: '1.0.0',
                description: '测试插件',
                objectTypes: [],
                relationTypes: [],
                permissions: [],
                networkOrigins: [],
                nativeCommands: [],
                commands: [],
                views: [],
              },
              source: 'export async function activate() {}',
            };
          },
        }),
      },
    ],
  };

  const loader = createFactoryModuleLoader(kernel, registry, context, {
    manifest,
    onError: vi.fn(),
    sandboxPluginBridge: {
      load: async (entry, loaded) => {
        expect(loaded.digest).toMatch(/^[a-f0-9]{64}$/);
        pluginLoaded.push(entry.id);
      },
      unload: async (id) => {
        pluginUnloaded.push(id);
      },
    },
  });

  await loader.start();
  // enabledByDefault: false stays unloaded at boot (lazy)
  expect(kernelSandboxLoads).toBe(0);
  expect(started).toEqual([]);
  // enabledByDefault: true plugin-v2 loaded through sandboxPluginBridge
  expect(pluginV2Loads).toBe(1);
  expect(pluginLoaded).toEqual(['factory-preview']);
  expect(loader.list()).toEqual([
    expect.objectContaining({ id: 'factory.chat', domain: 'sandboxed', active: false, enabledByDefault: false }),
    expect.objectContaining({ id: 'factory-preview', domain: 'sandboxed', active: true, enabledByDefault: true, system: true }),
  ]);

  // Explicitly enable kernel-sandbox entry -> loads, locks digest, activates in kernel
  await loader.load('factory.chat');
  expect(kernelSandboxLoads).toBe(1);
  expect(started).toEqual(['factory.chat']);
  expect(manifest.modules[0]?.sandboxLoader?.lockedDigest()).toMatch(/^[a-f0-9]{64}$/);
  expect(kernel.inspect().modules.find((m) => m.manifest.id === 'factory.chat')?.state).toBe('active');

  // Unload both sandboxed factory entries cleanly
  await loader.unload('factory.chat');
  expect(terminated).toEqual(['factory.chat']);
  expect(kernel.inspect().modules.find((m) => m.manifest.id === 'factory.chat')?.state).toBe('disposed');

  await loader.unload('factory-preview');
  expect(pluginUnloaded).toEqual(['factory-preview']);
  expect(loader.list().every((item) => !item.active)).toBe(true);
});

it('bridges trusted <-> sandboxed capabilities with opt-in exposure, approval summaries, missing provider, timeout, and size limits', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  const bridge = createCapabilityBridge();

  let callTypeset: ((text: string, opts?: { timeoutMs?: number }) => Promise<unknown>) | undefined;
  let callUndeclared: (() => Promise<unknown>) | undefined;

  const manifest: DistroManifest = {
    manifestVersion: DISTRO_MANIFEST_VERSION,
    id: 'tano.bridge-test',
    name: 'Bridge Test',
    version: '1.0.0',
    shell: ['tano.workbench'],
    modules: [
      {
        id: 'tano.editor.demo',
        groupId: 'editor.demo',
        order: 10,
        provides: ['editor.input-rules', 'editor.private-state'],
        requires: [{ name: 'tano.service.typeset.format', optional: true }],
      },
    ],
  };

  const loader = createFactoryModuleLoader(kernel, registry, context, {
    manifest,
    capabilityBridge: bridge,
    onError: vi.fn(),
    loaders: {
      'tano.editor.demo': async () => ({
        id: 'editor.demo',
        create: () => ({}),
        activate(_ctx, moduleCtx) {
          // 1. Explicitly exposed to sandbox with approvalSummary
          moduleCtx?.provide(
            'editor.input-rules',
            { list: () => [{ input: '》', output: '> ' }] },
            {
              reads: ['list'],
              sandbox: {
                enabled: true,
                approvalSummary: '只读获取编辑器中文输入映射规则',
                invoke: async (payload) => {
                  const req = payload as { delayMs?: number } | null;
                  if (req?.delayMs) {
                    await new Promise((resolve) => setTimeout(resolve, req.delayMs));
                  }
                  return { rules: [{ input: '》', output: '> ' }] };
                },
              },
            },
          );
          // 2. Default closed (not exposed to sandbox)
          moduleCtx?.provide('editor.private-state', { secret: () => 'internal' });

          callTypeset = (text: string, opts?: { timeoutMs?: number }) =>
            moduleCtx!.callSandboxService('typeset', 'format', { text }, opts);
          callUndeclared = () => moduleCtx!.callSandboxService('other', 'run', {});
        },
      }),
    },
  });

  await loader.start();

  // ---- Trusted -> Sandboxed ----
  // Missing provider returns explicit PROVIDER_UNAVAILABLE
  await expect(callTypeset!('hello')).rejects.toMatchObject({
    name: 'CapabilityBridgeError',
    code: 'PROVIDER_UNAVAILABLE',
  });
  // Undeclared capability returns NOT_DECLARED
  await expect(callUndeclared!()).rejects.toMatchObject({
    name: 'CapabilityBridgeError',
    code: 'NOT_DECLARED',
  });

  // Attach sandbox service dispatcher
  let simulatedDelayMs = 0;
  const detach = bridge.attachSandboxDispatcher({
    isAvailable: (targetId, service) => targetId === 'typeset' && service === 'format',
    invoke: async (_caller, _target, _service, payload) => {
      if (simulatedDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, simulatedDelayMs));
      }
      const input = (payload as { text?: string })?.text ?? '';
      return { formatted: input.trim().toUpperCase() };
    },
  });

  // Successful trusted -> sandbox call
  expect(await callTypeset!('  tano  ')).toEqual({ formatted: 'TANO' });

  // Oversized request payload returns PAYLOAD_TOO_LARGE
  await expect(callTypeset!('x'.repeat(70 * 1024))).rejects.toMatchObject({
    name: 'CapabilityBridgeError',
    code: 'PAYLOAD_TOO_LARGE',
  });

  // Timeout returns TIMEOUT
  simulatedDelayMs = 80;
  await expect(callTypeset!('slow', { timeoutMs: 15 })).rejects.toMatchObject({
    name: 'CapabilityBridgeError',
    code: 'TIMEOUT',
  });
  simulatedDelayMs = 0;
  detach();

  // ---- Sandboxed -> Trusted ----
  // Exposed capability succeeds (both domain-addressed and module-addressed)
  expect(bridge.isTrustedCapabilityAvailableForSandbox('editor', 'input-rules')).toBe(true);
  expect(
    await bridge.callTrustedCapabilityFromSandbox(
      { moduleId: 'typeset', origin: 'factory' },
      'editor',
      'input-rules',
      {},
    ),
  ).toEqual({ rules: [{ input: '》', output: '> ' }] });

  expect(
    await bridge.callTrustedCapabilityFromSandbox(
      { moduleId: 'typeset', origin: 'factory' },
      'tano.editor.demo',
      'editor.input-rules',
      {},
    ),
  ).toEqual({ rules: [{ input: '》', output: '> ' }] });

  // Timeout on sandbox -> trusted call
  await expect(
    bridge.callTrustedCapabilityFromSandbox(
      { moduleId: 'typeset', origin: 'factory' },
      'editor',
      'input-rules',
      { delayMs: 80 },
      { timeoutMs: 15 },
    ),
  ).rejects.toMatchObject({
    name: 'CapabilityBridgeError',
    code: 'TIMEOUT',
  });

  // Unexposed trusted capability is rejected by default with NOT_EXPOSED_TO_SANDBOX
  expect(bridge.isTrustedCapabilityAvailableForSandbox('editor', 'private-state')).toBe(false);
  await expect(
    bridge.callTrustedCapabilityFromSandbox(
      { moduleId: 'typeset', origin: 'factory' },
      'editor',
      'private-state',
      {},
    ),
  ).rejects.toBeInstanceOf(CapabilityBridgeError);
  await expect(
    bridge.callTrustedCapabilityFromSandbox(
      { moduleId: 'typeset', origin: 'factory' },
      'editor',
      'private-state',
      {},
    ),
  ).rejects.toMatchObject({ code: 'NOT_EXPOSED_TO_SANDBOX' });

  // Approval summary includes provider's explicit approvalSummary
  const consumerPkg: PluginPackage = parsePluginPackage(
    JSON.stringify({
      packageVersion: 1,
      manifest: {
        manifestVersion: 2,
        apiVersion: 1,
        id: 'typeset',
        name: '排版整理',
        version: '1.0.0',
        description: '排版插件',
        objectTypes: [],
        relationTypes: [],
        permissions: [],
        networkOrigins: [],
        nativeCommands: [],
        commands: [],
        views: [],
        usesServices: [{ pluginId: 'editor', service: 'input-rules', optional: true }],
      },
      source: 'export async function activate() {}',
    }),
  );
  const approvalReq = await buildKernelApprovalRequestForPlugin(consumerPkg, {
    capabilityBridge: bridge,
  });
  expect(
    approvalReq.bindings.some(
      (line) => line.includes('editor.input-rules') && line.includes('只读获取编辑器中文输入映射规则'),
    ),
  ).toBe(true);

  // Retiring either end must discard results, even with a dispatcher still attached.
  let finish!: (value: string) => void;
  const pending = new Promise<string>(resolve => { finish = resolve; });
  const invoke = vi.fn(async () => pending);
  const disconnect = bridge.attachSandboxDispatcher({ isAvailable: () => true, invoke });
  const results = Promise.allSettled([
    callTypeset!('in flight'),
    bridge.callTrustedCapabilityFromSandbox(
      { moduleId: 'typeset', origin: 'factory' }, 'editor', 'input-rules', { delayMs: 30 },
    ),
  ]);
  await loader.unload('tano.editor.demo');
  finish('late');
  expect.soft((await results).map(result => result.status)).toEqual(['rejected', 'rejected']);
  expect.soft((await Promise.allSettled([callTypeset!('retired')]))[0]?.status).toBe('rejected');
  expect(invoke).toHaveBeenCalledOnce();
  disconnect();
  await expect(
    bridge.callTrustedCapabilityFromSandbox(
      { moduleId: 'typeset', origin: 'factory' },
      'editor',
      'input-rules',
      {},
    ),
  ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
});

it('flushes dirty dependent buffers best-effort without vetoing teardown when a sandbox provider crashes', async () => {
  let providerHost!: SandboxHost;
  const notices: Array<{ kind: string; id: string; message: string }> = [];
  const flushSpy = vi.fn(async () => ({ status: 'saved' as const }));
  const kernel = createKernel({
    sandboxObserveMs: 0,
    bootGuard: { read: () => [], setPending() {} },
    onNotice: (notice) => notices.push(notice),
    sandboxExecutor: {
      start(_pkg, host) {
        providerHost = host;
        return {
          ready: host.onCall({ kind: 'provide', name: 'cap.sb-sync', methods: ['ping'] }).then(() => {}),
          call: async () => 'pong',
          ping: async () => {},
          probe: async () => undefined,
          terminate() {},
        };
      },
    },
  });
  const registry = createWorkbenchContributionRegistry();
  const context = { pinia: createPinia(), native: false, mobile: false } as FactoryContributionContext;
  await kernel.load({
    manifest: {
      id: 'tano.workbench',
      version: '1',
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      provides: factoryCapabilityNames,
    },
    activate(ctx) {
      provideFactoryContributionCapabilities(ctx, registry);
    },
  });

  await kernel.load({
    manifest: {
      id: 'sb.sync',
      version: '1.0.0',
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'sandboxed',
      provides: ['cap.sb-sync'],
    },
    worker: '// sb.sync',
  });

  const manifest: DistroManifest = {
    manifestVersion: DISTRO_MANIFEST_VERSION,
    id: 'tano.crash-flush-test',
    name: 'Crash Flush Test',
    version: '1.0.0',
    shell: ['tano.workbench'],
    modules: [
      {
        id: 'tano.drafts',
        requires: ['cap.sb-sync', 'workbench.buffers'],
      },
    ],
  };

  const loader = createFactoryModuleLoader(kernel, registry, context, {
    manifest,
    onError: vi.fn(),
    loaders: {
      'tano.drafts': async () => ({
        id: 'drafts',
        create: () => ({
          buffers: [
            {
              id: 'draft-provider',
              list: () => [
                { id: '1', uri: 'file:draft.md', dirty: true },
                // Even with an unresolved conflict alongside a dirty buffer, crash cascade still flushes!
                { id: '2', uri: 'file:conflict.md', dirty: false, conflict: true },
              ],
              isDirty: () => true,
              flush: flushSpy,
            },
          ],
        }),
      }),
    },
  });
  await loader.start();
  expect(kernel.inspect().modules.find((m) => m.manifest.id === 'tano.drafts')?.state).toBe('active');

  providerHost.onFailure(new Error('sandbox worker crashed'));
  await vi.waitFor(() => {
    expect(notices).toContainEqual({
      kind: 'sandbox-failure',
      id: 'sb.sync',
      message: 'sandbox worker crashed',
    });
  });

  expect(flushSpy).toHaveBeenCalledOnce();
  expect(kernel.inspect().modules.find((m) => m.manifest.id === 'tano.drafts')?.state).toBe('waiting');
  await loader.stop();
});
