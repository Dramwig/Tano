import { ownerWindow } from './dom-realm';

import { isElement } from './dom-realm';
/* Shared interaction motion for every Tano surface.
 *
 * Springs are pre-sampled into CSS `linear()` curves so CSS transitions, WAAPI
 * and motion/mini all share one feel. The same strings are published as CSS
 * custom properties in workbench `interaction-motion.css`; keep them in sync.
 *
 *   smooth  critically damped, no overshoot   — layout moves, closing panels
 *   snappy  ~4% overshoot                     — panels, dialogs, selections
 *   bouncy  ~12% overshoot                    — press release, switches, pops
 */
export const SPRING_SMOOTH = 'linear(0, 0.052, 0.165, 0.297, 0.426, 0.541, 0.64, 0.721, 0.786, 0.837, 0.877, 0.908, 0.931, 0.949, 0.962, 0.972, 0.98, 0.985, 0.989, 0.992, 0.994, 0.996, 1)';
export const SPRING_SNAPPY = 'linear(0, 0.023, 0.084, 0.168, 0.266, 0.368, 0.471, 0.567, 0.656, 0.736, 0.804, 0.863, 0.91, 0.949, 0.979, 1.001, 1.017, 1.028, 1.035, 1.038, 1.038, 1.037, 1.034, 1.031, 1.027, 1.023, 1.019, 1.016, 1.012, 1.009, 1.007, 1.005, 1)';
export const SPRING_BOUNCY = 'linear(0, 0.026, 0.094, 0.191, 0.305, 0.428, 0.55, 0.667, 0.773, 0.866, 0.945, 1.008, 1.056, 1.09, 1.112, 1.124, 1.126, 1.122, 1.113, 1.1, 1.086, 1.07, 1.055, 1.04, 1.027, 1.015, 1.006, 0.998, 0.992, 0.988, 0.986, 0.984, 0.984, 0.985, 0.986, 0.988, 0.989, 0.991, 0.993, 0.995, 1)';
/** Fallbacks for engines without `linear()` easing. */
const FALLBACK = {
  smooth: 'cubic-bezier(0.22, 1, 0.36, 1)',
  snappy: 'cubic-bezier(0.34, 1.32, 0.64, 1)',
  bouncy: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
} as const;
/** Quick, decisive exits. Things leave faster than they arrive. */
export const EASE_EXIT = 'cubic-bezier(0.4, 0, 0.7, 0.2)';
export const EASE_PRESS = 'cubic-bezier(0.2, 0, 0, 1)';

export const MOTION_DURATION = {
  press: 110,
  exit: 150,
  smooth: 320,
  snappy: 380,
  bouncy: 520,
} as const;

export type SpringKind = keyof typeof FALLBACK;
let linearSupported: boolean | undefined;
export function spring(kind: SpringKind): string {
  linearSupported ??= typeof CSS !== 'undefined' && typeof CSS.supports === 'function' &&
    CSS.supports('transition-timing-function', 'linear(0, 1)');
  if (!linearSupported) return FALLBACK[kind];
  return kind === 'smooth' ? SPRING_SMOOTH : kind === 'snappy' ? SPRING_SNAPPY : SPRING_BOUNCY;
}

/** The same springs as easing functions, for motion/mini (`ease:`), which
 * converts functions to native `linear()` curves itself. */
const SPRING_PHYSICS: Record<SpringKind, [damping: number, omega: number, settle: number]> = {
  smooth: [1, 26, 0.307],
  snappy: [0.72, 26, 0.282],
  bouncy: [0.55, 28, 0.339],
};
export function springEasing(kind: SpringKind): (progress: number) => number {
  const [zeta, omega, settle] = SPRING_PHYSICS[kind];
  return progress => {
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    const t = progress * settle;
    if (zeta >= 1) return 1 - Math.exp(-omega * t) * (1 + omega * t);
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * omega * t) * (Math.cos(damped * t) + (zeta * omega / damped) * Math.sin(damped * t));
  };
}

