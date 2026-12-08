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
});

export const SANDBOX_HEARTBEAT = Object.freeze({ intervalMs: 350, timeoutMs: 500, misses: 3 });

export interface SandboxedModulePackage {
  readonly manifest: ModuleManifest;
  readonly worker: string;
  readonly ui?: Readonly<{ html: string; css: string; source: string }>;
}

export type SandboxCall =
  | { kind: 'capability'; name: string; method: string; args: readonly unknown[] }
  | { kind: 'provide'; name: string; methods: readonly string[] };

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

export interface SandboxInstance {
  readonly ready: Promise<void>;
  call(name: string, method: string, args: readonly unknown[]): Promise<unknown>;
  ping(): Promise<void>;
  probe(): Promise<SandboxProbe | undefined>;
  emitEvent?(name: string, payload: unknown): void;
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
