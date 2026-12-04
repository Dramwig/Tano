// SPDX-License-Identifier: Apache-2.0
/** The outer frame is trusted glue only. Plugin code has no DOM, storage, cookies or IPC. */
export const sandboxBootstrap = `addEventListener('message', function initialize(event) {
  if (event.source !== parent || event.data?.type !== 'tano-plugin-init' || !event.ports[0]) return;
  removeEventListener('message', initialize);
  const port = event.ports[0];
  const url = URL.createObjectURL(new Blob([event.data.source], { type: 'text/javascript' }));
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  port.onmessage = event => worker.postMessage(event.data);
  worker.onmessage = event => port.postMessage(event.data);
  worker.onerror = event => { event.preventDefault(); port.postMessage({ type: 'failed', error: event.message || 'Worker script failed' }); };
  addEventListener('pagehide', () => { worker.terminate(); port.close(); });
});`;