let reducedQuery: MediaQueryList | undefined;
export function reducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  reducedQuery ??= window.matchMedia('(prefers-reduced-motion: reduce)');
  return reducedQuery.matches || document.documentElement.dataset.motion === 'reduced';
}
export function canAnimate(element: Element | null | undefined): element is HTMLElement {
  return !!element && typeof (element as HTMLElement).animate === 'function' && !reducedMotion();
}
export function reducedEditorMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  reducedQuery ??= window.matchMedia('(prefers-reduced-motion: reduce)');
  return reducedQuery.matches || document.documentElement.dataset.editorMotion === 'reduced';
}
export function canAnimateEditor(element: Element | null | undefined): element is HTMLElement {
  return !!element && typeof (element as HTMLElement).animate === 'function' && !reducedEditorMotion();
}

/* ------------------------------------------------------------------------ */
/* Press feedback                                                            */
/* ------------------------------------------------------------------------ */

const PRESSABLE = [
  'button', 'summary', '[role="button"]', '[role="tab"]', '[role="radio"]', '[role="checkbox"]',
  'a.primary-button', 'a.secondary-button', 'a.button', '[data-press]',
].join(', ');
/* Rows, menus and draggable chrome keep a flat highlight: scaling a full-width
   row or a drag source reads as jitter, not feedback. */
const NOT_PRESSABLE = [
  '[data-no-press]', '[role="menuitem"]', '[role="menuitemradio"]', '[role="menuitemcheckbox"]',
  '[role="option"]', '[role="treeitem"]', '[role="switch"]', '[draggable="true"]', '.desktop-tab',
  '.tano-table-grip', '.block-handle', '.tano-block-handle', '.sidebar-resize-handle',
  '[contenteditable="true"] *:not([contenteditable="false"] *, [contenteditable="false"])',
].join(', ');
/** Triggers whose geometry anchors a popup: never leave them scaled. */
const ANCHOR = '[aria-haspopup]:not([aria-haspopup="false"]), [aria-expanded], [aria-controls]';

type Pressed = { element: HTMLElement; scale: number; hover: number; at: number; animation?: Animation };
const animations = new WeakMap<HTMLElement, Animation>();

function pressSurface(control: HTMLElement): HTMLElement {
  return control.hasAttribute('data-press-parent') ? control.parentElement ?? control : control;
}

function currentScale(element: HTMLElement): number {
    const window = ownerWindow(element);
    const getComputedStyle = (element: Element, pseudo?: string | null) => window.getComputedStyle(element, pseudo);

  const value = getComputedStyle(element).scale;
  if (!value || value === 'none') return 1;
  return parseFloat(value) || 1;
}

function scaleTo(element: HTMLElement, to: number, duration: number, easing: string) {
  const surface = pressSurface(element);
  const from = currentScale(surface);
  const running = animations.get(element);
  running?.cancel();
  if (!running && Math.abs(from - to) < 0.0005 && to === 1) return;
  const animation = surface.animate([{ scale: String(from) }, { scale: String(to) }], { duration, easing, fill: 'forwards' });
  animations.set(element, animation);
  animation.onfinish = () => {
    if (animations.get(element) !== animation) return;
    if (to === 1) { animation.cancel(); animations.delete(element); }
  };
}

function settle(element: HTMLElement) {
  animations.get(element)?.cancel();
  animations.delete(element);
}

