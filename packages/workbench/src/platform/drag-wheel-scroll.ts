import { isHTMLElement, ownerWindow } from '@tano.page/editor/dom-realm';
import { reducedMotion } from '@tano.page/editor/motion';
import { nativeListen } from './native-bridge';

export interface DragWheelPayload {
  dragId: string;
  x: number;
  y: number;
  deltaX: number;
  deltaY: number;
}

export interface DragWheelOptions {
  dragId?: string;
  onWheel?: (point: { x: number; y: number }) => void;
  onSettle?: (point: { x: number; y: number }) => void;
}

const GLIDE_TAU_MS = 42;
const LINE_HEIGHT_PX = 100 / 3;
const activeDocs = new WeakSet<Document>();

export function isDragWheelGliding(doc: Document = document): boolean {
  return activeDocs.has(doc);
}

function canScrollAxis(style: CSSStyleDeclaration, axis: 'x' | 'y') {
  const overflow = axis === 'y' ? style.overflowY : style.overflowX;
  return overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';
}

function resolveScroller(
  doc: Document,
  win: Window,
  x: number,
  y: number,
  dx: number,
  dy: number,
): { element: HTMLElement; deltaX: number; deltaY: number } | undefined {
  const hit = doc.elementFromPoint(x, y);
  if (!hit) return undefined;

  // Vertical wheel over a horizontal tab strip scrolls the strip, matching normal tab wheel behavior.
  const tabStrip = hit.closest<HTMLElement>('.desktop-tab-strip');
  if (tabStrip) {
    const tabList = tabStrip.querySelector<HTMLElement>('.desktop-tab-list');
    if (tabList && tabList.scrollWidth > tabList.clientWidth + 1) {
      const horizontal = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      if (horizontal) return { element: tabList, deltaX: horizontal, deltaY: 0 };
    }
  }

  const primaryY = Math.abs(dy) >= Math.abs(dx);
  let fallback: HTMLElement | undefined;
  for (let node: Element | null = hit; node && node !== doc.documentElement; node = node.parentElement) {
    if (!isHTMLElement(node)) continue;
    const style = win.getComputedStyle(node);
    if (primaryY && dy !== 0 && canScrollAxis(style, 'y') && node.scrollHeight > node.clientHeight + 1) {
      fallback ??= node;
      const maxTop = node.scrollHeight - node.clientHeight;
      if ((dy > 0 && node.scrollTop < maxTop - 0.5) || (dy < 0 && node.scrollTop > 0.5)) {
        return { element: node, deltaX: dx, deltaY: dy };
      }
    } else if (!primaryY && dx !== 0 && canScrollAxis(style, 'x') && node.scrollWidth > node.clientWidth + 1) {
      fallback ??= node;
      const maxLeft = node.scrollWidth - node.clientWidth;
      if ((dx > 0 && node.scrollLeft < maxLeft - 0.5) || (dx < 0 && node.scrollLeft > 0.5)) {
        return { element: node, deltaX: dx, deltaY: dy };
      }
    }
  }
  if (fallback) return { element: fallback, deltaX: dx, deltaY: dy };

  // Hovering over the sidebar's fixed root header while dragging still scrolls the file tree.
  const sidebar = hit.closest<HTMLElement>('.sidebar');
  const treeScroll = sidebar?.querySelector<HTMLElement>('.tree-scroll');
  if (treeScroll && treeScroll.scrollHeight > treeScroll.clientHeight + 1 && dy !== 0) {
    return { element: treeScroll, deltaX: 0, deltaY: dy };
  }
  return undefined;
}

function normalizeWheelPixels(event: WheelEvent, target: HTMLElement | null): { dx: number; dy: number } {
  let dx = event.deltaX;
  let dy = event.deltaY;
  if (event.shiftKey && !dx && dy) {
    dx = dy;
    dy = 0;
  }
  const scale =
    event.deltaMode === 1
      ? LINE_HEIGHT_PX
      : event.deltaMode === 2
        ? Math.max(120, (target?.clientHeight ?? 400) * 0.85)
        : 1;
  return { dx: dx * scale, dy: dy * scale };
}

/** Smoothly scrolls scrollable containers under the cursor during an active drag
 * (both Windows OLE drags via `tano-tab-drag-wheel` and DOM `wheel` events). */
