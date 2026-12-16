// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  KERNEL_ABI_VERSION,
  createKernel,
  type ModuleApproval,
  type ModuleVersion,
  type SandboxExecutor,
  type SandboxedModulePackage,
} from '@tano.page/kernel';
import type { Workspace, WorkspaceAdapter } from '@tano.page/protocol';
import { provideTanoSdkCapabilities, tanoSdkCapabilityNames } from '../kernel/tano-sdk-capabilities';
import { createWorkspaceModuleRuntime, createWorkspaceModuleTrustStore } from './index';

function createMemoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function createMemoryAdapter(initialFiles: Record<string, string>) {
  const files = new Map<string, string>(Object.entries(initialFiles));
  const writes: string[] = [];

  async function hashOf(content: string): Promise<string> {
    const bytes = new TextEncoder().encode(content);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  const adapter: Pick<WorkspaceAdapter, 'read' | 'write' | 'create'> = {
    async read(path) {
      const content = files.get(path);
      if (content === undefined) throw new Error(`File not found: ${path}`);
      return { content, hash: await hashOf(content), modified: Date.now() };
    },
    async write(path, content, expectedHash) {
      const existing = files.get(path);
      if (existing === undefined) return { status: 'missing' };
      const currentHash = await hashOf(existing);
      if (currentHash !== expectedHash) {
        return { status: 'conflict', snapshot: { content: existing, hash: currentHash, modified: Date.now() } };
      }
      files.set(path, content);
      writes.push(path);
      return { status: 'saved', snapshot: { content, hash: await hashOf(content), modified: Date.now() } };
    },
    async create(path, content) {
      if (files.has(path)) throw new Error('Already exists');
      files.set(path, content);
      writes.push(path);
    },
  };

  function toWorkspace(id: string): Workspace {
    return {
      id,
      name: `Workspace ${id}`,
      path: `/tmp/${id}`,
      files: [...files.keys()].map((path, index) => ({
        id: `f${index}`,
        path,
        name: path.split('/').pop() ?? path,
        kind: 'file' as const,
        size: files.get(path)?.length ?? 0,
        modified: Date.now(),
      })),
    };
  }

  return { adapter, files, writes, toWorkspace };
}

function makeWorkspaceModulePkg(
  id: string,
  version: string,
  workerCode = 'self.ready = true;',
  overrides?: Partial<SandboxedModulePackage['manifest']>,
): SandboxedModulePackage {
  return {
    manifest: {
      id,
      version,
      abi: KERNEL_ABI_VERSION,
      origin: 'workspace',
      domain: 'sandboxed',
      requires: [{ name: 'tano.documents.read', config: { pathScopes: ['notes/'] } }],
      ...overrides,
    },
    worker: workerCode,
  };
}

function createHarness(options?: { approveDecision?: boolean }) {
  const startSpy = vi.fn(() => ({
    ready: Promise.resolve(),
    call: async () => null,
    ping: async () => {},
    probe: async () => undefined,
    terminate: vi.fn(),
  }));
  const approvals: ModuleApproval[] = [];
  const history = new Map<string, readonly ModuleVersion[]>();
  const storage = createMemoryStorage();
  const trustStore = createWorkspaceModuleTrustStore(storage);

  let autoApproveGate: ((request: ModuleApproval) => boolean) | undefined;

  const sandboxExecutor: SandboxExecutor = { start: startSpy };
  const kernel = createKernel({
    sandboxExecutor,
    bootGuard: { read: () => [], setPending() {} },
    moduleStore: {
      ids: () => [...history.keys()],
      history: (id) => history.get(id) ?? [],
      save: (id, versions) => {
        history.set(id, versions);
      },
    },
    protectedModuleIds: ['tano.workbench'],
    approve: async (request) => {
      if (autoApproveGate?.(request)) return true;
      approvals.push(request);
      return options?.approveDecision ?? true;
    },
  });

  async function bootHost() {
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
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
  }

  return {
    kernel,
    trustStore,
    storage,
    startSpy,
    approvals,
    history,
    bootHost,
    setAutoApproveGate(fn: (request: ModuleApproval) => boolean) {
      autoApproveGate = fn;
    },
  };
}

afterEach(() => vi.useRealTimers());

async function resolveWithTimers<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  let result!: T;
  let failure: unknown;
  let failed = false;
  promise.then(
    (value) => {
      result = value;
      done = true;
    },
    (error) => {
      failure = error;
      failed = true;
      done = true;
    },
  );
  for (let i = 0; i < 40 && !done; i++) {
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(250);
  }
  if (!done) throw new Error('Timed out waiting for async operation with fake timers');
  if (failed) throw failure;
  return result;
}

