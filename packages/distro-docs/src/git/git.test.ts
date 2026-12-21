// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { parsePluginPackage, type WorkspaceAdapter } from '@tano.page/protocol';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as activation from '@tano.page/workbench/platform/native-bridge';
import { invoke } from '@tauri-apps/api/core';
import {
  CapabilityBridgeError,
  createCapabilityBridge,
} from '@tano.page/workbench/kernel-host/factory/capability-bridge';
import {
  DISTRO_MANIFEST_VERSION,
  resolveDistroModules,
  type DistroManifest,
} from '@tano.page/workbench/kernel-host/factory/distro-manifest-schema';
import {
  tanoFactoryModuleLoaders,
  tanoWorkbenchDistroManifest,
} from '../kernel-host/factory/distro-manifest';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/kernel-host/factory/modules';
import { PluginPackageCache } from '@tano.page/workbench/plugins/catalog/packages';
import { PluginExecutionHost } from '@tano.page/workbench/plugins/host';
import type { LegacyMockPluginSandboxFactory } from '@tano.page/workbench/plugins/kernel/plugin-sandbox-executor';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import {
  createWorkbenchContributionRegistry,
  type FactoryContributionContext,
} from '@tano.page/workbench/shell/contributions';
import { useTrustedAssistantTools } from '@tano.page/workbench/shell/contributions/assistant-tools';
import {
  useWorkspaceSyncArbitrator,
  type SyncBackendCapability,
} from '@tano.page/workbench/shell/sync-backend';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import WorkspaceSyncPanel from './components/WorkspaceSyncPanel.vue';
import { gitContribution } from './contribution';
import { useGitStore } from './store';
import { createGitClient } from './client';
import { GIT_POLL_INTERVAL_MS } from './types';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: () => false }));

const createdPinia: ReturnType<typeof createPinia>[] = [];

function createDesktopAdapter(files: Record<string, string> = { 'note.md': '# Hello\n' }): WorkspaceAdapter {
  const base = new DemoAdapter({ files });
  return Object.assign(Object.create(Object.getPrototypeOf(base)), base, {
    mode: 'desktop' as const,
  });
}

async function bootGitFixture(options?: {
  native?: boolean;
  mobile?: boolean;
  online?: boolean;
  featureEnabled?: boolean;
}) {
  const native = options?.native ?? true;
  const mobile = options?.mobile ?? false;
  const base = new DemoAdapter({ files: { 'note.md': '# Hello\n' } });
  const adapter: WorkspaceAdapter = options?.online
    ? Object.assign(Object.create(Object.getPrototypeOf(base)), base, { mode: 'web' as const })
    : createDesktopAdapter();

  const pinia = configureWorkbench(createPinia(), { adapter, native, mobile });
  createdPinia.push(pinia);
  setActivePinia(pinia);
  const store = useWorkspaceStore(pinia);
  await store.initialize();
  if (!store.workspace) {
    await store.openWorkspace('/mock-workspace');
  }
  const note = store.workspace!.files.find((item) => item.path === 'note.md')!;
  await store.openFile(note);

  const kernel = createKernel();
  const registry = createWorkbenchContributionRegistry();
  const context: FactoryContributionContext = { pinia, store, native, mobile };
  await kernel.load({
    manifest: {
      id: 'tano.workbench',
      version: '1.0.0',
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      provides: [...factoryCapabilityNames, 'workspace.session'],
    },
    activate(ctx) {
      provideFactoryContributionCapabilities(ctx, registry);
      ctx.provide('workspace.session', {});
    },
  });

  const gitEntry = tanoWorkbenchDistroManifest.modules.find((entry) => entry.id === 'tano.git')!;
  const manifest: DistroManifest = {
    manifestVersion: DISTRO_MANIFEST_VERSION,
    id: 'tano.git-test',
    name: 'Git Test Distro',
    version: '1.0.0',
    shell: ['tano.workbench'],
    modules: [gitEntry],
  };

  const bridge = createCapabilityBridge();
  const onError = vi.fn();
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    manifest,
    loaders: { 'tano.git': async () => gitContribution },
    capabilityBridge: bridge,
    onError,
  });

  await loader.start();
  return { adapter, pinia, store, kernel, registry, loader, bridge, onError };
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  localStorage.clear();
  for (const pinia of createdPinia.splice(0)) {
    disposePinia(pinia);
  }
});

