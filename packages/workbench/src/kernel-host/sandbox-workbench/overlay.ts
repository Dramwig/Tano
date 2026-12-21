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
  const shell = doc.querySelector<HTMLElement>('#app .app-shell') ?? doc.querySelector<HTMLElement>('#app [data-sandbox-parking]');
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
      element.style.pointerEvents = element.hasAttribute('data-drag-suspended') ? 'none' : 'auto';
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
  let listeners: AbortController | undefined;
  function pointerEvents(suspended: boolean) {
    for (const overlay of positions.keys()) {
      overlay.element.toggleAttribute('data-drag-suspended', suspended);
      overlay.element.style.pointerEvents = suspended || overlay.element.inert ? 'none' : 'auto';
    }
  }
  function listen() {
    if (listeners) return;
    listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    let pointer: number | undefined;
    let dragging = false;
    const update = () => pointerEvents(pointer !== undefined || dragging);
    doc.addEventListener('pointerdown', event => {
      if (event.target instanceof Element && event.target.closest('.desktop-tab,[role="separator"],[draggable="true"]')) {
        pointer = event.pointerId;
        update();
      }
    }, options);
    for (const type of ['dragstart', 'dragenter', 'dragover']) doc.addEventListener(type, () => { dragging = true; update(); }, options);
    const releasePointer = (event: PointerEvent) => {
      if (pointer === event.pointerId) { pointer = undefined; update(); }
    };
    win.addEventListener('pointerup', releasePointer, options);
    win.addEventListener('pointercancel', releasePointer, options);
    const reset = () => { dragging = false; pointer = undefined; update(); };
    win.addEventListener('dragend', reset, options);
    win.addEventListener('drop', reset, options);
    win.addEventListener('dragleave', event => {
      if (!event.relatedTarget && (event.clientX <= 0 || event.clientY <= 0 ||
          event.clientX >= win.innerWidth || event.clientY >= win.innerHeight)) reset();
    }, options);
    doc.addEventListener('tano:park-sandbox-overlays', event => {
      const container = event.target instanceof Element ? event.target : null;
      const shell = doc.querySelector<HTMLElement>('#app .app-shell');
      if (!shell) return;
      for (const overlay of positions.keys()) {
        if (!container || container.contains(overlay.element)) move(shell, overlay.element);
      }
    }, { signal: listeners.signal });
    win.addEventListener('blur', reset, { signal: listeners.signal });
  }
  // Atomic DOM moves preserve the nested browsing context. Park the iframe before
  // Vue tears down an anchor so closing a tab never restarts its Worker or UI.
  function move(parent: HTMLElement, child: HTMLElement) {
    if (!parent.isConnected || !child.isConnected || parent === child.parentElement) return;
    const target = parent as HTMLElement & { moveBefore?(node: Node, before: Node | null): void };
    target.moveBefore?.(child, null);
  }

  function place(overlay: Overlay, entry: { id: string; active: boolean; geometry: string }) {
    const anchor = entry.active && [...(anchors.get(entry.id) ?? [])].find(node =>
      node.isConnected && !node.closest('[inert]') && node.getClientRects().length,
    );
    if (anchor) move(anchor, overlay.element);
    if (entry.active && !anchor && entry.geometry) {
      if (!overlay.element.inert) overlay.hide();
      return;
    }
    const rect = anchor ? anchor.getBoundingClientRect() : overlay.fallback();
    const attached = !!anchor && anchor === overlay.element.parentElement;
    overlay.element.style.position = attached ? 'absolute' : 'fixed';
    const geometry = [attached ? 0 : rect.x, attached ? 0 : rect.y, rect.width, rect.height].map(value => `${value}px`);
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
      listen();
      positions.set(overlay, entry);
      place(overlay, entry);
      if (!frame) frame = win.requestAnimationFrame(update);
      return {
        setActive(active: boolean) { entry.active = active; place(overlay, entry); },
        dispose() {
          positions.delete(overlay);
          overlay.dispose();
          if (!positions.size) { listeners?.abort(); listeners = undefined; }
          if (!positions.size && frame) { win.cancelAnimationFrame(frame); frame = 0; }
        },
      };
    },
    registerAnchorElement(id: string, element: HTMLElement) {
      element.dataset.sandboxTabAnchor = id;
      element.style.position = 'relative';
      element.style.isolation = 'isolate';
      element.style.zIndex = '0';
      const entries = anchors.get(id) ?? new Set<HTMLElement>();
      anchors.set(id, entries);
      entries.add(element);
      return () => {
        const shell = doc.querySelector<HTMLElement>('#app .app-shell');
        for (const overlay of positions.keys()) {
          if (shell && overlay.element.parentElement === element) move(shell, overlay.element);
        }
        entries.delete(element);
        if (!entries.size && anchors.get(id) === entries) anchors.delete(id);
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
            if (element.value) {
              const shell = doc.querySelector<HTMLElement>('#app .app-shell');
              for (const overlay of positions.keys()) if (shell && overlay.element.parentElement === element.value) move(shell, overlay.element);
              entries.delete(element.value);
            }
            if (!entries.size && anchors.get(id) === entries) anchors.delete(id);
          });
          return () => h('div', {
            ref: element, 'data-sandbox-tab-anchor': id,
            style: 'position:relative;isolation:isolate;z-index:0;flex:1 1 0;min-width:0;min-height:0;width:100%;',
          });
        },
      });
    },
  };
}
