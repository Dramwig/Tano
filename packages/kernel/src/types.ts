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

export interface CapabilityRequirement {
  readonly name: string;
  readonly optional?: boolean;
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
  /** Named push events that this capability may deliver to authorized subscribers. */
  readonly events?: readonly string[];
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
  /** Emits a named event on a capability provided by this module to active authorized subscribers. */
  emitCapabilityEvent(capability: string, event: string, payload: unknown): void;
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

export type ModuleState = 'registered' | 'active' | 'failed' | 'disposed';

export interface KernelInspection {
  modules: Array<{
    manifest: ModuleManifest;
    state: ModuleState;
    activatedAt?: number;
    lastError?: string;
  }>;
  capabilities: Record<string, string>;
  bindings: Array<{ moduleId: string; capability: string }>;
  surfaces: Record<string, string>;
  rootStack: string[];
  recentErrors: Array<{ moduleId: string; message: string }>;
  moduleHistory: ModuleHistoryEntry[];
}

export type SwapPhase = 'stage' | 'activate' | 'migrate' | 'observe' | 'probe' | 'self-test' | 'commit';
export type SwapResult =
  | { ok: true; migrated: boolean; pending?: 'turn-end' }
  | { ok: false; phase: SwapPhase; error: string; report?: StageReport };
