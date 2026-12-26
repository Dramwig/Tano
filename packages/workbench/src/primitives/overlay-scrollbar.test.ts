// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createOverlayScrollbar, deferOverlayScrollbarResizes, installOverlayScrollbars, type OverlayScrollbar } from './overlay-scrollbar';

let host: HTMLElement;
let viewport: HTMLElement;
let bars: OverlayScrollbar | undefined;
let resize: () => void;
const disconnect = vi.fn();
const box = { height: 400, scrollHeight: 2000, top: 300, width: 600, scrollWidth: 600, left: 0 };

beforeEach(() => {
  Object.assign(box, { height: 400, scrollHeight: 2000, top: 300, width: 600, scrollWidth: 600, left: 0 });
  disconnect.mockClear();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect = disconnect;
  });
  host = document.createElement('div');
  viewport = document.createElement('div');
  viewport.append(document.createElement('main'));
  host.append(viewport);
  document.body.append(host);
  Object.defineProperties(viewport, {
    clientHeight: { get: () => box.height },
    scrollHeight: { get: () => box.scrollHeight },
    clientWidth: { get: () => box.width },
    scrollWidth: { get: () => box.scrollWidth },
    scrollTop: { get: () => box.top, set: value => { box.top = Math.max(0, Math.min(value, box.scrollHeight - box.height)); } },
    scrollLeft: { get: () => box.left, set: value => { box.left = Math.max(0, Math.min(value, box.scrollWidth - box.width)); } },
  });
});
afterEach(() => { bars?.destroy(); bars = undefined; host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function mount(options = {}) {
  bars = createOverlayScrollbar(viewport, { label: 'Area', ...options });
  const track = viewport.querySelector<HTMLElement>('.tano-scrollbar[data-axis="y"]')!;
  const thumb = track.querySelector<HTMLElement>('.tano-scrollbar-thumb')!;
  const layer = viewport.querySelector<HTMLElement>(':scope > .tano-scrollbars')!;
  track.getBoundingClientRect = () => new DOMRect(788, 44, 12, box.height);
  const captured = new Set<number>();
  track.setPointerCapture = vi.fn(id => { captured.add(id); });
  track.hasPointerCapture = id => captured.has(id);
  track.releasePointerCapture = vi.fn(id => { captured.delete(id); });
  return { track, thumb, layer };
}
function pointer(target: HTMLElement, type: string, x: number, y: number, pointerId = 1, buttons = 1) {
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId, buttons, button: 0, isPrimary: true });
  target.dispatchEvent(event);
  return event;
}

it('hides the native scrollbar and is invisible at rest', () => {
  const { layer, track } = mount({ label: 'Panel' });
  expect(viewport.classList.contains('tano-scroll-viewport')).toBe(true);
  expect(layer.hasAttribute('data-visible')).toBe(false);
  expect(track.getAttribute('aria-controls')).toBe(viewport.id);
  expect(track.getAttribute('aria-label')).toBe('Panel');
  expect(track.hasAttribute('tabindex')).toBe(false);
});

it('appears on hover and while scrolling, then fades after idling', () => {
  vi.useFakeTimers();
  const { layer, thumb } = mount();
  viewport.dispatchEvent(new PointerEvent('pointerenter'));
  expect(layer.hasAttribute('data-visible')).toBe(true);
  viewport.dispatchEvent(new PointerEvent('pointerleave'));
  expect(layer.hasAttribute('data-visible')).toBe(false);
  viewport.scrollTop = 800;
  viewport.dispatchEvent(new Event('scroll'));
  expect(layer.hasAttribute('data-visible')).toBe(true);
  expect(thumb.style.transform).toBe('translateY(160px)');
  vi.advanceTimersByTime(1000);
  expect(layer.hasAttribute('data-visible')).toBe(false);
});

it('drags with pointer capture far outside the track and stays visible', () => {
  const { track, thumb, layer } = mount();
  expect(thumb.style.height).toBe('80px');
  expect(pointer(thumb, 'pointerdown', 794, 114).defaultPrevented).toBe(true);
  expect(track.classList.contains('is-dragging')).toBe(true);
  expect(layer.hasAttribute('data-visible')).toBe(true);
  pointer(track, 'pointermove', -1200, 194);
  expect(viewport.scrollTop).toBe(700);
  pointer(track, 'pointermove', 2000, 2000);
  expect(viewport.scrollTop).toBe(1600);
  pointer(track, 'pointermove', 794, 300, 2);
  expect(viewport.scrollTop).toBe(1600);
  pointer(track, 'pointerup', 794, 254, 1, 0);
  expect(track.classList.contains('is-dragging')).toBe(false);
  expect(track.releasePointerCapture).toHaveBeenCalledWith(1);
});

it('jumps on track clicks without letting the press reach the content', () => {
  const { track } = mount();
  const reached = vi.fn();
  viewport.addEventListener('pointerdown', reached);
  pointer(track, 'pointerdown', 794, 284);
  expect(viewport.scrollTop).toBe(1000);
  expect(reached).not.toHaveBeenCalled();
  pointer(track, 'pointerup', 794, 284, 1, 0);
});

it('supports keyboard scrolling when focusable', () => {
  const { track } = mount({ focusable: true });
  expect(track.tabIndex).toBe(0);
  for (const [key, expected] of [['Home', 0], ['ArrowDown', 40], ['PageDown', 440], ['End', 1600], ['ArrowUp', 1560]] as const) {
    track.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    expect(viewport.scrollTop).toBe(expected);
  }
});

