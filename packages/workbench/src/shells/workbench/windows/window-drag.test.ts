// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  handleWindowDragDblClick,
  handleWindowDragMouseDown,
  isWindowDragTarget,
} from './window-drag';
import type { WindowContext } from './context';

function createNative() {
  return {
    startDragging: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
  } as unknown as NonNullable<WindowContext['native']>;
}

function mouseEvent(target: Element, init: MouseEventInit = {}) {
  const event = new MouseEvent('mousedown', { button: 0, detail: 1, bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, 'target', { value: target });
  return event;
}

describe('window-drag helpers', () => {
  it('allows dragging and double-click maximize on blank chrome surfaces', () => {
    const header = document.createElement('div');
    header.className = 'sidebar-header';
    const native = createNative();

    handleWindowDragMouseDown(mouseEvent(header), native);
    expect(native.startDragging).toHaveBeenCalledTimes(1);

    handleWindowDragDblClick(mouseEvent(header, { detail: 2 }), native);
    expect(native.toggleMaximize).toHaveBeenCalledTimes(1);
  });

  it('ignores interactive controls, tabs, breadcrumbs, and topbar-right items', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div class="sidebar-header">
        <button class="brand"><img /></button>
      </div>
      <div class="workspace-tabbar">
        <div class="desktop-tab"><span class="desktop-tab-label">Tab</span></div>
        <div class="workspace-window-drag"></div>
      </div>
      <header class="topbar">
        <nav class="breadcrumb"><span class="breadcrumb-current">Title</span></nav>
        <div class="topbar-right"><span class="local-badge">Local</span></div>
      </header>
    `;

    expect(isWindowDragTarget(mouseEvent(root.querySelector('.brand img')!))).toBe(false);
    expect(isWindowDragTarget(mouseEvent(root.querySelector('.desktop-tab-label')!))).toBe(false);
    expect(isWindowDragTarget(mouseEvent(root.querySelector('.breadcrumb-current')!))).toBe(false);
    expect(isWindowDragTarget(mouseEvent(root.querySelector('.local-badge')!))).toBe(false);

    expect(isWindowDragTarget(mouseEvent(root.querySelector('.sidebar-header')!))).toBe(true);
    expect(isWindowDragTarget(mouseEvent(root.querySelector('.workspace-tabbar')!))).toBe(true);
    expect(isWindowDragTarget(mouseEvent(root.querySelector('.workspace-window-drag')!))).toBe(true);
    expect(isWindowDragTarget(mouseEvent(root.querySelector('.topbar')!))).toBe(true);
    expect(isWindowDragTarget(mouseEvent(root.querySelector('.topbar-right')!))).toBe(true);
  });

  it('ignores non-primary clicks, multi-click mousedown, and defaultPrevented events', () => {
    const header = document.createElement('div');
    const native = createNative();

    handleWindowDragMouseDown(mouseEvent(header, { button: 2 }), native);
    handleWindowDragMouseDown(mouseEvent(header, { detail: 2 }), native);

    const prevented = mouseEvent(header);
    prevented.preventDefault();
    handleWindowDragMouseDown(prevented, native);

    expect(native.startDragging).not.toHaveBeenCalled();
  });
});