function pressTarget(event: Event): HTMLElement | null {
  const origin = isElement(event.target) ? event.target : null;
  const element = origin?.closest<HTMLElement>(PRESSABLE);
  if (!element || element.matches(NOT_PRESSABLE)) return null;
  if ((element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true') return null;
  if (element.closest('[data-no-press], [inert]')) return null;
  return element;
}

/** ~5px of depth for every size: icons sink ~10%; wide call-to-action
 * buttons still sink at least 2.5% so the press is clearly visible. */
function depth(rect: DOMRect) {
  const longest = Math.max(rect.width, rect.height);
  if (!longest) return 1;
  return 1 - Math.min(0.1, Math.max(0.025, 5 / longest));
}
/** Only standalone, button-shaped controls lift on hover. */
function hoverLift(element: HTMLElement, rect: DOMRect) {
    const window = ownerWindow(element);
    const getComputedStyle = (element: Element, pseudo?: string | null) => window.getComputedStyle(element, pseudo);

  if (element.matches(ANCHOR)) return 1;
  // Full-width form buttons (login, checkout) lift too; long list rows don't.
  if (rect.width < 64 || rect.height < 28 || rect.width > 720 || rect.height > 72) return 1;
  if (element.matches('[role="tab"], [role="radio"], summary, [aria-pressed], [aria-selected]')) return 1;
  const style = getComputedStyle(element);
  const filled = style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent';
  const bordered = parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none';
  if (!filled && !bordered) return 1;
  return 1 + Math.min(0.025, Math.max(0.01, 2 / rect.width));
}

const installations = new WeakMap<Document, () => void>();
/** Installs delegated, compositor-only press and hover springs. Uses the
 * individual `scale` property, so existing `transform`s are preserved. */
export function installInteractionMotion(root: Document = document): () => void {
  const installed = installations.get(root);
  if (installed) return installed;
  const window = ownerWindow(root);
  // Core and the cloud shell may both ship this module; one listener set wins.
  const owner = window as { __tanoInteractionMotion?: () => void };
  if (owner.__tanoInteractionMotion) return owner.__tanoInteractionMotion;
  if (typeof window === 'undefined' || typeof HTMLElement.prototype.animate !== 'function') return () => {};
  let pressed: Pressed | undefined;
  let hovered: HTMLElement | undefined;

  const release = (commit: boolean) => {
    const current = pressed;
    pressed = undefined;
    if (!current) return;
    const { element } = current;
    if (!element.isConnected || reducedMotion()) { settle(element); return; }
    const target = hovered === element ? current.hover : 1;
    if (commit && element.matches(ANCHOR)) {
      // Popups measure their trigger on click. A short settle keeps the
      // anchored menu aligned while still reading as a release.
      scaleTo(element, 1, 120, spring('smooth'));
      return;
    }
    const held = performance.now() - current.at;
    if (held < MOTION_DURATION.press + 30) {
      // A quick click releases before the press has landed. Finish the dip
      // first, then spring back, so every tap reads as a press.
      const surface = pressSurface(element);
      const from = currentScale(surface);
      animations.get(element)?.cancel();
      const animation = surface.animate([
        { scale: String(from), easing: EASE_PRESS },
        { scale: String(current.scale), offset: 0.18, easing: spring('bouncy') },
        { scale: String(target) },
      ], { duration: MOTION_DURATION.bouncy + 80, fill: 'forwards' });
      animations.set(element, animation);
      animation.onfinish = () => {
        if (animations.get(element) !== animation || target !== 1) return;
        animation.cancel(); animations.delete(element);
      };
      return;
    }
    scaleTo(element, target, MOTION_DURATION.bouncy, spring('bouncy'));
  };

  const down = (event: PointerEvent) => {
    if (event.button !== 0 || reducedMotion()) return;
    const element = pressTarget(event);
    if (!element) return;
    const rect = element.getBoundingClientRect();
    pressed = { element, scale: depth(rect), hover: hoverLift(element, rect), at: performance.now() };
    scaleTo(element, pressed.scale, MOTION_DURATION.press, EASE_PRESS);
  };
  const up = () => release(true);
  const cancel = () => release(false);
  const over = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || reducedMotion()) return;
    const element = pressTarget(event);
    if (element === hovered) return;
    const previous = hovered;
    hovered = element ?? undefined;
    if (previous && previous !== pressed?.element && animations.has(previous))
      scaleTo(previous, 1, MOTION_DURATION.snappy, spring('snappy'));
    if (!element || element === pressed?.element) return;
    const lift = hoverLift(element, element.getBoundingClientRect());
    if (lift !== 1) scaleTo(element, lift, MOTION_DURATION.bouncy, spring('bouncy'));
  };
  const leaveWindow = (event: PointerEvent) => {
    if (event.relatedTarget) return;
    if (hovered && hovered !== pressed?.element && animations.has(hovered)) scaleTo(hovered, 1, MOTION_DURATION.snappy, spring('snappy'));
    hovered = undefined;
  };
  const key = (event: KeyboardEvent) => {
    if (event.repeat || (event.key !== 'Enter' && event.key !== ' ') || reducedMotion()) return;
    const element = pressTarget(event);
    if (!element || element.matches(ANCHOR) || !element.matches('button, summary, [role="button"], [role="tab"], [role="radio"]')) return;
    const rect = element.getBoundingClientRect();
    const scale = depth(rect);
    animations.get(element)?.cancel();
    const animation = pressSurface(element).animate(
      [{ scale: '1' }, { scale: String(scale), offset: 0.22 }, { scale: '1' }],
      { duration: MOTION_DURATION.bouncy, easing: 'ease-out' },
    );
    animations.set(element, animation);
    animation.onfinish = () => { if (animations.get(element) === animation) animations.delete(element); };
  };
  const drag = () => { if (pressed) { settle(pressed.element); pressed = undefined; } };

  const options = { capture: true, passive: true } as const;
  root.addEventListener('pointerdown', down, options);
  root.addEventListener('pointerup', up, options);
  root.addEventListener('pointercancel', cancel, options);
  root.addEventListener('pointerover', over, options);
  root.addEventListener('pointerout', leaveWindow, options);
  root.addEventListener('keydown', key, options);
  root.addEventListener('dragstart', drag, options);
  const dispose = () => {
    root.removeEventListener('pointerdown', down, options);
    root.removeEventListener('pointerup', up, options);
    root.removeEventListener('pointercancel', cancel, options);
    root.removeEventListener('pointerover', over, options);
    root.removeEventListener('pointerout', leaveWindow, options);
    root.removeEventListener('keydown', key, options);
    root.removeEventListener('dragstart', drag, options);
    installations.delete(root);
    if (owner.__tanoInteractionMotion === dispose) delete owner.__tanoInteractionMotion;
  };
  installations.set(root, dispose);
  owner.__tanoInteractionMotion = dispose;
  return dispose;
}

