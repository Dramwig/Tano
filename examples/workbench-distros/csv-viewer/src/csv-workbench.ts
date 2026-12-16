// SPDX-License-Identifier: Apache-2.0
import {
  createKernel,
  type ApprovalPresenter,
  type BootGuardStore,
  type ModuleStore,
  type ModuleVersion,
  type SandboxExecutor,
  type SandboxHost,
  type SandboxInstance,
  type SandboxedModulePackage,
} from '@tano.page/kernel';
import type { FileSnapshot } from '@tano.page/protocol';
import type { Pinia } from 'pinia';
import { defineComponent, h } from 'vue';
import { useWorkbenchContributions } from '@tano.page/workbench/distro';
import { DemoAdapter } from '@tano.page/workspace/adapter';
import { WORKSPACE_CAPABILITY_NAMES } from '@tano.page/workspace/workspace/distro/contribution';
import { isSupportedViewerPath, parseCsv, type ParsedCsv } from './csv-parser';

export type SafeWriteOutcome =
  | { status: 'saved'; snapshot: FileSnapshot }
  | {
      status: 'conflict';
      conflictPath: string;
      externalSnapshot: FileSnapshot;
      localContent: string;
    };

export interface WorkspaceTrustState {
  trusted: boolean;
  setTrusted(trusted: boolean): void;
  canLoadWorkspaceModule(moduleId: string): boolean;
}

class MemoryBootGuard implements BootGuardStore {
  private readonly pending = new Set<string>();
  read(): readonly string[] {
    return [...this.pending];
  }
  setPending(id: string, isPending: boolean): void {
    if (isPending) this.pending.add(id);
    else this.pending.delete(id);
  }
}

class MemoryModuleStore implements ModuleStore {
  private readonly map = new Map<string, readonly ModuleVersion[]>();
  ids(): readonly string[] {
    return [...this.map.keys()];
  }
  history(id: string): readonly ModuleVersion[] {
    return this.map.get(id) ?? [];
  }
  save(id: string, versions: readonly ModuleVersion[]): void {
    this.map.set(id, [...versions]);
  }
}

function createWorkspaceSandboxExecutor(): SandboxExecutor {
  return {
    start(pkg: SandboxedModulePackage, host: SandboxHost): SandboxInstance {
      const provided = new Map<string, Record<string, (...args: unknown[]) => unknown | Promise<unknown>>>();
      let disposed = false;
      const api = {
        async provide(
          name: string,
          handlers: Record<string, (...args: unknown[]) => unknown | Promise<unknown>>,
        ) {
          provided.set(name, handlers);
          await host.onCall({ kind: 'provide', name, methods: Object.keys(handlers) });
        },
        call(capability: string, method: string, ...args: unknown[]) {
          return host.onCall({ kind: 'capability', name: capability, method, args });
        },
      };
      const ready = (async () => {
        const run = new Function(
          'api',
          'manifest',
          `"use strict"; return (async () => {\n${pkg.worker}\n})();`,
        ) as (workerApi: typeof api, manifest: SandboxedModulePackage['manifest']) => Promise<void>;
        await run(api, pkg.manifest);
      })();
      return {
        ready,
        async call(name, method, args) {
          if (disposed) throw new Error(`Module ${pkg.manifest.id} disposed`);
          const fn = provided.get(name)?.[method];
          if (typeof fn !== 'function') throw new Error(`Missing ${name}.${method}`);
          return await fn(...args);
        },
        async ping() {
          if (disposed) throw new Error('disposed');
        },
        async probe() {
          return { textPreview: pkg.manifest.id, emptyRender: false, rootRect: { width: 320, height: 180 } };
        },
        terminate() {
          disposed = true;
          provided.clear();
        },
      };
    },
  };
}

const CsvViewerComponent = defineComponent({
  name: 'TanoCsvViewerPane',
  setup: () => () => h('section', 'Read-only CSV & Code Viewer'),
});

export interface BootCsvWorkbenchOptions {
  pinia: Pinia;
  files?: Record<string, string>;
  storageKey?: string;
  initialTrusted?: boolean;
  approve?: ApprovalPresenter;
}

