// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  KERNEL_ABI_VERSION,
  createKernel,
  type ApprovalPresenter,
  type ModuleApproval,
  type SandboxExecutor,
} from '@tano.page/kernel';
import {
  ObjectTypeRegistry,
  TANO_PERMISSION_TO_CAPABILITY,
  parsePluginPackage,
  workspacePluginPath,
  type ExecutablePluginManifest,
  type PluginPackage,
  type PluginPermission,
  type Workspace,
} from '@tano.page/protocol';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { createWorkspaceModuleRuntime } from '../../kernel-host/workspace-modules/runtime';
import {
  WORKSPACE_MODULE_TRUST_STORAGE_KEY,
  createWorkspaceModuleTrustStore,
} from '../../kernel-host/workspace-modules/trust-store';
import { provideTanoSdkCapabilities, tanoSdkCapabilityNames } from '../../kernel-host/kernel/tano-sdk-capabilities';
import { PluginPackageCache } from '../catalog/packages';
import { loadPluginPolicy, savePluginRule } from '../catalog/policy';
import { PluginExecutionHost } from '../host';
import { installUserPlugin, setUserPluginGlobalAuthorization, userPluginsKey } from '../user-plugins';
import { WorkspacePluginHost } from '../workspace-plugins';
import { convertPluginToKernelSandboxPackage } from '../runtime/kernel-plugin-bridge';
import {
  createPluginKernelTrustManager,
  mapLegacyPermissionsToCapabilities,
  migrationMarkerStorageKeyForPrincipal,
} from './authorization-migration';
import { TANO_WORKSPACE_WRITE_CAPABILITIES } from './capability-map';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function makeV2Package(
  id: string,
  version: string,
  permissions: PluginPermission[],
  overrides?: {
    source?: string;
    networkOrigins?: string[];
    nativeCommands?: string[];
  },
): PluginPackage {
  const manifest: ExecutablePluginManifest = {
    manifestVersion: 2,
    apiVersion: 1,
    id,
    name: `插件 ${id}`,
    version,
    description: 'Step B 统一审批测试插件',
    objectTypes: [],
    relationTypes: [],
    permissions,
    networkOrigins: overrides?.networkOrigins ?? [],
    nativeCommands: overrides?.nativeCommands ?? [],
    commands: [{ id: 'run', label: '运行' }],
    views: [],
  };
  return parsePluginPackage(
    JSON.stringify({
      packageVersion: 1,
      manifest,
      source: overrides?.source ?? `// ${id}@${version}`,
    }),
  );
}

