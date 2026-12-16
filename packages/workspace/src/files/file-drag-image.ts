import { ownerWindow } from '@tano.page/editor/dom-realm';
import { EASE_EXIT, MOTION_DURATION, canAnimate } from '@tano.page/editor/motion';
import { startDragWheelScroll } from '@tano.page/workbench/platform/drag-wheel-scroll';
import { nativeInvoke, nativeListen } from '@tano.page/workbench/platform/native-bridge';
import { TAB_DRAG_IMAGE_INSET, encodeTabDragImage, tabDragImage } from '@tano.page/workbench/tabs/tab-drag-image';

// Dragging a file row out of the tree uses the same card as dragging a tab:
// rounded, hairline ring, soft shadow, icon + label sized to the text. The icon
// SVG decodes asynchronously, so it is warmed on pointerdown and dragstart can
// paint the finished bitmap synchronously.
const CARD_HEIGHT = 34;
const icons = new Map<string, HTMLImageElement>();
let lastKey: string | undefined;

function iconSvg(row: HTMLElement) {
  return row.querySelector<SVGElement>('.tree-icon svg:not(.tree-chevron)');
}

function iconKey(svg: SVGElement) {
  const copy = svg.cloneNode(true) as SVGElement;
  copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  copy.style.color = ownerWindow(svg).getComputedStyle(svg).color;
  return new XMLSerializer().serializeToString(copy);
}

