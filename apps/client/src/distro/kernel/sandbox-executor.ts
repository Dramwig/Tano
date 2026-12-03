// SPDX-License-Identifier: MIT
import { SANDBOX_HEARTBEAT, SANDBOX_LIMITS, type LogLevel, type SandboxCall, type SandboxExecutor } from '@tano/kernel';
import { parsePluginJson, pluginRecord } from '@tano/protocol';
import { createPluginSandbox, type PluginSandbox } from '@tano/workbench/plugins/sandbox';
import { createPluginUiSandbox, type PluginUiSandbox } from '@tano/workbench/plugins/ui-sandbox';
import workerSource from './kernel-worker.js?raw';

const prelude = `(() => {\nconst limits = ${JSON.stringify(SANDBOX_LIMITS)};\n${workerSource}\n})();`;
const levels = new Set<unknown>(['debug', 'info', 'warn', 'error']);
type ResponseType = 'pong' | 'invoked';

function callFrom(value: unknown): SandboxCall {
  if (!pluginRecord(value) || typeof value.name !== 'string') throw new Error('Invalid kernel request');
  if (value.kind === 'capability' && typeof value.method === 'string' && Array.isArray(value.args)) {
    return { kind: 'capability', name: value.name, method: value.method, args: value.args };
  }
  if (value.kind === 'provide' && Array.isArray(value.methods) && value.methods.every(method => typeof method === 'string')) {
    return { kind: 'provide', name: value.name, methods: value.methods };
  }
  throw new Error('Invalid kernel request');
}

function messageError(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1000);
}

export const clientSandboxExecutor: SandboxExecutor = {
  start(pkg, host) {
    let worker: PluginSandbox | undefined;
    let ui: PluginUiSandbox | undefined;
    let closed = false;
    let inFlight = 0, calls = 0, windowStart = Date.now(), lastCall = 0;
    const pending = new Map<string, {
      response: ResponseType;
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }>();
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    void ready.catch(() => {});
    function send(message: Record<string, unknown>) {
      if (closed || host.signal.aborted || !worker) throw new Error('Kernel sandbox is closed');
      worker.send(parsePluginJson(message, SANDBOX_LIMITS.messageBytes));
    }
    function close(graceful: boolean) {
      if (closed) return;
      closed = true;
      const error = new Error('Kernel sandbox is closed');
      rejectReady(error);
      for (const { timer, reject } of pending.values()) {
        clearTimeout(timer);
        reject(error);
      }
      pending.clear();
      ui?.dispose();
      if (graceful && worker?.gracefulDispose) worker.gracefulDispose();
      else worker?.dispose();
    }
    function fail(error: unknown) {
      if (closed) return;
      try { host.onFailure(messageError(error)); }
      finally { close(false); }
    }
    function request(
      response: ResponseType, body: Record<string, unknown>, timeout: number,
    ) {
      if (pending.size >= SANDBOX_LIMITS.concurrent) return Promise.reject(new Error('Too many kernel requests'));
      const id = crypto.randomUUID();
      return new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(response === 'pong' ? 'Sandbox heartbeat timed out' : 'Kernel sandbox request timed out'));
        }, timeout);
        pending.set(id, { response, resolve, reject, timer });
        try { send({ ...body, id }); }
        catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
      });
    }
    async function runCall(id: number, value: unknown) {
      inFlight++;
      try {
        const result = await host.onCall(callFrom(value));
        if (!closed && !host.signal.aborted) send({ type: 'result', id, result: result ?? null });
      } catch (error) {
        if (!closed && !host.signal.aborted) {
          try { send({ type: 'result', id, error: messageError(error) }); }
          catch (sendError) { fail(sendError); }
        }
      } finally {
        inFlight--;
      }
    }
    function receive(raw: unknown) {
      if (closed || host.signal.aborted) return;
      try {
        const now = Date.now();
        if (now - windowStart >= 1000) { windowStart = now; calls = 0; }
        if (++calls > SANDBOX_LIMITS.callsPerSecond) throw new Error('Kernel sandbox message rate exceeded');
        const message = parsePluginJson(raw, SANDBOX_LIMITS.messageBytes);
        if (!pluginRecord(message)) throw new Error('Invalid sandbox message');
        switch (message.type) {
          case 'ready': resolveReady(); break;
          case 'failed': fail(message.error); break;
          case 'log': {
            if (levels.has(message.level) && typeof message.message === 'string') {
              host.onLog(message.level as LogLevel, message.message.slice(0, 1500), message.data);
            }
            break;
          }
          case 'ui-state':
            ui?.update(parsePluginJson(message.payload, SANDBOX_LIMITS.uiMessageBytes));
            break;
          case 'pong':
          case 'invoked': {
            if (typeof message.id !== 'string') break;
            const entry = pending.get(message.id);
            if (!entry || entry.response !== message.type) break;
            clearTimeout(entry.timer);
            pending.delete(message.id);
            if (typeof message.error === 'string') entry.reject(new Error(message.error));
            else entry.resolve(message.result);
            break;
          }
          case 'call': {
            const id = message.id;
            if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= lastCall) throw new Error('Invalid kernel request sequence');
            if (inFlight >= SANDBOX_LIMITS.concurrent) throw new Error('Kernel sandbox concurrency exceeded');
            lastCall = id;
            void runCall(id, message.request);
            break;
          }
          default: throw new Error('Unknown sandbox message');
        }
      } catch (error) {
        fail(error);
      }
    }
    try {
      worker = createPluginSandbox(pkg.worker, receive, fail, { workerPrelude: prelude });
      if (pkg.ui && host.uiHost) {
        ui = createPluginUiSandbox(host.uiHost, pkg.ui, null,
          async payload => send({ type: 'ui-message', payload }), fail,
          (level, message) => {
            if (levels.has(level)) host.onLog(level as LogLevel, message);
          }, { scriptsOnly: true });
      }
    } catch (error) {
      close(false);
      throw error;
    }
    return {
      ready,
      call: (name, method, args) => request('invoked', { type: 'invoke', name, method, args }, SANDBOX_LIMITS.startupMs),
      async ping() { await request('pong', { type: 'ping' }, SANDBOX_HEARTBEAT.timeoutMs); },
      async probe() { return ui?.probe?.(SANDBOX_LIMITS.probeMs); },
      terminate: () => close(false),
      dispose: () => close(true),
    };
  },
};
