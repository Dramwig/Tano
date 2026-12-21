// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import {
  parsePluginJson,
  tanoServiceCapabilityName,
  validateAgainstPluginJsonSchema,
  type PluginJson,
} from '@tano.page/protocol';

export const CAPABILITY_BRIDGE_DEFAULT_TIMEOUT_MS = 15_000;
export const CAPABILITY_BRIDGE_MAX_TIMEOUT_MS = 30_000;
export const CAPABILITY_BRIDGE_MAX_PAYLOAD_BYTES = 64 * 1024;

export type CapabilityBridgeErrorCode =
  | 'PROVIDER_UNAVAILABLE'
  | 'NOT_DECLARED'
  | 'NOT_EXPOSED_TO_SANDBOX'
  | 'PERMISSION_DENIED'
  | 'TIMEOUT'
  | 'PAYLOAD_TOO_LARGE'
  | 'INVALID_PAYLOAD'
  | 'INVOCATION_FAILED';

export class CapabilityBridgeError extends Error {
  readonly code: CapabilityBridgeErrorCode;
  readonly capability?: string;
  readonly providerModuleId?: string;

  constructor(
    code: CapabilityBridgeErrorCode,
    message: string,
    details?: { capability?: string; providerModuleId?: string },
  ) {
    super(message);
    this.name = 'CapabilityBridgeError';
    this.code = code;
    this.capability = details?.capability;
    this.providerModuleId = details?.providerModuleId;
  }
}

export interface TrustedCapabilitySandboxCaller {
  readonly moduleId: string;
  readonly origin: string;
  readonly pathScopes?: readonly string[];
}

export interface TrustedCapabilitySandboxExposure {
  /** Must be explicitly `true` for a trusted capability to be callable from sandboxed modules. */
  readonly enabled: true;
  /** Human-readable approval summary displayed in the kernel approval UI when requested by a sandbox module. */
  readonly approvalSummary: string;
  /** Optional JSON Schema validating incoming payloads from sandboxed callers. */
  readonly parameters?: Record<string, unknown>;
  /** Optional JSON Schema validating return values sent back to sandboxed callers. */
  readonly returns?: Record<string, unknown>;
  /** Handler invoked when a sandboxed module calls this capability via `usesServices` + `tano.services.call`. */
  invoke(
    payload: PluginJson,
    caller: TrustedCapabilitySandboxCaller,
  ): Promise<PluginJson | void> | PluginJson | void;
}

export interface SandboxServiceCallOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxPayloadBytes?: number;
}

