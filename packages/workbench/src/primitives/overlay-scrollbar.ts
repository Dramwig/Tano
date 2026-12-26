import { ownerWindow } from './dom-realm';

/*
 * Overlay scrollbars drawn in the DOM instead of the platform scrollbar.
 *
 * The scroll element keeps native scrolling (wheel, touch, keyboard, anchoring)
 * with its own scrollbar hidden. The bars live in an absolutely positioned
 * layer appended *inside* the scroll element, so they share its clipping,
 * rounded corners, stacking and open/close animations. The layer and thumbs
 * follow the scroll position through scroll-driven CSS animations (compositor,
 * no lag); engines without `animation-timeline` fall back to scroll events.
 *
 * Bars are hidden at rest, appear while the element is hovered or scrolling,
 * and thicken with a transition while a track is hovered or dragged. Sizes and
 * colours come from the --scrollbar-* tokens in workbench styles/scrollbars.css.
 *
 * installOverlayScrollbars() adopts every scroll container of a document
 * lazily, the first time it is hovered or scrolled. Elements opt out or pick a
 * variant with data-scrollbar="none" | "mini" | "standard" | "x" | "y", or
 * from CSS with --tano-scrollbar: none | mini | standard.
 */

export type ScrollbarSize = 'standard' | 'mini';
export type ScrollbarAxis = 'y' | 'x' | 'both';
export interface OverlayScrollbarOptions {
  size?: ScrollbarSize;
  axis?: ScrollbarAxis;
  /** Accessible name of the scrollbars. */
  label?: string;
  /** Make the vertical track a tab stop with keyboard scrolling. */
  focusable?: boolean;
}
export interface OverlayScrollbar {
  update(): void;
  setOptions(options: OverlayScrollbarOptions): void;
  destroy(): void;
}

type Dir = 'y' | 'x';
type Bar = {
  dir: Dir; track: HTMLElement; thumb: HTMLElement;
  viewport: number; extent: number; position: number; size: number; shown: boolean;
  reportedPosition?: number;
};
type Gesture = { bar: Bar; pointer: number; origin: number; position: number; scale: number };

const IDLE_MS = 900;
const LINE = 40;
export const VIEWPORT_CLASS = 'tano-scroll-viewport';
export const LAYER_CLASS = 'tano-scrollbars';

const controllers = new WeakMap<HTMLElement, OverlayScrollbar>();
const deferredResizes = new WeakMap<Document, Set<() => void>>();
let ids = 0;

/** A captured resize can't interact with the thumbs. Measure each affected
 * viewport once after the drag instead of forcing layout on every frame. */
export function deferOverlayScrollbarResizes(document: Document) {
  const pending = new Set<() => void>();
  deferredResizes.set(document, pending);
  return () => {
    deferredResizes.delete(document);
    if (pending.size) ownerWindow(document).requestAnimationFrame(() => {
      for (const update of pending) update();
    });
  };
}

export function overlayScrollbarOf(element: HTMLElement) {
  return controllers.get(element);
}

function scrollTimelines(window: Window) {
  const css = (window as Window & { CSS?: { supports?: (condition: string) => boolean } }).CSS;
  return !!css?.supports?.('animation-timeline: scroll()');
}

