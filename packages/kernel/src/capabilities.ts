// SPDX-License-Identifier: Apache-2.0
import type { ModuleScope } from './scope.js';
import { planCapabilityBindings, type BindingProvider, type CapabilityBindingPlan } from './modules/capability-bindings.js';
import { createStorageCapability, STORAGE_CAPABILITY, type StorageDriver } from './storage.js';
import { isSandboxMethod } from './sandbox/index.js';
import type { CapabilityBinding, CapabilityCaller, CapabilityEffects, Disposer, ModuleManifest } from './types.js';
import { MODULES_CAPABILITY } from './modules/index.js';

const STAGED = Object.freeze({ ok: false, reason: 'staged' } as const);

interface Provider {
  scope?: ModuleScope;
  value: unknown;
  createHandle?: (caller: CapabilityCaller) => unknown;
  writes?: readonly string[];
  reads?: ReadonlySet<string>;
  binding?: CapabilityBinding;
  contextual?: ReadonlySet<string>;
  interactive?: ReadonlySet<string>;
  events?: ReadonlySet<string>;
  documentation?: CapabilityEffects['documentation'];
}

interface EventSubscription {
  readonly scope: ModuleScope;
  readonly capability: string;
  readonly event: string;
  readonly deliver: (payload: unknown) => void;
}

export interface ScopedCapability extends Provider {
  name: string;
  onStagedWrite?(method: string, args: readonly unknown[]): void;
}

function methodOf(value: unknown, method: string) {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, method);
  return typeof descriptor?.value === 'function' ? descriptor.value : undefined;
}

export class CapabilityTable {
  readonly #providers = new Map<string, Provider>();
  readonly #bindings = new Set<{ moduleId: string; capability: string; provider: BindingProvider; revoke: Disposer }>();
  readonly #subscriptions = new Set<EventSubscription>();

