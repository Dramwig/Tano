// SPDX-License-Identifier: Apache-2.0
import {
  SANDBOX_LIMITS,
  type SandboxCall,
  type SandboxExecutor,
  type SandboxExecutorLimits,
  type SandboxHost,
  type SandboxInstance,
  type SandboxedModulePackage,
} from '@tano.page/kernel';
import { createSandboxExecutor } from '@tano.page/kernel/dom';
import {
  PluginError,
  classifyPluginError,
  kernelCapabilityToPluginPermission,
  pluginRecord,
  type PluginUiBundle,
} from '@tano.page/protocol';
import {
  TANO_WORKSPACE_WRITE_CAPABILITIES,
  resolvePluginRpcCapability,
  tanoPluginDispatchCapability,
} from './capability-map';
import { createTanoWorkerCompatSource } from './tano-worker-shim';

/** Minimal legacy sandbox handle shape accepted by test-only mock factory adapters. */
export interface LegacyMockPluginSandbox {
  send(message: unknown): void;
  dispose(): void;
  gracefulDispose?(timeoutMs?: number): void;
}

export type LegacyMockPluginSandboxFactory = (
  source: string,
  receive: (message: unknown) => void,
  failed: (error: string) => void,
) => LegacyMockPluginSandbox;

export const PLUGIN_SANDBOX_LIMITS: SandboxExecutorLimits = Object.freeze({
  messageBytes: 600 * 1024,
  concurrent: 32,
  callsPerSecond: 200,
  approvalMs: 300_000,
  rpcMs: 30_000,
});

const EXTERNALIZED_ASSET_STUB_RE = /^\/\* externalized-asset:([^#\s]+)#([a-f0-9]{64}) \*\//;
const utf8Decoder = new TextDecoder();

/**
 * Translates `@tano.page/kernel`'s neutral capability-denial errors into localized `PluginError`
 * instances so existing Plugin V2 code and tests receive `PERMISSION_DENIED` and stable messages.
 */
export function translateKernelCapabilityError(
  error: unknown,
  context?: { readOnlyPersonalPolicy?: boolean },
): PluginError {
  if (error instanceof PluginError) return error;
  const raw = error instanceof Error ? error.message : String(error);
  const undeclared = raw.match(/did not declare required capability "([^"]+)"/);
  if (undeclared) {
    const capability = undeclared[1]!;
    if (
      context?.readOnlyPersonalPolicy &&
      TANO_WORKSPACE_WRITE_CAPABILITIES.has(capability as never)
    ) {
      return new PluginError('READ_ONLY', '此工作区管理员策略仅允许个人代码插件只读访问');
    }
    const permission = kernelCapabilityToPluginPermission(capability);
    return new PluginError('PERMISSION_DENIED', `插件没有 ${permission ?? capability} 权限`);
  }
  const missing = raw.match(/Missing capability "([^"]+)"/);
  if (missing) {
    const capability = missing[1]!;
    if (
      context?.readOnlyPersonalPolicy &&
      TANO_WORKSPACE_WRITE_CAPABILITIES.has(capability as never)
    ) {
      return new PluginError('READ_ONLY', '此工作区管理员策略仅允许个人代码插件只读访问');
    }
    const permission = kernelCapabilityToPluginPermission(capability);
    return new PluginError('PERMISSION_DENIED', `插件没有 ${permission ?? capability} 权限`);
  }
  const classified = classifyPluginError(error);
  return new PluginError(classified.code, classified.message, classified.retryable);
}

export function hydrateExternalizedText(
  value: string,
  externalizedAssets: ReadonlyMap<string, Uint8Array> | undefined,
): string {
  const match = value.match(EXTERNALIZED_ASSET_STUB_RE);
  if (!match) return value;
  const assetPath = match[1]!;
  const bytes = externalizedAssets?.get(assetPath);
  if (!bytes) {
    throw new Error(`缺少外置模块资产：${assetPath}`);
  }
  return utf8Decoder.decode(bytes);
}

