// SPDX-License-Identifier: Apache-2.0
import type { SandboxedModulePackage } from '@tano.page/kernel';
import {
  ALL_TANO_PLUGIN_RPC_ROUTES,
  tanoPluginDispatchCapability,
} from '../plugins/kernel/capability-map';
import { createTanoWorkerCompatSource } from '../plugins/kernel/tano-worker-shim';
import { clientSandboxExecutor } from '../kernel-host/kernel/sandbox-executor';

const RPC_METHOD_BY_CAPABILITY = new Map<string, string>(
  ALL_TANO_PLUGIN_RPC_ROUTES.map(route => [`${route.capability}:${route.method}`, route.rpcMethod]),
);

export interface PluginTrialOptions {
  readonly signal?: AbortSignal;
  /** Simulate requests here. Trials never forward calls to production services. */
  onCall(method: string, params: unknown): unknown | Promise<unknown>;
  onLog?(level: 'debug' | 'info' | 'warn' | 'error', message: string): void;
  onError?(error: Error): void;
}

export interface PluginTrialWorker {
  activate(): Promise<void>;
  invokeCommand(id: string, payload?: unknown): Promise<unknown>;
  dispatch(kind: 'message' | 'action', name: string, payload?: unknown): Promise<unknown>;
  dispose(): void;
}

export function createPluginTrialWorker(source: string, options: PluginTrialOptions): PluginTrialWorker {
  options.signal?.throwIfAborted();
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
  let activation: Promise<void> | undefined;
  const instance = clientSandboxExecutor.start(pkg, {
    signal: controller.signal,
    async onCall(call) {
      controller.signal.throwIfAborted();
      if (call.kind !== 'capability') return null;
      const method = RPC_METHOD_BY_CAPABILITY.get(call.name + ':' + call.method);
      if (!method) throw new Error('未知插件试跑请求');
      return options.onCall(method, call.args[0] ?? {});
    },
    onLog(level, message) {
      if (!disposed) options.onLog?.(level, message);
    },
    onFailure(error) {
      if (disposed) return;
      dispose();
      options.onError?.(error instanceof Error ? error : new Error(String(error)));
    },
  });
  function dispose() {
    if (disposed) return;
    disposed = true;
    options.signal?.removeEventListener('abort', dispose);
    controller.abort();
    instance.terminate();
  }
  options.signal?.addEventListener('abort', dispose, { once: true });
  // Ready may reject before a caller has decided to activate.
  void instance.ready.catch(() => {});
  async function activate() {
    controller.signal.throwIfAborted();
    activation ??= instance.ready.then(async () => {
      controller.signal.throwIfAborted();
      await instance.call(dispatchCap, 'activate', []);
    });
    await activation;
  }
  async function invoke(kind: string, name: string, payload: unknown) {
    await activate();
    controller.signal.throwIfAborted();
    return instance.call(dispatchCap, 'invoke', [kind, name, payload]);
  }
  return {
    activate,
    invokeCommand: (id, payload) => invoke('command', id, payload),
    dispatch: (kind, name, payload) => invoke(kind, name, payload),
    dispose,
  };
}
