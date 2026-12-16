// SPDX-License-Identifier: Apache-2.0
import type { ModuleScope } from './scope.js';
import { planCapabilityBindings, type BindingProvider, type CapabilityBindingPlan } from './modules/capability-bindings.js';
import { createStorageCapability, STORAGE_CAPABILITY, type StorageDriver } from './storage.js';
import { isSandboxMethod, SANDBOX_LIMITS } from './sandbox/index.js';
import type {
  CapabilityBinding,
  CapabilityCaller,
  CapabilityEffects,
  CapabilityEventDeclaration,
  CapabilityEventHandler,
  CapabilityEventMode,
  CapabilityEventTimeoutPolicy,
  Disposer,
  ModuleManifest,
} from './types.js';
import { MODULES_CAPABILITY, type KernelNotice, type StageIssue } from './modules/index.js';

const STAGED = Object.freeze({ ok: false, reason: 'staged' } as const);
const DEFAULT_BAIL_DEADLINE_MS = 250;
const MAX_BAIL_DEADLINE_MS = 2_000;
const MAX_CONSECUTIVE_TIMEOUTS = 3;
const UTF8 = new TextEncoder();

interface NormalizedEventDeclaration {
  readonly name: string;
  readonly mode: CapabilityEventMode;
  readonly deadlineMs: number;
  readonly onTimeout: CapabilityEventTimeoutPolicy;
}

function normalizeEventDeclarations(
  raw: readonly (string | CapabilityEventDeclaration)[] | undefined,
): ReadonlyMap<string, NormalizedEventDeclaration> | undefined {
  if (!raw) return undefined;
  const map = new Map<string, NormalizedEventDeclaration>();
  for (const item of raw) {
    if (typeof item === 'string') {
      map.set(item, {
        name: item,
        mode: 'notify',
        deadlineMs: DEFAULT_BAIL_DEADLINE_MS,
        onTimeout: 'pass',
      });
    } else {
      const mode: CapabilityEventMode = item.mode ?? 'notify';
      const rawDeadline = item.deadlineMs ?? DEFAULT_BAIL_DEADLINE_MS;
      const deadlineMs = Math.min(MAX_BAIL_DEADLINE_MS, Math.max(1, Math.floor(rawDeadline)));
      map.set(item.name, {
        name: item.name,
        mode,
        deadlineMs,
        onTimeout: item.onTimeout ?? 'pass',
      });
    }
  }
  return map;
}

function checkSerializedSize(value: unknown): boolean {
  if (value === undefined) return true;
  try {
    return UTF8.encode(JSON.stringify(value)).length <= SANDBOX_LIMITS.messageBytes;
  } catch {
    return false;
  }
}

interface Provider {
  scope?: ModuleScope;
  value: unknown;
  createHandle?: (caller: CapabilityCaller) => unknown;
  writes?: readonly string[];
  reads?: ReadonlySet<string>;
  binding?: CapabilityBinding;
  contextual?: ReadonlySet<string>;
  interactive?: ReadonlySet<string>;
  apiVersion: number;
  events?: ReadonlyMap<string, NormalizedEventDeclaration>;
  documentation?: CapabilityEffects['documentation'];
}

