import { isElement } from '../../../primitives/dom-realm';
import type { WindowContext } from './context';

const NON_DRAG_SELECTOR = [
  'button',
  'a',
  'input',
  'select',
  'textarea',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="tab"]',
  '[contenteditable="true"]',
  '.desktop-tab',
  '.breadcrumb',
  '.topbar-right > *',
  '.dropdown',
  '.button-visibility-menu',
].join(', ');

export function isWindowDragTarget(event: MouseEvent): boolean {
  if (event.defaultPrevented || event.button !== 0) return false;
  if (!isElement(event.target)) return false;
  return !event.target.closest(NON_DRAG_SELECTOR);
}

export function handleWindowDragMouseDown(
  event: MouseEvent,
  native?: WindowContext['native'],
): void {
  if (!native || event.detail !== 1 || !isWindowDragTarget(event)) return;
  void native.startDragging();
}

export function handleWindowDragDblClick(
  event: MouseEvent,
  native?: WindowContext['native'],
): void {
  if (!native || !isWindowDragTarget(event)) return;
  void native.toggleMaximize();
}
