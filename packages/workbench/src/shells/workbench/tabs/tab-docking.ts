import { shallowRef } from 'vue';

export const finishedTabDrag = shallowRef<{ sourceLabel: string; tabId: string }>();

export const TAB_DRAG_META_PREFIX = 'application/x-tano-tab-meta-';

export type TabDragMeta = {
  sourceLabel: string;
  workspaceId: string;
  tabId: string;
  width: number;
  centerOffset: number;
  height?: number;
  grabY?: number;
};

export function tabDragMetaType(meta: TabDragMeta) {
  const bytes = new TextEncoder().encode(JSON.stringify(meta));
  return TAB_DRAG_META_PREFIX + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function parseTabDragMeta(types: readonly string[]): TabDragMeta | null {
  const type = types.find((value) => value.startsWith(TAB_DRAG_META_PREFIX));
  if (!type) return null;
  try {
    const hex = type.slice(TAB_DRAG_META_PREFIX.length);
    if (!hex || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex)) return null;
    const bytes = Uint8Array.from(hex.match(/../g)!, (pair) => Number.parseInt(pair, 16));
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Partial<TabDragMeta>;
    return typeof value.sourceLabel === 'string' && typeof value.workspaceId === 'string' &&
      typeof value.tabId === 'string' && Number.isFinite(value.width) &&
      Number.isFinite(value.centerOffset) &&
      (value.height === undefined || Number.isFinite(value.height)) &&
      (value.grabY === undefined || Number.isFinite(value.grabY)) ? value as TabDragMeta : null;
  } catch {
    return null;
  }
}

export function tabDockIndex(center: number, centers: readonly number[]) {
  const index = centers.findIndex((value) => center < value);
  return index < 0 ? centers.length : index;
}

// Vertical magnetic tolerance below a tab strip row (covers the non-editor
// breadcrumb band so slight downward drift while dragging horizontally still docks).
export const NEAR_TAB_STRIP_BELOW = 28;

export interface TabDragGeometry {
  id?: string;
  width?: number;
  centerOffset?: number;
}

export interface TabSlotBox {
  id?: string;
  left: number;
  right: number;
  width: number;
  away?: boolean;
}

/**
 * Resolve the pre-removal insertion fence (0..boxes.length) and reorder target
 * for a dragged tab card.
 *
 * - External tab (`sourceIndex < 0`): inserts before the first tab whose center
 *   lies to the right of the dragged card's center (`x + centerOffset`).
 * - Same-strip reorder (`sourceIndex >= 0`): compares the dragged card's center
 *   against the midpoints between consecutive post-removal landing slots
 *   `M_k = start + sum_{j < k} r_j + (sourceWidth + r_k) / 2`, which is the exact
 *   point where the card's leading edge crosses 50% of the neighbour tab,
 *   independent of grab offset or `.desktop-tab-away` collapse state.
 */
export function tabDragSlot(
  boxes: readonly TabSlotBox[],
  x: number,
  drag?: TabDragGeometry,
  listRight?: number,
): { fence: number; target?: { id: string; side: 'before' | 'after' } } {
  if (!boxes.length) return { fence: 0 };
  const sourceIndex = drag?.id ? boxes.findIndex((box) => box.id === drag.id) : -1;
  const inFlow = boxes.filter((box) => !box.away);
  const lastInFlow = inFlow.at(-1);
  // Past an overflowing tab list (over the `+` button or trailing blank track): append.
  const pastOverflow =
    listRight !== undefined &&
    lastInFlow !== undefined &&
    lastInFlow.right > listRight + 1 &&
    x > listRight;
  const center = x + (drag?.centerOffset ?? 0);
  if (sourceIndex < 0) {
    if (pastOverflow) return { fence: boxes.length };
    const centers = boxes.map((box) => box.left + box.width / 2);
    return { fence: tabDockIndex(center, centers) };
  }
  const remaining = boxes.filter((_, index) => index !== sourceIndex);
  if (!remaining.length) return { fence: sourceIndex };
  let slot = remaining.length;
  if (!pastOverflow) {
    const sourceWidth = drag?.width ?? boxes[sourceIndex]!.width;
    let cursor = Math.min(...boxes.map((box) => box.left));
    for (let k = 0; k < remaining.length; k++) {
      const neighborWidth = remaining[k]!.width;
      if (center < cursor + (sourceWidth + neighborWidth) / 2) {
        slot = k;
        break;
      }
      cursor += neighborWidth;
    }
  }
  if (slot === sourceIndex) return { fence: sourceIndex };
  const targetId = boxes[slot]?.id;
  if (slot < sourceIndex) {
    return {
      fence: slot,
      target: targetId ? { id: targetId, side: 'before' } : undefined,
    };
  }
  return {
    fence: slot + 1,
    target: targetId ? { id: targetId, side: 'after' } : undefined,
  };
}