export interface SandboxServiceDispatcher {
  isAvailable(targetModuleId: string, serviceName: string): boolean;
  /** Lists all enabled/idle/running sandbox module IDs that declare `serviceName` in `manifest.services`. */
  listProviders?(serviceName: string): readonly string[];
  /** Subscribes to sandbox provider availability changes (plugin enable/disable/install/swap). */
  onProvidersChanged?(listener: () => void): () => void;
  invoke(
    callerModuleId: string,
    targetModuleId: string,
    serviceName: string,
    payload: PluginJson,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<unknown>;
}

export interface RegisteredTrustedCapability {
  readonly providerModuleId: string;
  readonly capabilityName: string;
  readonly exposed: boolean;
  readonly approvalSummary?: string;
  readonly sandbox?: TrustedCapabilitySandboxExposure;
}

export interface CapabilityApprovalDescriptor {
  readonly capabilityName: string;
  readonly providerModuleId: string;
  readonly approvalSummary: string;
  readonly exposed: boolean;
}

export interface CapabilityBridge {
  /** Registers a trusted module capability (closed to sandbox by default unless `sandbox.enabled === true`). */
  registerTrustedCapability(
    providerModuleId: string,
    capabilityName: string,
    sandbox?: TrustedCapabilitySandboxExposure,
  ): () => void;
  /** Attaches the Plugin V2 sandbox service dispatcher (from `PluginExecutionHost`). */
  attachSandboxDispatcher(dispatcher: SandboxServiceDispatcher): () => void;
  /** Checks whether a sandboxed Plugin V2 service is currently available. */
  isSandboxServiceAvailable(targetModuleId: string, serviceName: string): boolean;
  /** Lists sandbox module IDs currently providing `serviceName` (e.g. `import.source`). */
  listSandboxServiceProviders(serviceName: string): readonly string[];
  /** Subscribes to changes in available sandbox service providers. */
  onSandboxServiceProvidersChanged(listener: () => void): () => void;
  /** Subscribes to trusted capability registrations and removals (e.g. module enable/disable). */
  onTrustedCapabilitiesChanged(listener: () => void): () => void;
  /** Calls a sandboxed Plugin V2 service from a trusted module with timeout & size bounds. */
  callSandboxService<T = PluginJson>(
    callerModuleId: string,
    callerRequires: readonly string[],
    targetModuleId: string,
    serviceName: string,
    payload?: PluginJson,
    options?: SandboxServiceCallOptions,
  ): Promise<T>;
  /** Resolves a registered trusted capability by `(providerModuleId, capabilityName)` or `<domain>.<noun>`. */
  resolveTrustedCapabilityForSandbox(
    targetId: string,
    serviceName: string,
  ): RegisteredTrustedCapability | undefined;
  /** Returns true only when a trusted capability exists AND explicitly opted in to sandbox exposure. */
  isTrustedCapabilityAvailableForSandbox(targetId: string, serviceName: string): boolean;
  /** Invokes a sandbox-exposed trusted capability on behalf of a sandboxed module. */
  callTrustedCapabilityFromSandbox<T = PluginJson>(
    caller: TrustedCapabilitySandboxCaller,
    targetId: string,
    serviceName: string,
    payload?: PluginJson,
    options?: SandboxServiceCallOptions,
  ): Promise<T>;
  /** Returns approval summary metadata if `(targetId, serviceName)` targets a trusted capability. */
  describeForApproval(targetId: string, serviceName: string): CapabilityApprovalDescriptor | undefined;
  /** Lists all currently registered trusted capabilities (for inspection/testing). */
  listTrustedCapabilities(): readonly RegisteredTrustedCapability[];
}

function clampTimeout(timeoutMs?: number): number {
  if (timeoutMs === undefined) return CAPABILITY_BRIDGE_DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return CAPABILITY_BRIDGE_DEFAULT_TIMEOUT_MS;
  return Math.min(Math.floor(timeoutMs), CAPABILITY_BRIDGE_MAX_TIMEOUT_MS);
}

function clampMaxBytes(maxBytes?: number): number {
  if (maxBytes === undefined) return CAPABILITY_BRIDGE_MAX_PAYLOAD_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return CAPABILITY_BRIDGE_MAX_PAYLOAD_BYTES;
  return Math.min(Math.floor(maxBytes), CAPABILITY_BRIDGE_MAX_PAYLOAD_BYTES);
}

function validateBoundedJson(
  value: unknown,
  maxBytes: number,
  capability: string,
  direction: 'request' | 'response',
): PluginJson {
  try {
    return parsePluginJson(value ?? null, maxBytes);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('大小上限') || message.includes('超过')) {
      throw new CapabilityBridgeError(
        'PAYLOAD_TOO_LARGE',
        `${direction === 'request' ? '请求' : '返回'}负载超过上限（${maxBytes} 字节）：${capability}`,
        { capability },
      );
    }
    throw new CapabilityBridgeError(
      'INVALID_PAYLOAD',
      `${direction === 'request' ? '请求' : '返回'}负载不是合法 JSON：${message}`,
      { capability },
    );
  }
}

