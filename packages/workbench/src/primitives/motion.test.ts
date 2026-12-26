// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { captureList, FOLD_EXIT_DELAY, installInteractionMotion, springEasing } from './motion';

type Call = { element: HTMLElement; frames: Keyframe[]; options: KeyframeAnimationOptions | number };
let calls: Call[] = [];
let dispose: () => void = () => {};
beforeEach(() => {
  calls = [];
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value(this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
    calls.push({ element: this, frames, options });
    return { cancel() {}, onfinish: null } as unknown as Animation;
  } });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 120, bottom: 36, width: 120, height: 36, toJSON() {} } as DOMRect);
  dispose = installInteractionMotion();
});
afterEach(() => {
  dispose(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  document.body.innerHTML = '';
});
const pointer = (type: string, target: Element) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
const scales = (element: Element) => calls.filter(call => call.element === element).map(call => call.frames.at(-1)!.scale);

it('sinks a button by a fixed pixel depth and springs it back on release', () => {
  document.body.innerHTML = '<button type="button"><span>保存</span></button>';
  const button = document.querySelector('button')!;
  pointer('pointerdown', button.firstElementChild!);
  pointer('pointerup', button);
  const [down, up] = scales(button);
  expect(Number(down)).toBeCloseTo(1 - 5 / 120);
  expect(up).toBe('1');
  // A quick tap still dips to the pressed depth before springing back.
  const tap = calls.at(-1)!.frames;
  expect(tap).toHaveLength(3);
  expect(Number(tap[1]!.scale)).toBeCloseTo(1 - 5 / 120);
});
it('scales a compound card for its main control and presses its action independently', () => {
  document.body.innerHTML = '<div><button data-press-parent>应用</button><button>删除</button></div>';
  const card = document.body.firstElementChild!;
  const [apply, remove] = card.querySelectorAll('button');
  pointer('pointerdown', apply!);
  pointer('pointerup', apply!);
  apply!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  pointer('pointerdown', remove!);
  expect(calls.map(call => call.element)).toEqual([card, card, card, remove]);
});
it('lifts and presses a full-width form button visibly', () => {
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 480, bottom: 48, width: 480, height: 48, toJSON() {} } as DOMRect);
  document.body.innerHTML = '<button type="submit" style="background: black">继续</button>';
  const button = document.querySelector('button')!;
  button.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  Object.defineProperty(window.PointerEvent?.prototype ?? {}, 'pointerType', { configurable: true, get: () => 'mouse' });
  pointer('pointerdown', button);
  expect(Number(scales(button).at(-1))).toBeCloseTo(0.975);
});
it('leaves rows, menu items, switches, drag sources and disabled buttons flat', () => {
  document.body.innerHTML = `<div role="treeitem" tabindex="0">a</div><button role="menuitem">b</button>
    <button role="switch">c</button><button draggable="true">d</button><button disabled>e</button>`;
  for (const element of document.body.children) { pointer('pointerdown', element); pointer('pointerup', element); }
  expect(calls).toEqual([]);
});
it('settles popup triggers quickly so anchored menus measure the real box', () => {
  document.body.innerHTML = '<button aria-haspopup="menu">更多</button>';
  const button = document.querySelector('button')!;
  pointer('pointerdown', button); pointer('pointerup', button);
  const release = calls.at(-1)!;
  expect((release.options as KeyframeAnimationOptions).duration).toBeLessThanOrEqual(120);
});
it('samples springs that start at rest and land exactly on target', () => {
  for (const kind of ['smooth', 'snappy', 'bouncy'] as const) {
    const ease = springEasing(kind);
    expect(ease(0)).toBe(0); expect(ease(1)).toBe(1);
  }
  const peak = Math.max(...Array.from({ length: 100 }, (_, index) => springEasing('bouncy')(index / 100)));
  expect(peak).toBeGreaterThan(1.08);
  expect(Math.max(...Array.from({ length: 100 }, (_, index) => springEasing('smooth')(index / 100)))).toBeLessThanOrEqual(1);
});

