// SPDX-License-Identifier: Apache-2.0
import { createPluginTrialWorker } from './plugin-trial';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @deprecated Use createPluginTrialWorker from the distro/plugin-trial entry.
 * Maintained for one Core minor release cycle for compatibility with `@tano/malleable` Forge trials.
 */
export function createPluginSandbox(
  source: string,
  receive: (message: unknown) => void,
  failed: (error: string) => void,
): PluginSandbox {
  let disposed = false;
  let callSeq = 0;
  const pendingCalls = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();

  const worker = createPluginTrialWorker(source, {
    onCall(method, params) {
      const id = ++callSeq;
      return new Promise<unknown>((resolve, reject) => {
        pendingCalls.set(id, { resolve, reject });
        receive({ type: 'call', id, method, params });
      });
    },
    onLog(level, message) { receive({ type: 'log', level, message }); },
    onError(error) { failed(error.message); },
  });

  void worker.activate()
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
        const invocation = kind === 'command'
          ? worker.invokeCommand(name, message.payload)
          : worker.dispatch(kind === 'message' ? 'message' : 'action', name, message.payload);
        void invocation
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
      worker.dispose();
      for (const [, entry] of pendingCalls) {
        entry.reject(new Error('插件沙箱已关闭'));
      }
      pendingCalls.clear();
    },
  };
}
