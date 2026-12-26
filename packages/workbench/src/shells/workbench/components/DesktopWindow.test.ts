// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import DesktopWindow from './DesktopWindow.vue';
import { windowContextKey, type WindowContext } from '../windows/context';

HTMLElement.prototype.showPopover ??= function () {};
HTMLElement.prototype.hidePopover ??= function () {};

let app: App | undefined;
let root: HTMLElement | undefined;

afterEach(() => {
  app?.unmount();
  app = undefined;
  root?.remove();
  root = undefined;
  document.querySelectorAll('.desktop-window-actions').forEach(node => node.remove());
});

async function flush() {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

it('renders compact 16x16 rounded-stroke caption SVGs for minimize, maximize, restore, and close', async () => {
  let maximized = false;
  const minimize = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const toggleMaximize = vi.fn(async () => { maximized = !maximized; });
  const context: WindowContext = {
    id: 'main',
    label: 'main',
    window,
    document,
    overlays: document.body,
    native: {
      label: 'main',
      isMaximized: async () => maximized,
      onResized: async () => () => {},
      minimize,
      toggleMaximize,
      close,
      startDragging: async () => {},
    } as unknown as WindowContext['native'],
  };

  root = document.createElement('div');
  document.body.append(root);
  app = createApp({ render: () => h(DesktopWindow) });
  app.provide(windowContextKey, context);
  app.mount(root);
  await flush();

  const actions = document.querySelector<HTMLElement>('.desktop-window-actions');
  expect(actions).not.toBeNull();
  const svgs = [...actions!.querySelectorAll('svg')];
  expect(svgs).toHaveLength(3);
  for (const svg of svgs) {
    expect(svg.getAttribute('width')).toBe('16');
    expect(svg.getAttribute('height')).toBe('16');
    expect(svg.getAttribute('viewBox')).toBe('0 0 16 16');
    expect(svg.getAttribute('fill')).toBe('none');
    expect(svg.getAttribute('stroke')).toBe('currentColor');
    expect(svg.getAttribute('stroke-linecap')).toBe('round');
    expect(svg.getAttribute('stroke-linejoin')).toBe('round');
  }
  expect(actions!.querySelector('svg.desktop-window-minimize-icon')).not.toBeNull();
  expect(actions!.querySelector('svg.desktop-window-maximize-icon')).not.toBeNull();
  expect(actions!.querySelector('svg.desktop-window-restore-icon')).toBeNull();
  expect(actions!.querySelector('svg.desktop-window-close-icon')).not.toBeNull();

  const buttons = [...actions!.querySelectorAll('button')];
  expect(buttons.map(btn => btn.getAttribute('aria-label'))).toEqual(['最小化', '最大化', '关闭窗口']);

  buttons[0]!.click();
  expect(minimize).toHaveBeenCalledTimes(1);

  buttons[1]!.click();
  await flush();
  expect(toggleMaximize).toHaveBeenCalledTimes(1);
  expect(buttons[1]!.getAttribute('aria-label')).toBe('还原窗口');
  expect(actions!.querySelector('svg.desktop-window-maximize-icon')).toBeNull();
  const restoreSvg = actions!.querySelector('svg.desktop-window-restore-icon');
  expect(restoreSvg).not.toBeNull();
  expect(restoreSvg!.getAttribute('viewBox')).toBe('0 0 16 16');

  buttons[2]!.click();
  expect(close).toHaveBeenCalledTimes(1);
});
