// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const animateMock = vi.hoisted(() => vi.fn());
vi.mock('motion/mini', () => ({ animate: animateMock }));

import { vOutlineMotion } from './outline-motion';

type Deferred = { resolve: () => void; cancel: ReturnType<typeof vi.fn>; finished: Promise<void> };

function makeAnimation(): Deferred {
  let resolve!: () => void;
  const finished = new Promise<void>(res => { resolve = res; });
  return { resolve, cancel: vi.fn(), finished };
}

let animations: Deferred[] = [];
let root: HTMLElement;
let surface: HTMLElement;
let controls: HTMLElement;
let outline: HTMLElement;
let surfaceRect: DOMRect;
let controlsRect: DOMRect;
let outlineRect: DOMRect;
let rafQueue: FrameRequestCallback[] = [];

beforeEach(() => {
  animations = [];
  rafQueue = [];
  animateMock.mockReset();
  animateMock.mockImplementation(() => {
    const next = makeAnimation();
    animations.push(next);
    return next;
  });
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());

  root = document.createElement('aside');
  root.className = 'inspector inspector-outline inspector-hover-outline';
  surface = document.createElement('div');
  surface.className = 'inspector-surface';
  (surface as unknown as { animate: unknown }).animate = vi.fn();
  controls = document.createElement('div');
  controls.className = 'outline-controls';
  outline = document.createElement('nav');
  outline.className = 'outline';
  surface.append(controls, outline);
  root.append(surface);
  document.body.append(root);

  surfaceRect = new DOMRect(0, 0, 32, 140);
  controlsRect = new DOMRect(0, 0, 228, 35);
  outlineRect = new DOMRect(0, 0, 228, 420);

  vi.spyOn(surface, 'getBoundingClientRect').mockImplementation(() => surfaceRect);
  vi.spyOn(controls, 'getBoundingClientRect').mockImplementation(() => controlsRect);
  vi.spyOn(outline, 'getBoundingClientRect').mockImplementation(() => outlineRect);
  vi.spyOn(controls, 'getClientRects').mockImplementation(() => [controlsRect] as unknown as DOMRectList);
  vi.spyOn(outline, 'getClientRects').mockImplementation(() => [outlineRect] as unknown as DOMRectList);
});

afterEach(() => {
  vOutlineMotion.beforeUnmount?.(root, {} as never, {} as never, null);
  root.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function flushRaf() {
  const pending = rafQueue.splice(0);
  for (const cb of pending) cb(16);
}

it('locks child width and height and marks data-outline-animating during expand', async () => {
  vOutlineMotion.mounted?.(root, {} as never, {} as never, null);

  // Hover expands card from 32x140 to 230x475.
  surfaceRect = new DOMRect(0, 0, 230, 475);
  root.dispatchEvent(new Event('pointerenter'));
  flushRaf();

  expect(animateMock).toHaveBeenCalledTimes(1);
  expect(root.hasAttribute('data-outline-animating')).toBe(true);
  expect(outline.style.width).toBe('228px');
  expect(outline.style.height).toBe('420px');
  expect(outline.style.flexShrink).toBe('0');
  expect(outline.style.alignSelf).toBe('flex-end');
  expect(controls.style.height).toBe('35px');

  // Finishing restores inline styles and clears the animating flag.
  animations[0]!.resolve();
  await Promise.resolve();
  await Promise.resolve();

  expect(root.hasAttribute('data-outline-animating')).toBe(false);
  expect(outline.style.width).toBe('');
  expect(outline.style.height).toBe('');
  expect(outline.style.flexShrink).toBe('');
  expect(outline.style.alignSelf).toBe('');
});

it('locks child height on height-only transitions such as search filter clear', async () => {
  surfaceRect = new DOMRect(0, 0, 230, 180);
  vOutlineMotion.mounted?.(root, {} as never, {} as never, null);

  surfaceRect = new DOMRect(0, 0, 230, 475);
  outline.append(document.createElement('button'));
  await Promise.resolve();
  flushRaf();

  expect(animateMock).toHaveBeenCalledTimes(1);
  expect(root.hasAttribute('data-outline-animating')).toBe(true);
  expect(outline.style.width).toBe('');
  expect(outline.style.height).toBe('420px');
  expect(outline.style.flexShrink).toBe('0');
});

it('ignores overlay scrollbar DOM insertions while animating', async () => {
  vOutlineMotion.mounted?.(root, {} as never, {} as never, null);

  surfaceRect = new DOMRect(0, 0, 230, 475);
  root.dispatchEvent(new Event('pointerenter'));
  flushRaf();
  expect(animateMock).toHaveBeenCalledTimes(1);

  const layer = document.createElement('div');
  layer.className = 'tano-scrollbars';
  outline.append(layer);
  await Promise.resolve();
  flushRaf();

  expect(animateMock).toHaveBeenCalledTimes(1);
});