async function runWithTimeout<T>(
  task: () => Promise<T>,
  timeoutMs: number,
  capability: string,
  providerModuleId?: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new CapabilityBridgeError(
              'TIMEOUT',
              `跨执行域能力调用 ${capability} 超时（${timeoutMs} ms）`,
              { capability, providerModuleId },
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function createCapabilityBridge(): CapabilityBridge {
  const trustedCapabilities = new Map<string, RegisteredTrustedCapability>();
  const providerListeners = new Set<() => void>();
  const trustedCapabilityListeners = new Set<() => void>();
  let sandboxDispatcher: SandboxServiceDispatcher | undefined;
  let dispatcherLifetime = new AbortController();
  let detachDispatcherListener: (() => void) | undefined;

  function notifyProviderListeners() {
    for (const listener of [...providerListeners]) {
      try {
        listener();
      } catch {
        // Ignore individual listener errors.
      }
    }
  }

  function notifyTrustedCapabilityListeners() {
    for (const listener of [...trustedCapabilityListeners]) {
      try {
        listener();
      } catch {
        // Ignore individual listener errors.
      }
    }
  }

  function resolveTrusted(targetId: string, serviceName: string): RegisteredTrustedCapability | undefined {
    // 1. Direct match by (providerModuleId, capabilityName), e.g. ('tano.editor.markdown', 'editor.input-rules')
    const byName = trustedCapabilities.get(serviceName);
    if (byName && byName.providerModuleId === targetId) return byName;
    // 2. Domain-addressed match by `<targetId>.<serviceName>`, e.g. ('editor', 'input-rules') -> 'editor.input-rules'
    const combined = `${targetId}.${serviceName}`;
    return trustedCapabilities.get(combined);
  }

  return {
    registerTrustedCapability(providerModuleId, capabilityName, sandbox) {
      // A different module may never silently replace an existing provider. The same module may
      // re-register during hot swap (the new version binds before the old one is withdrawn).
      const existing = trustedCapabilities.get(capabilityName);
      if (existing && existing.providerModuleId !== providerModuleId) {
        throw new Error(
          `能力 ${capabilityName} 已由模块 ${existing.providerModuleId} 提供，${providerModuleId} 不能重复提供`,
        );
      }
      const exposed = Boolean(sandbox?.enabled === true);
      if (exposed && (!sandbox?.approvalSummary?.trim() || typeof sandbox.invoke !== 'function')) {
        throw new Error(
          `对沙箱开放的能力 ${capabilityName} 必须声明非空 approvalSummary 与 invoke 实现`,
        );
      }
      const record: RegisteredTrustedCapability = Object.freeze({
        providerModuleId,
        capabilityName,
        exposed,
        ...(exposed && sandbox ? { approvalSummary: sandbox.approvalSummary.trim(), sandbox } : {}),
      });
      trustedCapabilities.set(capabilityName, record);
      notifyTrustedCapabilityListeners();
      return () => {
        if (trustedCapabilities.get(capabilityName) === record) {
          trustedCapabilities.delete(capabilityName);
          notifyTrustedCapabilityListeners();
        }
      };
    },

    attachSandboxDispatcher(dispatcher) {
      detachDispatcherListener?.();
      dispatcherLifetime.abort();
      const lifetime = new AbortController();
      dispatcherLifetime = lifetime;
      sandboxDispatcher = dispatcher;
      detachDispatcherListener = dispatcher.onProvidersChanged?.(() => notifyProviderListeners());
      notifyProviderListeners();
      return () => {
        if (dispatcherLifetime === lifetime) {
          lifetime.abort();
          detachDispatcherListener?.();
          detachDispatcherListener = undefined;
          sandboxDispatcher = undefined;
          notifyProviderListeners();
        }
      };
    },

    isSandboxServiceAvailable(targetModuleId, serviceName) {
      return Boolean(sandboxDispatcher?.isAvailable(targetModuleId, serviceName));
    },

    listSandboxServiceProviders(serviceName) {
      return sandboxDispatcher?.listProviders?.(serviceName) ?? [];
    },

    onSandboxServiceProvidersChanged(listener) {
      providerListeners.add(listener);
      return () => {
        providerListeners.delete(listener);
      };
    },

    onTrustedCapabilitiesChanged(listener) {
      trustedCapabilityListeners.add(listener);
      return () => {
        trustedCapabilityListeners.delete(listener);
      };
    },

    async callSandboxService<T = PluginJson>(
      callerModuleId: string,
      callerRequires: readonly string[],
      targetModuleId: string,
      serviceName: string,
      payload: PluginJson = null,
      options?: SandboxServiceCallOptions,
    ): Promise<T> {
      const capabilityName = tanoServiceCapabilityName(targetModuleId, serviceName);
      if (!callerRequires.includes(capabilityName) && !callerRequires.includes(serviceName)) {
        throw new CapabilityBridgeError(
          'NOT_DECLARED',
          `受信模块 ${callerModuleId} 未在 requires 中声明沙箱服务能力 ${capabilityName}`,
          { capability: capabilityName, providerModuleId: targetModuleId },
        );
      }
      const timeoutMs = clampTimeout(options?.timeoutMs);
      const maxBytes = clampMaxBytes(options?.maxPayloadBytes);
      const validatedPayload = validateBoundedJson(payload, maxBytes, capabilityName, 'request');

      const dispatcher = sandboxDispatcher;
      if (!dispatcher || !dispatcher.isAvailable(targetModuleId, serviceName)) {
        throw new CapabilityBridgeError(
          'PROVIDER_UNAVAILABLE',
          `沙箱服务提供者 ${targetModuleId}.${serviceName} 不可用或未启用`,
          { capability: capabilityName, providerModuleId: targetModuleId },
        );
      }

      // A timeout or detached dispatcher must cancel a request that is
      // still waiting for lazy activation, before it reaches the Worker.
      const invocation = new AbortController();
      const signal = AbortSignal.any([
        dispatcherLifetime.signal, invocation.signal, ...(options?.signal ? [options.signal] : []),
      ]);
      let raw: unknown;
      try {
        signal.throwIfAborted();
        raw = await runWithTimeout(
          () => dispatcher.invoke(callerModuleId, targetModuleId, serviceName, validatedPayload, timeoutMs, signal),
          timeoutMs,
          capabilityName,
          targetModuleId,
        );
        signal.throwIfAborted();
      } catch (error) {
        if (error instanceof CapabilityBridgeError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('超时')) {
          throw new CapabilityBridgeError('TIMEOUT', message, {
            capability: capabilityName,
            providerModuleId: targetModuleId,
          });
        }
        throw new CapabilityBridgeError('INVOCATION_FAILED', message, {
          capability: capabilityName,
          providerModuleId: targetModuleId,
        });
      } finally {
        invocation.abort();
      }

      if (sandboxDispatcher !== dispatcher || !dispatcher.isAvailable(targetModuleId, serviceName)) {
        throw new CapabilityBridgeError('PROVIDER_UNAVAILABLE', '沙箱服务已停用或更换', {
          capability: capabilityName, providerModuleId: targetModuleId,
        });
      }
      return validateBoundedJson(raw, maxBytes, capabilityName, 'response') as T;
    },

    resolveTrustedCapabilityForSandbox(targetId, serviceName) {
      return resolveTrusted(targetId, serviceName);
    },

    isTrustedCapabilityAvailableForSandbox(targetId, serviceName) {
      return Boolean(resolveTrusted(targetId, serviceName)?.exposed);
    },

    async callTrustedCapabilityFromSandbox<T = PluginJson>(
      caller: TrustedCapabilitySandboxCaller,
      targetId: string,
      serviceName: string,
      payload: PluginJson = null,
      options?: SandboxServiceCallOptions,
    ): Promise<T> {
      const entry = resolveTrusted(targetId, serviceName);
      if (!entry) {
        throw new CapabilityBridgeError(
          'PROVIDER_UNAVAILABLE',
          `能力提供者 ${targetId}.${serviceName} 不可用或未加载`,
          { capability: `${targetId}.${serviceName}`, providerModuleId: targetId },
        );
      }
      if (!entry.exposed || !entry.sandbox) {
        throw new CapabilityBridgeError(
          'NOT_EXPOSED_TO_SANDBOX',
          `受信模块能力 ${entry.capabilityName} 未对沙箱模块开放`,
          { capability: entry.capabilityName, providerModuleId: entry.providerModuleId },
        );
      }
      const timeoutMs = clampTimeout(options?.timeoutMs);
      const maxBytes = clampMaxBytes(options?.maxPayloadBytes);
      const validatedPayload = validateBoundedJson(payload, maxBytes, entry.capabilityName, 'request');

      if (entry.sandbox.parameters) {
        try {
          validateAgainstPluginJsonSchema(validatedPayload, entry.sandbox.parameters);
        } catch (error) {
          throw new CapabilityBridgeError(
            'INVALID_PAYLOAD',
            error instanceof Error ? error.message : String(error),
            { capability: entry.capabilityName, providerModuleId: entry.providerModuleId },
          );
        }
      }

      let raw: unknown;
      try {
        raw = await runWithTimeout(
          () => Promise.resolve(entry.sandbox!.invoke(validatedPayload, caller)),
          timeoutMs,
          entry.capabilityName,
          entry.providerModuleId,
        );
      } catch (error) {
        if (error instanceof CapabilityBridgeError) throw error;
        throw new CapabilityBridgeError(
          'INVOCATION_FAILED',
          error instanceof Error ? error.message : String(error),
          { capability: entry.capabilityName, providerModuleId: entry.providerModuleId },
        );
      }

      if (trustedCapabilities.get(entry.capabilityName) !== entry) {
        throw new CapabilityBridgeError('PROVIDER_UNAVAILABLE', '能力提供者已卸载或更换', {
          capability: entry.capabilityName, providerModuleId: entry.providerModuleId,
        });
      }
      const validatedResult = validateBoundedJson(raw, maxBytes, entry.capabilityName, 'response');
      if (entry.sandbox.returns) {
        try {
          validateAgainstPluginJsonSchema(validatedResult, entry.sandbox.returns);
        } catch (error) {
          throw new CapabilityBridgeError(
            'INVALID_PAYLOAD',
            error instanceof Error ? error.message : String(error),
            { capability: entry.capabilityName, providerModuleId: entry.providerModuleId },
          );
        }
      }
      return validatedResult as T;
    },

    describeForApproval(targetId, serviceName) {
      const entry = resolveTrusted(targetId, serviceName);
      if (!entry) return undefined;
      return {
        capabilityName: entry.capabilityName,
        providerModuleId: entry.providerModuleId,
        approvalSummary: entry.approvalSummary ?? `调用受信模块能力 ${entry.capabilityName}`,
        exposed: entry.exposed,
      };
    },

    listTrustedCapabilities() {
      return [...trustedCapabilities.values()];
    },
  };
}

const capabilityBridges = new WeakMap<Pinia, CapabilityBridge>();
let latestCapabilityBridge: CapabilityBridge | undefined;

export function registerWorkbenchCapabilityBridge(
  pinia: Pinia,
  bridge: CapabilityBridge,
): () => void {
  capabilityBridges.set(pinia, bridge);
  latestCapabilityBridge = bridge;
  return () => {
    if (capabilityBridges.get(pinia) === bridge) capabilityBridges.delete(pinia);
    if (latestCapabilityBridge === bridge) latestCapabilityBridge = undefined;
  };
}

export function resolveWorkbenchCapabilityBridge(pinia?: Pinia | null): CapabilityBridge | undefined {
  if (pinia) return capabilityBridges.get(pinia);
  return latestCapabilityBridge;
}
