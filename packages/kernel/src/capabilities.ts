// SPDX-License-Identifier: Apache-2.0
import type { ModuleScope } from './scope';
import { createStorageCapability, STORAGE_CAPABILITY, type StorageDriver } from './storage';
import { isSandboxMethod } from './sandbox/index';
import type { CapabilityEffects } from './types';
import { MODULES_CAPABILITY } from './modules/index';

const STAGED = Object.freeze({ ok: false, reason: 'staged' } as const);

interface Provider {
  scope?: ModuleScope;
  value: unknown;
  reads?: ReadonlySet<string>;
}

export interface ScopedCapability extends Provider {
  name: string;
  onStagedWrite?(method: string, args: readonly unknown[]): void;
}

export class CapabilityTable {
  readonly #providers = new Map<string, Provider>();

  constructor(
    storage: StorageDriver | undefined,
    private readonly onWithdraw: (name: string, providerId: string) => void,
  ) {
    if (storage) this.#providers.set(STORAGE_CAPABILITY, { value: createStorageCapability(storage), reads: new Set(['read']) });
  }

  inspect(): Record<string, string> {
    return Object.fromEntries([...this.#providers].map(([name, provider]) =>
      [name, provider.scope?.manifest.id ?? 'kernel'],
    ));
  }

  bind(scope: ModuleScope, previous?: ModuleScope, staged = Boolean(previous), scoped?: ScopedCapability) {
    const { id, requires = [], provides = [] } = scope.manifest;
    const registered = new Map<string, Provider>();
    let replacing = previous;
    let published = false;

    const resolve = (name: string) => {
      if (scoped?.name === name) return scoped;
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
    const requireProvider = (name: string) => {
      const provider = access(name);
      if (!provider) throw new Error(`Missing capability "${name}" for ${id}`);
      return provider;
    };
    const methodOf = (value: unknown, method: string) => {
      if (!value || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
      const descriptor = Object.getOwnPropertyDescriptor(value, method);
      return typeof descriptor?.value === 'function' ? descriptor.value : undefined;
    };
    const call = (name: string, method: string, args: readonly unknown[]) => {
      if (!isSandboxMethod(method) || !Array.isArray(args)) throw new Error('Invalid capability call');
      const provider = requireProvider(name);
      const invoke = methodOf(provider.value, method);
      if (!invoke) throw new Error(`Unknown method "${method}" for capability "${name}"`);
      if (staged && !published && !provider.reads?.has(method)) {
        if (name === scoped?.name) scoped.onStagedWrite?.(method, args);
        return STAGED;
      }
      return Reflect.apply(invoke, provider.value, args);
    };
    const handle = (name: string, provider: Provider) => {
      const { value } = provider;
      if (!staged || !value || (typeof value !== 'object' && typeof value !== 'function')) return value;
      if (typeof value === 'function') {
        return (...args: unknown[]) => {
          const current = requireProvider(name).value;
          if (typeof current !== 'function') throw new Error(`Invalid callable capability "${name}"`);
          return published ? Reflect.apply(current, undefined, args) : STAGED;
        };
      }
      return Object.freeze(Object.fromEntries(Object.keys(value)
        .filter(method => isSandboxMethod(method) && methodOf(value, method))
        .map(method => [method, (...args: unknown[]) => call(name, method, args)])));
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
        return handle(name, requireProvider(name)) as T;
      },
      optionalCapability<T>(name: string): T | undefined {
        const provider = access(name);
        return provider ? handle(name, provider) as T : undefined;
      },
      call,
      provide: <T>(name: string, value: T, effects?: CapabilityEffects) => {
        scope.signal.throwIfAborted();
        if (!provides.includes(name)) throw new Error(`${id} did not declare provided capability "${name}"`);
        if (name === STORAGE_CAPABILITY || name === MODULES_CAPABILITY) {
          throw new Error(`Capability "${name}" is reserved for the kernel`);
        }
        if (registered.has(name)) throw new Error(`${id} already provided capability "${name}"`);
        assertAvailable(name);
        const reads = effects?.reads ? new Set(effects.reads) : undefined;
        for (const method of effects?.writes ?? []) reads?.delete(method);
        const provider = { scope, value, reads };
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
      registeredCapability(name: string) {
        return registered.get(name)?.value;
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
