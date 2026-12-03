// SPDX-License-Identifier: Apache-2.0
import { AGENT_HARNESS, MODULES_CAPABILITY, SANDBOX_HEARTBEAT, SANDBOX_LIMITS, type LogLevel, type SandboxCall, type SandboxExecutor } from '../index.js';
import { parseFrameJson, isRecord } from './frame-json.js';
import { workerFrame, type WorkerFrame } from './worker-frame.js';
import { viewFrame, type ViewFrame } from './view-frame.js';
import { kernelWorkerSource as workerSource, packetsSource } from '../sandbox-glue/sources.js';
import { createPackagePackets } from './package-packets.mjs';

const levels = new Set<unknown>(['debug', 'info', 'warn', 'error']);
type ResponseType = 'pong' | 'invoked';

function callFrom(value: unknown): SandboxCall {
  if (!isRecord(value) || typeof value.name !== 'string') throw new Error('Invalid kernel request');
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

export function createSandboxExecutor(options: {
  createView?: typeof viewFrame;
  workerTitle?: string;
  workerDecodeError?: string;
} = {}): SandboxExecutor {
  const createView = options.createView ?? viewFrame;
  return {
    start(pkg, host) {
      const identity = { id: pkg.manifest.id, version: pkg.manifest.version };
      const privileged = pkg.manifest.requires?.some(requirement => requirement.name === MODULES_CAPABILITY) ?? false;
      const packets = createPackagePackets(SANDBOX_LIMITS, privileged);
      const prelude = `(() => {
  const limits = ${JSON.stringify(SANDBOX_LIMITS)};
  const manifest = ${JSON.stringify(identity)};
  const canTransferPackages = ${privileged};
  ${packetsSource.replace(/^export /m, '')}
  ${workerSource}
  })();`;
      let worker: WorkerFrame | undefined;
      let ui: ViewFrame | undefined;
      let closed = false;
      let inFlight = 0, calls = 0, windowStart = Date.now(), lastCall = 0;
      const pending = new Map<string, {
        response: ResponseType;
        transfer: boolean;
        resolve: (value: unknown) => void;
        reject: (error: Error) => void;
        timer: ReturnType<typeof setTimeout>;
      }>();
      let resolveReady!: () => void;
      let rejectReady!: (error: Error) => void;
      const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
      void ready.catch(() => {});
      function send(message: Record<string, unknown>, transfer = false) {
        if (closed || host.signal.aborted || !worker) throw new Error('Kernel sandbox is closed');
        const value = parseFrameJson(message, transfer ? packets.maxBytes : SANDBOX_LIMITS.messageBytes);
        for (const packet of packets.encode(value, transfer)) worker.send(packet);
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
        response: ResponseType, body: Record<string, unknown>, timeout: number, transfer = false,
      ) {
        if (pending.size >= SANDBOX_LIMITS.concurrent) return Promise.reject(new Error('Too many kernel requests'));
        const id = crypto.randomUUID();
        return new Promise<unknown>((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(response === 'pong' ? 'Sandbox heartbeat timed out' : 'Kernel sandbox request timed out'));
          }, timeout);
          pending.set(id, { response, resolve, reject, timer, transfer });
          try { send({ ...body, id }, transfer); }
          catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
        });
      }
      async function runCall(id: number, value: unknown) {
        inFlight++;
        try {
          const call = callFrom(value);
          const transfer = privileged && call.kind === 'capability' && call.name === MODULES_CAPABILITY && call.method === 'readSource';
          const result = await host.onCall(call);
          if (!closed && !host.signal.aborted) send({ type: 'result', id, result: result ?? null }, transfer);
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
          const packet = packets.decode(parseFrameJson(raw, SANDBOX_LIMITS.messageBytes));
          if (!packet) return;
          const message = packet.transferred ? parseFrameJson(packet.value, packets.maxBytes) : packet.value;
          if (!isRecord(message)) throw new Error('Invalid sandbox message');
          if (packet.transferred) {
            const fromHarness = message.type === 'invoked' && typeof message.id === 'string' && pending.get(message.id)?.transfer;
            const request = message.request;
            const moduleSource = message.type === 'call' && isRecord(request) && request.kind === 'capability' &&
              request.name === MODULES_CAPABILITY && typeof request.method === 'string' &&
              ['stage', 'writeFile', 'editFile'].includes(request.method);
            if (!fromHarness && !moduleSource) throw new Error('Unexpected module package transfer');
          }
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
              ui?.update(parseFrameJson(message.payload, SANDBOX_LIMITS.uiMessageBytes));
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
        worker = workerFrame(pkg.worker, receive, fail, prelude, options.workerTitle, options.workerDecodeError);
        if (pkg.ui && host.uiHost) {
          ui = createView(host.uiHost, pkg.ui, null,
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
        call(name, method, args) {
          const harnessTool = name === AGENT_HARNESS && method === 'execute';
          const timeout = harnessTool ? SANDBOX_LIMITS.approvalMs + SANDBOX_LIMITS.startupMs : SANDBOX_LIMITS.startupMs;
          return request('invoked', { type: 'invoke', name, method, args }, timeout, privileged && harnessTool);
        },
        async ping() { await request('pong', { type: 'ping' }, SANDBOX_HEARTBEAT.timeoutMs); },
        async probe() { return ui?.probe?.(SANDBOX_LIMITS.probeMs); },
        emitEvent(name, payload) { send({ type: 'event', name, payload }); },
        terminate: () => close(false),
        dispose: () => close(true),
      };
    },
  };
}