export function startDragWheelScroll(doc: Document, options: DragWheelOptions = {}): () => void {
  const win = ownerWindow(doc);
  let disposed = false;
  let frame = 0;
  let scroller: HTMLElement | undefined;
  let pendingX = 0;
  let pendingY = 0;
  let carryX = 0;
  let carryY = 0;
  let lastTime = 0;
  let lastPoint = { x: 0, y: 0 };
  let unlistenNative: (() => void) | undefined;

  const stopGlide = (settled: boolean) => {
    if (frame) win.cancelAnimationFrame(frame);
    frame = 0;
    pendingX = 0;
    pendingY = 0;
    carryX = 0;
    carryY = 0;
    lastTime = 0;
    const wasGliding = activeDocs.has(doc);
    activeDocs.delete(doc);
    if (settled && wasGliding && !disposed) options.onSettle?.(lastPoint);
  };

  const step = (now: number) => {
    frame = 0;
    if (disposed || !scroller || !scroller.isConnected) {
      stopGlide(false);
      return;
    }
    const dt = lastTime ? Math.min(48, Math.max(1, now - lastTime)) : 16;
    lastTime = now;
    const factor = 1 - Math.exp(-dt / GLIDE_TAU_MS);

    if (pendingY !== 0 || carryY !== 0) {
      const moveY = Math.abs(pendingY) < 0.6 ? pendingY : pendingY * factor;
      pendingY -= moveY;
      carryY += moveY;
      const beforeTop = scroller.scrollTop;
      scroller.scrollTop = beforeTop + carryY;
      const appliedY = scroller.scrollTop - beforeTop;
      carryY -= appliedY;
      if (Math.abs(appliedY) < 0.01 && Math.abs(carryY) >= 1) {
        pendingY = 0;
        carryY = 0;
      }
    }

    if (pendingX !== 0 || carryX !== 0) {
      const moveX = Math.abs(pendingX) < 0.6 ? pendingX : pendingX * factor;
      pendingX -= moveX;
      carryX += moveX;
      const beforeLeft = scroller.scrollLeft;
      scroller.scrollLeft = beforeLeft + carryX;
      const appliedX = scroller.scrollLeft - beforeLeft;
      carryX -= appliedX;
      if (Math.abs(appliedX) < 0.01 && Math.abs(carryX) >= 1) {
        pendingX = 0;
        carryX = 0;
      }
    }

    if (Math.abs(pendingX) < 0.25 && Math.abs(pendingY) < 0.25) {
      stopGlide(true);
      return;
    }
    frame = win.requestAnimationFrame(step);
  };

  const push = (x: number, y: number, rawDx: number, rawDy: number) => {
    if (disposed || (!rawDx && !rawDy)) return;
    lastPoint = { x, y };
    options.onWheel?.(lastPoint);
    const resolved = resolveScroller(doc, win, x, y, rawDx, rawDy);
    if (!resolved) return;
    if (scroller !== resolved.element) {
      scroller = resolved.element;
      pendingX = 0;
      pendingY = 0;
      carryX = 0;
      carryY = 0;
    }
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const maxLeft = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    pendingY = Math.max(-scroller.scrollTop, Math.min(maxTop - scroller.scrollTop, pendingY + resolved.deltaY));
    pendingX = Math.max(-scroller.scrollLeft, Math.min(maxLeft - scroller.scrollLeft, pendingX + resolved.deltaX));

    if (!pendingX && !pendingY) return;
    if (reducedMotion()) {
      scroller.scrollTop += pendingY;
      scroller.scrollLeft += pendingX;
      pendingX = 0;
      pendingY = 0;
      options.onSettle?.(lastPoint);
      return;
    }
    activeDocs.add(doc);
    if (!frame) {
      lastTime = 0;
      frame = win.requestAnimationFrame(step);
    }
  };

  const onDomWheel = (event: WheelEvent) => {
    if (disposed) return;
    const hit = isHTMLElement(event.target) ? event.target : null;
    const { dx, dy } = normalizeWheelPixels(event, hit);
    if (!dx && !dy) return;
    const resolved = resolveScroller(doc, win, event.clientX, event.clientY, dx, dy);
    if (!resolved) return;
    event.preventDefault();
    push(event.clientX, event.clientY, dx, dy);
  };

  win.addEventListener('wheel', onDomWheel, { capture: true, passive: false });
  if (options.dragId) {
    const expectedId = options.dragId;
    void nativeListen<DragWheelPayload>('tano-tab-drag-wheel', ({ payload }) => {
      if (!disposed && payload.dragId === expectedId) {
        push(payload.x, payload.y, payload.deltaX, payload.deltaY);
      }
    })
      .then((off) => {
        if (disposed) off();
        else unlistenNative = off;
      })
      .catch(() => {});
  }

  return () => {
    if (disposed) return;
    disposed = true;
    win.removeEventListener('wheel', onDomWheel, true);
    unlistenNative?.();
    unlistenNative = undefined;
    stopGlide(false);
  };
}
