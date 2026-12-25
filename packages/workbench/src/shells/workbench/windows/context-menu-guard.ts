// SPDX-License-Identifier: Apache-2.0
import { isElement, isNode, ownerWindow } from '../../../primitives/dom-realm';

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

const CHROME_SELECTOR = [
  'button',
  'select',
  'summary',
  '[role="menu"]',
  '[role="menubar"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="tab"]',
  '[role="separator"]',
].join(', ');

const CONTENT_EDITABLE_SELECTOR =
  '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

const SELECTION_HIT_PADDING = 4;

const claimedGuardWindows = new WeakMap<Window, number>();
const installedGuardListeners = new WeakMap<
  Window,
  { count: number; listener: (event: MouseEvent) => void }
>();

function isEditableTextControl(target: Element): boolean {
  const textarea = target.closest('textarea');
  if (textarea) return true;

  const input = target.closest('input');
  if (input) {
    const type = (input.getAttribute('type') ?? 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }

  if (target.closest(CONTENT_EDITABLE_SELECTOR)) return true;

  const cmScroller = target.closest('.cm-scroller');
  if (cmScroller?.closest('.cm-editor')?.querySelector('.cm-content[contenteditable="true"]')) {
    return true;
  }

  return false;
}

function isTargetInsideSelection(
  selection: Selection,
  rawTarget: EventTarget | null,
  event: MouseEvent,
): boolean {
  if (selection.isCollapsed || !selection.toString().length || !isNode(rawTarget)) {
    return false;
  }
  const hasPointerCoords =
    typeof event.clientX === 'number' &&
    typeof event.clientY === 'number' &&
    (event.clientX !== 0 || event.clientY !== 0);

  let inspectedGeometry = false;
  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i);
    if (typeof range.getClientRects === 'function') {
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 || rect.height > 0);
      if (rects.length > 0 && hasPointerCoords) {
        inspectedGeometry = true;
        const hit = rects.some(
          (rect) =>
            event.clientX >= rect.left - SELECTION_HIT_PADDING &&
            event.clientX <= rect.right + SELECTION_HIT_PADDING &&
            event.clientY >= rect.top - SELECTION_HIT_PADDING &&
            event.clientY <= rect.bottom + SELECTION_HIT_PADDING,
        );
        if (hit) return true;
      }
    }
  }
  if (inspectedGeometry) return false;

  // Fallback for environments without layout geometry (e.g. jsdom or keyboard ContextMenu):
  // require the clicked node to be within the selection's common ancestor rather than an outer container.
  for (let i = 0; i < selection.rangeCount; i++) {
    const range = selection.getRangeAt(i);
    const ancestor = range.commonAncestorContainer;
    const ancestorElement = isElement(ancestor) ? ancestor : ancestor.parentElement;
    if (!ancestorElement) continue;
    if (
      (ancestorElement === rawTarget || ancestorElement.contains(rawTarget)) &&
      selection.containsNode(rawTarget, true)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Decides whether the browser/WebView native context menu should remain enabled for an
 * unhandled `contextmenu` event. Allows native editing actions inside text controls and
 * native Copy when right-clicking directly on an active non-empty text selection;
 * suppresses native chrome menus everywhere else (buttons, menus, toolbars, empty panels).
 */
export function shouldAllowNativeContextMenu(event: MouseEvent): boolean {
  if (event.defaultPrevented) return false;
  const rawTarget = event.target;
  const element = isElement(rawTarget)
    ? rawTarget
    : isNode(rawTarget)
      ? rawTarget.parentElement
      : null;
  if (!element) return false;

  if (isEditableTextControl(element)) return true;
  if (element.closest(CHROME_SELECTOR)) return false;

  const win = ownerWindow(element);
  const selection = win.getSelection?.();
  if (selection && isTargetInsideSelection(selection, rawTarget, event)) {
    return true;
  }
  return false;
}

/**
 * Applies the global shell fallback to an unhandled `contextmenu` event.
 * Call after any window-level menu dismissal handler so dismissal still sees the
 * original `event.defaultPrevented` state.
 */
export function guardGlobalContextMenu(event: MouseEvent): void {
  if (event.defaultPrevented) return;
  if (!shouldAllowNativeContextMenu(event)) {
    event.preventDefault();
  }
}

/**
 * Claims ownership of the global context-menu guard on `targetWindow` (used by
 * `useWindowEventBridge` so dismissal runs strictly before fallback prevention).
 */
export function claimGlobalContextMenuGuard(targetWindow: Window): () => void {
  claimedGuardWindows.set(targetWindow, (claimedGuardWindows.get(targetWindow) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (claimedGuardWindows.get(targetWindow) ?? 1) - 1;
    if (next <= 0) claimedGuardWindows.delete(targetWindow);
    else claimedGuardWindows.set(targetWindow, next);
  };
}

/**
 * Installs a ref-counted fallback `contextmenu` listener on `targetWindow` for windows
 * without `useWindowEventBridge` (e.g. `DesktopWindow` standalone/recovery/settings windows).
 * Automatically yields when `claimGlobalContextMenuGuard` is active on the same window.
 */
export function installGlobalContextMenuGuard(targetWindow: Window): () => void {
  let entry = installedGuardListeners.get(targetWindow);
  if (!entry) {
    const listener = (event: MouseEvent) => {
      if ((claimedGuardWindows.get(targetWindow) ?? 0) > 0) return;
      guardGlobalContextMenu(event);
    };
    targetWindow.addEventListener('contextmenu', listener);
    entry = { count: 0, listener };
    installedGuardListeners.set(targetWindow, entry);
  }
  entry.count += 1;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = installedGuardListeners.get(targetWindow);
    if (!current) return;
    current.count -= 1;
    if (current.count <= 0) {
      targetWindow.removeEventListener('contextmenu', current.listener);
      installedGuardListeners.delete(targetWindow);
    }
  };
}
