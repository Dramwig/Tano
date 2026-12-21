import { ownerWindow } from '../../../primitives/dom-realm';
import type { ObjectDirective } from 'vue';

const disposers = new WeakMap<HTMLElement, () => void>();

function attachScrollFade(element: HTMLElement) {
  if (disposers.has(element)) return;
  element.setAttribute('data-scroll-fade', '');
  const window = ownerWindow(element);
  const requestAnimationFrame = (callback: FrameRequestCallback) =>
    typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame(callback)
      : window.setTimeout(() => callback(0), 0);
  const cancelAnimationFrame = (id: number) =>
    typeof window.cancelAnimationFrame === 'function'
      ? window.cancelAnimationFrame(id)
      : window.clearTimeout(id);
  const ResizeObs = window.ResizeObserver;
  const MutationObs = window.MutationObserver;
  let frame = 0;
  let lastTop = '';
  let lastBottom = '';
  const update = () => {
    frame = 0;
    const top = Math.max(0, element.scrollTop);
    const bottom = Math.max(0, element.scrollHeight - element.clientHeight - top - 1);
    const nextTop = `${Math.round(Math.min(18, top) * 2) / 2}px`;
    const nextBottom = `${Math.round(Math.min(18, bottom) * 2) / 2}px`;
    if (nextTop !== lastTop) {
      lastTop = nextTop;
      element.style.setProperty('--scroll-fade-top', nextTop);
    }
    if (nextBottom !== lastBottom) {
      lastBottom = nextBottom;
      element.style.setProperty('--scroll-fade-bottom', nextBottom);
    }
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };
  // The viewport and its content can resize independently (drawer, folders,
  // newly loaded files, collapsible sections, or a window resize).
  const resize = ResizeObs ? new ResizeObs(schedule) : undefined;
  const observeChild = (node: Element) => {
    if (!resize) return;
    const display = window.getComputedStyle(node).display;
    // `display: contents` produces no box for ResizeObserver; a `display: none`
    // wrapper (e.g. v-show on a loading container) may later become `contents`.
    if (display === 'contents' || display === 'none') {
      resize.observe(node);
      for (const grandChild of node.children) observeChild(grandChild);
      return;
    }
    resize.observe(node);
  };
  const observeSizes = () => {
    if (resize) {
      resize.disconnect();
      resize.observe(element);
      for (const child of element.children) observeChild(child);
    }
    schedule();
  };
  const mutations = MutationObs ? new MutationObs(observeSizes) : undefined;
  mutations?.observe(element, { childList: true, subtree: true, characterData: true });
  element.addEventListener('scroll', schedule, { passive: true });
  observeSizes();
  disposers.set(element, () => {
    if (frame) cancelAnimationFrame(frame);
    resize?.disconnect();
    mutations?.disconnect();
    element.removeEventListener('scroll', schedule);
    element.removeAttribute('data-scroll-fade');
    element.style.removeProperty('--scroll-fade-top');
    element.style.removeProperty('--scroll-fade-bottom');
  });
}

function detachScrollFade(element: HTMLElement) {
  disposers.get(element)?.();
  disposers.delete(element);
}

/** Keep a scroll mask at the viewport edges, fading only overflowing content. */
export const vScrollFade: ObjectDirective<HTMLElement, boolean | undefined> = {
  mounted(element, binding) {
    if (binding.value !== false) attachScrollFade(element);
  },
  updated(element, binding) {
    if (binding.value === false) detachScrollFade(element);
    else attachScrollFade(element);
  },
  beforeUnmount(element) {
    detachScrollFade(element);
  },
};
