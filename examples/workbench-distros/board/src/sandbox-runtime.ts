// SPDX-License-Identifier: Apache-2.0
import type {
  BootGuardStore,
  ModuleStore,
  ModuleVersion,
  SandboxExecutor,
  SandboxHost,
  SandboxInstance,
  SandboxedModulePackage,
} from '@tano.page/kernel';

export interface SandboxWorkerApi {
  provide(name: string, handlers: Record<string, (...args: unknown[]) => unknown | Promise<unknown>>): Promise<void>;
  call(capability: string, method: string, ...args: unknown[]): Promise<unknown>;
  log(message: string, data?: unknown): void;
}

/**
 * Lightweight in-process sandbox executor for deterministic verification and
 * browser/Node reference distros without requiring a bundler worker asset.
 * Evaluates each `SandboxedModulePackage.worker` string in an isolated function
 * scope that only receives `api` (provide/call/log) and `manifest`.
 */
export function createBoardSandboxExecutor(): SandboxExecutor {
  return {
    start(pkg: SandboxedModulePackage, host: SandboxHost): SandboxInstance {
      const provided = new Map<string, Record<string, (...args: unknown[]) => unknown | Promise<unknown>>>();
      let disposed = false;

      const api: SandboxWorkerApi = {
        async provide(name, handlers) {
          provided.set(name, handlers);
          await host.onCall({ kind: 'provide', name, methods: Object.keys(handlers) });
        },
        call(capability, method, ...args) {
          return host.onCall({ kind: 'capability', name: capability, method, args });
        },
        log(message, data) {
          host.onLog('info', message, data);
        },
      };

      const ready = (async () => {
        const factory = new Function(
          'api',
          'manifest',
          `"use strict"; return (async () => {\n${pkg.worker}\n})();`,
        ) as (workerApi: SandboxWorkerApi, manifest: SandboxedModulePackage['manifest']) => Promise<void>;
        await factory(api, pkg.manifest);
      })();

      return {
        ready,
        async call(name, method, args) {
          if (disposed) throw new Error(`Sandbox module ${pkg.manifest.id} is disposed`);
          const table = provided.get(name);
          const fn = table?.[method];
          if (typeof fn !== 'function') {
            throw new Error(`Method ${name}.${method} is not provided by ${pkg.manifest.id}`);
          }
          return await fn(...args);
        },
        async ping() {
          if (disposed) throw new Error('disposed');
        },
        async probe() {
          return {
            textPreview: `${pkg.manifest.id}@${pkg.manifest.version}`,
            emptyRender: false,
            rootRect: { width: 640, height: 360 },
          };
        },
        terminate() {
          disposed = true;
          provided.clear();
        },
        dispose() {
          disposed = true;
          provided.clear();
        },
      };
    },
  };
}

export class InMemoryModuleStore implements ModuleStore {
  private readonly entries = new Map<
    string,
    { versions: readonly ModuleVersion[]; selected?: 'history' | 'factory' | 'disabled' }
  >();

  ids(): readonly string[] {
    return [...this.entries.keys()];
  }

  history(id: string): readonly ModuleVersion[] {
    return this.entries.get(id)?.versions ?? [];
  }

  save(id: string, versions: readonly ModuleVersion[], selected?: 'history' | 'factory' | 'disabled'): void {
    this.entries.set(id, { versions: [...versions], selected });
  }

  isDisabled(id: string): boolean {
    return this.entries.get(id)?.selected === 'disabled';
  }

  selectsFactory(id: string): boolean {
    return this.entries.get(id)?.selected === 'factory';
  }
}

export class InMemoryBootGuardStore implements BootGuardStore {
  private readonly pending = new Set<string>();

  read(): readonly string[] {
    return [...this.pending];
  }

  setPending(id: string, isPending: boolean): void {
    if (isPending) this.pending.add(id);
    else this.pending.delete(id);
  }
}