it('shows only scrollable axes, marks the corner and resizes with content', () => {
  const { track, thumb, layer } = mount({ axis: 'both', size: 'mini' });
  const horizontal = viewport.querySelector<HTMLElement>('.tano-scrollbar[data-axis="x"]')!;
  expect(layer.dataset.size).toBe('mini');
  expect(horizontal.style.display).toBe('none');
  expect(layer.hasAttribute('data-corner')).toBe(false);
  box.scrollWidth = 1200;
  resize();
  expect(horizontal.style.display).toBe('');
  expect(layer.hasAttribute('data-corner')).toBe(true);
  box.height = 200; box.scrollHeight = 4200;
  resize();
  expect(thumb.style.height).toBe('18px');
  expect(track.getAttribute('aria-valuemax')).toBe('4000');
  box.scrollHeight = 200;
  resize();
  expect(track.style.display).toBe('none');
});

it('measures resized scrollbars once at the final size after a captured drag', () => {
  const { layer, track } = mount();
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  const resume = deferOverlayScrollbarResizes(document);
  box.scrollHeight = 3000;
  resize();
  box.scrollHeight = 4000;
  resize();
  expect(layer.style.display).toBe('none');
  expect(track.getAttribute('aria-valuemax')).toBe('1600');
  resume();
  expect(frames).toHaveLength(1);
  frames[0]!(0);
  expect(layer.style.display).toBe('');
  expect(track.getAttribute('aria-valuemax')).toBe('3600');
});

it('follows scrolling in the fallback path and survives children being replaced', async () => {
  const { layer } = mount();
  viewport.scrollTop = 500;
  viewport.dispatchEvent(new Event('scroll'));
  expect(layer.style.transform).toBe('translateY(500px)');
  expect(viewport.style.position).toBe('relative');
  viewport.textContent = 'replaced';
  await Promise.resolve();
  expect(layer.parentNode).toBe(viewport);
});

it('publishes the final scroll-timeline position and keeps a focused track current', () => {
  vi.stubGlobal('CSS', { supports: () => true });
  vi.useFakeTimers();
  const { track, thumb, layer } = mount({ focusable: true });
  expect(layer.hasAttribute('data-driven')).toBe(true);
  expect(track.getAttribute('aria-valuenow')).toBe('300');
  viewport.scrollTop = 500;
  viewport.dispatchEvent(new Event('scroll'));
  viewport.scrollTop = 650;
  viewport.dispatchEvent(new Event('scroll'));
  expect(track.getAttribute('aria-valuenow')).toBe('300');
  expect(thumb.style.transform).toBe('');
  viewport.dispatchEvent(new Event('scrollend'));
  expect(track.getAttribute('aria-valuenow')).toBe('650');
  viewport.scrollTop = 700;
  track.focus();
  expect(track.getAttribute('aria-valuenow')).toBe('700');
  viewport.scrollTop = 800;
  viewport.dispatchEvent(new Event('scroll'));
  expect(track.getAttribute('aria-valuenow')).toBe('800');
  track.blur();
  viewport.scrollTop = 900;
  viewport.dispatchEvent(new Event('scroll'));
  vi.advanceTimersByTime(900);
  expect(track.getAttribute('aria-valuenow')).toBe('900');
  expect(layer.hasAttribute('data-visible')).toBe(false);
});

it('cleans up the layer, observers and viewport class', () => {
  const { thumb, track } = mount();
  pointer(thumb, 'pointerdown', 794, 114);
  bars!.destroy(); bars = undefined;
  expect(track.releasePointerCapture).toHaveBeenCalledWith(1);
  expect(disconnect).toHaveBeenCalled();
  expect(viewport.querySelector('.tano-scrollbars')).toBeNull();
  expect(viewport.classList.contains('tano-scroll-viewport')).toBe(false);
  expect(viewport.style.position).toBe('');
});

it('adopts scroll containers lazily on hover with the mini variant inside menus', () => {
  const dispose = installOverlayScrollbars(document);
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  const list = document.createElement('div');
  list.style.overflowY = 'auto';
  const item = document.createElement('button');
  list.append(item);
  menu.append(list);
  const strip = document.createElement('div');
  strip.style.overflowX = 'auto';
  strip.dataset.scrollbar = 'none';
  const editor = document.createElement('div');
  editor.setAttribute('contenteditable', 'true');
  editor.style.overflowY = 'auto';
  document.body.append(menu, strip, editor);
  expect(document.documentElement.hasAttribute('data-overlay-scrollbars')).toBe(true);
  expect(list.querySelector('.tano-scrollbars')).toBeNull();
  item.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  const layer = list.querySelector<HTMLElement>(':scope > .tano-scrollbars')!;
  expect(layer.dataset.size).toBe('mini');
  expect(list.querySelector('[data-axis="x"]')!.getAttribute('style')).toContain('display: none');
  strip.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
  editor.dispatchEvent(new Event('scroll'));
  expect(strip.querySelector('.tano-scrollbars')).toBeNull();
  expect(editor.querySelector('.tano-scrollbars')).toBeNull();
  dispose();
  expect(list.querySelector('.tano-scrollbars')).toBeNull();
  expect(document.documentElement.hasAttribute('data-overlay-scrollbars')).toBe(false);
  menu.remove(); strip.remove(); editor.remove();
});