/* ------------------------------------------------------------------------ */
/* Reusable list motion: FLIP moves, rise-in entries, ghost exits           */
/* ------------------------------------------------------------------------ */

type Snapshot = { rect: DOMRect; ghost?: HTMLElement };
type GhostExitOptions = {
  scale?: number;
  y?: number;
  strip?: string[];
  cover?: { edge: Edge; delay: number; kind?: SpringKind };
};

/** Ghost a departing element above its old place, then fade/shrink it away. */
export function ghostExit(source: HTMLElement | undefined, rect: DOMRect, host: HTMLElement, options: GhostExitOptions = {}) {
  if (!source || !host.isConnected || !rect.width || !rect.height) return;
  playGhostExit(source.cloneNode(true) as HTMLElement, rect, host, options);
}

/** Takes ownership of a detached clone. Absolute siblings share the host's origin. */
function playGhostExit(ghost: HTMLElement, rect: DOMRect, host: HTMLElement, options: GhostExitOptions, origin?: DOMRect) {
  ghost.removeAttribute('id');
  for (const node of ghost.querySelectorAll('[id]')) node.removeAttribute('id');
  // Identity attributes must not make a ghost look like a live row to queries.
  for (const name of options.strip ?? []) {
    ghost.removeAttribute(name);
    for (const node of ghost.querySelectorAll(`[${name}]`)) node.removeAttribute(name);
  }
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  ghost.dataset.motionGhost = '';
  Object.assign(ghost.style, {
    position: 'absolute', left: '0px', top: '0px', width: `${rect.width}px`, height: `${rect.height}px`,
    margin: '0', pointerEvents: 'none', zIndex: '1', boxSizing: 'border-box', translate: 'none', transform: 'none',
  });
  host.append(ghost);
  const placed = origin ?? ghost.getBoundingClientRect();
  ghost.style.left = `${rect.left - placed.left}px`;
  ghost.style.top = `${rect.top - placed.top}px`;

  const animation = ghost.animate([
    { opacity: 1, scale: '1', translate: '0 0', filter: 'blur(0px)' },
    { opacity: 0, scale: String(options.scale ?? 0.96), translate: `0 ${options.y ?? -2}px`, filter: 'blur(1.5px)' },
  ], { duration: 200, easing: EASE_EXIT, fill: 'forwards' });
  if (options.cover) foldClip(ghost, rect.top, options.cover.edge, options.cover.delay, options.cover.kind);
  const remove = () => ghost.remove();
  animation.onfinish = remove;
  animation.oncancel = remove;
  return placed;
}

