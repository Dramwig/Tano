// SPDX-License-Identifier: Apache-2.0
import type { ModuleScope } from './scope.js';
import { RootStack, type RootMount } from './root-stack.js';
import type { Disposer } from './types.js';

const ROOT = 'root';

interface Mount {
  scope: ModuleScope;
  root?: RootMount;
}

export class SurfaceTable {
  readonly #named = new Map<string, Mount>();

  constructor(readonly root = new RootStack()) {}

  inspect(): Record<string, string> {
    return Object.fromEntries([
      ...[...this.#named].map(([slot, mount]) => [slot, mount.scope.manifest.id]),
      ...(this.root.top ? [[ROOT, this.root.top.scope.manifest.id]] : []),
    ]);
  }

  bind(scope: ModuleScope, previous?: ModuleScope, options: { staged?: boolean; takeover?: boolean } = {}) {
    const declared = scope.manifest.surfaces ?? [];
    const mounted = new Map<string, Mount>();
    let replacing = previous;
    let staged = options.staged ?? Boolean(previous);

    const assertAvailable = (slot: string) => {
      if (slot === ROOT && (options.takeover || (replacing && this.root.includes(replacing)))) return;
      const mount = slot === ROOT ? this.root.top : this.#named.get(slot);
      if (mount && mount.scope !== replacing) {
        throw new Error(`Surface "${slot}" is already mounted by ${mount.scope.manifest.id}`);
      }
    };
    const release = (slot: string, mount: Mount) => {
      if (mounted.get(slot) === mount) mounted.delete(slot);
      if (this.#named.get(slot) === mount) this.#named.delete(slot);
      if (mount.root) this.root.remove(mount.root);
    };

    return {
      mount: (slot: string, render: (host: HTMLElement) => Disposer | void) => {
        scope.signal.throwIfAborted();
        if (!declared.includes(slot)) throw new Error(`${scope.manifest.id} did not declare surface "${slot}"`);
        if (mounted.has(slot)) throw new Error(`${scope.manifest.id} already mounted surface "${slot}"`);
        assertAvailable(slot);
        // Named slots reserve ownership. Root also gets a real rendering surface.
        const root = slot === ROOT ? this.root.create(scope, staged, Boolean(options.takeover)) : undefined;
        const mount = { scope, root };
        mounted.set(slot, mount);
        if (!staged && slot !== ROOT) this.#named.set(slot, mount);
        scope.addCleanup(() => release(slot, mount));
        if (!root) return;
        if (root.barCleanup) scope.addCleanup(root.barCleanup);
        try {
          const dispose = render(root.content);
          if (dispose) scope.addCleanup(dispose);
        } catch (error) {
          release(slot, mount);
          throw error;
        }
      },
      checkDeclaredMounts() {
        for (const slot of declared) {
          if (!mounted.has(slot)) throw new Error(`Candidate did not mount declared surface "${slot}"`);
        }
      },
      checkAvailable() {
        for (const slot of mounted.keys()) assertAvailable(slot);
      },
      commit: () => {
        this.root.publish(mounted.get(ROOT)?.root, replacing);
        for (const [slot, mount] of this.#named) {
          if (mount.scope === replacing) this.#named.delete(slot);
        }
        for (const [slot, mount] of mounted) {
          if (slot !== ROOT) this.#named.set(slot, mount);
        }
        replacing = undefined;
        staged = false;
      },
    };
  }
}
