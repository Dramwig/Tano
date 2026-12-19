import { expect, it } from 'vitest';
import { tabDragMetaType, parseTabDragMeta, tabDockIndex, tabDragSlot } from './tab-docking';

it('round-trips tab drag metadata and inserts by tab centers', () => {
  const meta = { sourceLabel: 'detached-1', workspaceId: '工作区', tabId: '文档-1', width: 184, centerOffset: -12 };
  expect(parseTabDragMeta([tabDragMetaType(meta)])).toEqual(meta);
  const landing = { ...meta, height: 32, grabY: 12 };
  expect(parseTabDragMeta([tabDragMetaType(landing)])).toEqual(landing);
  expect(parseTabDragMeta([tabDragMetaType({ ...landing, grabY: NaN })])).toBeNull();
  expect(parseTabDragMeta(['application/x-tano-tab-meta-not-hex'])).toBeNull();
  expect(tabDockIndex(90, [100, 300])).toBe(0);
  expect(tabDockIndex(180, [100, 300])).toBe(1);
  expect(tabDockIndex(420, [100, 300])).toBe(2);
});

it('reorders same-strip tabs by dragged card center rather than raw cursor x', () => {
  const twoTabs = [
    { id: 'first', left: 0, right: 200, width: 200 },
    { id: 'second', left: 200, right: 400, width: 200 },
  ];
  // Grabbed near the left icon/title (grabX = 35 -> centerOffset = +65):
  // Once the card [120..320] overlaps >50% of the 2nd slot (cardCenter = 220 >= 200),
  // it snaps to the 2nd position even though raw cursor x (155) is still < 200.
  const leftGrab = { id: 'first', width: 200, centerOffset: 65 };
  expect(tabDragSlot(twoTabs, 130, leftGrab)).toEqual({ fence: 0 });
  expect(tabDragSlot(twoTabs, 155, leftGrab)).toEqual({
    fence: 2,
    target: { id: 'second', side: 'after' },
  });

  // Grabbed near the right side of the 2nd tab (grabX = 165 -> centerOffset = -65):
  // Dragging left so the card [75..275] overlaps >50% of the 1st slot (cardCenter = 175 < 200)
  // snaps to the 1st position even though raw cursor x (240) is still > 200.
  const rightGrab = { id: 'second', width: 200, centerOffset: -65 };
  expect(tabDragSlot(twoTabs, 270, rightGrab)).toEqual({ fence: 1 });
  expect(tabDragSlot(twoTabs, 240, rightGrab)).toEqual({
    fence: 0,
    target: { id: 'first', side: 'before' },
  });

  // Re-entering while the source tab still has `.desktop-tab-away` keeps stable thresholds.
  const collapsedSource = [
    { id: 'first', left: 0, right: 200, width: 200, away: true },
    { id: 'second', left: 0, right: 200, width: 200 },
  ];
  expect(tabDragSlot(collapsedSource, 155, leftGrab)).toEqual({
    fence: 2,
    target: { id: 'second', side: 'after' },
  });
});
