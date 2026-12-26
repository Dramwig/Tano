// SPDX-License-Identifier: Apache-2.0
import { onBeforeUnmount, shallowRef, watch, type Ref } from 'vue';
import type { BrowserSessionState, EdgeColor, EdgeSamples } from './types';

// OKLab distance on a 0–100 lightness scale also works for colours without a hue.
function linear(channel: number): number {
  const v = channel / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function oklab(rgb: EdgeColor) {
  const [r, g, b] = rgb.map(linear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function needsEdgeShadow(sidebar: EdgeColor, samples: EdgeSamples | null, showing: boolean) {
  if (!samples || samples.length !== 5) return false;
  const [l, a, b] = oklab(sidebar);
  // #f8f8f7 vs #fafafa = 0.64, vs white = 2.12. Hysteresis keeps small
  // changes during scrolling from toggling the shadow on every sample.
  const threshold = showing ? 1.8 : 1.2;
  let matches = 0;
  for (const sample of samples) {
    if (!sample) continue;
    const [x, y, z] = oklab(sample);
    if (100 * Math.hypot(l - x, a - y, b - z) <= threshold) matches++;
  }
  return matches >= 3;
}

function adjacentSidebar(viewport: HTMLElement) {
  const doc = viewport.ownerDocument;
  const root = doc.documentElement;
  if (doc.hidden || root.hasAttribute('data-material') || root.dataset.layout !== 'continuous' ||
      root.classList.contains('compact-layout')) return;
  const shell = viewport.closest('.app-shell:not(.sidebar-hidden)');
  const sidebar = shell?.querySelector<HTMLElement>(':scope > .sidebar:not([aria-hidden="true"])');
  if (!sidebar) return;
  const side = sidebar.getBoundingClientRect();
  const page = viewport.getBoundingClientRect();
  if (!side.width || !side.height || page.width <= 1 || page.height <= 1 ||
      Math.abs(page.left - side.right) > 1) return;
  const style = doc.defaultView!.getComputedStyle(sidebar);
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(style.backgroundColor);
  if (!rgb || style.backgroundImage !== 'none') return;
  const color: EdgeColor = [+rgb[1], +rgb[2], +rgb[3]];
  const top = viewport.closest('.tano-browser-view')?.getBoundingClientRect().top ?? page.top;
  const start = Math.max(top, side.top);
  const end = Math.min(page.bottom, side.bottom);
  if (end <= start) return;
  return { sidebar, color, top: start - side.top, height: end - start };
}

export function useBrowserEdgeShadow(
  viewport: Ref<HTMLElement | null>,
  activeSession: () => BrowserSessionState | undefined,
  sampleEdge: (id: string) => Promise<EdgeSamples | null>,
) {
  const shadow = shallowRef<ReturnType<typeof adjacentSidebar>>();
  const revision = shallowRef(0);
  const refresh = () => { revision.value++; };
  // A WebView can change its theme or visible content without navigating.
  // Sample only the foreground, adjacent view, never overlap requests.
  watch([viewport, activeSession, () => activeSession()?.url, revision], ([el, session], _, cleanup) => {
    shadow.value = undefined;
    const win = el?.ownerDocument.defaultView;
    if (!win || !el || !session || !adjacentSidebar(el)) return;
    let stopped = false;
    let timer: number;
    const sample = async () => {
      if (stopped) return;
      if (!adjacentSidebar(el)) {
        shadow.value = undefined;
        return;
      }
      const samples = await sampleEdge(session.id).catch(() => null);
      if (stopped) return;
      const edge = adjacentSidebar(el);
      shadow.value = edge && needsEdgeShadow(edge.color, samples, !!shadow.value) ? edge : undefined;
      if (edge) timer = win.setTimeout(sample, 1250);
    };
    timer = win.setTimeout(sample, 150);
    cleanup(() => {
      stopped = true;
      win.clearTimeout(timer);
    });
  }, { flush: 'post' });

  watch(viewport, (el, _, cleanup) => {
    if (!el) return;
    const doc = el.ownerDocument;
    doc.addEventListener('visibilitychange', refresh);
    doc.defaultView?.addEventListener('tano-theme-changed', refresh);
    cleanup(() => {
      doc.removeEventListener('visibilitychange', refresh);
      doc.defaultView?.removeEventListener('tano-theme-changed', refresh);
    });
  });
  onBeforeUnmount(() => { shadow.value = undefined; });
  return { shadow, refresh };
}