/**
 * Hydrates `SandboxedModulePackage.views` (including externalized heavy JS/CSS bundles such as
 * Excalidraw's ~3.7 MB UI) back into full `PluginUiBundle` records for sandboxed view rendering.
 */
export function hydrateExternalizedPluginViews(
  pkg: SandboxedModulePackage,
  externalizedAssets: ReadonlyMap<string, Uint8Array> | undefined,
): Record<string, PluginUiBundle> | undefined {
  if (!pkg.views) return undefined;
  const result: Record<string, PluginUiBundle> = {};
  for (const [viewId, bundle] of Object.entries(pkg.views)) {
    result[viewId] = {
      html: hydrateExternalizedText(bundle.html, externalizedAssets),
      css: hydrateExternalizedText(bundle.css, externalizedAssets),
      source: hydrateExternalizedText(bundle.source, externalizedAssets),
    };
  }
  return result;
}

export interface ManagedPluginSandboxController {
  readonly executor: SandboxExecutor;
  /** Registers externalized assets for a plugin package prior to kernel staging/activation. */
  setExternalizedAssets(moduleId: string, assets: ReadonlyMap<string, Uint8Array> | undefined): void;
  /** Returns the live `@tano.page/kernel` `SandboxInstance` for an active plugin module. */
  getInstance(moduleId: string): SandboxInstance | undefined;
  /** Immediately terminates the live instance (used for non-graceful timeout/failure cleanup). */
  terminateInstance(moduleId: string): void;
}

/**
 * Wraps any `@tano.page/kernel` `SandboxExecutor` (defaulting to `@tano.page/kernel/dom`'s real
 * `createSandboxExecutor`) with:
 * - externalized worker asset hydration (`assets/worker.js`),
 * - Plugin V2 `tano.*` Worker compatibility shim (`createTanoWorkerCompatSource`),
 * - kernel capability denial -> `PluginError` translation, and
 * - live `SandboxInstance` tracking for host-to-plugin dispatch & event emission.
 */
export function createManagedPluginSandboxController(
  baseExecutor?: SandboxExecutor,
  options?: {
    wrapWithTanoShim?: boolean;
    onPluginFailureSync?: (moduleId: string, message: string) => void;
    isReadOnlyPersonalModule?: (moduleId: string) => boolean;
  },
): ManagedPluginSandboxController {
  const realExecutor =
    baseExecutor ??
    createSandboxExecutor({
      workerTitle: '插件隔离运行时',
      workerDecodeError: '插件消息无法解码',
      limits: PLUGIN_SANDBOX_LIMITS,
    });
  const wrapWithTanoShim = options?.wrapWithTanoShim ?? true;
  const assetsByModule = new Map<string, ReadonlyMap<string, Uint8Array>>();
  const instances = new Map<string, SandboxInstance>();

  const executor: SandboxExecutor = {
    start(pkg, host) {
      const moduleId = pkg.manifest.id;
      const externalized = assetsByModule.get(moduleId);
      const hydratedWorker = hydrateExternalizedText(pkg.worker, externalized);
      const worker = wrapWithTanoShim
        ? createTanoWorkerCompatSource(pkg.manifest, hydratedWorker)
        : hydratedWorker;

      // Plugin V2 views are rendered via `views.renderCustom` / declarative view bindings,
      // not via the kernel's single-root `pkg.ui` takeover slot.
      const effectivePkg: SandboxedModulePackage = {
        manifest: pkg.manifest,
        worker,
        ...(pkg.views ? { views: pkg.views } : {}),
        ...(pkg.assets ? { assets: pkg.assets } : {}),
      };

      const toSafeJson = (value: unknown): unknown => {
        if (value === undefined) return null;
        return JSON.parse(JSON.stringify(value));
      };

      const wrappedHost: SandboxHost = {
        ...host,
        async onCall(call: SandboxCall) {
          try {
            const result = await host.onCall(call);
            return toSafeJson(result);
          } catch (error) {
            throw translateKernelCapabilityError(error, {
              readOnlyPersonalPolicy: options?.isReadOnlyPersonalModule?.(moduleId),
            });
          }
        },
        onFailure(error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          options?.onPluginFailureSync?.(moduleId, message);
          host.onFailure(error);
        },
      };

      const rawInstance = realExecutor.start(effectivePkg, wrappedHost);
      const tracked: SandboxInstance = {
        ready: rawInstance.ready,
        call: (name, method, args, timeoutMs) =>
          rawInstance.call(name, method, args.map(toSafeJson), timeoutMs),
        ping: () => rawInstance.ping(),
        probe: () => rawInstance.probe(),
        emitEvent: rawInstance.emitEvent
          ? (name, payload) => rawInstance.emitEvent!(name, toSafeJson(payload))
          : undefined,
        emitCapabilityEvent: rawInstance.emitCapabilityEvent
          ? (capability, event, payload) =>
              rawInstance.emitCapabilityEvent!(capability, event, toSafeJson(payload))
          : undefined,
        terminate() {
          if (instances.get(moduleId) === tracked) instances.delete(moduleId);
          rawInstance.terminate();
        },
        dispose() {
          if (instances.get(moduleId) === tracked) instances.delete(moduleId);
          return rawInstance.dispose ? rawInstance.dispose() : rawInstance.terminate();
        },
      };

      instances.set(moduleId, tracked);
      host.signal.addEventListener(
        'abort',
        () => {
          if (instances.get(moduleId) === tracked) instances.delete(moduleId);
        },
        { once: true },
      );
      return tracked;
    },
  };

  return {
    executor,
    setExternalizedAssets(moduleId, assets) {
      if (assets && assets.size > 0) assetsByModule.set(moduleId, assets);
      else assetsByModule.delete(moduleId);
    },
    getInstance(moduleId) {
      return instances.get(moduleId);
    },
    terminateInstance(moduleId) {
      instances.get(moduleId)?.terminate();
    },
  };
}