/* Accordion folding -------------------------------------------------------- */
/* Rows are transparent, so a run that appears/disappears between survivors
 * (a folder's children) must never sit under the rows moving past it. Each
 * row of the run is clipped to everything above the top edge of the first
 * surviving row below it; that row FLIPs with the same spring, duration and
 * delay, so the clip edge rides exactly on it. The default delay gives the
 * fade a head start. Interactive trees move and fade simultaneously. */
export const FOLD_EXIT_DELAY = 130;
/** Viewport-y of a moving edge at the start and end of the move. */
export type Edge = { from: number; to: number };
const foldPolygon = (bottom: number) => `polygon(-50% -9999px, 150% -9999px, 150% ${bottom}px, -50% ${bottom}px)`;
export function foldClip(element: HTMLElement, top: number, edge: Edge, delay = 0, kind: SpringKind = 'snappy') {
  return element.animate([{ clipPath: foldPolygon(edge.from - top) }, { clipPath: foldPolygon(edge.to - top) }],
    { duration: MOTION_DURATION[kind], easing: spring(kind), delay, fill: 'both' });
}

export function riseIn(element: HTMLElement, delay = 0, distance = 6) {
  element.animate([
    { opacity: 0, translate: `0 ${distance}px`, scale: '0.985' },
    { opacity: 1, translate: '0 0', scale: '1' },
  ], { duration: MOTION_DURATION.snappy, easing: spring('snappy'), delay, fill: 'backwards' });
}

/* Staggered entrance ------------------------------------------------------- */
/* A freshly shown panel (a sidebar view, a welcome page) builds itself up:
 * the first visible items rise one after another, the same feel as the mail
 * welcome page (tano-rise-in, spring-smooth, 28ms steps). Only items inside
 * the viewport play, at most `max` of them; an item nested in another picked
 * item moves with its parent. Replaying cancels the previous run on the same
 * elements, so rapid view switches never stack animations. */
const entrances = new WeakMap<HTMLElement, Animation>();
export type StaggerOptions = {
  /** Clip rect for "visible"; defaults to `root`. */
  viewport?: Element;
  /** Safety cap on animated items (default: every visible item). */
  max?: number;
  /** Delay between two items, ms. Shrinks when many items are visible. */
  step?: number;
  /** Longest delay of the last item, ms: a tall panel builds up in the same
   * time as a short one instead of trickling in. */
  spread?: number;
  /** Delay before the first item, ms. */
  delay?: number;
  distance?: number;
  /** Starting scale; pass 1 where siblings are measured during the entrance
   * (scale changes getBoundingClientRect widths). */
  scale?: number;
  /** Matched items taller than this (px) are split into their children, and
   * so on down, while those children stack in a column. Lets a page whose
   * sections are wrapped in component containers still enter row by row
   * instead of as a few tall slabs. Rows laid out side by side (grids,
   * chart bars, inline text) are never split. */
  split?: number;
};

function isColumn(children: HTMLElement[]) {
  let previous: DOMRect | undefined;
  for (const child of children) {
    const rect = child.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    if (previous) return rect.top >= previous.bottom - 1;
    previous = rect;
  }
  return false;
}

/** The user's 「页面入场动画」 switch (html[data-entrance-motion="off"]).
 * Auxiliary windows share the main window's JS, so the main document counts. */
export function entranceMotionOff(element?: Element): boolean {
  const off = (doc: Document | null | undefined) => doc?.documentElement?.dataset.entranceMotion === 'off';
  return off(element?.ownerDocument) || (typeof document !== 'undefined' && off(document));
}