export function createOverlayScrollbar(viewport: HTMLElement, initial: OverlayScrollbarOptions = {}): OverlayScrollbar {
  const existing = controllers.get(viewport);
  if (existing) { existing.setOptions(initial); return existing; }
  const window = ownerWindow(viewport);
  const document = viewport.ownerDocument;
  const driven = scrollTimelines(window);
  let options: OverlayScrollbarOptions = { ...initial };
  let hovering = viewport.matches(':hover');
  let scrolling = false;
  let idle: number | undefined;
  let gesture: Gesture | undefined;
  let destroyed = false;

  if (!viewport.id && options.label) viewport.id = `tano-scroll-${++ids}`;
  viewport.classList.add(VIEWPORT_CLASS);
  // The layer is positioned against the scroll element's padding box.
  const restorePosition = window.getComputedStyle(viewport).position === 'static' ? viewport.style.position : undefined;
  if (restorePosition !== undefined) viewport.style.position = 'relative';

  // layer (follows block scroll) > plane (follows inline scroll) > tracks.
  const layer = document.createElement('div');
  layer.className = LAYER_CLASS;
  layer.toggleAttribute('data-driven', driven);
  layer.contentEditable = 'false';
  const plane = document.createElement('div');
  plane.className = 'tano-scrollbars-plane';
  layer.append(plane);
  const bars: Record<Dir, Bar> = { y: makeBar('y'), x: makeBar('x') };
  plane.append(bars.y.track, bars.x.track);
  viewport.append(layer);

  function makeBar(dir: Dir): Bar {
    const track = document.createElement('div');
    track.className = 'tano-scrollbar';
    track.dataset.axis = dir;
    track.setAttribute('role', 'scrollbar');
    track.setAttribute('aria-orientation', dir === 'y' ? 'vertical' : 'horizontal');
    track.setAttribute('aria-valuemin', '0');
    const thumb = document.createElement('div');
    thumb.className = 'tano-scrollbar-thumb';
    track.append(thumb);
    const bar: Bar = { dir, track, thumb, viewport: 0, extent: 0, position: 0, size: 0, shown: false };
    track.addEventListener('pointerdown', event => start(bar, event));
    track.addEventListener('pointermove', move);
    track.addEventListener('pointerup', finish);
    track.addEventListener('pointercancel', finish);
    track.addEventListener('lostpointercapture', finish);
    track.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
    track.addEventListener('click', event => event.stopPropagation());
    track.addEventListener('keydown', event => key(bar, event));
    track.addEventListener('focus', () => sync());
    return bar;
  }

  const axis = () => options.axis ?? 'both';
  const enabled = (dir: Dir) => axis() === 'both' || axis() === dir;
  const maximum = (bar: Bar) => Math.max(0, bar.extent - bar.viewport);
  const minThumb = () => options.size === 'mini' ? 18 : 24;

  function applyOptions() {
    layer.dataset.size = options.size ?? 'standard';
    for (const bar of [bars.y, bars.x]) {
      if (options.label) bar.track.setAttribute('aria-label', options.label);
      else bar.track.removeAttribute('aria-label');
      if (viewport.id) bar.track.setAttribute('aria-controls', viewport.id);
      if (options.focusable && bar.dir === 'y') bar.track.tabIndex = 0;
      else bar.track.removeAttribute('tabindex');
    }
    measure();
  }

  function trackRoom(bar: Bar) {
    return bar.track[bar.dir === 'y' ? 'clientHeight' : 'clientWidth'] || bar.viewport;
  }
  function travel(bar: Bar) {
    return Math.max(0, trackRoom(bar) - bar.size);
  }

  function measure() {
    if (destroyed) return;
    // The layer travels inside the scrolled content, so a stale range would
    // keep the old overflow alive. Read the extents without it.
    layer.style.display = 'none';
    bars.y.viewport = viewport.clientHeight;
    bars.y.extent = viewport.scrollHeight;
    bars.x.viewport = viewport.clientWidth;
    bars.x.extent = viewport.scrollWidth;
    layer.style.display = '';
    layer.style.width = `${bars.x.viewport}px`;
    layer.style.height = `${bars.y.viewport}px`;
    // Scroll-driven follow: the layer travels exactly one scroll range.
    layer.style.setProperty('--tano-scroll-range-y', `${Math.floor(maximum(bars.y))}px`);
    layer.style.setProperty('--tano-scroll-range-x', `${Math.floor(maximum(bars.x))}px`);
    const both = enabled('y') && enabled('x') && maximum(bars.y) > 1 && maximum(bars.x) > 1;
    layer.toggleAttribute('data-corner', both);
    for (const bar of [bars.y, bars.x]) {
      // Sub-pixel overflow (rounding) is not scrollable content.
      bar.shown = enabled(bar.dir) && maximum(bar) > 1 && bar.viewport > 0;
      bar.track.style.display = bar.shown ? '' : 'none';
      if (!bar.shown) continue;
      const room = trackRoom(bar);
      bar.size = Math.min(room, Math.max(minThumb(), room * bar.viewport / (bar.extent || 1)));
      bar.thumb.style[bar.dir === 'y' ? 'height' : 'width'] = `${bar.size}px`;
      bar.track.style.setProperty('--tano-thumb-travel', `${travel(bar)}px`);
      bar.track.setAttribute('aria-valuemax', String(Math.round(maximum(bar))));
    }
    sync();
  }

  function sync() {
    const top = viewport.scrollTop, left = Math.abs(viewport.scrollLeft);
    if (!driven) {
      layer.style.transform = `translateY(${top}px)`;
      plane.style.transform = `translateX(${left}px)`;
    }
    for (const bar of [bars.y, bars.x]) {
      if (!bar.shown) continue;
      bar.position = Math.max(0, Math.min(bar.dir === 'y' ? top : left, maximum(bar)));
      if (!driven) {
        const max = maximum(bar);
        const offset = max ? bar.position / max * travel(bar) : 0;
        bar.thumb.style.transform = bar.dir === 'y' ? `translateY(${offset}px)` : `translateX(${offset}px)`;
      }
      const position = Math.round(bar.position);
      if (bar.reportedPosition !== position) {
        bar.reportedPosition = position;
        bar.track.setAttribute('aria-valuenow', String(position));
      }
    }
  }

  function render() {
    layer.toggleAttribute('data-visible', !!(hovering || scrolling || gesture));
    layer.toggleAttribute('data-dragging', !!gesture);
    for (const bar of [bars.y, bars.x]) bar.track.classList.toggle('is-dragging', gesture?.bar === bar);
  }

  function scrollTo(bar: Bar, value: number) {
    const next = Math.max(0, Math.min(value, maximum(bar)));
    if (bar.dir === 'y') viewport.scrollTop = next;
    else viewport.scrollLeft = next;
    sync();
  }

  function onScroll() {
    // Scroll timelines already move the thumb. Only a focused track needs
    // every intermediate ARIA value while scrolling.
    if (!driven || document.activeElement === bars.y.track || document.activeElement === bars.x.track)
      sync();
    if (!scrolling) {
      scrolling = true;
      render();
    }
    if (idle !== undefined) window.clearTimeout(idle);
    idle = window.setTimeout(() => {
      idle = undefined;
      scrolling = false;
      sync();
      render();
    }, IDLE_MS);
  }

  const onScrollEnd = () => { if (driven) sync(); };

  function start(bar: Bar, event: PointerEvent) {
    event.stopPropagation();
    if (event.button !== 0 || !event.isPrimary || gesture) return;
    measure();
    const span = travel(bar);
    if (!maximum(bar) || span <= 0) return;
    event.preventDefault();
    const scale = maximum(bar) / span;
    const client = bar.dir === 'y' ? event.clientY : event.clientX;
    if (event.target !== bar.thumb) {
      const rect = bar.track.getBoundingClientRect();
      const edge = bar.dir === 'y' ? rect.top : rect.left;
      scrollTo(bar, (client - edge - bar.size / 2) * scale);
    }
    // A captured pointer keeps following the drag axis wherever it goes; the
    // native Windows bar snaps back outside a tolerance band.
    gesture = { bar, pointer: event.pointerId, origin: client, position: bar.position, scale };
    bar.track.setPointerCapture(event.pointerId);
    render();
  }

  function move(event: PointerEvent) {
    if (!gesture || event.pointerId !== gesture.pointer) return;
    if (event.buttons === 0) return finish(event);
    event.preventDefault();
    const client = gesture.bar.dir === 'y' ? event.clientY : event.clientX;
    scrollTo(gesture.bar, gesture.position + (client - gesture.origin) * gesture.scale);
  }

  function finish(event?: Event) {
    if (!gesture) return;
    if (event && 'pointerId' in event && (event as PointerEvent).pointerId !== gesture.pointer) return;
    const { bar, pointer } = gesture;
    gesture = undefined;
    if (bar.track.hasPointerCapture?.(pointer)) bar.track.releasePointerCapture(pointer);
    hovering = viewport.matches(':hover');
    render();
  }

  function key(bar: Bar, event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    measure();
    const back = bar.dir === 'y' ? 'ArrowUp' : 'ArrowLeft';
    const forward = bar.dir === 'y' ? 'ArrowDown' : 'ArrowRight';
    let next: number;
    switch (event.key) {
      case back: next = bar.position - LINE; break;
      case forward: next = bar.position + LINE; break;
      case 'PageUp': next = bar.position - bar.viewport; break;
      case 'PageDown': next = bar.position + bar.viewport; break;
      case 'Home': next = 0; break;
      case 'End': next = maximum(bar); break;
      default: return;
    }
    event.preventDefault();
    scrollTo(bar, next);
  }

  const enter = () => { hovering = true; measure(); render(); };
  const leave = () => { hovering = false; render(); };
  const blur = () => finish();
  viewport.addEventListener('pointerenter', enter);
  viewport.addEventListener('pointerleave', leave);
  viewport.addEventListener('scroll', onScroll, { passive: true });
  viewport.addEventListener('scrollend', onScrollEnd);
  window.addEventListener('blur', blur);

  function onResize() {
    if (destroyed) return;
    const pending = deferredResizes.get(document);
    if (!pending || gesture) return measure();
    // A stale layer could keep the old scroll range alive while shrinking.
    layer.style.display = 'none';
    pending.add(onResize);
  }
  const resize = new window.ResizeObserver(onResize);
  const observeChildren = () => {
    for (const child of viewport.children) if (child !== layer) resize.observe(child);
  };
  resize.observe(viewport);
  observeChildren();
  // Re-attach the layer if a framework replaces the element's children
  // (text content, v-html), and track newly added content.
  const mutations = typeof window.MutationObserver === 'function'
    ? new window.MutationObserver(() => {
      if (destroyed) return;
      if (layer.parentNode !== viewport) viewport.append(layer);
      observeChildren();
      measure();
    }) : undefined;
  mutations?.observe(viewport, { childList: true });

  applyOptions();
  render();

  const controller: OverlayScrollbar = {
    update: measure,
    setOptions(next) {
      options = { ...next };
      if (!viewport.id && options.label) viewport.id = `tano-scroll-${++ids}`;
      applyOptions();
      render();
    },
    destroy() {
      if (destroyed) return;
      finish();
      destroyed = true;
      controllers.delete(viewport);
      if (idle !== undefined) window.clearTimeout(idle);
      resize.disconnect();
      mutations?.disconnect();
      viewport.removeEventListener('pointerenter', enter);
      viewport.removeEventListener('pointerleave', leave);
      viewport.removeEventListener('scroll', onScroll);
      viewport.removeEventListener('scrollend', onScrollEnd);
      window.removeEventListener('blur', blur);
      viewport.classList.remove(VIEWPORT_CLASS);
      if (restorePosition !== undefined) viewport.style.position = restorePosition;
      layer.remove();
    },
  };
  controllers.set(viewport, controller);
  return controller;
}