  constructor(
    storage: StorageDriver | undefined,
    private readonly onWithdraw: (name: string, providerId: string) => void,
  ) {
    if (storage) this.#providers.set(STORAGE_CAPABILITY, {
      value: createStorageCapability(storage), reads: new Set(['read']),
      documentation: { description: 'Read and conditionally write host-managed storage.' },
    });
  }

  inspect(): Record<string, string> {
    return Object.fromEntries([...this.#providers].map(([name, provider]) =>
      [name, provider.scope?.manifest.id ?? 'kernel'],
    ));
  }

  inspectBindings() {
    return [...this.#bindings].map(({ moduleId, capability }) => ({ moduleId, capability }));
  }

  describeCapabilities(scoped?: ScopedCapability) {
    const available = [...this.#providers.keys()].flatMap(name => {
      const provider = this.#resolve(name);
      return provider ? [{ name, provider }] : [];
    });
    if (scoped) available.push({ name: scoped.name, provider: scoped });
    return available.flatMap(({ name, provider }) => {
      const value = provider.value;
      const keys = value && typeof value === 'object' ? Object.keys(value) : [];
      const methods = provider.createHandle ? [...new Set([...(provider.reads ?? []), ...(provider.writes ?? [])])] : keys.filter(method => isSandboxMethod(method) && methodOf(value, method));
      if (!methods.length && !provider.binding && !provider.documentation) return [];
      return [{
        name,
        description: provider.documentation?.description ?? '',
        reads: methods.filter(method => provider.reads?.has(method)),
        writes: methods.filter(method => !provider.reads?.has(method)),
        supportsConfig: Boolean(provider.binding),
        ...(provider.documentation?.configSchema !== undefined && { configSchema: provider.documentation.configSchema }),
      }];
    });
  }

  planBindings(manifest: ModuleManifest) {
    return planCapabilityBindings(manifest, name => this.#resolve(name));
  }

  applyBindings(scope: ModuleScope, plan: CapabilityBindingPlan, caller: CapabilityCaller) {
    plan.apply(caller, (capability, provider, withdraw) => {
      const binding = {
        moduleId: scope.manifest.id, capability, provider,
        revoke: (): ReturnType<Disposer> => {
          if (this.#bindings.delete(binding)) return withdraw();
        },
      };
      this.#bindings.add(binding);
      scope.addCleanup(binding.revoke);
    });
  }

  #resolve(name: string) {
    const provider = this.#providers.get(name);
    return provider?.scope?.signal.aborted ? undefined : provider;
  }

  bind(scope: ModuleScope, previous?: ModuleScope, staged = Boolean(previous), scoped?: ScopedCapability) {
    const { id, requires = [], provides = [] } = scope.manifest;
    const registered = new Map<string, Provider>();
    let replacing = previous;
    let published = false;

    const caller: CapabilityCaller = Object.freeze({
      manifest: scope.manifest, signal: scope.signal,
      get phase() { return staged && !published ? 'candidate' as const : 'active' as const; },
    });
    const handles = new WeakMap<Provider, unknown>();
    const implementation = (provider: Provider) => {
      if (!provider.createHandle) return provider.value;
      if (!handles.has(provider)) handles.set(provider, provider.createHandle(caller));
      return handles.get(provider);
    };
    const resolve = (name: string) => {
      if (scoped?.name === name) return scoped;
      const provider = this.#resolve(name);
      if (!provider) return undefined;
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
    const call = (name: string, method: string, args: readonly unknown[]) => {
      if (!isSandboxMethod(method) || !Array.isArray(args)) throw new Error('Invalid capability call');
      const provider = requireProvider(name);
      const value = implementation(provider);
      const invoke = methodOf(value, method);
      if (!invoke) throw new Error(`Unknown method "${method}" for capability "${name}"`);
      if (staged && !published && !provider.reads?.has(method)) {
        if (name === scoped?.name) scoped.onStagedWrite?.(method, args);
        return STAGED;
      }
      const callArgs = provider.contextual?.has(method) ? [caller, ...args] : args;
      return Reflect.apply(invoke, value, callArgs);
    };
    const handle = (name: string, provider: Provider) => {
      const value = implementation(provider);
      if (!staged || !value || (typeof value !== 'object' && typeof value !== 'function')) return value;
      if (typeof value === 'function') {
        return (...args: unknown[]) => {
          const current = implementation(requireProvider(name));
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
      for (const sub of [...this.#subscriptions]) {
        if (sub.capability === name) this.#subscriptions.delete(sub);
      }
      this.onWithdraw(name, provider.scope!.manifest.id);
    };

    const subscribe = (name: string, event: string, deliver: (payload: unknown) => void): Disposer => {
      if (typeof event !== 'string' || !event || event.length > 128) {
        throw new Error('Invalid capability event name');
      }
      const provider = requireProvider(name);
      if (provider.events && !provider.events.has(event)) {
        throw new Error(`Capability "${name}" does not declare event "${event}"`);
      }
      for (const existing of this.#subscriptions) {
        if (existing.scope === scope && existing.capability === name && existing.event === event) {
          return () => { this.#subscriptions.delete(existing); };
        }
      }
      const entry: EventSubscription = { scope, capability: name, event, deliver };
      this.#subscriptions.add(entry);
      const dispose: Disposer = () => { this.#subscriptions.delete(entry); };
      scope.addCleanup(dispose);
      return dispose;
    };

    const unsubscribe = (name: string, event: string) => {
      for (const existing of [...this.#subscriptions]) {
        if (existing.scope === scope && existing.capability === name && existing.event === event) {
          this.#subscriptions.delete(existing);
        }
      }
    };

    const emitCapabilityEvent = (name: string, event: string, payload: unknown) => {
      scope.signal.throwIfAborted();
      const provider = registered.get(name);
      if (!provider || this.#providers.get(name) !== provider) {
        throw new Error(`${id} is not the active provider of capability "${name}"`);
      }
      if (provider.events && !provider.events.has(event)) {
        throw new Error(`Capability "${name}" does not declare event "${event}"`);
      }
      for (const sub of [...this.#subscriptions]) {
        if (sub.capability !== name || sub.event !== event) continue;
        if (sub.scope.signal.aborted) {
          this.#subscriptions.delete(sub);
          continue;
        }
        try { sub.deliver(payload); } catch { /* Subscriber delivery errors must not crash the provider. */ }
      }
    };

    return {
      caller,
      capability<T>(name: string): T {
        return handle(name, requireProvider(name)) as T;
      },
      optionalCapability<T>(name: string): T | undefined {
        const provider = access(name);
        return provider ? handle(name, provider) as T : undefined;
      },
      call,
      subscribe,
      unsubscribe,
      emitCapabilityEvent,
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
        const factory = scope.manifest.domain === 'trusted' && methodOf(value, 'forCaller');
        const provider: Provider = {
          createHandle: factory ? caller => Reflect.apply(factory, value, [caller]) : undefined,
          writes: effects?.writes,
          scope, value, reads, binding: effects?.binding,
          contextual: effects?.contextual && new Set(effects.contextual),
          interactive: effects?.interactive && new Set(effects.interactive.filter(isSandboxMethod)),
          events: effects?.events ? new Set(effects.events) : undefined,
          documentation: effects?.documentation,
        };
        registered.set(name, provider);
        if (published) this.#providers.set(name, provider);
        scope.addCleanup(async () => {
          registered.delete(name);
          withdraw(name, provider);
          const bindings = [...this.#bindings].filter(binding => binding.provider === provider);
          await Promise.all(bindings.map(async binding => binding.revoke()));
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
      /** Methods of the declared requirements that may wait for a person's decision. */
      interactiveMethods(): Record<string, readonly string[]> {
        const methods: Record<string, readonly string[]> = {};
        for (const { name } of requires) {
          const interactive = resolve(name)?.interactive;
          if (interactive?.size) methods[name] = Object.freeze([...interactive]);
        }
        return Object.freeze(methods);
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