export function staggerIn(root: Element | null | undefined, selector: string, options: StaggerOptions = {}): HTMLElement[] {
  if (!root || !canAnimate(root) || entranceMotionOff(root) || !root.getClientRects().length) return [];
  const max = options.max ?? 80;
  const box = (options.viewport ?? root).getBoundingClientRect();
  // A tall page inside a scroller: only what fits in the window can be seen.
  const innerHeight = ownerWindow(root).innerHeight || Infinity;
  const view = { top: Math.max(box.top, 0), bottom: Math.min(box.bottom, innerHeight) };
  const picked: HTMLElement[] = [];
  let done = false;
  const visit = (element: HTMLElement) => {
    if (done || picked.length >= max) { done = true; return; }
    if (element.closest('[data-motion-ghost]') || picked.some(parent => parent.contains(element))) return;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom < view.top) return;
    // Document order follows the visual order in a column: nothing below
    // the fold is worth measuring.
    if (rect.top > view.bottom) { done = true; return; }
    if (options.split && rect.height > options.split) {
      const children = [...element.children].filter((child): child is HTMLElement =>
        typeof (child as HTMLElement).animate === 'function' && child.getClientRects().length > 0);
      // A lone child is just another wrapper: look inside it.
      if (children.length === 1 || (children.length > 1 && isColumn(children))) { children.forEach(visit); return; }
    }
    picked.push(element);
  };
  const candidates = root.matches(selector) ? [root as HTMLElement] : root.querySelectorAll<HTMLElement>(selector);
  for (const element of candidates) {
    if (done) break;
    visit(element);
  }
  const step = Math.min(options.step ?? 28, (options.spread ?? 360) / Math.max(1, picked.length - 1));
  const scale = options.scale ?? 0.985;
  const from: Keyframe = { opacity: 0, translate: `0 ${options.distance ?? 6}px` };
  const to: Keyframe = { opacity: 1, translate: '0 0' };
  if (scale !== 1) {
    from.scale = String(scale);
    to.scale = '1';
  }
  picked.forEach((element, index) => {
    entrances.get(element)?.cancel();
    const animation = element.animate([from, to], {
      duration: MOTION_DURATION.snappy,
      easing: spring('smooth'),
      delay: (options.delay ?? 0) + index * step,
      fill: 'backwards',
    });
    entrances.set(element, animation);
    const settle = () => { if (entrances.get(element) === animation) entrances.delete(element); };
    animation.addEventListener('finish', settle);
    animation.addEventListener('cancel', settle);
  });
  return picked;
}

const flips = new WeakMap<HTMLElement, Animation>();

export function settleFlip(element: HTMLElement) {
  flips.get(element)?.cancel();
  flips.delete(element);
}

export function flipFrom(
  element: HTMLElement,
  from: DOMRect,
  to?: DOMRect,
  delay = 0,
  kind: SpringKind = 'snappy',
) {
  if (!to) settleFlip(element);
  const target = to ?? element.getBoundingClientRect();
  settleFlip(element);
  const dx = from.left - target.left, dy = from.top - target.top;
  if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
  const animation = element.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }],
    { duration: MOTION_DURATION[kind], easing: spring(kind), delay, fill: 'backwards' });
  flips.set(element, animation);
  const clear = () => { if (flips.get(element) === animation) flips.delete(element); };
  animation.onfinish = clear;
  animation.oncancel = clear;
}

/* Height motion ------------------------------------------------------------ */
/* Layout-driven: the element's own height animates, so everything after it in
 * the flow (sibling rows, the document body) glides along with no FLIP and no
 * overlap. Content is clipped only while a height animation runs. */
const resizing = new WeakMap<HTMLElement, Animation>();
function clipWhile(element: HTMLElement, animation: Animation, clip: boolean) {
  const previous = element.style.overflow;
  if (clip) element.style.overflow = 'clip';
  resizing.set(element, animation);
  const settle = () => {
    if (resizing.get(element) === animation) resizing.delete(element);
    if (clip && element.style.overflow === 'clip') element.style.overflow = previous;
  };
  animation.addEventListener('finish', settle);
  animation.addEventListener('cancel', settle);
}
/** Cancel a running height animation so the natural layout can be measured. */
export function settleHeight(element: HTMLElement) {
  resizing.get(element)?.cancel();
}
/** Animate `height` between two measured pixel sizes. Interruptible: call
 * `settleHeight` first, measure, then pass the visual height as `from`. */
export function resizeHeight(element: HTMLElement, from: number, to: number, options: { kind?: SpringKind; clip?: boolean } = {}) {
  if (!canAnimate(element) || Math.abs(from - to) < 0.5) return;
  const kind = options.kind ?? 'snappy';
  const animation = element.animate([{ height: `${from}px` }, { height: `${to}px` }],
    { duration: MOTION_DURATION[kind], easing: spring(kind) });
  clipWhile(element, animation, options.clip !== false);
  return animation;
}
/** Enter/leave a block row (or the whole panel) by growing from / shrinking
 * to nothing, padding and margin included. `done` runs when finished. */
