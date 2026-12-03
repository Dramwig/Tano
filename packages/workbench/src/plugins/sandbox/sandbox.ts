/// <reference path="./worker-source.d.ts" />
import workerSource from './worker.js?raw';

export interface PluginSandbox {
  send(message: unknown): void;
  dispose(): void;
  gracefulDispose?(timeoutMs?: number): void;
}
export type PluginSandboxFactory = (source: string, receive: (message: unknown) => void, failed: (error: string) => void,
  options?: { workerPrelude?: string }) => PluginSandbox;

export { sandboxBootstrap } from '@tano/kernel/sandbox-glue';
import { sandboxBootstrap } from '@tano/kernel/sandbox-glue';

export const createPluginSandbox: PluginSandboxFactory = (source, receive, failed, options) => {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = '插件隔离运行时';
  frame.style.display = 'none';
  const channel = new MessageChannel();
  let disposed = false;
  channel.port1.onmessage = event => { if (!disposed) receive(event.data); };
  channel.port1.onmessageerror = () => failed('插件消息无法解码');
  frame.onload = () => {
    if (disposed) return;
    frame.contentWindow?.postMessage({ type: 'tano-plugin-init', source: `${options?.workerPrelude ?? workerSource}\n(async () => {\n${source}\n})().then(() => postMessage({ type: 'ready' }), error => postMessage({ type: 'failed', error: String(error) }));` }, '*', [channel.port2]);
  };
  // The frame's opaque origin and its restrictive CSP also apply to the blob Worker.
  // There are no plugin-controlled URLs or HTML in this document.
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-8uwCEjktGw3SUIGoQYbNNVXl/pwk+fiVdOEI9G0PxIg=' blob:; worker-src blob:; connect-src 'none'; child-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><script>${sandboxBootstrap}</script>`;
  document.body.append(frame);
  const teardown = () => {
    channel.port1.close(); channel.port2.close(); frame.remove();
  };
  return {
    send(message) { if (!disposed) channel.port1.postMessage(message); },
    dispose() {
      if (disposed) return;
      disposed = true; teardown();
    },
    gracefulDispose(timeoutMs = 800) {
      if (disposed) return;
      disposed = true;
      const timer = setTimeout(teardown, timeoutMs);
      channel.port1.onmessage = event => {
        if (event.data?.type === 'deactivated') { clearTimeout(timer); teardown(); }
      };
      try { channel.port1.postMessage({ type: 'deactivate' }); }
      catch { clearTimeout(timer); teardown(); }
    },
  };
};