/** Decode the row's icon ahead of dragstart. Safe to call on every pointerdown. */
export function warmFileDragIcon(row: HTMLElement) {
  const svg = iconSvg(row);
  if (!svg) { lastKey = undefined; return; }
  const key = lastKey = iconKey(svg);
  if (icons.has(key)) return;
  if (icons.size > 64) icons.clear();
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(key)}`;
  icons.set(key, image);
}

/** Starts the page-drawn card that follows the pointer and returns a transparent
 * native drag image (plus hot spot) to hand to `setDragImage`.
 *
 * The OS drag image is translucent, cannot be animated and vanishes the instant the
 * button is released, so any replacement shown at release visibly pops. Drawing the
 * card in the page for the whole drag lets the release fade start from the very same
 * pixels.
 *
 * The page card can only move on `drag`/`dragover`, which WebView2 delivers sparsely
 * during the Windows OLE drag loop, so it stutters. With `native` (Windows desktop),
 * the tab drag's host overlay draws the card instead: `tab_drag_release` polls the
 * system cursor on a host thread, so the card tracks the pointer at display rate and
 * is not clipped at the window edge. The page card stays hidden underneath, follows
 * the host's positions, and only shows for the release fade. */
export function fileDragImage(row: HTMLElement, label: string, pointer: { x: number; y: number },
  native?: FileDragNative, callbacks?: FileDragCallbacks) {
  const win = ownerWindow(row);
  const doc = row.ownerDocument;
  const scale = win.devicePixelRatio || 1;
  const svg = iconSvg(row);
  const key = svg ? iconKey(svg) : lastKey;
  const measure = doc.createElement('canvas').getContext('2d');
  if (measure) measure.font = `400 13px ${win.getComputedStyle(row).fontFamily}`;
  const textWidth = measure?.measureText(label).width ?? label.length * 13;
  // 16px padding + 15px icon + 9px gap + text + 16px padding
  const width = Math.min(280, Math.max(120, Math.ceil(16 + 15 + 9 + textWidth + 16)));
  const canvas = tabDragImage(row, label, scale, {
    width, height: CARD_HEIGHT, iconImage: key ? icons.get(key) : undefined, noIcon: true,
  });
  if (!canvas) return;
  const rect = row.getBoundingClientRect();
  const { x: insetX, y: insetY } = TAB_DRAG_IMAGE_INSET;
  // Keep the cursor near the card's left edge, vertically centred on the row grab point.
  const grabX = Math.min(Math.max(pointer.x - rect.left, 12), width - 12);
  const hot = { x: insetX + grabX, y: insetY + CARD_HEIGHT / 2 };
  startCard(doc, canvas, scale, hot, pointer, native, callbacks);
  // Fully transparent native image: the page card is the only visible one.
  const blank = doc.createElement('canvas');
  blank.width = blank.height = 1;
  blank.style.cssText = 'position:fixed;left:-10000px;top:-10000px;width:1px;height:1px;pointer-events:none;';
  blank.setAttribute('aria-hidden', 'true');
  doc.body.append(blank);
  win.setTimeout(() => blank.remove(), 0);
  return { canvas: blank, x: 0, y: 0 };
}

/** Native window the drag starts in; `label` is what `tab_drag_release` expects. */
export interface FileDragNative {
  label: string;
  onWheelSettle?: (point: { x: number; y: number }) => void;
}

export interface FileDragCallbacks {
  onWheelSettle?: (point: { x: number; y: number }) => void;
}

// If the host never confirms its overlay, the page card comes back after this.
const OVERLAY_FALLBACK = 500;
const ENCODE_WAIT = 150;
let nativeDragSeq = 0;

let card: { element: HTMLCanvasElement; sync: () => void; detach: () => void } | undefined;

function startCard(doc: Document, source: HTMLCanvasElement, scale: number,
  hot: { x: number; y: number }, pointer: { x: number; y: number },
  native?: FileDragNative, callbacks?: FileDragCallbacks) {
  if (card) { card.detach(); card.element.remove(); card = undefined; }
  // A canvas copy paints synchronously (an <img> from a data URL would decode late).
  const element = doc.createElement('canvas');
  element.width = source.width;
  element.height = source.height;
  element.getContext('2d')?.drawImage(source, 0, 0);
  element.setAttribute('aria-hidden', 'true');
  element.style.cssText = `position:fixed;left:0;top:0;width:${source.width / scale}px;height:${source.height / scale}px;` +
    'pointer-events:none;z-index:2147483000;transform-origin:30% 50%;will-change:translate;';
  let lastX = pointer.x;
  let lastY = pointer.y;
  let pageVisible = !native;
  const dragId = native ? `file-drag-${++nativeDragSeq}` : undefined;
  const sync = () => { element.style.translate = `${lastX - hot.x}px ${lastY - hot.y}px`; };
  const place = (x: number, y: number) => {
    lastX = x;
    lastY = y;
    if (pageVisible) sync();
  };
  sync();
  doc.body.append(element);
  const win = ownerWindow(doc.body);
  // `drag` fires on the source for the whole gesture; (0, 0) marks the final or
  // out-of-window event in some engines and must not yank the card to the corner.
  const move = (event: DragEvent) => {
    if (event.clientX || event.clientY) place(event.clientX, event.clientY);
  };
  const end = () => settleFileDragCard();
  let stopNative = () => {};
  const stopWheel = startDragWheelScroll(doc, {
    dragId,
    onSettle: callbacks?.onWheelSettle ?? native?.onWheelSettle,
  });
  win.addEventListener('drag', move as EventListener, true);
  win.addEventListener('dragover', move as EventListener, true);
  win.addEventListener('dragend', end, true);
  const current = {
    element,
    sync,
    detach: () => {
      win.removeEventListener('drag', move as EventListener, true);
      win.removeEventListener('dragover', move as EventListener, true);
      win.removeEventListener('dragend', end, true);
      stopWheel();
      stopNative();
    },
  };
  card = current;
  if (native && dragId) {
    stopNative = startNativeOverlay(current, dragId, source, scale, hot, place, () => {
      pageVisible = true;
      sync();
      element.style.opacity = '';
    }, native, win);
  }
}

/** Hands the card to the host overlay used by tab drags. Returns a cleanup for the
 * page-side listeners; the host overlay itself ends when the mouse button is released. */
function startNativeOverlay(current: NonNullable<typeof card>, dragId: string, source: HTMLCanvasElement,
  scale: number, hot: { x: number; y: number }, place: (x: number, y: number) => void,
  showPage: () => void, native: FileDragNative, win: Window) {
  const { element } = current;
  let active = true;
  const unlisten: Array<() => void> = [];
  const listen = <T>(event: string, handler: (payload: T) => void) => {
    void nativeListen<T>(event, ({ payload }) => { if (active) handler(payload); })
      .then((off) => { if (active) unlisten.push(off); else off(); })
      .catch(() => {});
  };
  // One renderer at a time: hide the page card right away rather than show two
  // copies that drift apart, and bring it back if the overlay never shows up.
  element.style.opacity = '0';
  let fallback: number | undefined = win.setTimeout(showPage, OVERLAY_FALLBACK);
  listen<{ dragId: string; x: number; y: number }>('tano-tab-drag-position', (payload) => {
    if (payload.dragId !== dragId) return;
    place(payload.x, payload.y);
  });
  listen<{ dragId: string }>('tano-tab-drag-overlay-ready', (payload) => {
    if (payload.dragId !== dragId) return;
    win.clearTimeout(fallback);
    fallback = undefined;
  });
  void (async () => {
    // The icon was warmed on pointerdown, so this normally resolves at once.
    const rgba = await Promise.race([
      encodeTabDragImage(source),
      new Promise<undefined>((resolve) => win.setTimeout(resolve, ENCODE_WAIT)),
    ]);
    if (!active || card !== current) return;
    if (!rgba) {
      win.clearTimeout(fallback);
      fallback = undefined;
      showPage();
      return;
    }
    try {
      await nativeInvoke('tab_drag_release', {
        preview: {
          width: source.width,
          height: source.height,
          rgba,
          grabX: Math.round(hot.x * scale),
          grabY: Math.round(hot.y * scale),
        },
        dragId,
        windowLabel: native.label,
      });
    } catch {
      if (card === current) { win.clearTimeout(fallback); fallback = undefined; showPage(); }
      return;
    }
    // The host saw the button go up and removed its overlay. The WebView may never
    // dispatch dragend for a release outside its window, so land the card here too.
    if (card === current) settleFileDragCard();
  })();
  return () => {
    active = false;
    if (fallback !== undefined) win.clearTimeout(fallback);
    for (const off of unlisten.splice(0)) off();
  };
}

/** Fade the card out where the pointer was released. Safe to call repeatedly: only the first call acts. */
export function settleFileDragCard() {
  const current = card;
  if (!current) return;
  card = undefined;
  const { element, sync, detach } = current;
  detach(); // stop following the pointer, keep the element for the fade
  sync();
  const removeCard = () => element.remove();
  if (!canAnimate(element)) {
    removeCard();
    return;
  }
  // Fade in place; the tree's own motion moves the row into its slot.
  const animation = element.animate([
    { scale: '1', opacity: 1 },
    { scale: '0.96', opacity: 0 },
  ], { duration: MOTION_DURATION.exit + 40, easing: EASE_EXIT, fill: 'forwards' });
  animation.onfinish = removeCard;
  animation.oncancel = removeCard;
}