export function collapseElement(element: HTMLElement, enter: boolean, done: () => void) {
    const window = ownerWindow(element);
    const getComputedStyle = (element: Element, pseudo?: string | null) => window.getComputedStyle(element, pseudo);

  if (!canAnimate(element) || !element.getClientRects().length) { done(); return; }
  const style = getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  const borderBox = style.boxSizing === 'border-box';
  const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
  const full = {
    height: `${borderBox ? rect.height : Math.max(0, rect.height - padding)}px`,
    paddingTop: style.paddingTop, paddingBottom: style.paddingBottom,
    marginTop: style.marginTop, marginBottom: style.marginBottom, opacity: 1,
    // A `min-height` (CSS or inline, e.g. an editing row) would stop the row
    // shrinking and make it snap away at the end.
    minHeight: '0px',
  };
  const none = { minHeight: '0px', height: '0px', paddingTop: '0px', paddingBottom: '0px', marginTop: '0px', marginBottom: '0px', opacity: 0 };
  const animation = element.animate(enter ? [none, full] : [full, none], enter
    ? { duration: MOTION_DURATION.smooth + 60, easing: spring('smooth') }
    : { duration: MOTION_DURATION.exit + 90, easing: EASE_EXIT, fill: 'forwards' });
  clipWhile(element, animation, true);
  animation.addEventListener('finish', done);
  animation.addEventListener('cancel', done);
}

function scrollContainer(element: HTMLElement): HTMLElement | undefined {
  const win = ownerWindow(element);
  for (let node = element.parentElement; node && node !== element.ownerDocument.documentElement; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1) {
      const style = win.getComputedStyle(node);
      if (/^(auto|scroll|overlay)$/.test(style.overflowY) || /^(auto|scroll|overlay)$/.test(style.overflowX)) {
        return node;
      }
    }
  }
  return undefined;
}

/** Snapshot keyed children before a render; call the returned `play()` after
 * the DOM has updated. Unchanged keys move with FLIP, new keys rise in and
 * removed keys leave through a ghost. Read-only between calls. */