/**
 * Adapts a test-only legacy `PluginSandboxFactory` mock into a full `@tano.page/kernel` `SandboxExecutor`.
 * Every `{ type: 'call', id, method, params }` message emitted by the mock is translated into a real
 * `@tano.page/kernel` `SandboxHost.onCall({ kind: 'capability', ... })` so mocked unit tests still exercise
 * `@tano.page/kernel`'s `CapabilityTable` enforcement and `provideTanoSdkCapabilities` handlers.
 */
export function adaptLegacySandboxFactoryToKernelExecutor(
  factory: LegacyMockPluginSandboxFactory,
  options?: {
    onPluginReadySync?: (moduleId: string) => void;
    isReadOnlyPersonalModule?: (moduleId: string) => boolean;
  },
): SandboxExecutor {
  return {
    start(pkg, host) {
      const moduleId = pkg.manifest.id;
      const dispatchCapability = tanoPluginDispatchCapability(moduleId);
      let closed = false;
      let disposedGracefully = false;
      let started = false;
      let readyFired = false;
      let invocationSeq = 0;
      let inFlight = 0;
      let calls = 0;
      let windowStart = Date.now();
      const seen = new Set<number>();
      const pendingInvocations = new Map<
        number,
        {
          resolve: (value: unknown) => void;
          reject: (error: Error) => void;
          timer: ReturnType<typeof setTimeout>;
        }
      >();

      let resolvePluginReady!: () => void;
      let rejectPluginReady!: (error: Error) => void;
      const pluginReady = new Promise<void>((resolve, reject) => {
        resolvePluginReady = resolve;
        rejectPluginReady = reject;
      });
      void pluginReady.catch(() => {});

      let sandbox: LegacyMockPluginSandbox | undefined;

      function close(graceful: boolean) {
        if (closed) return;
        closed = true;
        const stopError = new Error('插件已停止');
        rejectPluginReady(stopError);
        for (const entry of pendingInvocations.values()) {
          clearTimeout(entry.timer);
          entry.reject(stopError);
        }
        pendingInvocations.clear();
        if (graceful && sandbox?.gracefulDispose && !disposedGracefully) {
          disposedGracefully = true;
          sandbox.gracefulDispose();
        } else {
          sandbox?.dispose();
        }
      }

      function fail(message: string) {
        if (closed) return;
        const err = new Error(message);
        rejectPluginReady(err);
        try {
          host.onFailure(message);
        } finally {
          close(false);
        }
      }

      function onLegacyMessage(message: unknown) {
        if (closed || host.signal.aborted || !pluginRecord(message)) return;
        const now = Date.now();
        if (now - windowStart > 1000) {
          windowStart = now;
          calls = 0;
        }
        if (++calls > (PLUGIN_SANDBOX_LIMITS.callsPerSecond ?? 200)) {
          fail('插件消息超过资源限制，已停止运行');
          return;
        }
        try {
          if (JSON.stringify(message).length > (PLUGIN_SANDBOX_LIMITS.messageBytes ?? 600 * 1024)) {
            throw new Error();
          }
        } catch {
          fail('插件消息格式无效或超过大小限制，已停止运行');
          return;
        }
        if (message.type === 'ready') {
          if (!readyFired) {
            readyFired = true;
            options?.onPluginReadySync?.(moduleId);
            resolvePluginReady();
          }
          return;
        }
        if (message.type === 'settings.subscribed') {
          void host
            .onCall({ kind: 'subscribe', name: 'tano.runtime', event: 'settings.changed' })
            .catch(() => {});
          void host
            .onCall({
              kind: 'capability',
              name: 'tano.runtime',
              method: 'settingsSubscribed',
              args: [{}],
            })
            .catch(() => {});
          return;
        }
        if (message.type === 'failed') {
          fail(String(message.error));
          return;
        }
        if (message.type === 'log') {
          const level = message.level === 'warn' ? 'warn' : message.level === 'info' ? 'info' : 'error';
          host.onLog(level, String(message.message ?? message.error ?? '').slice(0, 1500));
          return;
        }
        if (message.type === 'invoked') {
          const pending = pendingInvocations.get(Number(message.id));
          if (pending) {
            clearTimeout(pending.timer);
            pendingInvocations.delete(Number(message.id));
            if (message.error) {
              host.onLog('error', String(message.error));
              pending.reject(new Error(String(message.error)));
            } else {
              pending.resolve(message.result);
            }
          }
          return;
        }
        if (
          message.type !== 'call' ||
          !Number.isSafeInteger(message.id) ||
          typeof message.method !== 'string' ||
          !pluginRecord(message.params)
        ) {
          return;
        }
        const id = Number(message.id);
        if (seen.has(id)) return;
        seen.add(id);
        if (seen.size > 2048) seen.delete(seen.values().next().value!);
        if (inFlight >= (PLUGIN_SANDBOX_LIMITS.concurrent ?? 32)) {
          fail('插件请求超过资源限制，已停止运行');
          return;
        }
        const route = resolvePluginRpcCapability(message.method);
        if (!route) {
          const classified = classifyPluginError(new Error('不支持此插件 API'));
          host.onLog('error', `${message.method}: ${classified.message}`);
          sandbox?.send({
            type: 'result',
            id,
            error: classified.message,
            code: classified.code,
            retryable: classified.retryable,
          });
          return;
        }
        inFlight++;
        void host
          .onCall({
            kind: 'capability',
            name: route.capability,
            method: route.method,
            args: [message.params],
          })
          .then((result) => {
            if (!closed && !host.signal.aborted) {
              sandbox?.send({ type: 'result', id, result });
            }
          })
          .catch((error) => {
            if (!closed && !host.signal.aborted) {
              const translated = translateKernelCapabilityError(error, {
                readOnlyPersonalPolicy: options?.isReadOnlyPersonalModule?.(moduleId),
              });
              host.onLog('error', `${message.method}: ${translated.message}`);
              sandbox?.send({
                type: 'result',
                id,
                error: translated.message,
                code: translated.code,
                retryable: translated.retryable,
              });
            }
          })
          .finally(() => {
            inFlight--;
          });
      }

      // Register the kernel dispatch capability so `kernel` tracks the provider, then resolve
      // kernel readiness immediately so `@tano.page/kernel` commits `CapabilityTable` before invoking
      // `factory` inside `activate()` (ensuring immediate plugin RPCs hit a published table).
      const ready = host
        .onCall({
          kind: 'provide',
          name: dispatchCapability,
          methods: ['activate', 'invoke'],
        })
        .then(() => undefined);
      void ready.catch(() => {});

      return {
        ready,
        async call(name, method, args, timeoutMs) {
          if (closed || host.signal.aborted) throw new Error('插件已停止');
          if (name === dispatchCapability && method === 'activate') {
            if (!started) {
              started = true;
              // Subscribe on declared read capabilities through `@tano.page/kernel` so `emitCapabilityEvent`
              // delivers domain events exclusively to authorized holders.
              for (const req of pkg.manifest.requires ?? []) {
                if (
                  req.name === 'tano.documents.read' ||
                  req.name === 'tano.objects.read' ||
                  req.name === 'tano.relations.read'
                ) {
                  await host.onCall({ kind: 'subscribe', name: req.name, event: 'changed' });
                }
              }
              sandbox = factory(pkg.worker, onLegacyMessage, fail);
            }
            await pluginReady;
            return null;
          }
          if (name === dispatchCapability && method === 'invoke') {
            const [kind, targetName, payload] = args as [string, string, unknown];
            if (pendingInvocations.size >= (PLUGIN_SANDBOX_LIMITS.concurrent ?? 32)) {
              throw new Error('插件操作过多，请稍后重试');
            }
            const id = ++invocationSeq;
            const limitMs = timeoutMs ?? SANDBOX_LIMITS.startupMs;
            return new Promise<unknown>((resolve, reject) => {
              const timer = setTimeout(() => {
                pendingInvocations.delete(id);
                reject(new Error('插件操作超时'));
              }, limitMs);
              pendingInvocations.set(id, { resolve, reject, timer });
              sandbox?.send({ type: 'invoke', id, kind, name: targetName, payload });
            });
          }
          throw new Error(`Unknown sandbox call ${name}.${method}`);
        },
        async ping() {
          if (closed || host.signal.aborted) throw new Error('插件已停止');
        },
        async probe() {
          return undefined;
        },
        emitEvent(name, payload) {
          if (closed || host.signal.aborted) return;
          if (name === 'tano.event') {
            sandbox?.send({ type: 'event', event: payload });
          } else if (name === 'tano.settings.changed') {
            const record = pluginRecord(payload) ? payload : {};
            if (typeof record.pluginId === 'string' && record.pluginId !== moduleId) return;
            sandbox?.send({
              type: 'settings.changed',
              keys: Array.isArray(record.keys) ? record.keys : [],
            });
          }
        },
        emitCapabilityEvent(capability, event, payload) {
          if (closed || host.signal.aborted) return;
          if (capability === 'tano.runtime' && event === 'settings.changed') {
            const record = pluginRecord(payload) ? payload : {};
            if (typeof record.pluginId === 'string' && record.pluginId !== moduleId) return;
            sandbox?.send({
              type: 'settings.changed',
              keys: Array.isArray(record.keys) ? record.keys : [],
            });
            return;
          }
          if (event === 'changed') {
            sandbox?.send({ type: 'event', event: payload });
          }
        },
        terminate() {
          close(false);
        },
        dispose() {
          close(true);
        },
      };
    },
  };
}

/**
 * Default real `@tano.page/kernel` sandbox executor used by `PluginExecutionHost` in production
 * (never creates legacy `createPluginSandbox`).
 */
export function createDefaultPluginKernelExecutor(options?: {
  onPluginReadySync?: (moduleId: string) => void;
  onPluginFailureSync?: (moduleId: string, message: string) => void;
  isReadOnlyPersonalModule?: (moduleId: string) => boolean;
}): ManagedPluginSandboxController {
  return createManagedPluginSandboxController(undefined, {
    onPluginFailureSync: options?.onPluginFailureSync,
    isReadOnlyPersonalModule: options?.isReadOnlyPersonalModule,
  });
}