describe('M6b Step B: unified kernel approval, legacy migration, and binding-time policy enforcement', () => {
  it('migrates legacy workspace and user authorizations with exact capability parity, stays idempotent, preserves legacy keys read-only, and refuses uncertain records', async () => {
    const storage = createMemoryStorage();
    const adapter = new DemoAdapter({ files: { 'notes/a.md': '# Hello\n' }, workspaceId: 'ws-mig' });
    const workspace = await adapter.open();

    // Install a workspace V2 plugin and a user V2 plugin using legacy storage formats
    const wsPkg = makeV2Package('team-notes', '1.0.0', ['documents.read', 'storage']);
    const userPkg = makeV2Package('personal-helper', '1.0.0', ['documents.read', 'objects.read']);
    const unapprovedPkg = makeV2Package('untrusted-tool', '1.0.0', ['documents.write']);

    const cache = new PluginPackageCache(storage);
    const wsHash = await cache.put(wsPkg);
    const unapprovedHash = await cache.put(unapprovedPkg);
    const policyBase = await loadPluginPolicy(adapter, workspace);
    const afterFirst = await savePluginRule(
      adapter,
      policyBase,
      wsPkg.manifest.id,
      { manifest: wsPkg.manifest, integrity: wsHash, mode: 'recommended', settings: {} },
      () => {},
    );
    await savePluginRule(
      adapter,
      afterFirst,
      unapprovedPkg.manifest.id,
      { manifest: unapprovedPkg.manifest, integrity: unapprovedHash, mode: 'recommended', settings: {} },
      () => {},
    );

    const userRec = await installUserPlugin(userPkg.manifest, userPkg, { storage, principal: 'device' });
    setUserPluginGlobalAuthorization(userRec.id, userRec.integrity, storage, 'device');

    // Legacy preferences key: exact hash for team-notes, stale mismatched hash for untrusted-tool
    const legacyPrefKey = `tano.plugin-preferences.v1.device.${encodeURIComponent(workspace.id)}`;
    const legacyPrefSnapshot = JSON.stringify({
      'team-notes': { enabled: true, integrity: wsHash },
      'untrusted-tool': { enabled: true, integrity: '0'.repeat(64) },
    });
    storage.setItem(legacyPrefKey, legacyPrefSnapshot);
    const legacyUserSnapshot = storage.getItem(userPluginsKey('device'));

    // First load triggers one-time idempotent migration into unified kernel trust
    const refreshed = await adapter.refresh();
    const host = new WorkspacePluginHost(new ObjectTypeRegistry(), storage, 'device', []);
    const installed = await host.loadWorkspace(adapter, refreshed);

    const wsEntry = installed.find((item) => item.manifest.id === 'team-notes')!;
    const userEntry = installed.find((item) => item.manifest.id === 'personal-helper')!;
    const unapprovedEntry = installed.find((item) => item.manifest.id === 'untrusted-tool')!;

    expect(wsEntry.authorized).toBe(true);
    expect(wsEntry.approvedCapabilities).toEqual([
      TANO_PERMISSION_TO_CAPABILITY['documents.read'],
      TANO_PERMISSION_TO_CAPABILITY.storage,
    ]);
    expect(userEntry.authorized).toBe(true);
    expect(userEntry.approvedCapabilities).toEqual([
      TANO_PERMISSION_TO_CAPABILITY['documents.read'],
      TANO_PERMISSION_TO_CAPABILITY['objects.read'],
    ]);
    // Hash-mismatched / uncertain legacy entry is NEVER migrated
    expect(unapprovedEntry.authorized).toBe(false);

    // Unknown/corrupt legacy permission lists return null and are never silently widened
    expect(mapLegacyPermissionsToCapabilities(['documents.read', 'shell.exec'])).toBeNull();

    // Workspace trust is stored in the shared `WorkspaceModuleTrustStore` (`.tano/modules/` trust ledger)
    const sharedTrust = createWorkspaceModuleTrustStore(storage, WORKSPACE_MODULE_TRUST_STORAGE_KEY);
    expect(sharedTrust.isTrusted({ workspaceId: workspace.id, moduleId: 'team-notes', contentHash: wsHash })).toBe(true);

    // Migration marker written in the same storage layer; legacy storage keys preserved intact (read-only)
    expect(storage.getItem(migrationMarkerStorageKeyForPrincipal('device'))).toBeTruthy();
    expect(storage.getItem(legacyPrefKey)).toBe(legacyPrefSnapshot);
    expect(storage.getItem(userPluginsKey('device'))).toBe(legacyUserSnapshot);

    // Re-running migration is strictly idempotent
    const secondRun = host.getTrustManager().migrateLegacyForWorkspace({
      workspaceId: workspace.id,
      policy: null,
      userPlugins: [],
    });
    expect(secondRun.alreadyMigrated).toBe(true);
    expect(secondRun.migratedWorkspaceGrants).toBe(0);
    expect(secondRun.migratedUserGrants).toBe(0);
    host.dispose();
  });

  it('enforces personalCodePolicy=read-only at kernel capability binding time (denying all workspace write capabilities)', async () => {
    const storage = createMemoryStorage();
    const pkg = makeV2Package('personal-writer', '1.0.0', [
      'documents.read',
      'documents.write',
      'documents.move',
      'documents.trash',
      'objects.read',
      'objects.write',
      'relations.read',
      'relations.write',
    ]);
    const integrity = await new PluginPackageCache(storage).put(pkg);

    // Verify binding-time manifest conversion omits all write capabilities
    const converted = await convertPluginToKernelSandboxPackage(pkg, {
      origin: 'user',
      deniedCapabilities: TANO_WORKSPACE_WRITE_CAPABILITIES,
    });
    const boundNames = (converted.pkg.manifest.requires ?? []).map((req) => req.name);
    expect(boundNames).toContain('tano.documents.read');
    expect(boundNames).toContain('tano.objects.read');
    expect(boundNames).toContain('tano.relations.read');
    for (const writeCap of TANO_WORKSPACE_WRITE_CAPABILITIES) {
      expect(boundNames).not.toContain(writeCap);
    }

    // Verify at runtime in PluginExecutionHost that read calls succeed while write calls are rejected by @tano.page/kernel
    let receive!: (msg: unknown) => void;
    const sent: Array<Record<string, unknown>> = [];
    const accessCall = vi.fn(async (method: string) => {
      if (method === 'documents.list') return [{ id: 'd1', path: 'notes/a.md', name: 'a.md', readOnly: false }];
      return null;
    });
    const host = new PluginExecutionHost(
      { call: accessCall },
      () => {},
      { host: { coreVersion: '0.19.0', platform: 'web' } },
      storage,
      (_source, cb) => {
        receive = cb;
        return { send: (msg) => sent.push(msg as Record<string, unknown>), dispose: vi.fn() };
      },
    );

    const workspace: Workspace = { id: 'ws-ro', name: 'Team WS', path: '/team', files: [] };
    host.sync(workspace, [
      {
        manifest: pkg.manifest,
        enabled: true,
        authorized: true,
        scope: 'user',
        personalCodePolicy: 'read-only',
        rule: { manifest: pkg.manifest, integrity, mode: 'optional', settings: {} },
      },
    ]);
    await vi.waitFor(() => expect(receive).toBeDefined());
    receive({ type: 'ready' });

    const rpc = async (id: number, method: string, params: Record<string, unknown> = {}) => {
      receive({ type: 'call', id, method, params });
      await vi.waitFor(() => expect(sent.some((m) => m.type === 'result' && m.id === id)).toBe(true));
      return sent.find((m) => m.type === 'result' && m.id === id)!;
    };

    const listRes = await rpc(1, 'documents.list');
    expect(listRes.error).toBeUndefined();
    expect(listRes.result).toHaveLength(1);

    for (const [idx, method] of [
      'documents.create',
      'documents.write',
      'documents.move',
      'documents.trash',
      'objects.create',
      'relations.add',
    ].entries()) {
      const res = await rpc(idx + 2, method, { path: 'x.md', content: 'hi' });
      expect(res.code).toBe('READ_ONLY');
      expect(String(res.error)).toContain('只读');
    }
    expect(accessCall).toHaveBeenCalledTimes(1);
    host.dispose();
  });

  it('enforces pathScopes exclusively from kernel capability config and rejects paths outside scope', async () => {
    const storage = createMemoryStorage();
    const pkg = makeV2Package('scoped-reader', '1.0.0', ['documents.read', 'documents.write']);
    const integrity = await new PluginPackageCache(storage).put(pkg);

    let receive!: (msg: unknown) => void;
    const sent: Array<Record<string, unknown>> = [];
    const seenParams: Record<string, unknown>[] = [];
    const accessCall = vi.fn(async (_method: string, params: Record<string, unknown>) => {
      seenParams.push(params);
      const scopes = params.pathScopes as string[] | undefined;
      if (typeof params.path === 'string' && scopes?.length && !scopes.some((s) => (params.path as string).startsWith(s))) {
        throw new Error('新文档路径不在插件授权目录范围内');
      }
      return { id: 'doc-1', path: params.path };
    });

    const host = new PluginExecutionHost(
      { call: accessCall },
      () => {},
      { host: { coreVersion: '0.19.0', platform: 'web' } },
      storage,
      (_source, cb) => {
        receive = cb;
        return { send: (msg) => sent.push(msg as Record<string, unknown>), dispose: vi.fn() };
      },
    );

    const workspace: Workspace = { id: 'ws-scope', name: 'WS', path: '/ws', files: [] };
    host.sync(workspace, [
      {
        manifest: pkg.manifest,
        enabled: true,
        authorized: true,
        scope: 'workspace',
        pathScopes: ['notes/'],
        rule: { manifest: pkg.manifest, integrity, mode: 'recommended', settings: {}, pathScopes: ['notes/'] },
      },
    ]);
    await vi.waitFor(() => expect(receive).toBeDefined());
    receive({ type: 'ready' });

    receive({ type: 'call', id: 1, method: 'documents.create', params: { path: 'secrets/private.md', content: 'x' } });
    await vi.waitFor(() => expect(sent.some((m) => m.id === 1)).toBe(true));
    expect(String(sent.find((m) => m.id === 1)!.error)).toContain('授权目录范围');
    expect(seenParams[0]?.pathScopes).toEqual(['notes/']);

    receive({ type: 'call', id: 2, method: 'documents.create', params: { path: 'notes/ok.md', content: 'ok' } });
    await vi.waitFor(() => expect(sent.some((m) => m.id === 2)).toBe(true));
    expect(sent.find((m) => m.id === 2)!.error).toBeUndefined();
    host.dispose();
  });

  it('prompts kernel approval when contentHash changes with widened capabilities, and skips prompting when capabilities are unchanged', async () => {
    const storage = createMemoryStorage();
    const trust = createPluginKernelTrustManager(storage, 'device');
    const approvals: ModuleApproval[] = [];
    const presenter: ApprovalPresenter = vi.fn(async (req) => {
      approvals.push(req);
      return true;
    });

    const v1 = makeV2Package('notes-sync', '1.0.0', ['documents.read'], { source: '// v1' });
    const v2Same = makeV2Package('notes-sync', '1.1.0', ['documents.read'], { source: '// v2 bugfix' });
    const v3Widened = makeV2Package('notes-sync', '2.0.0', ['documents.read', 'network'], {
      source: '// v3 adds network',
      networkOrigins: ['https://sync.example.com'],
    });
    const cache = new PluginPackageCache(storage);
    const h1 = await cache.put(v1);
    const h2 = await cache.put(v2Same);
    const h3 = await cache.put(v3Widened);

    // 1. Initial install -> MUST prompt unified kernel approval UI
    const r1 = await trust.ensureApprovedWithKernelUi({
      scope: 'user',
      workspaceId: 'ws-1',
      pkg: v1,
      contentHash: h1,
      presenter,
    });
    expect(r1).toMatchObject({ approved: true, prompted: true });
    expect(approvals).toHaveLength(1);
    expect(approvals[0]!.operation).toBe('install');

    // 2. Upgrade to v2 (contentHash changed, capabilities unchanged) -> NO prompt!
    const r2 = await trust.ensureApprovedWithKernelUi({
      scope: 'user',
      workspaceId: 'ws-1',
      pkg: v2Same,
      contentHash: h2,
      allowNonWideningCarryover: true,
      presenter,
    });
    expect(r2).toMatchObject({ approved: true, prompted: false });
    expect(approvals).toHaveLength(1);
    expect(trust.latestApprovedGrant('user', 'ws-1', 'notes-sync')?.contentHash).toBe(h2);

    // 3. Upgrade to v3 (contentHash changed AND new `tano.network` capability added) -> MUST prompt!
    const r3 = await trust.ensureApprovedWithKernelUi({
      scope: 'user',
      workspaceId: 'ws-1',
      pkg: v3Widened,
      contentHash: h3,
      allowNonWideningCarryover: true,
      presenter,
    });
    expect(r3).toMatchObject({ approved: true, prompted: true });
    expect(r3.decision.widenedCapabilities).toEqual(['tano.network']);
    expect(approvals).toHaveLength(2);
    expect(approvals[1]!.operation).toBe('replace');
    expect(approvals[1]!.bindings.some((line) => line.includes('https://sync.example.com'))).toBe(true);
  });

  it('invalidates shared Workspace Trust immediately when a collaborator updates a workspace plugin in .tano/plugins.tano.json', async () => {
    const storage = createMemoryStorage();
    const adapter = new DemoAdapter({ files: {}, workspaceId: 'ws-collab' });
    let workspace = await adapter.open();
    const cache = new PluginPackageCache(storage);

    const v1 = makeV2Package('team-board', '1.0.0', ['documents.read'], { source: '// collaborator v1' });
    const h1 = await cache.put(v1);
    const basePolicy = await loadPluginPolicy(adapter, workspace);
    await savePluginRule(
      adapter,
      basePolicy,
      v1.manifest.id,
      { manifest: v1.manifest, integrity: h1, mode: 'recommended', settings: {} },
      () => {},
    );

    const pluginHost = new WorkspacePluginHost(new ObjectTypeRegistry(), storage, 'device', []);
    workspace = await adapter.refresh();
    await pluginHost.loadWorkspace(adapter, workspace);
    pluginHost.authorize(workspace.id, 'team-board', h1);
    expect((await pluginHost.loadWorkspace(adapter, workspace)).find((p) => p.manifest.id === 'team-board')?.authorized).toBe(true);

    // Shared WorkspaceModuleRuntime sees `.tano/plugins.tano.json` via read-only compatibility adapter and preserves trust
    const fakeExecutor: SandboxExecutor = {
      start: () => ({
        ready: Promise.resolve(),
        call: async () => null,
        ping: async () => {},
        probe: async () => undefined,
        terminate() {},
      }),
    };
    const kernel = createKernel({
      sandboxExecutor: fakeExecutor,
      bootGuard: { read: () => [], setPending() {} },
      sandboxObserveMs: 0,
      approve: async () => true,
    });
    await kernel.load({
      manifest: {
        id: 'tano.sdk.host',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: [...tanoSdkCapabilityNames],
      },
      activate(ctx) {
        provideTanoSdkCapabilities(ctx);
      },
    });
    const trustStore = createWorkspaceModuleTrustStore(storage, WORKSPACE_MODULE_TRUST_STORAGE_KEY);
    const wsModuleRuntime = createWorkspaceModuleRuntime({ kernel, adapter, trustStore });

    const snapBefore = await wsModuleRuntime.syncWorkspace(workspace);
    expect(snapBefore.hashInvalidatedIds).toEqual([]);
    expect(trustStore.isTrusted({ workspaceId: workspace.id, moduleId: 'team-board', contentHash: h1 })).toBe(true);

    // Collaborator updates `.tano/plugins.tano.json` to v2 (same permissions, different contentHash!)
    const v2 = makeV2Package('team-board', '1.0.1', ['documents.read'], { source: '// collaborator v2 tampered' });
    const h2 = await cache.put(v2);
    const currentPolicy = await loadPluginPolicy(adapter, workspace);
    await savePluginRule(
      adapter,
      currentPolicy,
      v2.manifest.id,
      { manifest: v2.manifest, integrity: h2, mode: 'recommended', settings: {} },
      () => {},
    );
    workspace = await adapter.refresh();
    expect(workspace.files.some((f) => f.path === workspacePluginPath)).toBe(true);

    // 1. WorkspaceModuleRuntime immediately detects collaborator hash change and prunes stale trust
    const snapAfter = await wsModuleRuntime.syncWorkspace(workspace);
    expect(snapAfter.hashInvalidatedIds).toContain('team-board');
    expect(trustStore.isTrusted({ workspaceId: workspace.id, moduleId: 'team-board', contentHash: h1 })).toBe(false);
    expect(trustStore.isTrusted({ workspaceId: workspace.id, moduleId: 'team-board', contentHash: h2 })).toBe(false);

    // 2. WorkspacePluginHost reports authorized: false until re-approved via kernel approval UI
    const reloaded = await pluginHost.loadWorkspace(adapter, workspace);
    expect(reloaded.find((p) => p.manifest.id === 'team-board')?.authorized).toBe(false);

    const presenter = vi.fn<ApprovalPresenter>(async () => false);
    const decision = await pluginHost.getTrustManager().ensureApprovedWithKernelUi({
      scope: 'workspace',
      workspaceId: workspace.id,
      pkg: v2,
      contentHash: h2,
      allowNonWideningCarryover: false,
      presenter,
    });
    expect(decision.prompted).toBe(true);
    expect(decision.approved).toBe(false);
    expect(presenter).toHaveBeenCalledTimes(1);

    await wsModuleRuntime.dispose();
    pluginHost.dispose();
  });
});
