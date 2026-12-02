// SPDX-License-Identifier: MIT
import type { ModuleScope } from './scope';
import { createStorageCapability, STORAGE_CAPABILITY, type StorageDriver } from './storage';

interface Provider {
  scope?: ModuleScope;
  value: unknown;
}

export class CapabilityTable {
  readonly #providers = new Map<string, Provider>();

  constructor(
    storage: StorageDriver | undefined,
    private readonly onWithdraw: (name: string, providerId: string) => void,
  ) {
    if (storage) this.#providers.set(STORAGE_CAPABILITY, { value: createStorageCapability(storage) });
  }

  inspect(): Record<string, string> {
    return Object.fromEntries([...this.#providers].map(([name, provider]) =>
      [name, provider.scope?.manifest.id ?? 'kernel'],
    ));
  }

  bind(scope: ModuleScope, previous?: ModuleScope) {
    const { id, requires = [], provides = [] } = scope.manifest;
    const registered = new Map<string, Provider>();
    let replacing = previous;
    let published = false;

    const resolve = (name: string) => {
      const provider = this.#providers.get(name);
      if (!provider || provider.scope?.signal.aborted) return undefined;
      if (replacing && provider.scope === replacing) return undefined;
      return provider;
    };
    const access = (name: string) => {
      scope.signal.throwIfAborted();
      if (!requires.some(requirement => requirement.name === name)) {
        throw new Error(`${id} did not declare required capability "${name}"`);
      }
      return resolve(name);
    };
    const assertAvailable = (name: string) => {
      const provider = this.#providers.get(name);
      if (provider && provider.scope !== replacing) {
        throw new Error(`Capability "${name}" is already provided by ${provider.scope?.manifest.id ?? 'kernel'}`);
      }
    };
    const withdraw = (name: string, provider: Provider) => {
      if (this.#providers.get(name) !== provider) return;
      this.#providers.delete(name);
      this.onWithdraw(name, provider.scope!.manifest.id);
    };

    return {
      capability<T>(name: string): T {
        const provider = access(name);
        if (!provider) throw new Error(`Missing capability "${name}" for ${id}`);
        return provider.value as T;
      },
      optionalCapability<T>(name: string): T | undefined {
        return access(name)?.value as T | undefined;
      },
      provide: <T>(name: string, value: T) => {
        scope.signal.throwIfAborted();
        if (!provides.includes(name)) throw new Error(`${id} did not declare provided capability "${name}"`);
        if (name === STORAGE_CAPABILITY) throw new Error(`Capability "${name}" is reserved for the kernel`);
        if (registered.has(name)) throw new Error(`${id} already provided capability "${name}"`);
        assertAvailable(name);
        const provider = { scope, value };
        registered.set(name, provider);
        if (published) this.#providers.set(name, provider);
        scope.addCleanup(() => {
          registered.delete(name);
          withdraw(name, provider);
        });
      },
      checkRequirements() {
        for (const { name, optional } of requires) {
          if (!optional && !resolve(name)) throw new Error(`Missing required capability "${name}" for ${id}`);
        }
      },
      checkProviders() {
        for (const name of registered.keys()) assertAvailable(name);
      },
      publish: () => {
        for (const [name, provider] of registered) this.#providers.set(name, provider);
        if (replacing) {
          for (const [name, provider] of this.#providers) {
            if (provider.scope === replacing) withdraw(name, provider);
          }
          replacing = undefined;
        }
        published = true;
      },
    };
  }
}
