// SPDX-License-Identifier: MIT
import type { ModuleScope } from './scope';
import type { Disposer } from './types';

const ROOT = 'root';

interface Mount {
  scope: ModuleScope;
  container?: HTMLElement;
}

export class SurfaceTable {
  readonly #mounts = new Map<string, Mount>();
  #root?: HTMLElement;

  attachRoot(host: HTMLElement): void {
    if (this.#root && this.#root !== host) throw new Error('A root host is already attached');
    this.#root = host;
  }

  get rootHost(): HTMLElement {
    if (!this.#root) throw new Error('Attach a root host first');
    return this.#root;
  }

  inspect(): Record<string, string> {
    return Object.fromEntries([...this.#mounts].map(([slot, mount]) =>
      [slot, mount.scope.manifest.id],
    ));
  }

  bind(scope: ModuleScope, previous?: ModuleScope) {
    const declared = scope.manifest.surfaces ?? [];
    const mounted = new Map<string, Mount>();
    let replacing = previous;

    const assertAvailable = (slot: string) => {
      const mount = this.#mounts.get(slot);
      if (mount && mount.scope !== replacing) {
        throw new Error(`Surface "${slot}" is already mounted by ${mount.scope.manifest.id}`);
      }
    };
    const release = (slot: string, mount: Mount) => {
      if (mounted.get(slot) === mount) mounted.delete(slot);
      if (this.#mounts.get(slot) === mount) this.#mounts.delete(slot);
      mount.container?.remove();
    };

    return {
      mount: (slot: string, render: (host: HTMLElement) => Disposer | void) => {
        scope.signal.throwIfAborted();
        if (!declared.includes(slot)) throw new Error(`${scope.manifest.id} did not declare surface "${slot}"`);
        if (mounted.has(slot)) throw new Error(`${scope.manifest.id} already mounted surface "${slot}"`);
        assertAvailable(slot);
        // Only root has a host in P1. Named slots reserve ownership.
        const container = slot === ROOT ? this.rootHost.ownerDocument.createElement('div') : undefined;
        const mount = { scope, container };
        mounted.set(slot, mount);
        if (!replacing) this.#mounts.set(slot, mount);
        scope.addCleanup(() => release(slot, mount));
        if (!container) return;
        try {
          // A fresh activation mounts on a connected element. A swap renders
          // off-DOM until the candidate passes the observation window.
          if (!replacing) this.rootHost.replaceChildren(container);
          const dispose = render(container);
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
      commit: () => {
        for (const slot of mounted.keys()) assertAvailable(slot);
        const root = mounted.get(ROOT)?.container;
        const previousRoot = this.#mounts.get(ROOT);
        if (root) this.rootHost.replaceChildren(root);
        else if (previousRoot?.scope === replacing) previousRoot?.container?.remove();
        for (const [slot, mount] of this.#mounts) {
          if (mount.scope === replacing) this.#mounts.delete(slot);
        }
        for (const [slot, mount] of mounted) this.#mounts.set(slot, mount);
        replacing = undefined;
      },
    };
  }
}
