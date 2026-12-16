// SPDX-License-Identifier: Apache-2.0

const queue = new Set<() => void>();
function scheduleNext() {
  const next = queue.values().next().value;
  if (!next) return;
  const drain = () => {
    queue.delete(next);
    next();
    scheduleNext();
  };
  if (typeof window !== 'undefined' && window.requestIdleCallback) {
    window.requestIdleCallback(drain, { timeout: 1000 });
  } else setTimeout(drain, 32);
}

/** One task per idle turn. Hidden windows and workspaces without an editor must also progress. */
export function afterEditorPaint(signal: AbortSignal, task: () => void) {
  if (signal.aborted) return;
  let observer: MutationObserver | undefined;
  let timer: ReturnType<typeof setTimeout>;
  function cancel() {
    observer?.disconnect();
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
  function run() {
    cancel();
    if (!signal.aborted) task();
  }
  function enqueue() {
    observer?.disconnect();
    clearTimeout(timer);
    queue.add(run);
    if (queue.size === 1) scheduleNext();
  }
  signal.addEventListener('abort', cancel, { once: true });
  timer = setTimeout(enqueue, 3000);
  if (typeof document === 'undefined') return enqueue();
  function check() {
    if (document.querySelector('.ProseMirror[contenteditable], .cm-content')) enqueue();
  }
  observer = new MutationObserver(check);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  check();
}