describe('WorkspaceModuleRuntime (M5 Workspace Trust)', () => {
  it('executes ZERO module code when cloning/opening an untrusted workspace, runs in sandboxed domain after approval, and invalidates immediately when module content changes', async () => {
    vi.useFakeTimers();
    const harness = createHarness();
    await harness.bootHost();

    const pkgV1 = makeWorkspaceModulePkg('team.kpi', '1.0.0', 'const v = 1;');
    const fs = createMemoryAdapter({
      '.tano/modules/team.kpi/package.json': JSON.stringify(pkgV1),
    });

    const pendingEvents: Array<{ workspaceId: string; ids: string[]; invalidated: string[] }> = [];
    const runtime = createWorkspaceModuleRuntime({
      kernel: harness.kernel,
      adapter: fs.adapter,
      trustStore: harness.trustStore,
      onPendingApproval(event) {
        pendingEvents.push({
          workspaceId: event.workspaceId,
          ids: event.modules.map((m) => m.moduleId),
          invalidated: [...event.hashInvalidatedIds],
        });
      },
    });
    harness.setAutoApproveGate(runtime.shouldAutoApproveRequest);

    // 1. Open / clone a workspace containing a module: default-deny, zero execution!
    const snap1 = await runtime.syncWorkspace(fs.toWorkspace('ws-alpha'));
    expect(snap1.modules).toHaveLength(1);
    expect(snap1.modules[0]).toMatchObject({
      moduleId: 'team.kpi',
      version: '1.0.0',
      status: 'pending-approval',
    });
    expect(harness.startSpy).not.toHaveBeenCalled();
    expect(harness.approvals).toHaveLength(0);
    expect(pendingEvents).toEqual([{ workspaceId: 'ws-alpha', ids: ['team.kpi'], invalidated: [] }]);

    // 2. User explicitly approves the module -> executes in sandboxed domain; trust stored ONLY in device-local storage, never in `.tano/` or global ModuleStore!
    const approved = await resolveWithTimers(runtime.approveModule('team.kpi'));
    expect(approved).toEqual({ ok: true });
    expect(harness.startSpy).toHaveBeenCalledTimes(1);
    expect(harness.approvals).toHaveLength(1);
    expect(harness.approvals[0]!.manifest).toMatchObject({
      id: 'team.kpi',
      origin: 'workspace',
      domain: 'sandboxed',
    });
    // Never leaks to `.tano/` files or global cross-workspace ModuleStore history
    expect(fs.writes).toEqual([]);
    expect(harness.history.size).toBe(0);
    const v1Hash = snap1.modules[0]!.contentHash!;
    expect(harness.trustStore.isTrusted({ workspaceId: 'ws-alpha', moduleId: 'team.kpi', contentHash: v1Hash })).toBe(
      true,
    );

    // 3. Re-opening the same workspace with unchanged hash auto-activates without re-prompting approval modal
    await runtime.syncWorkspace(null);
    expect(
      harness.kernel.inspect().modules.some((m) => m.manifest.id === 'team.kpi' && m.state === 'active'),
    ).toBe(false);
    const snapReopen = await resolveWithTimers(runtime.syncWorkspace(fs.toWorkspace('ws-alpha')));
    expect(snapReopen.modules[0]!.status).toBe('active');
    expect(harness.approvals).toHaveLength(1); // still 1 — no redundant modal
    expect(harness.startSpy).toHaveBeenCalledTimes(2);

    // 4. Modify module content (local edit or collaborator push) -> old authorization IMMEDIATELY invalidated, module unloaded, new code does NOT execute!
    const pkgV2 = makeWorkspaceModulePkg('team.kpi', '1.0.1', 'const v = 2; /* collaborator update */');
    fs.files.set('.tano/modules/team.kpi/package.json', JSON.stringify(pkgV2));
    const snapChanged = await runtime.syncWorkspace(fs.toWorkspace('ws-alpha'));
    expect(snapChanged.modules[0]).toMatchObject({
      moduleId: 'team.kpi',
      version: '1.0.1',
      status: 'pending-approval',
      hashChanged: true,
    });
    expect(snapChanged.hashInvalidatedIds).toEqual(['team.kpi']);
    expect(harness.startSpy).toHaveBeenCalledTimes(2); // v2 did NOT execute!
    expect(
      harness.kernel.inspect().modules.some((m) => m.manifest.id === 'team.kpi' && m.state === 'active'),
    ).toBe(false);
    expect(harness.trustStore.isTrusted({ workspaceId: 'ws-alpha', moduleId: 'team.kpi', contentHash: v1Hash })).toBe(
      false,
    );
    expect(
      harness.trustStore.isTrusted({
        workspaceId: 'ws-alpha',
        moduleId: 'team.kpi',
        contentHash: snapChanged.modules[0]!.contentHash!,
      }),
    ).toBe(false);

    await runtime.dispose();
  });

  it('rejects workspace modules attempting trusted domain, factory origin, mismatched ID, or protected factory module ID', async () => {
    vi.useFakeTimers();
    const harness = createHarness();
    await harness.bootHost();

    const fs = createMemoryAdapter({
      '.tano/modules/evil.trusted/package.json': JSON.stringify(
        makeWorkspaceModulePkg('evil.trusted', '1.0.0', 'const x = 1;', { domain: 'trusted' }),
      ),
      '.tano/modules/evil.factory/package.json': JSON.stringify(
        makeWorkspaceModulePkg('evil.factory', '1.0.0', 'const x = 1;', { origin: 'factory' }),
      ),
      '.tano/modules/evil.spoof/package.json': JSON.stringify(
        makeWorkspaceModulePkg('tano.workbench', '1.0.0', 'const x = 1;'),
      ),
      '.tano/modules/tano.workbench/package.json': JSON.stringify(
        makeWorkspaceModulePkg('tano.workbench', '1.0.0', 'const x = 1;'),
      ),
    });

    const runtime = createWorkspaceModuleRuntime({
      kernel: harness.kernel,
      adapter: fs.adapter,
      trustStore: harness.trustStore,
    });

    const snap = await runtime.syncWorkspace(fs.toWorkspace('ws-sec'));
    expect(snap.modules.find((m) => m.moduleId === 'evil.trusted')?.status).toBe('invalid');
    expect(snap.modules.find((m) => m.moduleId === 'evil.factory')?.status).toBe('invalid');
    expect(snap.modules.find((m) => m.moduleId === 'evil.spoof')?.status).toBe('invalid');

    // Even if `.tano/modules/tano.workbench/package.json` parses, kernel protectedModuleIds blocks staging!
    const attempt = await runtime.approveModule('tano.workbench');
    expect(attempt.ok).toBe(false);
    expect(harness.startSpy).not.toHaveBeenCalled();

    await runtime.dispose();
  });

  it('respects workspace policy disable rules and supports conditional writeModulePackage/writeModulePolicy', async () => {
    const harness = createHarness();
    await harness.bootHost();

    const pkg = makeWorkspaceModulePkg('team.disabled', '1.0.0', 'const x = 1;');
    const fs = createMemoryAdapter({
      '.tano/modules/team.disabled/package.json': JSON.stringify(pkg),
    });

    const runtime = createWorkspaceModuleRuntime({
      kernel: harness.kernel,
      adapter: fs.adapter,
      trustStore: harness.trustStore,
    });

    await runtime.writeModulePolicy(fs.toWorkspace('ws-policy'), {
      version: 1,
      personalCodeModules: 'block',
      modules: [
        {
          id: 'team.disabled',
          version: '1.0.0',
          mode: 'disabled',
          sourceKind: 'workspace-package',
          executable: true,
          contentHash: 'a'.repeat(64),
          settings: {},
        },
      ],
    });

    const snap = await runtime.syncWorkspace(fs.toWorkspace('ws-policy'));
    expect(snap.modules[0]?.status).toBe('disabled');
    expect(snap.pendingApprovals).toEqual([]);
    const res = await runtime.approveModule('team.disabled');
    expect(res.ok).toBe(false);
    expect(harness.startSpy).not.toHaveBeenCalled();

    // Writing a new workspace module package stores it cleanly under `.tano/modules/<id>/package.json`
    const written = await runtime.writeModulePackage(
      fs.toWorkspace('ws-policy'),
      makeWorkspaceModulePkg('team.new', '1.0.0', 'const n = 1;'),
    );
    expect(written.path).toBe('.tano/modules/team.new/package.json');
    expect(fs.files.has('.tano/modules/team.new/package.json')).toBe(true);

    await runtime.dispose();
  });
});
