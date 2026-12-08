const STARTUP_PAINT_FALLBACK_MS = 1_000;

/** Give the startup DOM a frame before parsing the workbench's large modules. */
export function startupPaint(): Promise<void> {
  // Only browser startup needs this yield. Hidden pages have nothing to paint
  // and may suspend animation frames indefinitely.
  if (document.visibilityState !== 'visible') return Promise.resolve();
  return new Promise(resolve => {
    let settled = false;
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(finish);
    });
    const fallback = window.setTimeout(finish, STARTUP_PAINT_FALLBACK_MS);
    document.addEventListener('visibilitychange', visibilityChanged);
    function visibilityChanged() {
      if (document.visibilityState !== 'visible') finish();
    }
    function finish() {
      if (settled) return;
      settled = true;
      window.clearTimeout(fallback);
      window.cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', visibilityChanged);
      resolve();
    }
  });
}