/* ---- Automatic adoption ------------------------------------------------- */

/** Surfaces whose scroll areas get the mini variant. */
const MINI_SELECTOR = [
  '[data-surface-role="popover"]', '[role="menu"]', '[role="listbox"]', '.dropdown',
  '.compact-action-menu', '.field-menu', '.app-tooltip', '.data-cell-popover', '.assistant-popover',
].join(', ');

/**
 * Variant of an adopted element: data-scrollbar on the element (or an
 * ancestor for "mini" / "standard" / "none"), else the inherited CSS custom
 * property --tano-scrollbar (so stylesheets can mark strips and popovers).
 * Axis values ("x" / "y") only count on the element itself.
 */
function variant(element: HTMLElement, style: CSSStyleDeclaration) {
  const own = element.dataset.scrollbar;
  if (own) return own;
  const inherited = element.parentElement?.closest<HTMLElement>('[data-scrollbar]')?.dataset.scrollbar;
  if (inherited && inherited !== 'x' && inherited !== 'y') return inherited;
  return style.getPropertyValue('--tano-scrollbar').trim() || undefined;
}

function adoptable(element: HTMLElement, window: Window) {
  if (element === element.ownerDocument.body || element === element.ownerDocument.documentElement) return false;
  // Editable content must never receive foreign nodes; textareas cannot hold
  // children. Both keep the thin native scrollbar (see scrollbars.css).
  if (element.isContentEditable || element.closest('[contenteditable]') || element.matches('textarea, input, select, iframe')) return false;
  if (element.closest(`.${LAYER_CLASS}`)) return false;
  const style = window.getComputedStyle(element);
  if (style.display === 'inline' || style.display === 'contents') return false;
  return /(auto|scroll)/.test(style.overflowY) || /(auto|scroll)/.test(style.overflowX);
}