export function captureList(root: HTMLElement | null | undefined, selector: string, key: (element: HTMLElement) => string | undefined, options: {
  enter?: boolean; exit?: boolean; maxEnter?: number; strip?: string[];
  fold?: boolean; foldExitDelay?: number; slot?: boolean; kind?: SpringKind;
} = {}) {
  if (!root || !canAnimate(root) || !root.getClientRects().length) return () => {};
  const slotMode = !!options.slot;
  const allowExit = options.exit !== false && !slotMode;
  const allowFold = !!options.fold && !slotMode;
  const scroller = scrollContainer(root);
  const scrollLeft = scroller?.scrollLeft ?? 0;
  const scrollTop = scroller?.scrollTop ?? 0;
  const before = new Map<string, Snapshot>();
  // A non-virtual tree can be many screens tall. Only clone rows near the
  // visible scrollport, but keep every rect for the moving clip edges.
  const view = (allowFold && scroller ? scroller : root).getBoundingClientRect();
  for (const element of root.querySelectorAll<HTMLElement>(selector)) {
    if (element.closest('[data-motion-ghost]')) continue;
    const id = key(element);
    if (!id) continue;
    const rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom < view.top - 80 || rect.top > view.bottom + 80) {
      before.set(id, { rect });
      continue;
    }
    before.set(id, { rect, ghost: allowExit ? element : undefined });
  }
  // Clone now: the original node will be detached or reused after the render.
  for (const snapshot of before.values()) if (snapshot.ghost) snapshot.ghost = snapshot.ghost.cloneNode(true) as HTMLElement;
  return () => {
    if (!root.isConnected) return;
    // A new fold or drag slot replaces the old clip edges. Retire the
    // previous exits before measuring so reopened rows never appear twice.
    if (allowFold || slotMode) {
      for (const ghost of root.querySelectorAll(':scope > [data-motion-ghost]')) ghost.remove();
    }
    const seen = new Set<string>();
    let entering = 0;
    const host = root;
    const candidates: { id: string; element: HTMLElement }[] = [];
    for (const element of root.querySelectorAll<HTMLElement>(selector)) {
      if (element.closest('[data-motion-ghost]')) continue;
      const id = key(element);
      if (!id) continue;
      // Settle interrupted FLIPs before reading layout so `after` measures the
      // true destination box in a single pass instead of stacking animations.
      if (before.has(id)) settleFlip(element);
      seen.add(id);
      candidates.push({ id, element });
    }
    const scrollDx = (scroller?.scrollLeft ?? 0) - scrollLeft;
    const scrollDy = (scroller?.scrollTop ?? 0) - scrollTop;
    const next = root.getBoundingClientRect();
    const rows: { id: string; element: HTMLElement; rect: DOMRect }[] = [];
    const after = new Map<string, DOMRect>();
    for (const { id, element } of candidates) {
      const rect = element.getBoundingClientRect();
      rows.push({ id, element, rect });
      after.set(id, rect);
    }
    const near = (rect: DOMRect) => rect.bottom >= next.top - 80 && rect.top <= next.bottom + 80;
    const edgeOf = (id: string | undefined, side: 'top' | 'bottom'): Edge | undefined => {
      const from = id ? before.get(id)?.rect : undefined, to = id ? after.get(id) : undefined;
      return from && to ? { from: from[side] - (side === 'top' || side === 'bottom' ? scrollDy : 0), to: to[side] } : undefined;
    };
    const exitDelay = allowFold && allowExit ? options.foldExitDelay ?? FOLD_EXIT_DELAY : 0;
    const delay = exitDelay > 0 && [...before.keys()].some(id => !seen.has(id)) ? exitDelay : 0;
    // Critically damped `smooth` prevents overshoot collisions when collapsing tall folders.
    const flipKind: SpringKind = options.kind ?? (slotMode || allowFold ? 'smooth' : 'snappy');
    let below: string | undefined;
    const enterEdge = new Map<string, Edge>();
    if (allowFold || slotMode) for (let index = rows.length - 1; index >= 0; index--) {
      const { id } = rows[index];
      if (before.has(id)) below = id;
      else { const edge = edgeOf(below, 'top'); if (edge) enterEdge.set(id, edge); }
    }
    for (const { id, element, rect } of rows) {
      if (!near(rect)) continue;
      const previous = before.get(id);
      if (previous) {
        const adjusted = scrollDx || scrollDy
          ? ({ left: previous.rect.left - scrollDx, top: previous.rect.top - scrollDy } as DOMRect)
          : previous.rect;
        flipFrom(element, adjusted, rect, delay, flipKind);
        continue;
      }
      if (options.enter === false || entering >= (options.maxEnter ?? 24)) continue;
      if (slotMode) {
        // Open the slot with its neighbours: rows are transparent, so a slot shown at
        // full height would sit under the rows still sliding down and read as a pop.
        // Clip it to the top edge of the first surviving row below (same spring as
        // their FLIP); with nothing below, unfold it from its own top.
        entering++;
        const clip = foldClip(element, rect.top, enterEdge.get(id) ?? { from: rect.top, to: rect.bottom }, 0, flipKind);
        flips.set(element, clip);
        clip.onfinish = () => clip.cancel();
        clip.oncancel = () => { if (flips.get(element) === clip) flips.delete(element); };
        element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_DURATION.exit, easing: spring('smooth'), fill: 'backwards' });
        continue;
      }
      const edge = enterEdge.get(id);
      if (!edge) { riseIn(element, Math.min(entering++, 10) * 14, 4); continue; }
      // Expand: uncovered in place by the rows moving down, fading in.
      entering++;
      const clip = foldClip(element, rect.top, edge, delay, flipKind);
      clip.onfinish = () => clip.cancel();
      element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_DURATION.smooth, easing: spring('smooth'), delay, fill: 'backwards' });
    }
    if (!allowExit) return;
    below = undefined;
    // Measure once per fold, after the render. Re-reading after every append
    // would force a synchronous layout for each departing row.
    let origin: DOMRect | undefined;
    const old = [...before];
    for (let index = old.length - 1; index >= 0; index--) {
      const [id, snapshot] = old[index];
      if (seen.has(id)) { below = id; continue; }
      if (!snapshot.ghost) continue;
      const edge = allowFold ? edgeOf(below, 'top') : undefined;
      origin = playGhostExit(snapshot.ghost, snapshot.rect, host, {
        strip: options.strip, cover: edge && { edge, delay, kind: flipKind },
      }, allowFold ? origin : undefined);
    }
  };
}
