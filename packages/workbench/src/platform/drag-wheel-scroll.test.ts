// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { isDragWheelGliding, startDragWheelScroll, type DragWheelPayload } from './drag-wheel-scroll';

const listeners = vi.hoisted(() => new Map<string, Set<(event: { payload: DragWheelPayload }) => void>>());

vi.mock('./native-bridge', () => ({
  nativeListen: vi.fn(async (name: string, handler: (event: { payload: DragWheelPayload }) => void) => {
    const group = listeners.get(name) ?? new Set();
    group.add(handler);
    listeners.set(name, group);
    return () => group.delete(handler);
  }),
}));

let frames: FrameRequestCallback[];
let dispose: (() => void) | undefined;

beforeEach(() => {
  frames = [];
  listeners.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  delete (document as Partial<Document>).elementFromPoint;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountSidebarScroller() {
  document.body.innerHTML = `
    <aside class="sidebar">
      <div class="workspace-root-header">放到工作区根目录</div>
      <div class="tree-scroll" style="overflow-y: auto"></div>
    </aside>
  `;
  const scroller = document.querySelector<HTMLElement>('.tree-scroll')!;
  const header = document.querySelector<HTMLElement>('.workspace-root-header')!;
  let top = 0;
  Object.defineProperties(scroller, {
    clientHeight: { get: () => 200 },
    scrollHeight: { get: () => 800 },
    scrollTop: {
      get: () => top,
      set: (val: number) => {
        top = Math.max(0, Math.min(600, val));
      },
    },
  });
  return { scroller, header };
}

it('smoothly glides the sidebar scroller from native wheel events and notifies on settle', async () => {
  const { scroller, header } = mountSidebarScroller();
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => header,
  });
  const onSettle = vi.fn();
  dispose = startDragWheelScroll(document, { dragId: 'drag-1', onSettle });
  await vi.waitFor(() => expect(listeners.get('tano-tab-drag-wheel')?.size).toBe(1));

  for (const handler of listeners.get('tano-tab-drag-wheel')!) {
    handler({ payload: { dragId: 'drag-1', x: 80, y: 40, deltaX: 0, deltaY: 120 } });
  }
  expect(isDragWheelGliding(document)).toBe(true);
  expect(frames.length).toBe(1);

  let now = 1000;
  frames.shift()!(now);
  expect(scroller.scrollTop).toBeGreaterThan(20);
  expect(scroller.scrollTop).toBeLessThan(120);
  expect(onSettle).not.toHaveBeenCalled();

  while (frames.length) {
    now += 16;
    frames.shift()!(now);
  }
  expect(scroller.scrollTop).toBeCloseTo(120, 0);
  expect(isDragWheelGliding(document)).toBe(false);
  expect(onSettle).toHaveBeenCalledExactlyOnceWith({ x: 80, y: 40 });
});

it('clamps overshoot at boundaries so reversing direction responds on the first frame', () => {
  const { scroller } = mountSidebarScroller();
  scroller.scrollTop = 580;
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => scroller,
  });
  dispose = startDragWheelScroll(document);

  scroller.dispatchEvent(
    new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 60, clientY: 120, deltaY: 500 }),
  );
  frames.shift()!(1000);
  expect(scroller.scrollTop).toBeLessThanOrEqual(600);

  // Immediately scrolling back up does not have to burn through 480px of clamped overshoot.
  scroller.dispatchEvent(
    new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 60, clientY: 120, deltaY: -100 }),
  );
  const beforeReverse = scroller.scrollTop;
  frames.shift()!(1016);
  expect(scroller.scrollTop).toBeLessThan(beforeReverse);
});

it('routes vertical wheel events over the tab strip into horizontal strip scrolling', () => {
  document.body.innerHTML = `
    <nav class="desktop-tab-strip">
      <div class="desktop-tab-list" style="overflow-x: auto"></div>
    </nav>
  `;
  const list = document.querySelector<HTMLElement>('.desktop-tab-list')!;
  let left = 0;
  Object.defineProperties(list, {
    clientWidth: { get: () => 300 },
    scrollWidth: { get: () => 700 },
    scrollLeft: {
      get: () => left,
      set: (val: number) => {
        left = Math.max(0, Math.min(400, val));
      },
    },
  });
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => list,
  });
  dispose = startDragWheelScroll(document);

  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    clientX: 120,
    clientY: 18,
    deltaY: 90,
  });
  list.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  let now = 1000;
  while (frames.length) {
    frames.shift()!(now);
    now += 16;
  }
  expect(list.scrollLeft).toBeCloseTo(90, 0);
});
