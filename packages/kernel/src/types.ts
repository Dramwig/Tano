// SPDX-License-Identifier: Apache-2.0
import type { ModuleHistoryEntry, StageReport } from './modules/index.js';

export const KERNEL_ABI_VERSION = 1 as const;

export type ModuleOrigin = 'factory' | 'user' | 'workspace' | 'community';
export type ExecutionDomain = 'trusted' | 'sandboxed';
export type Disposer = () => void | Promise<void>;
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type CapabilityConfig =
  | null | boolean | number | string
  | readonly CapabilityConfig[]
  | { readonly [key: string]: CapabilityConfig };

export type CapabilityEventMode = 'notify' | 'bail' | 'waterfall';
export type CapabilityEventTimeoutPolicy = 'pass' | { readonly bail: unknown };

export interface CapabilityEventDeclaration {
  readonly name: string;
  readonly mode?: CapabilityEventMode;
  /** Per-subscriber deadline (ms) for sandboxed bail events (default 250, max 2000). */
  readonly deadlineMs?: number;
  /** Policy when a bail subscriber times out, throws, or returns an invalid reply. Defaults to `'pass'`. */
  readonly onTimeout?: CapabilityEventTimeoutPolicy;
}

export type CapabilityEventHandler<T = unknown, R = unknown> = (
  payload: T,
  next?: (nextPayload?: T) => Promise<R | undefined>,
) => Promise<R | undefined> | R | undefined;

export interface CapabilityRequirement {
  readonly name: string;
  readonly optional?: boolean;
  /** Required capability major version (ADR 0003 D7). Defaults to 1. */
  readonly apiVersion?: number;
  /** Explicit bail/waterfall event names this module is authorized to intercept (ADR 0003 D10). */
  readonly intercepts?: readonly string[];
  readonly config?: CapabilityConfig;
}

export interface CapabilityHandleFactory<T> {
  forCaller(caller: CapabilityCaller): T;
}

export interface CapabilityBinding {
  probe?(moduleId: string, config: CapabilityConfig, caller: CapabilityCaller): Promise<StageReport | void>;
  validate(config: CapabilityConfig, manifest: ModuleManifest): StageReport | void;
  describe(config: CapabilityConfig, manifest: ModuleManifest): readonly string[];
  bind(moduleId: string, config: CapabilityConfig, context: CapabilityCaller): Disposer;
}

export interface CapabilityCaller {
  readonly phase: 'candidate' | 'active';
  readonly manifest: ModuleManifest;
  readonly signal: AbortSignal;
}

export interface CapabilityEffects {
  readonly reads?: readonly string[];
  readonly writes?: readonly string[];
  readonly binding?: CapabilityBinding;
  /** These methods receive a trusted caller context before the declared RPC arguments. */
  readonly contextual?: readonly string[];
  /**
   * These methods may wait for a person's decision. Sandbox callers allow the approval
   * deadline for them; every other capability call uses the startup deadline.
   */
  readonly interactive?: readonly string[];
  /** Capability major version provided by this module (ADR 0003 D7). Defaults to 1. */
  readonly apiVersion?: number;
  /** Event names or rich mode declarations (`notify` | `bail` | `waterfall`) delivered on this capability. */
  readonly events?: readonly (string | CapabilityEventDeclaration)[];
  readonly documentation?: {
    description: string;
    configSchema?: CapabilityConfig;
  };
}

export interface ModuleManifest {
  readonly id: string;
  readonly version: string;
  readonly abi: typeof KERNEL_ABI_VERSION;
  readonly origin: ModuleOrigin;
  readonly domain: ExecutionDomain;
  readonly requires?: readonly CapabilityRequirement[];
  readonly provides?: readonly string[];
  readonly surfaces?: readonly string[];
}

export interface ModuleContext {
  readonly manifest: ModuleManifest;
  readonly signal: AbortSignal;
  capability<T>(name: string): T;
  optionalCapability<T>(name: string): T | undefined;
  provide<T>(name: string, impl: CapabilityHandleFactory<T> | T, effects?: CapabilityEffects): void;
  /** Emits a named notify event on a capability provided by this module to active authorized subscribers. */
  emitCapabilityEvent(capability: string, event: string, payload: unknown): void;
  /** Subscribes a trusted module to a capability event (`notify`, `bail`, or `waterfall`). */
  onCapabilityEvent<T = unknown, R = unknown>(
    capability: string,
    event: string,
    handler: CapabilityEventHandler<T, R>,
  ): Disposer;
  /** Dispatches a `bail` or `waterfall` capability event and resolves with the short-circuited or final result. */
  dispatchCapabilityEvent<T = unknown, R = unknown>(
    capability: string,
    event: string,
    payload: T,
  ): Promise<R | undefined>;
  mount(slot: string, render: (host: HTMLElement) => Disposer | void): void;
  onDispose(fn: Disposer): void;
  log(level: LogLevel, message: string, data?: unknown): void;
  reportFailure(error: unknown): void;
}

export interface KernelModule {
  manifest: ModuleManifest;
  activate(ctx: ModuleContext): void | Promise<void>;
  snapshotState?(): unknown;
  migrate?(previous: unknown, previousVersion: string): void;
}

export type ModuleState = 'registered' | 'waiting' | 'active' | 'failed' | 'disposed';

export interface LoadModuleOptions {
  /** Behavior when blocking required capabilities are not yet available. Defaults to `'fail'`. */
  readonly whenUnavailable?: 'fail' | 'wait';
}

export type DeactivationReason = 'unload' | 'swap' | 'disable' | 'crash' | 'recovery';

export type DeactivationVeto =
  | { readonly allow: true }
  | { readonly allow: false; readonly reason: string };

export type BeforeDeactivateHook = (
  ids: readonly string[],
  reason: DeactivationReason,
) => Promise<boolean | DeactivationVeto | void> | boolean | DeactivationVeto | void;

export interface UnloadModuleOptions {
  readonly reason?: DeactivationReason;
}

export interface KernelInspection {
  modules: Array<{
    manifest: ModuleManifest;
    state: ModuleState;
    activatedAt?: number;
    lastError?: string;
    missing?: readonly string[];
    waitingReason?: string;
    needsReapproval?: boolean;
  }>;
  capabilities: Record<string, string>;
  bindings: Array<{ moduleId: string; capability: string }>;
  surfaces: Record<string, string>;
  rootStack: string[];
  recentErrors: Array<{ moduleId: string; message: string }>;
  moduleHistory: ModuleHistoryEntry[];
}

export interface SwapDependentOutcome {
  readonly id: string;
  readonly status: 'restarted' | 'cold-restarted' | 'failed';
  readonly migrated?: boolean;
  readonly error?: string;
}

export type SwapPhase = 'stage' | 'activate' | 'migrate' | 'observe' | 'probe' | 'self-test' | 'commit';
export type SwapResult =
  | { ok: true; migrated: boolean; pending?: 'turn-end'; dependents?: readonly SwapDependentOutcome[] }
  | { ok: false; phase: SwapPhase; error: string; report?: StageReport };
