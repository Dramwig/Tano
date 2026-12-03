// SPDX-License-Identifier: Apache-2.0
import { uiInnerBootstrap, uiInnerHash, uiSandboxBootstrap, uiSandboxHash, viewClientSource } from '../sandbox-glue/index.js';
import type { SandboxedModulePackage } from '../sandbox/index.js';
import { parseFrameJson, isRecord, type FrameJson } from './frame-json.js';
export interface ViewProbeResult {
  domNodeCount: number;
  textPreview: string;
  rootRect: { width: number; height: number };
  scrollSize: { width: number; height: number };
  emptyRender: boolean;
  horizontalOverflow: boolean;
}
export interface ViewFrame {
  update(state: FrameJson): void;
  probe?(timeoutMs?: number): Promise<ViewProbeResult>;
  dispose(): void;
}
export interface FrameOptions {
  scriptsOnly?: boolean;
  clientSource?: string;
  theme?: () => object;
  themeChangedEvent?: string;
  copy?: Partial<typeof frameCopy>;
}
const frameCopy = {
  title: 'Isolated view', innerTitle: 'Module view', navigation: 'Unauthorized view navigation',
  closed: 'View is closed', timeout: 'View load timed out', decode: 'Cannot decode view message',
  rate: 'View message rate exceeded', concurrency: 'View concurrency exceeded',
  initialization: 'View initialization timed out', probe: 'View probe timed out',
};
export function viewFrame(container: HTMLElement, bundle: NonNullable<SandboxedModulePackage['ui']>, state: FrameJson,
  receive: (message: FrameJson) => Promise<void>, failed: (error: string) => void,
  diagnostic?: (level: string, message: string) => void,
  options: FrameOptions = {}): ViewFrame {
  const copy = { ...frameCopy, ...options.copy };
  const resolvedTheme = options.theme ?? (() => ({ mode: 'light', properties: {} }));
  const frame = container.ownerDocument.createElement('iframe');
  frame.setAttribute('sandbox', options.scriptsOnly !== false ? 'allow-scripts' : 'allow-scripts allow-forms allow-downloads');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('allow', "camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; payment 'none'; usb 'none'; serial 'none'; bluetooth 'none'; display-capture 'none'");
  frame.title = copy.title;
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0';
  const channel = new MessageChannel();
  let disposed = false, initialized = false, ready = false, inFlight = 0, calls = 0, windowStart = Date.now();
  let latest = parseFrameJson(state);
  const seen = new Set<number>();
  let probeSeq = 0;
  const pendingProbes = new Map<number, { resolve: (value: ViewProbeResult) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const readyWaiters: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const syncTheme = () => { if (ready && !disposed) channel.port1.postMessage({ type: 'theme', theme: resolvedTheme() }); };
  if (options.themeChangedEvent) window.addEventListener(options.themeChangedEvent, syncTheme);
  const settlePending = (reason: string) => {
    for (const waiter of readyWaiters.splice(0)) waiter.reject(new Error(reason));
    for (const [, entry] of pendingProbes) { clearTimeout(entry.timer); entry.reject(new Error(reason)); }
    pendingProbes.clear();
  };
  const dispose = () => { if (disposed) return; disposed = true; settlePending(copy.closed); if (options.themeChangedEvent) window.removeEventListener(options.themeChangedEvent, syncTheme); clearTimeout(timer); channel.port1.close(); channel.port2.close(); frame.remove(); };
  const fail = (message: string) => { if (!disposed) { settlePending(message.slice(0, 1000)); dispose(); failed(message.slice(0, 1000)); } };
  const timer = setTimeout(() => fail(copy.timeout), 15000);
  channel.port1.onmessageerror = () => fail(copy.decode);
  channel.port1.onmessage = ({ data }) => {
    if (disposed || !isRecord(data)) return;
    if (Date.now() - windowStart > 1000) { windowStart = Date.now(); calls = 0; }
    if (++calls > 100) { fail(copy.rate); return; }
    if (data.type === 'ready') {
      ready = true; clearTimeout(timer); syncTheme(); channel.port1.postMessage({ type: 'state', state: latest });
      for (const waiter of readyWaiters.splice(0)) waiter.resolve();
      return;
    }
    if (data.type === 'probe-result' && Number.isSafeInteger(data.id)) {
      const entry = pendingProbes.get(Number(data.id));
      if (!entry) return;
      clearTimeout(entry.timer); pendingProbes.delete(Number(data.id));
      const res = isRecord(data.result) ? data.result : {};
      const rootRect = isRecord(res.rootRect) ? res.rootRect : {};
      const scrollSize = isRecord(res.scrollSize) ? res.scrollSize : {};
      entry.resolve({
        domNodeCount: typeof res.domNodeCount === 'number' ? res.domNodeCount : 0,
        textPreview: typeof res.textPreview === 'string' ? res.textPreview : '',
        rootRect: { width: typeof rootRect.width === 'number' ? rootRect.width : 0, height: typeof rootRect.height === 'number' ? rootRect.height : 0 },
        scrollSize: { width: typeof scrollSize.width === 'number' ? scrollSize.width : 0, height: typeof scrollSize.height === 'number' ? scrollSize.height : 0 },
        emptyRender: Boolean(res.emptyRender),
        horizontalOverflow: Boolean(res.horizontalOverflow),
      });
      return;
    }
    if (data.type === 'failed') { fail(String(data.error)); return; }
    if (data.type === 'log') { if (typeof data.message === 'string') diagnostic?.(String(data.level), data.message.slice(0, 1500)); return; }
    if (data.type !== 'message' || !Number.isSafeInteger(data.id) || Number(data.id) <= 0 || seen.has(Number(data.id))) return;
    const id = Number(data.id);
    seen.add(id); if (seen.size > 2048) seen.delete(seen.values().next().value!);
    if (inFlight >= 16) { fail(copy.concurrency); return; }
    let payload: FrameJson;
    try { payload = parseFrameJson(data.payload, 16 * 1024); }
    catch (error) { channel.port1.postMessage({ type: 'result', id, error: String(error) }); return; }
    inFlight++;
    void Promise.resolve().then(() => { if (disposed) throw new Error(copy.closed); return receive(payload); }).then(
      () => { if (!disposed) channel.port1.postMessage({ type: 'result', id }); },
      error => { if (!disposed) channel.port1.postMessage({ type: 'result', id, error: String(error).slice(0, 1000) }); },
    ).finally(() => { inFlight--; });
  };
  frame.onload = () => {
    if (disposed) return;
    if (initialized) { fail(copy.navigation); return; }
    initialized = true;
    // Copy each field before structured clone to support reactive host objects.
    frame.contentWindow?.postMessage({ type: 'tano-view-init', frameTitle: copy.innerTitle, navigationError: copy.navigation, bundle: { html: bundle.html, css: bundle.css, source: bundle.source }, clientSource: `const initialTheme = ${JSON.stringify(resolvedTheme())};\n${viewClientSource}\n${options.clientSource ?? ''}`, innerSource: uiInnerBootstrap, innerHash: uiInnerHash, state: latest }, '*', [channel.port2]);
  };
  frame.srcdoc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src '${uiSandboxHash}' '${uiInnerHash}' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><script>${uiSandboxBootstrap}</script>`;
  container.append(frame);
  return {
    update(value) { latest = parseFrameJson(value); if (ready && !disposed) channel.port1.postMessage({ type: 'state', state: latest }); },
    async probe(timeoutMs = 2000) {
      if (disposed) throw new Error(copy.closed);
      if (!ready) {
        await new Promise<void>((resolve, reject) => {
          const waitTimer = setTimeout(() => reject(new Error(copy.initialization)), timeoutMs);
          readyWaiters.push({
            resolve: () => { clearTimeout(waitTimer); resolve(); },
            reject: error => { clearTimeout(waitTimer); reject(error); },
          });
        });
      }
      if (disposed) throw new Error(copy.closed);
      const id = ++probeSeq;
      return new Promise<ViewProbeResult>((resolve, reject) => {
        const probeTimer = setTimeout(() => {
          pendingProbes.delete(id);
          reject(new Error(copy.probe));
        }, timeoutMs);
        pendingProbes.set(id, { resolve, reject, timer: probeTimer });
        channel.port1.postMessage({ type: 'probe', id });
      });
    },
    dispose,
  };
}
