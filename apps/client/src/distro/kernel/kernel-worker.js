// SPDX-License-Identifier: MIT
// The host wraps this prelude in a closure before adding the classic module source.
const pending = new Map();
const provided = new Map();
const disposed = [];
const uiHandlers = new Set();
const post = globalThis.postMessage.bind(globalThis);
const encoder = new TextEncoder();
let sequence = 0;
let closing = false;

for (const name of ['Worker', 'SharedWorker', 'BroadcastChannel', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']) {
  Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
}

function send(message, maxBytes = limits.messageBytes) {
  const encoded = JSON.stringify(message);
  if (encoder.encode(encoded).length > maxBytes) throw new Error('Kernel message exceeds size limit');
  post(JSON.parse(encoded));
}

function request(call) {
  if (closing || pending.size >= limits.concurrent) return Promise.reject(new Error('Kernel request unavailable'));
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Kernel request timed out'));
    }, limits.startupMs);
    pending.set(id, { timer, resolve, reject });
    try { send({ type: 'call', id, request: call }); }
    catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
  });
}

const reportFailure = error => send({ type: 'failed', error: String(error).slice(0, 1000) });
addEventListener('unhandledrejection', event => {
  event.preventDefault();
  reportFailure(event.reason);
});

Object.defineProperty(globalThis, 'kernel', {
  value: Object.freeze({
    capability(name) {
      return new Proxy(Object.create(null), {
        get(_target, method) {
          if (typeof method !== 'string' || method === 'then') return undefined;
          return (...args) => request({ kind: 'capability', name, method, args });
        },
      });
    },
    async provide(name, implementation) {
      if (!implementation || typeof implementation !== 'object' || provided.has(name)) throw new Error('Invalid kernel provider');
      const methods = Object.keys(implementation).filter(key => typeof implementation[key] === 'function');
      const target = new Map(methods.map(key => [key, implementation[key].bind(implementation)]));
      provided.set(name, target);
      try { await request({ kind: 'provide', name, methods }); }
      catch (error) { provided.delete(name); throw error; }
    },
    onDispose(handler) {
      if (typeof handler !== 'function' || closing) throw new Error('A cleanup callback is required');
      disposed.push(handler);
    },
    log(level, message, data) {
      send({ type: 'log', level, message: String(message).slice(0, 1500), ...(data !== undefined && { data }) });
    },
    reportFailure,
    ui: Object.freeze({
      post(payload) { send({ type: 'ui-state', payload }, limits.uiMessageBytes); },
      onMessage(handler) {
        if (typeof handler !== 'function') throw new Error('A UI message handler is required');
        uiHandlers.add(handler);
        return () => uiHandlers.delete(handler);
      },
    }),
  }),
  writable: false,
  configurable: false,
});

addEventListener('message', async ({ data }) => {
  if (data?.type === 'result') {
    const request = pending.get(data.id);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(data.id);
    if (typeof data.error === 'string') request.reject(new Error(data.error));
    else request.resolve(data.result);
  } else if (data?.type === 'ping') {
    send({ type: 'pong', id: data.id });
  } else if (data?.type === 'invoke') {
    try {
      const method = provided.get(data.name)?.get(data.method);
      if (!method) throw new Error('Unknown kernel provider method');
      const result = await method(...data.args);
      send({ type: 'invoked', id: data.id, result: result ?? null });
    } catch (error) {
      send({ type: 'invoked', id: data.id, error: String(error).slice(0, 1000) });
    }
  } else if (data?.type === 'ui-message') {
    try { for (const handler of uiHandlers) await handler(data.payload); }
    catch (error) { reportFailure(error); }
  } else if (data?.type === 'deactivate' && !closing) {
    closing = true;
    for (const handler of disposed.reverse()) {
      try { await handler(); } catch { /* The host can terminate a stuck disposer. */ }
    }
    post({ type: 'deactivated' });
  }
});