it('only ghosts visible fold rows and clears them on a quick reversal', () => {
  document.body.innerHTML = `<div style="overflow-y:auto"><ul>
    <li data-id="child">child</li><li data-id="deep">deep</li><li data-id="next">next</li>
  </ul></div>`;
  const root = document.querySelector('ul')!;
  const scroll = root.parentElement!;
  Object.defineProperties(scroll, { scrollHeight: { value: 600 }, clientHeight: { value: 120 } });
  const rect = (top: number, height = 32) => ({ top, bottom: top + height, left: 0, width: 120, height } as DOMRect);
  scroll.getBoundingClientRect = () => rect(0, 120);
  root.getBoundingClientRect = () => rect(0, 600);
  root.getClientRects = () => [root.getBoundingClientRect()] as unknown as DOMRectList;
  const row = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const child = row('child'), deep = row('deep'), next = row('next');
  child.getBoundingClientRect = () => rect(0);
  deep.getBoundingClientRect = () => rect(400);
  next.getBoundingClientRect = () => rect(child.isConnected ? 432 : 0);
  const capture = () => captureList(root, 'li[data-id]', el => el.dataset.id, { fold: true, strip: ['data-id'] });

  const collapse = capture();
  child.remove();
  deep.remove();
  collapse();
  const ghosts = root.querySelectorAll('[data-motion-ghost]');
  expect(ghosts).toHaveLength(1);
  expect(ghosts[0]!.textContent).toBe('child');
  expect(ghosts[0]!.hasAttribute('data-id')).toBe(false);
  // Other folding lists retain their default timing, including an offscreen follower.
  expect(calls.find(c => c.element === next)?.options).toMatchObject({ delay: FOLD_EXIT_DELAY });

  const expand = capture();
  root.prepend(child, deep);
  expand();
  expect(root.querySelector('[data-motion-ghost]')).toBeNull();
});

it('cancels interrupted FLIPs and skips fold delays and ghosts in slot mode', () => {
  const cancelled = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value(this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
      calls.push({ element: this, frames, options });
      return { cancel: cancelled, onfinish: null, oncancel: null } as unknown as Animation;
    },
  });
  document.body.innerHTML = '<ul><li data-id="slot">slot</li><li data-id="row">row</li></ul>';
  const root = document.querySelector('ul')!;
  const row = root.querySelector<HTMLElement>('[data-id="row"]')!;
  let rowTop = 34;
  root.getBoundingClientRect = () => ({ left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 } as DOMRect);
  root.getClientRects = () => [root.getBoundingClientRect()] as unknown as DOMRectList;
  row.getBoundingClientRect = () => ({ left: 0, top: rowTop, right: 200, bottom: rowTop + 32, width: 200, height: 32 } as DOMRect);
  const firstSlot = root.querySelector<HTMLElement>('[data-id="slot"]')!;
  firstSlot.getBoundingClientRect = () => ({ left: 0, top: 0, right: 200, bottom: 32, width: 200, height: 32 } as DOMRect);

  const playFirst = captureList(root, 'li[data-id]', el => el.dataset.id, { slot: true });
  firstSlot.remove();
  rowTop = 0;
  playFirst();
  expect(document.querySelector('[data-motion-ghost]')).toBeNull();
  const move = calls.find(call => call.element === row)!;
  expect((move.options as KeyframeAnimationOptions).delay).toBe(0);
  expect((move.options as KeyframeAnimationOptions).composite).toBeUndefined();

  // Interrupting mid-flight cancels the previous FLIP instead of stacking.
  rowTop = 16;
  const playSecond = captureList(root, 'li[data-id]', el => el.dataset.id, { slot: true });
  rowTop = 34;
  playSecond();
  expect(cancelled).toHaveBeenCalledOnce();
});
