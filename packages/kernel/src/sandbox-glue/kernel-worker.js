// SPDX-License-Identifier: Apache-2.0
// The host wraps this prelude in a closure before adding the classic module source.
const pending = new Map();
const provided = new Map();
const disposed = [];
const uiHandlers = new Set();
const eventHandlers = new Set();
const capabilityEventHandlers = new Set();
const capabilitySubscriptions = new Map();
const post = globalThis.postMessage.bind(globalThis);
const encoder = new TextEncoder();
const packets = createPackagePackets(limits, canTransferPackages);
let sequence = 0;
let closing = false;

for (const name of ['Worker', 'SharedWorker', 'BroadcastChannel', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection']) {
  Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
}

function send(message, transfer = false) {
  for (const packet of packets.encode(message, transfer)) post(packet);
}

function request(call) {
  if (closing || pending.size >= limits.concurrent) return Promise.reject(new Error('Kernel request unavailable'));
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    // Only methods the host declares as interactive may wait for a human decision.
    // Lifecycle and heartbeat deadlines remain independent.
    const waits = call.kind === 'capability' && typeof interactive === 'object' &&
      Object.hasOwn(interactive, call.name) && interactive[call.name].includes(call.method);
    const timeout = waits ? limits.approvalMs + limits.startupMs : (limits.rpcMs ?? limits.startupMs);
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Kernel request timed out'));
    }, timeout);
    pending.set(id, { timer, resolve, reject });
    const transfersSource = call.kind === 'capability' && call.name === 'kernel.modules' &&
      ['stage', 'writeFile', 'editFile'].includes(call.method);
    try { send({ type: 'call', id, request: call }, transfersSource); }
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
    manifest: Object.freeze(manifest),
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
    events: Object.freeze({
      on(name, handler) {
        if (typeof name !== 'string' || typeof handler !== 'function' || closing) throw new Error('A named event handler is required');
        if (eventHandlers.size >= limits.callsPerSecond) throw new Error('Too many event handlers');
        const entry = { name, handler };
        eventHandlers.add(entry);
        return () => eventHandlers.delete(entry);
      },
      subscribe(capability, event, handler) {
        if (typeof capability !== 'string' || !capability || typeof event !== 'string' || !event || typeof handler !== 'function' || closing) {
          throw new Error('A capability name, event name, and handler are required');
        }
        if (capabilityEventHandlers.size >= limits.callsPerSecond) throw new Error('Too many event handlers');
        const key = `${capability}\0${event}`;
        const entry = { capability, event, handler };
        capabilityEventHandlers.add(entry);
        const count = (capabilitySubscriptions.get(key) ?? 0) + 1;
        capabilitySubscriptions.set(key, count);
        if (count === 1) {
          void request({ kind: 'subscribe', name: capability, event }).catch(error => reportFailure(error));
        }
        return () => {
          if (!capabilityEventHandlers.delete(entry)) return;
          const next = (capabilitySubscriptions.get(key) ?? 1) - 1;
          if (next <= 0) {
            capabilitySubscriptions.delete(key);
            if (!closing) void request({ kind: 'unsubscribe', name: capability, event }).catch(() => {});
          } else {
            capabilitySubscriptions.set(key, next);
          }
        };
      },
    }),
    ui: Object.freeze({
      post(payload) {
        const message = { type: 'ui-state', payload };
        if (encoder.encode(JSON.stringify(message)).length > limits.uiMessageBytes) throw new Error('Kernel message exceeds size limit');
        send(message);
      },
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

addEventListener('message', async ({ data: packet }) => {
  let incoming;
  try { incoming = packets.decode(packet); }
  catch (error) { reportFailure(error); return; }
  if (!incoming) return;
  const { value: data } = incoming;
  if (data?.type === 'result') {
    const request = pending.get(data.id);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(data.id);
    if (typeof data.error === 'string') {
      const error = new Error(data.error);
      if (typeof data.code === 'string') {
        error.code = data.code;
        error.retryable = Boolean(data.retryable);
      }
      request.reject(error);
    } else request.resolve(data.result);
  } else if (data?.type === 'ping') {
    send({ type: 'pong', id: data.id });
  } else if (data?.type === 'invoke') {
    try {
      const method = provided.get(data.name)?.get(data.method);
      if (!method) throw new Error('Unknown kernel provider method');
      const result = await method(...data.args);
      send({ type: 'invoked', id: data.id, result: result ?? null }, data.name === 'agent.harness' && data.method === 'execute');
    } catch (error) {
      send({ type: 'invoked', id: data.id, error: String(error).slice(0, 1000) });
    }
  } else if (data?.type === 'ui-message') {
    try { for (const handler of uiHandlers) await handler(data.payload); }
    catch (error) { reportFailure(error); }
  } else if (data?.type === 'event' && !closing) {
    try {
      for (const entry of [...eventHandlers]) if (entry.name === data.name) await entry.handler(data.payload);
    } catch (error) { reportFailure(error); }
  } else if (data?.type === 'capability-event' && !closing) {
    try {
      for (const entry of [...capabilityEventHandlers]) {
        if (entry.capability === data.capability && entry.event === data.event) {
          await entry.handler(data.payload);
        }
      }
    } catch (error) { reportFailure(error); }
  } else if (data?.type === 'capability-event-dispatch' && !closing) {
    try {
      let hasResult = false;
      let result;
      for (const entry of [...capabilityEventHandlers]) {
        if (entry.capability === data.capability && entry.event === data.event) {
          const reply = await entry.handler(data.payload);
          if (reply !== undefined) {
            hasResult = true;
            result = reply;
            break;
          }
        }
      }
      send(hasResult
        ? { type: 'capability-event-reply', id: data.id, hasResult: true, result }
        : { type: 'capability-event-reply', id: data.id, hasResult: false });
    } catch (error) {
      send({ type: 'capability-event-reply', id: data.id, error: String(error).slice(0, 1000) });
    }
  } else if (data?.type === 'deactivate' && !closing) {
    closing = true;
    for (const handler of disposed.reverse()) {
      try { await handler(); } catch { /* The host can terminate a stuck disposer. */ }
    }
    post({ type: 'deactivated' });
  }
});
