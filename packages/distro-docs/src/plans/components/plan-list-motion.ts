import { ownerWindow } from '@tano.page/editor/dom-realm';
import { animate } from 'motion/mini';
import { springEasing } from '@tano.page/editor/motion';

type Point = { x: number; y: number };
type Layout = Point & { motion?: ReturnType<typeof animate> };

// One layout scope for all three lists: changes in one group also move the groups below it.
export function createPlanListMotion(root: HTMLElement) {
    const window = ownerWindow(root);
    const requestAnimationFrame = (callback: FrameRequestCallback) => window.requestAnimationFrame(callback);
    const cancelAnimationFrame = (id: number) => window.cancelAnimationFrame(id);
    const { ResizeObserver, MutationObserver } = window;
  const layouts = new Map<HTMLElement, Layout>();
  const snapshots = new Map<HTMLElement, Point>();
  const resize = new ResizeObserver(() => update());
  const mutations = new MutationObserver(() => update());
  let visible = false;
  let disposed = false;

  function clear(element: HTMLElement, layout: Layout) {
    // A plugin can update tasks while this sidebar is hidden. WAAPI cannot commit
    // the current animation styles for a hidden/detached target; just cancel it.
    if (!element.isConnected || !element.getClientRects().length) layout.motion?.cancel();
    else layout.motion?.stop();
    element.style.removeProperty('translate');
  }

  function capture() {
    snapshots.clear();
    const origin = root.getBoundingClientRect();
    for (const element of layouts.keys()) {
      if (!element.getClientRects().length) continue;
      const bounds = element.getBoundingClientRect();
      snapshots.set(element, { x: bounds.left - origin.left, y: bounds.top - origin.top });
    }
  }

  function update(animateChanges = true) {
    if (disposed) return;
    const nextVisible = !!root.getClientRects().length;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // A collapsing section already moves its neighbours with its own height animation;
    // FLIP on top of that would replay the movement from stale positions.
    const settleOnly = !animateChanges || !!root.querySelector('[data-plan-collapsing]');
    const origin = root.getBoundingClientRect();
    // Read every position before starting animations to avoid interleaving layout reads/writes.
    const entries = [...root.querySelectorAll<HTMLElement>('[data-plan-layout]')]
      .filter(element => element.getClientRects().length)
      .map(element => {
        const bounds = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const translate = (style.translate || '').split(/\s+/).map(value => parseFloat(value) || 0);
        const offset = { x: translate[0] ?? 0, y: translate[1] ?? 0 };
        const scale = parseFloat(style.scale) || 1;
        const scaleX = scale !== 1 && bounds.width ? (bounds.width / scale - bounds.width) / 2 : 0;
        const scaleY = scale !== 1 && bounds.height ? (bounds.height / scale - bounds.height) / 2 : 0;
        return {
          element,
          offset,
          x: bounds.left - origin.left - offset.x - scaleX,
          y: bounds.top - origin.top - offset.y - scaleY,
        };
      });
    const elements = new Set(entries.map(entry => entry.element));
    for (const [element, layout] of layouts) {
      if (elements.has(element)) continue;
      clear(element, layout);
      resize.unobserve(element);
      layouts.delete(element);
    }
    for (const { element, offset, x, y } of entries) {
      const previous = layouts.get(element);
      if (previous && Math.abs(previous.x - x) < 0.5 && Math.abs(previous.y - y) < 0.5) {
        if (reduced) { clear(element, previous); previous.motion = undefined; }
        continue;
      }
      // Cached natural positions also cover DOM removals after a delayed leave finishes.
      // During a quick second change, continue from the current rendered position.
      const from = snapshots.get(element) ?? (previous
        ? { x: previous.x + offset.x, y: previous.y + offset.y }
        : { x, y: y + 6 });
      if (previous) clear(element, previous);
      else resize.observe(element);
      const layout: Layout = { x, y };
      layouts.set(element, layout);
      if (settleOnly || !visible || !nextVisible || reduced || typeof element.animate !== 'function') continue;
      const dx = from.x - x, dy = from.y - y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const movement = animate(element, { translate: [`${dx}px ${dy}px`, '0px 0px'] }, {
        duration: 0.34, ease: springEasing('snappy'),
      });
      layout.motion = movement;
      void movement.finished.then(() => {
        if (layouts.get(element) !== layout || layout.motion !== movement) return;
        clear(element, layout);
        layout.motion = undefined;
      });
    }
    visible = nextVisible;
    snapshots.clear();
  }

  // Vue updates, asynchronous transition removals, and text wrapping all share this scope.
  mutations.observe(root, { childList: true, characterData: true, subtree: true });
  resize.observe(root);
  update();
  return {
    capture,
    update: () => update(),
    /** Record current positions as the new baseline without animating. */
    sync: () => update(false),
    dispose() {
      disposed = true;
      mutations.disconnect();
      resize.disconnect();
      for (const [element, layout] of layouts) clear(element, layout);
      layouts.clear();
      snapshots.clear();
    },
  };
}
