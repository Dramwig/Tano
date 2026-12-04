// SPDX-License-Identifier: Apache-2.0
// Prepended to the UI bundle and executed as a module inside the nested opaque frame.
// No credentials, host objects or SDK capability handles are exposed here.
const initialization = await new Promise(resolve => {
  addEventListener('message', function initialize(event) {
    if (event.source !== parent || event.data?.type !== 'tano-view-channel' || !event.ports[0]) return;
    removeEventListener('message', initialize);
    resolve({ ...event.data, port: event.ports[0] });
  });
  parent.postMessage({ type: 'tano-view-connect' }, '*');
});
const port = initialization.port;
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  console[level] = (...values) => {
    const message = values.map(value => { try { return value instanceof Error ? value.stack || String(value) : typeof value === 'string' ? value : JSON.stringify(value); } catch { return String(value); } }).join(' ').slice(0, 1500);
    port.postMessage({ type: 'log', level: level === 'error' || level === 'warn' ? level : 'info', message });
  };
}
const report = error => port.postMessage({ type: 'failed', error: String(error).slice(0, 1000) });
addEventListener('error', event => { event.preventDefault(); report(event.message); });
addEventListener('unhandledrejection', event => { event.preventDefault(); report(event.reason); });
document.querySelector('#app').innerHTML = initialization.html;
const style = document.createElement('style'); style.textContent = initialization.css; document.head.append(style);
const themeSubscribers = new Set();
let viewTheme;
function installTheme(value) {
  const properties = value.properties || Object.fromEntries(Object.entries(value.tokens || {}).map(([key, color]) => ['--' + key, color]));
  for (const key of Object.keys(viewTheme?.properties || {})) document.documentElement.style.removeProperty(key);
  viewTheme = Object.freeze({ mode: value.mode, properties: Object.freeze({ ...properties }) });
  document.documentElement.style.colorScheme = viewTheme.mode;
  for (const [key, color] of Object.entries(properties)) {
    if (key.startsWith('--')) document.documentElement.style.setProperty(key, color);
  }
  for (const handler of themeSubscribers) { try { handler(viewTheme); } catch (error) { report(error); } }
}
installTheme(initialTheme);
const subscribers = new Set();
const pending = new Map();
let state = initialization.state;
let sequence = 0;
const kernelView = Object.freeze({
  theme() { return viewTheme; },
  onTheme(handler) {
    if (typeof handler !== 'function') throw new Error('A theme handler is required');
    themeSubscribers.add(handler);
    queueMicrotask(() => { if (themeSubscribers.has(handler)) { try { handler(viewTheme); } catch (error) { report(error); } } });
    return () => themeSubscribers.delete(handler);
  },
  onState(handler) {
    if (typeof handler !== 'function') throw new Error('A state handler is required');
    subscribers.add(handler);
    queueMicrotask(() => { if (subscribers.has(handler)) { try { handler(state); } catch (error) { report(error); } } });
    return () => subscribers.delete(handler);
  },
  postMessage(payload) {
    return new Promise((resolve, reject) => {
      if (pending.size >= 16) return reject(new Error('Too many view requests'));
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('View request timed out')); }, 30000);
      pending.set(id, { resolve, reject, timer });
      try { port.postMessage({ type: 'message', id, payload }); }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
    });
  },
});
port.onmessage = ({ data }) => {
  if (data?.type === 'theme') {
    installTheme(data.theme);
    if (typeof installProductTheme === "function") installProductTheme(data.theme);
  } else if (data?.type === 'state') {
    state = data.state;
    for (const handler of subscribers) { try { handler(state); } catch (error) { report(error); } }
  } else if (data?.type === 'probe' && Number.isSafeInteger(data.id)) {
    const app = document.querySelector('#app');
    const rect = app ? app.getBoundingClientRect() : { width: 0, height: 0 };
    const text = (app?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const domNodeCount = app ? app.querySelectorAll('*').length : 0;
    const scrollWidth = document.documentElement?.scrollWidth ?? Math.round(rect.width);
    const clientWidth = document.documentElement?.clientWidth ?? Math.round(rect.width);
    const scrollHeight = document.documentElement?.scrollHeight ?? Math.round(rect.height);
    port.postMessage({
      type: 'probe-result',
      id: data.id,
      result: {
        domNodeCount,
        textPreview: text.slice(0, 500),
        rootRect: { width: Math.round(rect.width), height: Math.round(rect.height) },
        scrollSize: { width: Math.round(scrollWidth), height: Math.round(scrollHeight) },
        emptyRender: domNodeCount === 0 && text.length === 0,
        horizontalOverflow: clientWidth > 0 && scrollWidth > clientWidth + 2,
      },
    });
  } else if (data?.type === 'result') {
    const call = pending.get(data.id);
    if (!call) return;
    clearTimeout(call.timer); pending.delete(data.id);
    if (data.error) call.reject(new Error(data.error)); else call.resolve();
  }
};