function optionsFor(element: HTMLElement, window: Window): OverlayScrollbarOptions | undefined {
  const style = window.getComputedStyle(element);
  const value = variant(element, style);
  if (value === 'none') return undefined;
  const y = /(auto|scroll)/.test(style.overflowY), x = /(auto|scroll)/.test(style.overflowX);
  const axis: ScrollbarAxis = value === 'x' || value === 'y' ? value : y && x ? 'both' : y ? 'y' : 'x';
  const mini = value === 'mini' || (value !== 'standard' && !!element.closest(MINI_SELECTOR));
  return { axis, size: mini ? 'mini' : 'standard' };
}

const installations = new WeakMap<Document, () => void>();

export function installOverlayScrollbars(root: Document = document): () => void {
  const installed = installations.get(root);
  if (installed) return installed;
  const window = ownerWindow(root);
  if (typeof window.ResizeObserver !== 'function') return () => {};
  // Overflow styles rarely change; the cache is dropped on every sweep.
  let checked = new WeakMap<HTMLElement, boolean>();
  const adopted = new Map<HTMLElement, { controller: OverlayScrollbar; key: string }>();
  let swept = 0;

  const sweep = () => {
    checked = new WeakMap();
    for (const [element, entry] of adopted) {
      if (element.isConnected) continue;
      entry.controller.destroy();
      adopted.delete(element);
    }
  };

  const adopt = (element: HTMLElement) => {
    const entry = adopted.get(element);
    // Explicitly managed viewports already know their axis and label.
    if (!entry && controllers.has(element)) return;
    let ok = checked.get(element);
    if (ok === undefined) { ok = adoptable(element, window); checked.set(element, ok); }
    if (!ok) return;
    const options = optionsFor(element, window);
    const key = JSON.stringify(options ?? null);
    if (entry && entry.key === key) return;
    if (!options) {
      entry?.controller.destroy();
      adopted.delete(element);
      return;
    }
    if (entry) { entry.controller.setOptions(options); entry.key = key; return; }
    adopted.set(element, { controller: createOverlayScrollbar(element, options), key });
  };

  const adoptChain = (target: EventTarget | null) => {
    const now = Date.now();
    if (now - swept > 2000) { swept = now; sweep(); }
    let element = target instanceof window.Element ? target : null;
    while (element) {
      if (element instanceof window.HTMLElement) adopt(element);
      element = element.parentElement;
    }
  };
  const over = (event: Event) => adoptChain(event.target);
  const scroll = (event: Event) => {
    const target = event.target;
    if (target instanceof window.HTMLElement && !controllers.has(target)) adoptChain(target);
  };

  root.documentElement.toggleAttribute('data-overlay-scrollbars', true);
  root.addEventListener('pointerover', over, { capture: true, passive: true });
  root.addEventListener('scroll', scroll, { capture: true, passive: true });

  const dispose = () => {
    root.removeEventListener('pointerover', over, { capture: true });
    root.removeEventListener('scroll', scroll, { capture: true });
    root.documentElement.removeAttribute('data-overlay-scrollbars');
    for (const { controller } of adopted.values()) controller.destroy();
    adopted.clear();
    installations.delete(root);
  };
  installations.set(root, dispose);
  return dispose;
}
