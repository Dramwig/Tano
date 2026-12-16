// SPDX-License-Identifier: Apache-2.0
import type { SandboxedModulePackage } from '@tano.page/kernel';
import {
  ALL_TANO_PLUGIN_RPC_ROUTES,
  tanoPluginDispatchCapability,
} from '../../plugins/kernel/capability-map';
import { createTanoWorkerCompatSource } from '../../plugins/kernel/tano-worker-shim';
import { clientSandboxExecutor } from './sandbox-executor';

/**
 * Legacy Plugin V2 worker sandbox handle retained as a `@deprecated` compatibility shim
 * (ADR 0002 D6.2) for downstream consumers such as Cloud Plugin Forge trial runs.
 * Execution is routed directly through `@tano.page/kernel` (`clientSandboxExecutor`).
 */
export interface PluginSandbox {
  send(message: unknown): void;
  dispose(): void;
}

export type PluginSandboxFactory = (
  source: string,
  receive: (message: unknown) => void,
  failed: (error: string) => void,
) => PluginSandbox;

const RPC_METHOD_BY_CAPABILITY = new Map<string, string>(
  ALL_TANO_PLUGIN_RPC_ROUTES.map(route => [`${route.capability}:${route.method}`, route.rpcMethod]),
);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @deprecated Migrate callers to `@tano.page/kernel` (`clientSandboxExecutor`) directly.
 * Maintained for one Core minor release cycle for compatibility with `@tano/malleable` Forge trials.
 */
export function createPluginSandbox(
  source: string,
  receive: (message: unknown) => void,
  failed: (error: string) => void,
): PluginSandbox {
  const pluginId = 'plugin-trial';
  const dispatchCap = tanoPluginDispatchCapability(pluginId);
  const manifest = {
    id: pluginId,
    version: '0.0.0',
    abi: 1 as const,
    domain: 'sandboxed' as const,
    origin: 'user' as const,
    provides: [dispatchCap],
    requires: [],
  };
  const pkg: SandboxedModulePackage = {
    manifest,
    worker: createTanoWorkerCompatSource(manifest, source),
  };

  const controller = new AbortController();
  let disposed = false;
  let callSeq = 0;
  const pendingCalls = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();

  const instance = clientSandboxExecutor.start(pkg, {
    signal: controller.signal,
    onCall(call) {
      if (call.kind === 'provide' || call.kind === 'subscribe' || call.kind === 'unsubscribe') {
        return Promise.resolve(null);
      }
      if (disposed) return Promise.reject(new Error('插件沙箱已关闭'));
      const method =
        RPC_METHOD_BY_CAPABILITY.get(`${call.name}:${call.method}`) ?? `${call.name}.${call.method}`;
      const id = ++callSeq;
      return new Promise<unknown>((resolve, reject) => {
        pendingCalls.set(id, { resolve, reject });
        receive({ type: 'call', id, method, params: call.args[0] ?? {} });
      });
    },
    onLog(level, message) {
      if (!disposed) receive({ type: 'log', level, message });
    },
    onFailure(error) {
      if (!disposed) failed(error instanceof Error ? error.message : String(error));
    },
  });

  void instance.ready
    .then(() => {
      if (disposed) return;
      return instance.call(dispatchCap, 'activate', []);
    })
    .then(() => {
      if (!disposed) receive({ type: 'ready' });
    })
    .catch(error => {
      if (disposed) return;
      receive({ type: 'failed', error: error instanceof Error ? error.message : String(error) });
    });

  return {
    send(message: unknown) {
      if (disposed || !isRecord(message)) return;
      if (message.type === 'result' && Number.isSafeInteger(message.id)) {
        const entry = pendingCalls.get(Number(message.id));
        if (!entry) return;
        pendingCalls.delete(Number(message.id));
        if (typeof message.error === 'string' && message.error) {
          entry.reject(new Error(message.error));
        } else {
          entry.resolve(message.result ?? null);
        }
        return;
      }
      if (message.type === 'invoke' && Number.isSafeInteger(message.id)) {
        const id = Number(message.id);
        const kind = typeof message.kind === 'string' ? message.kind : '';
        const name = typeof message.name === 'string' ? message.name : '';
        void instance
          .call(dispatchCap, 'invoke', [{ kind, name, payload: message.payload }])
          .then(() => {
            if (!disposed) receive({ type: 'invoked', id });
          })
          .catch(error => {
            if (!disposed) {
              receive({
                type: 'invoked',
                id,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          });
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      controller.abort();
      for (const [, entry] of pendingCalls) {
        entry.reject(new Error('插件沙箱已关闭'));
      }
      pendingCalls.clear();
      instance.terminate();
    },
  };
}
