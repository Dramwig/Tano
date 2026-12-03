// SPDX-License-Identifier: Apache-2.0
import { defineComponent, h, onBeforeUnmount, onMounted, ref } from 'vue';

interface ViewOverlay {
  element: HTMLElement;
  show(): void;
  hide(): void;
  dispose(): void;
}

/** The sandbox iframe stays in this host. Only its geometry follows the Vue pane. */
export function createViewOverlay(doc: Document, id: string, title: string, activePaneId: () => string) {
  const shell = doc.querySelector<HTMLElement>('#app .app-shell');
  if (!shell) throw new Error('找不到工作台界面');
  const element = doc.createElement('div');
  element.dataset.sandboxTabOverlay = id;
  element.setAttribute('aria-label', title);
  element.inert = true;
  element.style.cssText = 'position:fixed;z-index:1;visibility:hidden;overflow:hidden;pointer-events:none;';
  shell.append(element);
  return {
    element,
    show() {
      element.style.visibility = 'visible';
      element.style.pointerEvents = 'auto';
      element.inert = false;
    },
    hide() {
      element.inert = true;
      element.style.visibility = 'hidden';
      element.style.pointerEvents = 'none';
    },
    dispose() { element.remove(); },
    fallback() {
      const panes = [...shell.querySelectorAll<HTMLElement>('.workspace-pane[data-pane-id]')];
      const pane = panes.find(element => element.dataset.paneId === activePaneId()) ?? panes[0];
      const rect = (pane ?? shell.querySelector('.main-column') ?? shell).getBoundingClientRect();
      const header = pane?.querySelector('.topbar')?.getBoundingClientRect();
      const top = Math.max(rect.top, header?.bottom ?? rect.top);
      return { x: rect.left, y: top, width: Math.max(1, rect.width), height: Math.max(1, rect.bottom - top) };
    },
  };
}

type Overlay = ViewOverlay & { fallback(): { x: number; y: number; width: number; height: number } };

export function createOverlayLayout(doc: Document) {
  const anchors = new Map<string, Set<HTMLElement>>();
  const positions = new Map<Overlay, { id: string; active: boolean; geometry: string }>();
  const win = doc.defaultView!;
  let frame = 0;

  function place(overlay: Overlay, entry: { id: string; active: boolean; geometry: string }) {
    const anchor = entry.active && [...(anchors.get(entry.id) ?? [])].find(node =>
      node.isConnected && !node.closest('[inert]') && node.getClientRects().length,
    );
    if (entry.active && !anchor && entry.geometry) {
      if (!overlay.element.inert) overlay.hide();
      return;
    }
    const rect = anchor ? anchor.getBoundingClientRect() : overlay.fallback();
    const geometry = [rect.x, rect.y, rect.width, rect.height].map(value => `${value}px`);
    const key = geometry.join(',');
    if (key !== entry.geometry) {
      const [left, top, width, height] = geometry;
      Object.assign(overlay.element.style, { left, top, width, height });
      entry.geometry = key;
    }
    if (anchor && rect.width > 0 && rect.height > 0) {
      if (overlay.element.inert) overlay.show();
    } else if (!overlay.element.inert) overlay.hide();
  }

  function update() {
    frame = 0;
    for (const [overlay, entry] of positions) place(overlay, entry);
    if (positions.size) frame = win.requestAnimationFrame(update);
  }

  return {
    track(id: string, overlay: Overlay) {
      const entry = { id, active: false, geometry: '' };
      positions.set(overlay, entry);
      place(overlay, entry);
      if (!frame) frame = win.requestAnimationFrame(update);
      return {
        setActive(active: boolean) { entry.active = active; place(overlay, entry); },
        dispose() {
          positions.delete(overlay);
          overlay.dispose();
          if (!positions.size && frame) { win.cancelAnimationFrame(frame); frame = 0; }
        },
      };
    },
    anchor(id: string) {
      return defineComponent({
        inheritAttrs: false,
        setup() {
          const element = ref<HTMLElement>();
          const entries = anchors.get(id) ?? new Set<HTMLElement>();
          anchors.set(id, entries);
          onMounted(() => { if (element.value) entries.add(element.value); });
          onBeforeUnmount(() => {
            if (element.value) entries.delete(element.value);
            if (!entries.size && anchors.get(id) === entries) anchors.delete(id);
          });
          return () => h('div', {
            ref: element, 'data-sandbox-tab-anchor': id,
            style: 'flex:1 1 0;min-width:0;min-height:0;width:100%;',
          });
        },
      });
    },
  };
}
