import { dockSideAt } from './pane-layout';
import { NEAR_TAB_STRIP_BELOW, tabDragSlot, type TabDragGeometry } from '../../tabs/tab-docking';
import { tabLayoutRect } from '../../tabs/tab-layout';
import type { PaneDrop } from './pane-layout';

function stripNearPoint(
  x: number,
  y: number,
  document: Document,
  hit: Element | null,
): HTMLElement | undefined {
  if (hit && !hit.closest('.workspace-layout, .desktop-window-titlebar')) return undefined;
  for (const candidate of document.querySelectorAll<HTMLElement>('[data-tab-pane-id]')) {
    if (candidate.closest('[inert], .workspace-pane-tabbar-preview-collapsed')) continue;
    const rect = candidate.getBoundingClientRect();
    if (
      rect.right > rect.left &&
      rect.bottom > rect.top &&
      x >= rect.left &&
      x <= rect.right &&
      y >= rect.top &&
      y <= rect.bottom + NEAR_TAB_STRIP_BELOW
    ) {
      return candidate;
    }
  }
  return undefined;
}

// Both captured pointer drags and Windows native drags use the same hit test.
export function paneDropAt(
  x: number,
  y: number,
  document: Document = globalThis.document,
  drag?: TabDragGeometry,
): PaneDrop | undefined {
  const hit = document.elementFromPoint(x, y);
  const strip =
    hit?.closest<HTMLElement>('[data-tab-pane-id]') ?? stripNearPoint(x, y, document, hit);
  const host = hit?.closest<HTMLElement>('.workspace-panes');
  // Previewing resizes visible panes. Hit-test their original rectangles to
  // retain the narrow edge band and release the preview when leaving that band.
  const region = [...(host?.querySelectorAll<HTMLElement>('[data-dock-pane-id]') ?? [])].find(item => {
    const box = item.getBoundingClientRect();
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  });
  const pane = region
    ? [...host!.querySelectorAll<HTMLElement>('.workspace-pane')].find(item => item.dataset.paneId === region.dataset.dockPaneId)
    : hit?.closest<HTMLElement>('.workspace-pane');
  const paneId = strip?.dataset.tabPaneId ?? pane?.dataset.paneId;
  if (!paneId) return;
  if (strip) {
    const list = strip.classList.contains('desktop-tab-list')
      ? strip
      : strip.querySelector<HTMLElement>('.desktop-tab-list');
    const listRect = list?.getBoundingClientRect();
    const listRight =
      listRect && listRect.right > listRect.left ? listRect.right : undefined;
    const boxes = [...strip.querySelectorAll<HTMLElement>('.desktop-tab')].map((tab) => ({
      id: tab.dataset.id,
      ...tabLayoutRect(tab),
      away: tab.classList.contains('desktop-tab-away'),
    }));
    return {
      paneId,
      side: 'center',
      index: tabDragSlot(boxes, x, drag, listRight).fence,
    };
  }
  if (!pane) return;
  const rect = (region ?? pane).getBoundingClientRect();
  // The tab strip remains a merge/reorder target. Top splitting starts just
  // below it, at the content edge, so the narrow top band stays reachable.
  const tabbar = pane.querySelector<HTMLElement>(':scope > .workspace-tabbar');
  const top = region ? rect.top + (tabbar?.getBoundingClientRect().height ?? 0)
    : tabbar?.getBoundingClientRect().bottom ?? rect.top;
  const side = dockSideAt(x - rect.left, y - top, rect.width, rect.bottom - top);
  return side ? { paneId, side } : undefined;
}