interface EventSubscription {
  readonly scope: ModuleScope;
  readonly capability: string;
  readonly event: string;
  readonly deliver: (payload: unknown) => void;
  readonly handler?: CapabilityEventHandler;
  readonly dispatchSandbox?: (payload: unknown, deadlineMs: number) => Promise<unknown>;
  consecutiveTimeouts: number;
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
    private readonly onNotice?: (notice: KernelNotice) => void,
    private readonly getTopologicalRanks?: () => ReadonlyMap<string, number>,
  ) {
    if (storage) this.#providers.set(STORAGE_CAPABILITY, {
      value: createStorageCapability(storage), reads: new Set(['read']), apiVersion: 1,
      documentation: { description: 'Read and conditionally write host-managed storage.' },
    });
  }

  validateRequirements(manifest: ModuleManifest): StageIssue[] {
    const issues: StageIssue[] = [];
    for (const [index, req] of (manifest.requires ?? []).entries()) {
      const provider = this.#resolve(req.name);
      if (!provider) continue;
      const requiredVersion = req.apiVersion ?? 1;
      if (requiredVersion !== provider.apiVersion) {
        issues.push({
          code: 'incompatible_capability_version',
          location: `manifest.requires[${index}].apiVersion`,
          message: `Capability "${req.name}" provides apiVersion ${provider.apiVersion}, but ${manifest.id} requires ${requiredVersion}`,
        });
      }
      for (const eventName of req.intercepts ?? []) {
        const decl = provider.events?.get(eventName);
        if (!decl) {
          issues.push({
            code: 'unknown_intercept_event',
            location: `manifest.requires[${index}].intercepts`,
            message: `Capability "${req.name}" does not declare event "${eventName}"`,
          });
          continue;
        }
        if (decl.mode === 'notify') {
          issues.push({
            code: 'non_interceptable_event',
            location: `manifest.requires[${index}].intercepts`,
            message: `Event "${req.name}:${eventName}" is notify-only and cannot be intercepted`,
          });
        } else if (decl.mode === 'waterfall' && manifest.domain === 'sandboxed') {
          issues.push({
            code: 'sandbox_waterfall_disallowed',
            location: `manifest.requires[${index}].intercepts`,
            message: `Sandboxed module ${manifest.id} cannot intercept waterfall event "${req.name}:${eventName}"`,
          });
        }
      }
    }
    return issues;
  }

  has(name: string): boolean {
    return Boolean(this.#resolve(name));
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

    const subscribe = (
      name: string,
      event: string,
      deliver: (payload: unknown) => void,
      dispatchSandbox?: (payload: unknown, deadlineMs: number) => Promise<unknown>,
      handler?: CapabilityEventHandler,
    ): Disposer => {
      if (typeof event !== 'string' || !event || event.length > 128) {
        throw new Error('Invalid capability event name');
      }
      const provider = requireProvider(name);
      const req = requires.find(requirement => requirement.name === name);
      const requiredVersion = req?.apiVersion ?? 1;
      if (requiredVersion !== provider.apiVersion) {
        throw new Error(
          `Capability "${name}" provides apiVersion ${provider.apiVersion}, but ${id} requires ${requiredVersion}`,
        );
      }
      const decl = provider.events?.get(event);
      if (provider.events && !decl) {
        throw new Error(`Capability "${name}" does not declare event "${event}"`);
      }
      if (decl && (decl.mode === 'bail' || decl.mode === 'waterfall')) {
        if (!req?.intercepts?.includes(event)) {
          throw new Error(`${id} did not declare intercept permission for "${name}:${event}"`);
        }
        if (decl.mode === 'waterfall' && scope.manifest.domain === 'sandboxed') {
          throw new Error(`Sandboxed module ${id} cannot subscribe to waterfall event "${name}:${event}"`);
        }
      }
      if (!handler) {
        for (const existing of this.#subscriptions) {
          if (existing.scope === scope && existing.capability === name && existing.event === event && !existing.handler) {
            return () => { this.#subscriptions.delete(existing); };
          }
        }
      }
      const entry: EventSubscription = {
        scope,
        capability: name,
        event,
        deliver,
        ...(handler ? { handler } : {}),
        ...(dispatchSandbox ? { dispatchSandbox } : {}),
        consecutiveTimeouts: 0,
      };
      this.#subscriptions.add(entry);
      const dispose: Disposer = () => { this.#subscriptions.delete(entry); };
      scope.addCleanup(dispose);
      return dispose;
    };

    const onCapabilityEvent = <T = unknown, R = unknown>(
      name: string,
      event: string,
      handler: CapabilityEventHandler<T, R>,
    ): Disposer =>
      subscribe(
        name,
        event,
        payload => { void handler(payload as T); },
        undefined,
        handler as CapabilityEventHandler,
      );

    const dispatchCapabilityEvent = async <T = unknown, R = unknown>(
      name: string,
      event: string,
      payload: T,
    ): Promise<R | undefined> => {
      scope.signal.throwIfAborted();
      const provider = registered.get(name);
      if (!provider || this.#providers.get(name) !== provider) {
        throw new Error(`${id} is not the active provider of capability "${name}"`);
      }
      const decl = provider.events?.get(event);
      if (!decl) {
        throw new Error(`Capability "${name}" does not declare event "${event}"`);
      }
      const activeSubs = [...this.#subscriptions].filter(sub => {
        if (sub.capability !== name || sub.event !== event) return false;
        if (sub.scope.signal.aborted) {
          this.#subscriptions.delete(sub);
          return false;
        }
        return true;
      });
      if (decl.mode === 'notify') {
        emitCapabilityEvent(name, event, payload);
        return undefined;
      }

      const ranks = this.getTopologicalRanks?.();
      const sortWithinDomain = (list: EventSubscription[]) => {
        if (!ranks || list.length <= 1) return list;
        return [...list].sort(
          (a, b) =>
            (ranks.get(a.scope.manifest.id) ?? Number.MAX_SAFE_INTEGER) -
            (ranks.get(b.scope.manifest.id) ?? Number.MAX_SAFE_INTEGER),
        );
      };

      if (decl.mode === 'waterfall') {
        const trustedSubs = sortWithinDomain(
          activeSubs.filter(
            sub => sub.scope.manifest.domain === 'trusted' && typeof sub.handler === 'function',
          ),
        );
        const invokeAt = async (index: number, currentPayload: T): Promise<R | undefined> => {
          if (index >= trustedSubs.length) return currentPayload as unknown as R;
          const sub = trustedSubs[index];
          if (sub.scope.signal.aborted || !this.#subscriptions.has(sub)) {
            return invokeAt(index + 1, currentPayload);
          }
          let nextCalled = false;
          const next = async (overridePayload?: T): Promise<R | undefined> => {
            if (nextCalled) throw new Error(`Waterfall next() called multiple times in ${sub.scope.manifest.id}`);
            nextCalled = true;
            return invokeAt(index + 1, overridePayload !== undefined ? overridePayload : currentPayload);
          };
          return (await sub.handler!(currentPayload, next as (nextPayload?: unknown) => Promise<unknown>)) as R | undefined;
        };
        return invokeAt(0, payload);
      }

      // mode === 'bail': trusted first, then sandboxed; within each domain sort by topological rank then subscription order.
      const ordered = [
        ...sortWithinDomain(activeSubs.filter(sub => sub.scope.manifest.domain === 'trusted')),
        ...sortWithinDomain(activeSubs.filter(sub => sub.scope.manifest.domain === 'sandboxed')),
      ];
      const handleFailure = (sub: EventSubscription, timedOut: boolean): { bail: boolean; value?: R } => {
        if (timedOut && sub.scope.manifest.domain === 'sandboxed') {
          sub.consecutiveTimeouts += 1;
          if (sub.consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS) {
            this.#subscriptions.delete(sub);
            this.onNotice?.({
              kind: 'sandbox-failure',
              id: sub.scope.manifest.id,
              message: `Automatically unsubscribed ${sub.scope.manifest.id} from "${name}:${event}" after ${MAX_CONSECUTIVE_TIMEOUTS} consecutive timeouts`,
            });
          }
        }
        if (decl.onTimeout !== 'pass') {
          return { bail: true, value: decl.onTimeout.bail as R };
        }
        return { bail: false };
      };

      for (const sub of ordered) {
        if (sub.scope.signal.aborted || !this.#subscriptions.has(sub)) continue;
        if (sub.scope.manifest.domain === 'trusted') {
          if (!sub.handler) continue;
          try {
            const result = await sub.handler(payload);
            if (result !== undefined) return result as R;
          } catch {
            const verdict = handleFailure(sub, false);
            if (verdict.bail) return verdict.value;
          }
          continue;
        }

        // Sandboxed bail subscriber
        if (!sub.dispatchSandbox) {
          const verdict = handleFailure(sub, false);
          if (verdict.bail) return verdict.value;
          continue;
        }
        if (!checkSerializedSize(payload)) {
          const verdict = handleFailure(sub, false);
          if (verdict.bail) return verdict.value;
          continue;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        let timedOut = false;
        try {
          const reply = await Promise.race([
            sub.dispatchSandbox(payload, decl.deadlineMs),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                timedOut = true;
                reject(new Error(`Capability event bail timed out (${decl.deadlineMs}ms)`));
              }, decl.deadlineMs);
            }),
          ]);
          clearTimeout(timer);
          if (!checkSerializedSize(reply)) {
            const verdict = handleFailure(sub, false);
            if (verdict.bail) return verdict.value;
            continue;
          }
          sub.consecutiveTimeouts = 0;
          if (reply !== undefined) return reply as R;
        } catch {
          clearTimeout(timer);
          const verdict = handleFailure(sub, timedOut);
          if (verdict.bail) return verdict.value;
        }
      }
      return undefined;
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
      onCapabilityEvent,
      dispatchCapabilityEvent,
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
        const apiVersion = effects?.apiVersion ?? 1;
        if (!Number.isInteger(apiVersion) || apiVersion < 1) {
          throw new Error(`Invalid capability apiVersion for "${name}"`);
        }
        const provider: Provider = {
          createHandle: factory ? caller => Reflect.apply(factory, value, [caller]) : undefined,
          writes: effects?.writes,
          scope, value, reads, binding: effects?.binding,
          contextual: effects?.contextual && new Set(effects.contextual),
          interactive: effects?.interactive && new Set(effects.interactive.filter(isSandboxMethod)),
          apiVersion,
          events: normalizeEventDeclarations(effects?.events),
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
        for (const { name, optional, apiVersion } of requires) {
          const provider = resolve(name);
          if (!optional && !provider) throw new Error(`Missing required capability "${name}" for ${id}`);
          if (provider && apiVersion !== undefined && apiVersion !== provider.apiVersion) {
            throw new Error(
              `Capability "${name}" provides apiVersion ${provider.apiVersion}, but ${id} requires ${apiVersion}`,
            );
          }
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
