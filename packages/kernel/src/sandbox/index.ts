// SPDX-License-Identifier: Apache-2.0
import type { LogLevel, ModuleManifest } from '../types.js';

export const SANDBOX_LIMITS = Object.freeze({
  sourceBytes: 256 * 1024,
  messageBytes: 64 * 1024,
  uiMessageBytes: 16 * 1024,
  concurrent: 16,
  callsPerSecond: 100,
  startupMs: 15_000,
  approvalMs: 120_000,
  probeMs: 2_000,
  maxViews: 16,
  maxAssets: 256,
  maxAssetBytes: 4 * 1024 * 1024,
  maxTotalAssetBytes: 16 * 1024 * 1024,
});

export const SANDBOX_HEARTBEAT = Object.freeze({ intervalMs: 350, timeoutMs: 500, misses: 3 });

export type SandboxUiBundle = Readonly<{ html: string; css: string; source: string }>;

export interface SandboxAssetEntry {
  /** Normalized relative asset path inside the module package (no leading '/', '..', or '.tano/'). */
  readonly path: string;
  /** Lowercase SHA-256 hex digest of the raw binary asset bytes. */
  readonly digest: string;
  /** Exact byte size of the external binary asset. */
  readonly bytes: number;
  /** Optional IANA MIME type hint. */
  readonly mimeType?: string;
}

export interface SandboxedModulePackage {
  readonly manifest: ModuleManifest;
  readonly worker: string;
  readonly ui?: SandboxUiBundle;
  /** Named UI bundles for multi-view modules (compatible alongside single-view `ui`). */
  readonly views?: Readonly<Record<string, SandboxUiBundle>>;
  /** Content-addressed external binary asset manifest (stored outside `sourceBytes`). */
  readonly assets?: readonly SandboxAssetEntry[];
}

export type SandboxCall =
  | { kind: 'capability'; name: string; method: string; args: readonly unknown[] }
  | { kind: 'provide'; name: string; methods: readonly string[] }
  | { kind: 'subscribe'; name: string; event: string }
  | { kind: 'unsubscribe'; name: string; event: string };

export interface SandboxProbe {
  textPreview?: string;
  emptyRender: boolean;
  rootRect: { width: number; height: number };
}

export interface SandboxHost {
  readonly signal: AbortSignal;
  readonly uiHost?: HTMLElement;
  /** Declared capability methods that may wait for a person's decision, by capability name. */
  readonly interactive?: Readonly<Record<string, readonly string[]>>;
  onCall(call: SandboxCall): Promise<unknown>;
  onLog(level: LogLevel, message: string, data?: unknown): void;
  onFailure(error: unknown): void;
}

export interface SandboxExecutorLimits {
  readonly messageBytes?: number;
  readonly concurrent?: number;
  readonly callsPerSecond?: number;
  readonly approvalMs?: number;
  readonly rpcMs?: number;
}

export interface SandboxInstance {
  readonly ready: Promise<void>;
  call(name: string, method: string, args: readonly unknown[], timeoutMs?: number): Promise<unknown>;
  ping(): Promise<void>;
  probe(): Promise<SandboxProbe | undefined>;
  emitEvent?(name: string, payload: unknown): void;
  emitCapabilityEvent?(capability: string, event: string, payload: unknown): void;
  /** Dispatches a cross-domain `bail` capability event with a bounded deadline and returns the subscriber's reply. */
  dispatchCapabilityEvent?(
    capability: string,
    event: string,
    payload: unknown,
    deadlineMs: number,
  ): Promise<unknown>;
  terminate(): void;
  /** Executors can offer a bounded graceful shutdown for healthy modules. */
  dispose?(): void | Promise<void>;
}

export interface SandboxExecutor {
  start(pkg: SandboxedModulePackage, host: SandboxHost): SandboxInstance;
}

export interface BootGuardStore {
  read(): readonly string[];
  setPending(id: string, pending: boolean): void;
}

export function isSandboxMethod(name: unknown): name is string {
  return typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name) &&
    name !== 'constructor' && name !== 'then' && name !== 'prototype';
}