describe('tano.git factory trusted module', () => {
  it('stops Git polling and withdraws services after a renewal failure', async () => {
    const runtime = vi.spyOn(activation, 'isNativeRuntime').mockReturnValue(true);
    const release = vi.fn(async () => {});
    const query = vi.fn(async (name: string) => name === 'workspace_sync'
      ? { backend: null, lastSynced: null, message: '', conflicts: [] }
      : { branch: 'main', detached: false, entries: [], commits: [] });
    const claim = vi.spyOn(activation, 'claimNativeActivation').mockImplementation(() => ({
      ready: Promise.resolve(), release, invoke: query as typeof activation.nativeInvoke,
    }));
    try {
      vi.useFakeTimers();
      const { pinia, loader, registry, kernel } = await bootGitFixture();
      const git = useGitStore(pinia);
      const lose = claim.mock.calls.find(([id]) => id === 'tano.git')![1]!;
      expect(git.started).toBe(true);
      lose();
      expect(git.started).toBe(false);
      await vi.advanceTimersByTimeAsync(5);
      expect(release).toHaveBeenCalledOnce();
      expect(kernel.inspect().capabilities['git.query']).toBeUndefined();
      expect(registry.get('commands', 'workbench.git.sync-now')).toBeUndefined();
      expect(useTrustedAssistantTools(pinia).list().some(item => item.id === 'git')).toBe(false);
      const calls = query.mock.calls.length;
      await vi.advanceTimersByTimeAsync(GIT_POLL_INTERVAL_MS * 2);
      expect(query).toHaveBeenCalledTimes(calls);
      await loader.load('tano.git');
      const replacement = useGitStore(pinia);
      expect(replacement).not.toBe(git);
      git.start();
      expect(git.started).toBe(false);
      lose();
      expect(replacement.started).toBe(true);
      await loader.stop();
    } finally {
      claim.mockRestore();
      runtime.mockRestore();
    }
  });

  it('rejects the old backend response after the factory loader reactivates Git', async () => {
    let release!: () => void;
    const wait = new Promise<void>(done => { release = done; });
    let blocked = false;
    vi.mocked(invoke).mockImplementation(async (name, data) => {
      if (name !== 'workspace_sync') return { branch:'main', detached:false, entries:[] };
      if ((data as {request:{action:string}}).request.action === 'run') {
        blocked = true;
        await wait;
        return { backend:null, lastSynced:null, message:'', conflicts:[] };
      }
      return { backend:'git', lastSynced:null, message:'', conflicts:[] };
    });
    const { pinia, store, loader } = await bootGitFixture();
    const owner = useWorkspaceSyncArbitrator(pinia);
    const id = store.workspace!.id;
    try {
      await vi.waitFor(() => expect(useGitStore(pinia).status.branch).toBe('main'));
      const pending = owner.syncNow(id,'git');
      await vi.waitFor(() => expect(blocked).toBe(true));
      await loader.unload('tano.git');
      await loader.load('tano.git');
      await vi.waitFor(() => expect(useGitStore(pinia).syncState.backend).toBe('git'));
      release();
      await expect(pending).rejects.toThrow(/切换/);
      expect(owner.activeBackendId(id)).toBe('git');
    } finally {
      release();
      await loader.stop();
      store.dispose();
    }
  });

  it.each(['collaboration', 'backend', 'empty status error'])('blocks synchronization on %s change', async phase => {
    const actions: string[] = [];
    let fail = false;
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command !== 'workspace_sync') return { branch:'initial', detached:false, entries:[] };
      const { action } = (payload as {request:{action:string}}).request;
      actions.push(action);
      if (fail && action === 'status') throw new Error();
      return {backend:'git',lastSynced:null,message:'',conflicts:[]};
    });
    const { pinia, store, loader } = await bootGitFixture();
    const git = useGitStore(pinia);
    const arb = useWorkspaceSyncArbitrator(pinia);
    try {
      await vi.waitFor(() => expect(git.status.branch).toBe('initial'));
      vi.spyOn(store,'flush').mockImplementation(async () => {
        if (phase === 'collaboration') arb.setCollaborationChecker(() => true);
        if (phase === 'backend') arb.observeActive(store.workspace!.id, 'cloud');
        return true;
      });
      vi.spyOn(store,'refresh').mockResolvedValue(undefined);
      fail = phase === 'empty status error';
      await git.tick();
      expect(actions).toEqual(['status','status']);
    } finally {
      await loader.stop();
      store.dispose();
    }
  });

  it.each(['poll', 'configure', 'hydrate', 'query', 'refresh'] as const)(
    'blocks late %s work after Git restarts in the same workspace', async phase => {
      vi.mocked(invoke).mockImplementation(async name => name === 'workspace_sync'
        ? { backend: null, lastSynced: null, message: '', conflicts: [] }
        : { branch: 'initial', detached: false, entries: [] });
      const { pinia, store, loader } = await bootGitFixture();
      const git = useGitStore(pinia);
      await vi.waitFor(() => expect(git.status.branch).toBe('initial'));
      git.dispose();
      const active = { backend: 'git' as const, lastSynced: null, message: '', conflicts: [] };
      const status = { branch: 'current', detached: false, entries: [] };
      const stale = createGitClient();
      const next = createGitClient();
      let release!: () => void;
      const pending = new Promise<void>(done => { release = done; });
      const hold = vi.fn(async () => { await pending; });
      const currentSync = vi.spyOn(next, 'invokeWorkspaceSync').mockResolvedValue(active);
      const currentQuery = vi.spyOn(next, 'queryGitStatus').mockResolvedValue(status);
      vi.spyOn(next, 'queryGitLog').mockResolvedValue({ path:null, commits:[] });
      vi.spyOn(stale, 'queryGitStatus').mockImplementation(async () => {
        if (phase === 'query') await hold();
        return { ...status, branch: 'old' };
      });
      vi.spyOn(stale, 'invokeWorkspaceSync').mockImplementation(async (_id, action) => {
        if (phase === 'hydrate' || (phase === 'configure' && action === 'configure')) await hold();
        return active;
      });
      vi.spyOn(store, 'flush').mockResolvedValue(true);
      vi.spyOn(store, 'refresh').mockImplementation(async () => { if (phase === 'refresh') await hold(); });
      try {
        git.start(stale);
        let prior: Promise<unknown> | undefined;
        if (phase !== 'hydrate' && phase !== 'query') {
          await vi.waitFor(() => expect(git.status.branch).toBe('old'));
          if (phase === 'poll') {
            vi.mocked(stale.invokeWorkspaceSync).mockImplementationOnce(async () => { await hold(); return active; });
            prior = git.tick();
          } else if (phase === 'configure') prior = git.enableSync('fixture');
          else prior = git.syncNow();
        }
        await vi.waitFor(() => expect(hold).toHaveBeenCalledTimes(1));
        git.dispose();
        git.start(next);
        await vi.waitFor(() => expect(git.status.branch).toBe('current'));
        release();
        if (phase === 'configure' || phase === 'refresh') await expect(prior).rejects.toThrow(/切换/);
        else await prior;
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(git.status.branch).toBe('current');
        expect(currentSync.mock.calls.map(call => call[1])).toEqual(['status']);
        expect(currentQuery).toHaveBeenCalledTimes(1);
      } finally {
        release();
        git.dispose();
        await loader.stop();
        store.dispose();
      }
    },
  );

  it('registers in tanoWorkbenchDistroManifest and skips web, mobile, and online workspaces', () => {
    const entry = tanoWorkbenchDistroManifest.modules.find((item) => item.id === 'tano.git');
    expect(entry).toBeDefined();
    expect(entry?.domain).toBe('trusted');
    expect(entry?.origin).toBe('factory');
    expect(entry?.platforms).toEqual(['desktop']);
    expect(entry?.localWorkspaceOnly).toBe(true);
    expect(entry?.provides).toEqual(['git.query', 'sync.backend']);
    expect(tanoFactoryModuleLoaders['tano.git']).toBeTypeOf('function');

    const ids = (env: Parameters<typeof resolveDistroModules>[1]) =>
      resolveDistroModules(tanoWorkbenchDistroManifest, env).map((item) => item.id);

    expect(ids({ platform: 'desktop', onlineWorkspace: false })).toContain('tano.git');
    expect(ids({ platform: 'desktop', onlineWorkspace: true })).not.toContain('tano.git');
    expect(ids({ platform: 'web' })).not.toContain('tano.git');
    expect(ids({ platform: 'mobile' })).not.toContain('tano.git');
  });

  it('loads, polls every 30s, cleanly unloads without touching repo state, keeps editing working, and rebuilds on reload', async () => {
    vi.useFakeTimers();
    let syncRuns = 0;
    let disableCalls = 0;
    const durableState = {
      backend: 'git' as const,
      lastSynced: 1_700_000_000_000,
      message: '文件已同步',
      conflicts: [] as string[],
    };

    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === 'workspace_sync') {
        const req = (payload as { request: { action: string } }).request;
        if (req.action === 'status') return { ...durableState };
        if (req.action === 'run') {
          syncRuns++;
          return { ...durableState, lastSynced: 1_700_000_030_000 };
        }
        if (req.action === 'disable') {
          disableCalls++;
          return { backend: null, lastSynced: null, message: '同步已停用', conflicts: [] };
        }
      }
      if (command === 'workspace_git_query') {
        const { kind } = payload as { kind: string };
        if (kind === 'status') return { branch: 'main', detached: false, entries: [{ path: 'note.md', index: ' ', worktree: 'M', originalPath: null }] };
        if (kind === 'log') return { path: null, commits: [] };
      }
      return null;
    });

    const { adapter, pinia, store, kernel, registry, loader, onError } = await bootGitFixture();
    await vi.advanceTimersByTimeAsync(10);
    expect(onError).not.toHaveBeenCalled();

    const git = useGitStore(pinia);
    const arbitrator = useWorkspaceSyncArbitrator(pinia);
    const assistantTools = useTrustedAssistantTools(pinia);

    // Loaded state
    expect(kernel.inspect().capabilities['git.query']).toBe('tano.git');
    expect(kernel.inspect().capabilities['sync.backend']).toBe('tano.git');
    expect(registry.get('topbarItems', 'git-status')).toBeDefined();
    expect(registry.get('regions', 'git-modals')).toBeDefined();
    expect(registry.get('uiTreeProviders', 'git')).toBeDefined();
    expect(registry.get('commands', 'workbench.git.sync-now')).toBeDefined();
    expect(arbitrator.hasAvailableBackend(store.workspace!.id)).toBe(true);
    expect(assistantTools.list().some((provider) => provider.id === 'git')).toBe(true);
    expect(git.status.branch).toBe('main');
    expect(git.syncState.backend).toBe('git');

    // 30s polling runs sync
    await vi.advanceTimersByTimeAsync(GIT_POLL_INTERVAL_MS);
    expect(syncRuns).toBe(1);

    // Open panel, then unload module
    git.openPanel('sync');
    expect(git.panelOpen).toBe(true);

    await loader.unload('tano.git');

    // Everything withdrawn cleanly; local git/sync config NOT disabled
    expect(disableCalls).toBe(0);
    expect(git.started).toBe(false);
    expect(git.panelOpen).toBe(false);
    expect(kernel.inspect().capabilities['git.query']).toBeUndefined();
    expect(kernel.inspect().capabilities['sync.backend']).toBeUndefined();
    expect(registry.get('topbarItems', 'git-status')).toBeUndefined();
    expect(registry.get('regions', 'git-modals')).toBeUndefined();
    expect(registry.get('uiTreeProviders', 'git')).toBeUndefined();
    expect(registry.get('commands', 'workbench.git.sync-now')).toBeUndefined();
    expect(arbitrator.hasAvailableBackend(store.workspace!.id)).toBe(false);
    expect(assistantTools.list().some((provider) => provider.id === 'git')).toBe(false);

    // Polling completely stopped after unload
    await vi.advanceTimersByTimeAsync(GIT_POLL_INTERVAL_MS * 3);
    expect(syncRuns).toBe(1);

    // Workspace editing continues unaffected
    store.edit('# Hello\n\nEdited while tano.git is unloaded\n');
    await store.flush();
    expect((await adapter.read('note.md')).content).toBe('# Hello\n\nEdited while tano.git is unloaded\n');

    // Reload rebuilds repository and sync state from durable native host
    durableState.conflicts = ['note.md'];
    await loader.load('tano.git');
    await vi.advanceTimersByTimeAsync(10);
    const reloaded = useGitStore(pinia);
    expect(reloaded).not.toBe(git);
    expect(git.started).toBe(false);
    expect(reloaded.started).toBe(true);
    expect(reloaded.status.branch).toBe('main');
    expect(reloaded.syncState.backend).toBe('git');
    expect(reloaded.syncState.conflicts).toEqual(['note.md']);
    expect(arbitrator.hasAvailableBackend(store.workspace!.id)).toBe(true);

    // When conflicts exist, 30s polling pauses auto-sync
    await vi.advanceTimersByTimeAsync(GIT_POLL_INTERVAL_MS);
    expect(syncRuns).toBe(1);

    await loader.stop();
    store.dispose();
  });

  it('exposes git.query to sandbox via CapabilityBridge, routes legacy native.invoke(git.*) through git.query, and keeps sync.backend private', async () => {
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === 'workspace_sync') {
        return { backend: null, lastSynced: null, message: '', conflicts: [] };
      }
      if (command === 'workspace_git_query') {
        const { kind, args } = payload as { kind: string; args: Record<string, unknown> };
        if (kind === 'status') {
          return {
            branch: 'dev',
            detached: false,
            entries: [{ path: 'note.md', index: ' ', worktree: 'M', originalPath: null }],
          };
        }
        if (kind === 'diff') {
          return { path: String(args.path), staged: Boolean(args.staged), patch: '@@ -1 +1 @@\n-old\n+new\n' };
        }
        if (kind === 'log') {
          return {
            path: args.path ?? null,
            commits: [{ id: 'a'.repeat(40), shortId: 'aaaaaaa', author: 'Test', date: '2026-12-11T00:00:00Z', subject: 'init' }],
          };
        }
      }
      return null;
    });

    const { store, loader, bridge } = await bootGitFixture();

    // 1. Approval descriptor & direct CapabilityBridge call for git.query
    const approval = bridge.describeForApproval('git', 'query');
    expect(approval).toMatchObject({
      capabilityName: 'git.query',
      providerModuleId: 'tano.git',
      exposed: true,
    });
    expect(approval?.approvalSummary).toContain('只读');

    const status = await bridge.callTrustedCapabilityFromSandbox(
      { moduleId: 'community.viewer', origin: 'community' },
      'git',
      'query',
      { kind: 'status' },
    );
    expect(status).toEqual({
      branch: 'dev',
      detached: false,
      entries: [{ path: 'note.md', index: ' ', worktree: 'M', originalPath: null }],
    });

    // 2. sync.backend is NEVER exposed to sandbox
    await expect(
      bridge.callTrustedCapabilityFromSandbox(
        { moduleId: 'community.viewer', origin: 'community' },
        'sync',
        'backend',
        {},
      ),
    ).rejects.toMatchObject({ code: 'NOT_EXPOSED_TO_SANDBOX' } satisfies Partial<CapabilityBridgeError>);

    // 3. Legacy sandbox native.invoke('git.status' | 'git.diff' | 'git.log') routes through git.query with NO static services.native
    const pkg = parsePluginPackage(
      JSON.stringify({
        packageVersion: 1,
        manifest: {
          manifestVersion: 2,
          apiVersion: 1,
          id: 'legacy-git-reader',
          name: 'Legacy Git Reader',
          version: '1.0.0',
          description: 'Tests legacy native.invoke compatibility',
          objectTypes: [],
          relationTypes: [],
          permissions: ['native'],
          nativeCommands: ['git.status', 'git.diff', 'git.log'],
        },
        source: '// test',
      }),
    );
    const integrity = await new PluginPackageCache().put(pkg);
    let receive!: (value: unknown) => void;
    const send = vi.fn();
    const factory: LegacyMockPluginSandboxFactory = (_source, callback) => {
      receive = callback;
      return { send, dispose: vi.fn() };
    };
    const host = new PluginExecutionHost(
      { call: vi.fn() },
      () => {},
      { capabilityBridge: bridge },
      localStorage,
      factory,
    );
    try {
      host.sync(store.workspace!, [
        {
          manifest: pkg.manifest,
          enabled: true,
          authorized: true,
          rule: { manifest: pkg.manifest, integrity, mode: 'required', settings: {} },
        },
      ]);
      await vi.waitFor(() => expect(receive).toBeDefined());
      receive({ type: 'ready' });

      receive({ type: 'call', id: 1, method: 'hostInfo', params: {} });
      await vi.waitFor(() =>
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 1,
            result: expect.objectContaining({
              capabilities: expect.arrayContaining(['native:git.status', 'native:git.diff', 'native:git.log']),
            }),
          }),
        ),
      );

      receive({ type: 'call', id: 2, method: 'native.invoke', params: { command: 'git.status', args: {} } });
      await vi.waitFor(() =>
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 2,
            result: expect.objectContaining({ branch: 'dev' }),
          }),
        ),
      );

      receive({ type: 'call', id: 3, method: 'native.invoke', params: { command: 'git.diff', args: { path: 'note.md', staged: false } } });
      await vi.waitFor(() =>
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 3,
            result: expect.objectContaining({ path: 'note.md', patch: expect.stringContaining('+new') }),
          }),
        ),
      );

      // Unload tano.git -> native.invoke('git.status') and CapabilityBridge both reject cleanly
      await loader.unload('tano.git');
      receive({ type: 'call', id: 4, method: 'native.invoke', params: { command: 'git.status', args: {} } });
      await vi.waitFor(() =>
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({
            id: 4,
            error: expect.stringContaining('本机命令不可用'),
          }),
        ),
      );

      await expect(
        bridge.callTrustedCapabilityFromSandbox(
          { moduleId: 'community.viewer', origin: 'community' },
          'git',
          'query',
          { kind: 'status' },
        ),
      ).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    } finally {
      host.dispose();
    }

    await loader.stop();
    store.dispose();
  });

  it('arbitrates single sync backend exclusion, flushes drafts before sync, and exposes AUTP confirm risks and assistantTools', async () => {
    const calls: string[] = [];
    vi.mocked(invoke).mockImplementation(async (command, payload) => {
      if (command === 'workspace_sync') {
        const req = (payload as { request: { action: string; remote?: string } }).request;
        calls.push(`${req.action}:${req.remote ?? ''}`);
        if (req.action === 'status') {
          return { backend: null, lastSynced: null, message: '', conflicts: [] };
        }
        if (req.action === 'configure') {
          return { backend: 'git', lastSynced: null, message: 'Git 同步已启用', conflicts: [] };
        }
        if (req.action === 'run') {
          return { backend: 'git', lastSynced: 1_700_000_000_100, message: '文件已同步', conflicts: [] };
        }
        if (req.action === 'disable') {
          return { backend: null, lastSynced: null, message: '同步已停用，本地文件与历史保留', conflicts: [] };
        }
      }
      if (command === 'workspace_git_query') {
        const { kind } = payload as { kind: string };
        if (kind === 'status') return { branch: 'main', detached: false, entries: [] };
        if (kind === 'diff') return { path: 'note.md', staged: false, patch: '@@ -1 +1 @@\n-a\n+b\n' };
        if (kind === 'log') return { path: null, commits: [] };
      }
      return null;
    });

    const { pinia, store, registry, loader } = await bootGitFixture();
    const arbitrator = useWorkspaceSyncArbitrator(pinia);
    const wsId = store.workspace!.id;

    // 1. Mutual exclusion: another backend (`cloud`) owns the workspace -> Git enable rejected
    const fakeCloud: SyncBackendCapability = {
      id: 'cloud',
      label: 'Tano 云端',
      isAvailable: () => true,
      status: async () => ({ backend: 'cloud', active: true, busy: false, lastSynced: null, message: '', error: '', conflicts: [] }),
      enable: async () => ({ backend: 'cloud', active: true, busy: false, lastSynced: null, message: '', error: '', conflicts: [] }),
      disable: async () => ({ backend: null, active: false, busy: false, lastSynced: null, message: '', error: '', conflicts: [] }),
      syncNow: async () => ({ backend: 'cloud', active: true, busy: false, lastSynced: null, message: '', error: '', conflicts: [] }),
      conflicts: async () => [],
    };
    const unregisterCloud = arbitrator.register(fakeCloud);
    await arbitrator.enable(wsId, 'cloud');
    await expect(arbitrator.enable(wsId, 'git', { remote: 'https://example.com/repo.git' })).rejects.toThrow(/云端/);

    // Release cloud -> realtime collaboration active still blocks Git
    await arbitrator.disable(wsId, 'cloud');
    unregisterCloud();
    const clearCollab = arbitrator.setCollaborationChecker(() => true);
    await expect(arbitrator.enable(wsId, 'git', { remote: 'https://example.com/repo.git' })).rejects.toThrow(/实时协作/);
    clearCollab();

    // Flush failure blocks Git enable before invoking native command
    const flushSpy = vi.spyOn(store, 'flush').mockResolvedValueOnce(false);
    await expect(arbitrator.enable(wsId, 'git', { remote: 'https://example.com/repo.git' })).rejects.toThrow(/未保存修改/);
    expect(flushSpy).toHaveBeenCalledTimes(1);

    // Enable succeeds after flush passes
    const enabled = await arbitrator.enable(wsId, 'git', { remote: 'https://example.com/repo.git' });
    expect(enabled.backend).toBe('git');
    expect(calls).toContain('configure:https://example.com/repo.git');
    expect(calls).toContain('run:');

    // 2. AUTP subtree provider & confirm risk annotations
    const uiProvider = registry.get('uiTreeProviders', 'git')!.create({} as never);
    const [gitNode] = await uiProvider.provideChildren('workbench', { id: 'workbench', kind: 'app', label: 'Tano' });
    expect(gitNode?.id).toBe('git:workspace');
    expect(gitNode?.actions?.find((a) => a.name === 'disable_sync')?.risk).toBe('confirm');
    expect(gitNode?.actions?.find((a) => a.name === 'sync_now')?.risk).toBe('reversible');

    // Panel DOM renders data-autp-risk="confirm" on enable & disable buttons
    const git = useGitStore(pinia);
    git.activeTab = 'sync';
    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp(WorkspaceSyncPanel, { workspaceId: wsId });
    app.use(pinia);
    app.mount(host);
    try {
      await nextTick();
      expect(host.querySelector('[data-autp-id="git.sync.disable"]')?.getAttribute('data-autp-risk')).toBe('confirm');
      await arbitrator.disable(wsId, 'git');
      await nextTick();
      expect(host.querySelector('[data-autp-id="git.sync.enable"]')?.getAttribute('data-autp-risk')).toBe('confirm');
    } finally {
      app.unmount();
      host.remove();
    }

    // 3. Assistant tools: read tools execute directly; git_sync_now returns write proposal & applies via arbitrator
    const assistantProvider = useTrustedAssistantTools(pinia).findByNamespace('tano.git')!;
    expect(assistantProvider).toBeDefined();
    expect(
      assistantProvider.listTools({ workspaceReadOnly: false, inline: false, background: false }).map((item) => item.function.name),
    ).toEqual(['git_status', 'git_diff', 'git_log', 'git_sync_now']);
    expect(
      assistantProvider.listTools({ workspaceReadOnly: true, inline: false, background: false }).map((item) => item.function.name),
    ).toEqual(['git_status', 'git_diff', 'git_log']);

    const signal = new AbortController().signal;
    const statusResult = await assistantProvider.executeTool('git_status', {}, { workspaceId: wsId, runId: 'r1', readOnly: false, signal });
    expect(statusResult.kind).toBe('result');

    const diffResult = await assistantProvider.executeTool('git_diff', { path: 'note.md' }, { workspaceId: wsId, runId: 'r1', readOnly: false, signal });
    expect(diffResult.kind).toBe('result');

    const logResult = await assistantProvider.executeTool('git_log', { limit: 10 }, { workspaceId: wsId, runId: 'r1', readOnly: false, signal });
    expect(logResult.kind).toBe('result');

    const syncProposalOutcome = await assistantProvider.executeTool('git_sync_now', {}, { workspaceId: wsId, runId: 'r1', readOnly: false, signal });
    expect(syncProposalOutcome.kind).toBe('proposal');
    if (syncProposalOutcome.kind === 'proposal') {
      expect(syncProposalOutcome.proposal.extensionAction?.effect).toBe('write');
      expect(syncProposalOutcome.proposal.extensionAction?.namespace).toBe('tano.git');
      await arbitrator.enable(wsId, 'git', { remote: 'https://example.com/repo.git' });
      const applied = await assistantProvider.applyProposal!(
        syncProposalOutcome.proposal.extensionAction!.action,
        syncProposalOutcome.proposal.extensionAction!.payload,
        syncProposalOutcome.proposal,
      );
      expect(applied.after).toContain('文件已同步');

      const command = registry.get('commands', 'workbench.git.sync-now')!;
      const resolved = 'resolve' in command ? command.resolve({} as never) : command;
      const factory = registry.get('uiTreeProviders', 'git')!;
      const action = syncProposalOutcome.proposal.extensionAction!;
      await loader.unload('tano.git');
      await loader.load('tano.git');
      await vi.waitFor(() => expect(useGitStore(pinia).canSync).toBe(true));
      const dispatch = vi.spyOn(arbitrator, 'syncNow');
      try {
        const late = factory.create({} as never);
        const attempts = await Promise.allSettled([
          resolved.run(),
          uiProvider.executeAction!('git:workspace', 'sync_now', {}),
          late.executeAction!('git:workspace', 'sync_now', {}),
          assistantProvider.applyProposal!(action.action, action.payload, syncProposalOutcome.proposal),
        ]);
        expect(dispatch).not.toHaveBeenCalled();
        expect(attempts.slice(1).map(item => item.status)).toEqual(['rejected', 'rejected', 'rejected']);
        expect(assistantProvider.listTools({ workspaceReadOnly: false, inline: false, background: false })).toEqual([]);
        const live = registry.get('uiTreeProviders', 'git')!.create({} as never);
        await live.executeAction!('git:workspace', 'sync_now', {});
        expect(dispatch).toHaveBeenCalledOnce();
      } finally {
        dispatch.mockRestore();
      }
    }

    await loader.stop();
    store.dispose();
  });
});