export async function bootCsvViewerWorkbench(options: BootCsvWorkbenchOptions) {
  const adapter = new DemoAdapter({
    name: 'CSV & Code Workspace',
    storageKey: options.storageKey ?? `tano.csv.viewer.${Date.now()}.${Math.random()}`,
    files: options.files ?? {
      'data/metrics.csv': 'quarter,revenue,users\nQ1,120,450\nQ2,185,690\n',
      'src/hello.ts': 'export const greet = (name: string) => `Hello, ${name}`;\n',
    },
  });

  const openedWorkspace = await adapter.open();
  const registry = useWorkbenchContributions(options.pinia);
  const moduleStore = new MemoryModuleStore();
  let workspaceTrusted = options.initialTrusted ?? false;

  const kernel = createKernel({
    sandboxExecutor: createWorkspaceSandboxExecutor(),
    bootGuard: new MemoryBootGuard(),
    moduleStore,
    approve: options.approve ?? (async () => true),
    sandboxObserveMs: 0,
  });

  const trust: WorkspaceTrustState = {
    get trusted() {
      return workspaceTrusted;
    },
    setTrusted(value: boolean) {
      workspaceTrusted = value;
    },
    canLoadWorkspaceModule(_moduleId: string) {
      return workspaceTrusted;
    },
  };

  /**
   * Conditional write with external-edit protection & conflict preservation:
   * never silently overwrites an external edit; writes the local conflicting
   * version to a dedicated conflict copy file while preserving the external file.
   */
  async function saveWithConflictProtection(
    path: string,
    localContent: string,
    baseHash: string,
  ): Promise<SafeWriteOutcome> {
    const res = await adapter.write(path, localContent, baseHash);
    if (res.status === 'saved') {
      return { status: 'saved', snapshot: res.snapshot };
    }
    if (res.status === 'missing') {
      throw new Error(`File missing during conditional write: ${path}`);
    }
    const stem = path.replace(/\.[^/.]+$/, '');
    const ext = path.slice(stem.length) || '.txt';
    const conflictPath = `${stem}.conflict-local${ext}`;
    await adapter.create(conflictPath, localContent, { createParents: true });
    return {
      status: 'conflict',
      conflictPath,
      externalSnapshot: res.snapshot,
      localContent,
    };
  }

  // Load `tano.workspace` module (NO `tano.editor.markdown`, NO `tano.objects`)
  await kernel.load({
    manifest: {
      id: 'tano.workspace',
      version: '0.1.0',
      abi: 1,
      origin: 'factory',
      domain: 'trusted',
      provides: Object.values(WORKSPACE_CAPABILITY_NAMES),
    },
    activate(ctx) {
      const dispose = registry.register(
        {
          id: 'tano.workspace',
          contributions: {
            resources: [{ id: 'file', scheme: 'file', label: '文件' }],
          },
        },
        true,
      );
      ctx.provide(WORKSPACE_CAPABILITY_NAMES.session, {
        listFiles: async () => (await adapter.open()).files,
        readFile: (path: string) => adapter.read(path),
        saveWithConflictProtection,
      });
      ctx.provide(WORKSPACE_CAPABILITY_NAMES.files, {
        list: async () => (await adapter.open()).files,
      });
      ctx.provide(WORKSPACE_CAPABILITY_NAMES.buffers, {
        isDirty: () => false,
      });
      ctx.provide(WORKSPACE_CAPABILITY_NAMES.fileHandlers, {
        supports: (path: string) => isSupportedViewerPath(path),
      });
      ctx.provide(WORKSPACE_CAPABILITY_NAMES.trust, trust);
      ctx.provide(WORKSPACE_CAPABILITY_NAMES.search, {
        search: (query: string) => adapter.search(openedWorkspace.id, query),
      });
      ctx.onDispose(() => {
        void dispose();
      });
    },
  });

  // Load `csv.viewer` module
  let openedCsv: ParsedCsv | null = null;
  await kernel.load({
    manifest: {
      id: 'csv.viewer',
      version: '0.1.0',
      abi: 1,
      origin: 'factory',
      domain: 'trusted',
      requires: [{ name: WORKSPACE_CAPABILITY_NAMES.session }],
      provides: ['csv.viewer'],
    },
    activate(ctx) {
      const session = ctx.capability<{ readFile(path: string): Promise<FileSnapshot> }>(
        WORKSPACE_CAPABILITY_NAMES.session,
      );
      const dispose = registry.register(
        {
          id: 'csv.viewer',
          contributions: {
            tabViews: [{ id: 'view:csv-viewer', component: CsvViewerComponent, home: true }],
            fileHandlers: [
              {
                id: 'csv.viewer.handler',
                priority: 20,
                matches: (context) => Boolean(context.file?.path && isSupportedViewerPath(context.file.path)),
                component: CsvViewerComponent,
              },
            ],
            commands: [
              {
                id: 'csv.viewer.open-sample',
                label: '打开示例 CSV',
                category: 'Viewer',
                run: async () => {
                  const snap = await session.readFile('data/metrics.csv');
                  openedCsv = parseCsv(snap.content);
                },
              },
            ],
          },
        },
        true,
      );
      ctx.provide('csv.viewer', {
        openCsv: async (path: string) => {
          const snap = await session.readFile(path);
          openedCsv = parseCsv(snap.content);
          return openedCsv;
        },
        getOpenedCsv: () => openedCsv,
      });
      ctx.onDispose(() => {
        void dispose();
      });
    },
  });

  /**
   * Loads a workspace-origin sandboxed module (e.g. from `.tano/modules/`)
   * enforcing `workspace.trust` before staging/installing into the kernel.
   */
  async function loadWorkspaceModule(pkg: SandboxedModulePackage) {
    if (pkg.manifest.origin !== 'workspace') {
      throw new Error(`Expected workspace-origin module, received ${pkg.manifest.origin}`);
    }
    if (!trust.canLoadWorkspaceModule(pkg.manifest.id)) {
      return {
        ok: false as const,
        reason: 'workspace-untrusted' as const,
        error: `Workspace is not trusted; refused to load workspace module ${pkg.manifest.id}`,
      };
    }
    const staged = await kernel.stage(pkg);
    if (!staged.ok) return { ok: false as const, reason: 'stage-failed' as const, error: staged.error };
    const installed = await kernel.install(staged.draftId);
    if (!installed.ok) return { ok: false as const, reason: 'install-failed' as const, error: installed.error };
    return { ok: true as const, id: installed.id, version: installed.version };
  }

  return {
    kernel,
    registry,
    adapter,
    trust,
    saveWithConflictProtection,
    loadWorkspaceModule,
    getOpenedCsv: () => openedCsv,
  };
}
