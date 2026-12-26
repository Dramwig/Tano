// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  claimGlobalContextMenuGuard,
  guardGlobalContextMenu,
  installGlobalContextMenuGuard,
  shouldAllowNativeContextMenu,
} from './context-menu-guard';

function dispatchContextMenu(target: EventTarget, init?: MouseEventInit) {
  const event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('global context-menu guard', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length) cleanups.pop()?.();
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('blocks native context menu on non-editable shell chrome and inside open menus', () => {
    cleanups.push(installGlobalContextMenuGuard(window));
    document.body.innerHTML = `
      <div class="sidebar-header">
        <button id="brand">Logo</button>
        <div id="blank"></div>
      </div>
      <div role="menu" id="open-menu">
        <button role="menuitem" id="menu-item">Item</button>
      </div>
      <input id="checkbox" type="checkbox" />
    `;

    for (const id of ['brand', 'blank', 'open-menu', 'menu-item', 'checkbox']) {
      const event = dispatchContextMenu(document.getElementById(id)!);
      expect(event.defaultPrevented, id).toBe(true);
    }
  });

  it('allows native context menu on editable text controls and editable CodeMirror content', () => {
    cleanups.push(installGlobalContextMenuGuard(window));
    document.body.innerHTML = `
      <input id="text-input" type="text" />
      <input id="search-input" type="search" />
      <textarea id="area"></textarea>
      <div id="editable" contenteditable="true"><span id="editable-child">Hello</span></div>
      <div class="cm-editor">
        <div class="cm-scroller" id="cm-scroller">
          <div class="cm-content" contenteditable="true" id="cm-content">code</div>
        </div>
      </div>
      <div class="cm-editor">
        <div class="cm-scroller" id="cm-readonly-scroller">
          <div class="cm-content" contenteditable="false" id="cm-readonly-content">readonly</div>
        </div>
      </div>
    `;

    for (const id of ['text-input', 'search-input', 'area', 'editable', 'editable-child', 'cm-content', 'cm-scroller']) {
      const event = dispatchContextMenu(document.getElementById(id)!);
      expect(event.defaultPrevented, id).toBe(false);
    }
    // Readonly CodeMirror without an active selection suppresses the native menu.
    expect(dispatchContextMenu(document.getElementById('cm-readonly-content')!).defaultPrevented).toBe(true);
  });

  it('allows native context menu only when right-clicking directly on selected text', () => {
    cleanups.push(installGlobalContextMenuGuard(window));
    document.body.innerHTML = `
      <div id="outer">
        <p id="para">Selectable paragraph text</p>
        <div id="sibling">Other chrome</div>
        <button id="btn">Button</button>
      </div>
    `;
    const para = document.getElementById('para')!;
    const range = document.createRange();
    range.setStart(para.firstChild!, 0);
    range.setEnd(para.firstChild!, 10);
    range.getClientRects = () =>
      [{ left: 20, top: 20, right: 120, bottom: 40, width: 100, height: 20 }] as unknown as DOMRectList;
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    // Click inside selection rect -> allowed for Copy
    expect(dispatchContextMenu(para, { clientX: 50, clientY: 30 }).defaultPrevented).toBe(false);
    // Click outside selection rect on same element -> blocked
    expect(dispatchContextMenu(para, { clientX: 250, clientY: 30 }).defaultPrevented).toBe(true);
    // Click on outer container, sibling, or button while selection exists elsewhere -> blocked
    expect(dispatchContextMenu(document.getElementById('outer')!, { clientX: 5, clientY: 5 }).defaultPrevented).toBe(true);
    expect(dispatchContextMenu(document.getElementById('sibling')!, { clientX: 50, clientY: 80 }).defaultPrevented).toBe(true);
    expect(dispatchContextMenu(document.getElementById('btn')!, { clientX: 50, clientY: 30 }).defaultPrevented).toBe(true);
  });

  it('yields to a claimed workbench bridge so outside dismissal runs before fallback prevention', () => {
    const order: string[] = [];
    cleanups.push(installGlobalContextMenuGuard(window));
    cleanups.push(claimGlobalContextMenuGuard(window));

    const bridgeListener = (event: MouseEvent) => {
      order.push(`dismiss:prevented=${event.defaultPrevented}`);
      guardGlobalContextMenu(event);
      order.push(`afterGuard:prevented=${event.defaultPrevented}`);
    };
    window.addEventListener('contextmenu', bridgeListener);
    cleanups.push(() => window.removeEventListener('contextmenu', bridgeListener));

    const div = document.createElement('div');
    document.body.append(div);
    const event = dispatchContextMenu(div);

    expect(order).toEqual(['dismiss:prevented=false', 'afterGuard:prevented=true']);
    expect(event.defaultPrevented).toBe(true);
  });

  it('ignores events already handled by a custom context menu', () => {
    const div = document.createElement('div');
    document.body.append(div);
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    event.preventDefault();
    div.dispatchEvent(event);
    expect(shouldAllowNativeContextMenu(event)).toBe(false);
  });
});
