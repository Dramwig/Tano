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

/**
 * On Windows, Vue can finish mounting before WebView2 has submitted its first
 * content frame. Reveal on the next frame after paint. A hidden or suspended
 * controller must still be able to recover if it cannot report paint timings.
 */
export function nativeStartupPaint(): Promise<void> {
  if (!navigator.userAgent.includes('Windows') ||
      !window.PerformanceObserver?.supportedEntryTypes?.includes('paint') ||
      performance.getEntriesByName('first-contentful-paint', 'paint').length) {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    let frame: number | undefined;
    const observer = new PerformanceObserver(list => {
      if (list.getEntriesByName('first-contentful-paint').length) {
        observer.disconnect();
        frame = window.requestAnimationFrame(finish);
      }
    });
    const fallback = window.setTimeout(finish, 300);
    function finish() {
      observer.disconnect();
      window.clearTimeout(fallback);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      resolve();
    }
    try {
      observer.observe({ type: 'paint', buffered: true });
    } catch {
      finish();
    }
  });
}
