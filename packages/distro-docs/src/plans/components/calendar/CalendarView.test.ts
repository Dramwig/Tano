// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import type { App } from 'vue';
import type { CalendarViewMode } from '../../calendar';
import { PLAN_DRAG_MIME } from '../../calendar-interaction';
import { setCalendarPanMode } from '../../calendar-preferences';
import type { ObjectRecord } from '@tano.page/protocol';
import CalendarView from './CalendarView.vue';

const planFixture = vi.hoisted(() => ({
  view: 'workspace' as 'workspace' | 'personal' | 'all',
  records: [] as ObjectRecord[],
  defaultScope: 'workspace' as 'workspace' | 'personal',
  workspaceId: 'ws',
  workspaceWritable: true,
  personalWritable: true,
  recordsFor: vi.fn(() => [] as ObjectRecord[]),
  canEdit: vi.fn((_record: ObjectRecord) => true),
  create: vi.fn(async (value: unknown) => value),
  update: vi.fn(async (record: ObjectRecord, value: ObjectRecord['object']) => ({ ...record, object: value })),
}));
vi.mock('../../state/store', () => ({ usePlanStore: () => planFixture }));

let app: App;
let root: HTMLElement;
let viewport: HTMLElement;
let now: number;
const mode = ref<CalendarViewMode>('week');
const date = new Date(2026, 8, 30);
const selectMode = vi.fn((value: CalendarViewMode) => { mode.value = value; });
const selectDate = vi.fn();

async function render() {
  // Mode changes position the timeline after rendering its days.
  for (let i = 0; i < 4; i++) await nextTick();
}
function wheel(options: WheelEventInit = {}, target: EventTarget = viewport) {
  const event = new WheelEvent('wheel', {
    bubbles: true, cancelable: true, ctrlKey: true, deltaY: 120, ...options,
  });
  target.dispatchEvent(event);
  return event;
}

beforeEach(async () => {
  now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  selectMode.mockClear();
  selectDate.mockClear();
  planFixture.view = 'workspace';
  planFixture.records = [];
  planFixture.defaultScope = 'workspace';
  planFixture.workspaceWritable = true;
  planFixture.personalWritable = true;
  planFixture.recordsFor.mockReset();
  planFixture.recordsFor.mockReturnValue([]);
  planFixture.canEdit.mockReset();
  planFixture.canEdit.mockReturnValue(true);
  planFixture.create.mockClear();
  planFixture.update.mockClear();
  mode.value = 'week';
  root = document.createElement('div');
  document.body.append(root);
  app = createApp(() => h(CalendarView, {
    date, mode: mode.value,
    'onSelect-mode': selectMode,
    'onSelect-date': selectDate,
    'onVisible-month': selectDate,
    'onVisible-year': selectDate,
    'onVisible-timeline': selectDate,
  }));
  app.mount(root);
  await render();
  viewport = root.querySelector('.calendar-view')!;
});

afterEach(() => {
  app.unmount();
  root.remove();
  vi.restoreAllMocks();
});

it('zooms through all time scales in both directions without changing the selected date', async () => {
  mode.value = 'day';
  await render();
  const steps: [number, string][] = [
    [120, '4 天视图'], [120, '周视图'], [120, '月视图'], [120, '年视图'],
    [-120, '月视图'], [-120, '周视图'], [-120, '4 天视图'], [-120, '日视图'],
  ];
  for (const [deltaY, label] of steps) {
    now += 250;
    expect(wheel({ deltaY }).defaultPrevented).toBe(true);
    await render();
    expect(viewport.getAttribute('aria-label')).toBe(`日历${label}`);
    if (label === '月视图' || label === '年视图') expect(viewport.scrollLeft).toBe(0);
  }
  expect(selectDate).not.toHaveBeenCalled();
});

it('zooms in on the period under the pointer', async () => {
  mode.value = 'month';
  await render();
  const cell = viewport.querySelector<HTMLElement>('.calendar-month-cell[data-day="2026-10-15"]')!;
  wheel({ deltaY: -120 }, cell);
  expect(selectDate).toHaveBeenCalledExactlyOnceWith(new Date(2026, 9, 15));
  expect(selectMode).toHaveBeenCalledExactlyOnceWith('week');

  selectDate.mockClear();
  mode.value = 'year';
  await render();
  now += 250;
  wheel({ deltaY: -120 }, viewport.querySelector<HTMLElement>('.calendar-year-month[data-month="2026-11"] .calendar-year-weekdays')!);
  expect(selectDate).toHaveBeenCalledExactlyOnceWith(new Date(2026, 10, 1));

  selectDate.mockClear();
  mode.value = 'week';
  await render();
  now += 250;
  wheel({ deltaY: -120 }, viewport.querySelector<HTMLElement>('.calendar-view-day-column[data-day="2026-10-03"]')!);
  // Saturday keeps the four-day window inside its week: Thursday to Sunday.
  expect(selectDate).toHaveBeenCalledExactlyOnceWith(new Date(2026, 9, 1));
});

it.each<[CalendarViewMode, number]>([['day', -120], ['year', 120]])(
  'stops at the %s boundary while still preventing browser zoom', async (initial, deltaY) => {
    mode.value = initial;
    await render();
    expect(wheel({ deltaY }).defaultPrevented).toBe(true);
    expect(selectMode).not.toHaveBeenCalled();
  },
);

it.each<[number, CalendarViewMode]>([[-120, 'week'], [120, 'year']])(
  'zooms the monthly agenda by %s from the month scale', async (deltaY, expected) => {
    mode.value = 'agenda';
    await render();
    wheel({ deltaY });
    expect(selectMode).toHaveBeenCalledExactlyOnceWith(expected);
  },
);

it('handles wheel events from calendar children and leaves events outside the calendar alone', () => {
  const ancestorWheel = vi.fn();
  root.addEventListener('wheel', ancestorWheel);
  expect(wheel({}, viewport.querySelector('.calendar-view-day-column')!).defaultPrevented).toBe(true);
  expect(selectMode).toHaveBeenCalledExactlyOnceWith('month');
  expect(ancestorWheel).not.toHaveBeenCalled();
  expect(wheel({}, root).defaultPrevented).toBe(false);
  expect(selectMode).toHaveBeenCalledTimes(1);
});

it('preserves ordinary and Shift scrolling, with Ctrl taking priority over Shift', async () => {
  const left = viewport.scrollLeft;
  expect(wheel({ ctrlKey: false }).defaultPrevented).toBe(false);
  expect(viewport.scrollLeft).toBe(left);
  expect(wheel({ ctrlKey: false, shiftKey: true }).defaultPrevented).toBe(true);
  expect(viewport.scrollLeft).toBeGreaterThan(left);
  expect(selectMode).not.toHaveBeenCalled();
  const shifted = viewport.scrollLeft;
  expect(wheel({ shiftKey: true }).defaultPrevented).toBe(true);
  expect(viewport.scrollLeft).toBe(shifted);
  await render();
  expect(mode.value).toBe('month');
  expect(wheel({ ctrlKey: false, shiftKey: true }).defaultPrevented).toBe(false);
});

it('accumulates small deltas and throttles a burst to keep view changes deliberate', async () => {
  mode.value = 'day';
  await render();
  wheel({ deltaY: 15 });
  wheel({ deltaY: 15 });
  expect(selectMode).not.toHaveBeenCalled();
  wheel({ deltaY: 15 });
  await render();
  expect(mode.value).toBe('four-days');
  for (let i = 0; i < 5; i++) {
    now += 20;
    expect(wheel().defaultPrevented).toBe(true);
  }
  expect(selectMode).toHaveBeenCalledTimes(1);
  now += 200;
  wheel();
  await render();
  expect(mode.value).toBe('week');
});

it('discards partial gestures on reversal, a pause, or release of Ctrl', () => {
  wheel({ deltaY: 30 });
  wheel({ deltaY: -30 });
  expect(selectMode).not.toHaveBeenCalled();
  now += 250;
  wheel({ deltaY: -20 });
  expect(selectMode).not.toHaveBeenCalled();
  wheel({ ctrlKey: false });
  wheel({ deltaY: -20 });
  expect(selectMode).not.toHaveBeenCalled();
  wheel({ deltaY: -20 });
  expect(selectMode).toHaveBeenCalledExactlyOnceWith('four-days');
});

it.each([1, 2])('supports wheel deltas reported in mode %s', (deltaMode) => {
  wheel({ deltaMode, deltaY: deltaMode === 1 ? 3 : 1 });
  expect(selectMode).toHaveBeenCalledExactlyOnceWith('month');
});

it('ignores horizontal gestures and empty deltas without allowing browser zoom', () => {
  expect(wheel({ deltaY: 0 }).defaultPrevented).toBe(true);
  expect(wheel({ deltaX: 120, deltaY: 5 }).defaultPrevented).toBe(true);
  expect(selectMode).not.toHaveBeenCalled();
});

it('renders overlapping columns, due-only markers, inline completion, month overflow popover, and filters', async () => {
  const makeRecord = (id: string, name: string, properties: Record<string, unknown>): ObjectRecord => ({
    path: `.tano/objects/${id}.tano.json`,
    snapshot: { hash: `h-${id}`, content: '', modified: 1 },
    source: { scope: 'workspace', id: 'ws', name: '项目空间' },
    object: { version: 1, id, type: 'event', name, description: '', archived: false, properties },
  });
  const records = ref<ObjectRecord[]>([
    makeRecord('a00001', '架构评审', {
      checkable: false,
      start: new Date(2026, 8, 30, 9, 0).toISOString(),
      end: new Date(2026, 8, 30, 11, 0).toISOString(),
    }),
    makeRecord('a00002', '并发任务', {
      checkable: true,
      completed: false,
      start: new Date(2026, 8, 30, 9, 30).toISOString(),
      end: new Date(2026, 8, 30, 10, 30).toISOString(),
    }),
    makeRecord('a00003', '截止交付', {
      checkable: true,
      completed: false,
      due: '2026-09-30',
    }),
    makeRecord('a00004', '已完成项', {
      checkable: true,
      completed: true,
      date: '2026-09-30',
    }),
  ]);
  app.unmount();
  app = createApp(() => h(CalendarView, {
    date,
    mode: mode.value,
    records: records.value,
    'onSelect-mode': selectMode,
    'onSelect-date': selectDate,
    'onVisible-month': selectDate,
    'onVisible-year': selectDate,
    'onVisible-timeline': selectDate,
  }));
  app.mount(root);
  await render();

  // Overlap columns in timeline view
  const timedBlocks = [...root.querySelectorAll<HTMLElement>('.calendar-view-event')];
  expect(timedBlocks).toHaveLength(2);
  expect(timedBlocks[0]!.style.width).toBe('calc(50% - 4px)');
  expect(timedBlocks[1]!.style.left).toBe('calc(50% + 2px)');

  // Due-only task appears in banner row
  expect(root.querySelector('.calendar-view-date-event.is-due')?.textContent).toContain('截止交付');

  // Inline completion toggles task via plans.update
  const checkBtn = root.querySelector<HTMLButtonElement>('[aria-label="完成：并发任务"]')!;
  checkBtn.click();
  await vi.waitFor(() => expect(planFixture.update).toHaveBeenCalledTimes(1));
  expect(planFixture.update.mock.calls[0]![1].properties).toMatchObject({ checkable: true, completed: true });

  // Filter menu: hide completed & switch to tasks only
  root.querySelector<HTMLButtonElement>('.calendar-filter-trigger')!.click();
  await nextTick();
  root.querySelector<HTMLButtonElement>('.calendar-filter-completed')!.click();
  await nextTick();
  expect(root.textContent).not.toContain('已完成项');

  const taskFilterBtn = [...root.querySelectorAll<HTMLButtonElement>('.calendar-filter-kinds button')]
    .find((btn) => btn.textContent?.trim() === '任务')!;
  taskFilterBtn.click();
  await nextTick();
  expect(root.querySelectorAll('.calendar-view-event')).toHaveLength(1);
  expect(root.querySelector('.calendar-filter-trigger')?.textContent).toContain('任务');

  // Reset filters and open month view "+N more" popover
  root.querySelector<HTMLButtonElement>('.calendar-filter-reset')!.click();
  await nextTick();
  expect(root.querySelector('.calendar-filter-menu')).toBeNull();
  mode.value = 'month';
  await render();

  const moreBtn = root.querySelector<HTMLButtonElement>('.calendar-month-more')!;
  expect(moreBtn.textContent).toContain('另有 1 项');
  moreBtn.click();
  await nextTick();
  const popover = document.body.querySelector('.calendar-day-popover')!;
  expect(popover).not.toBeNull();
  expect(popover.textContent).toContain('截止交付');
  expect(popover.textContent).toContain('已完成项');
});

it('supports timeline slot quick-create, bottom-edge resize, and drag-and-drop timeblocking with readonly guards', async () => {
  const makeRecord = (id: string, name: string, properties: Record<string, unknown>): ObjectRecord => ({
    path: `.tano/objects/${id}.tano.json`,
    snapshot: { hash: `h-${id}`, content: '', modified: 1 },
    source: { scope: 'workspace', id: 'ws', name: '项目空间' },
    object: { version: 1, id, type: 'event', name, description: '', archived: false, properties },
  });
  const timed = makeRecord('a00001', '例会', {
    checkable: false,
    start: new Date(2026, 8, 30, 9, 0).toISOString(),
    end: new Date(2026, 8, 30, 10, 0).toISOString(),
  });
  const unscheduled = makeRecord('a00002', '未安排任务', {
    checkable: true,
    completed: false,
    due: '2026-10-05',
  });
  const readonlyEvent = makeRecord('a00003', '只读日程', {
    checkable: false,
    syncReadOnly: true,
    start: new Date(2026, 8, 30, 13, 0).toISOString(),
    end: new Date(2026, 8, 30, 14, 0).toISOString(),
  });

  planFixture.recordsFor.mockReturnValue([timed, unscheduled, readonlyEvent]);
  planFixture.canEdit.mockImplementation((record: ObjectRecord) => record.object.properties.syncReadOnly !== true);

  app.unmount();
  mode.value = 'week';
  app = createApp(() => h(CalendarView, {
    date,
    mode: mode.value,
    records: [timed, unscheduled, readonlyEvent],
    'onSelect-mode': selectMode,
    'onSelect-date': selectDate,
    'onVisible-month': selectDate,
    'onVisible-year': selectDate,
    'onVisible-timeline': selectDate,
  }));
  app.mount(root);
  await render();

  // Only editable timed event gets a resize handle
  const handles = root.querySelectorAll<HTMLElement>('.calendar-event-resize-handle');
  expect(handles).toHaveLength(1);

  // Resize downward by 56px (+1 hour) -> 09:00-11:00
  handles[0]!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 560 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 616 }));
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 616 }));
  await vi.waitFor(() => expect(planFixture.update).toHaveBeenCalledTimes(1));
  const resized = planFixture.update.mock.calls[0]![1];
  expect(Date.parse(String(resized.properties.end)) - Date.parse(String(resized.properties.start))).toBe(120 * 60_000);

  const col = root.querySelector<HTMLElement>('.calendar-view-day-column[data-day="2026-09-30"]')!;
  vi.spyOn(col, 'getBoundingClientRect').mockReturnValue({
    top: 0, bottom: 1344, left: 0, right: 120, width: 120, height: 1344, x: 0, y: 0, toJSON: () => ({}),
  });

  // A plain drag on empty space pans the viewport instead of selecting or creating.
  const scroller = root.querySelector<HTMLElement>('.calendar-view')!;
  scroller.scrollTop = 300;
  scroller.scrollLeft = 200;
  const panStartTop = scroller.scrollTop;
  const panStartLeft = scroller.scrollLeft;
  col.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 60, clientY: 11 * 56 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 40, clientY: 11 * 56 - 30 }));
  await nextTick();
  expect(root.querySelector('.calendar-view-inner.is-panning')).not.toBeNull();
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 40, clientY: 11 * 56 - 30 }));
  await nextTick();
  if (scroller.scrollHeight > scroller.clientHeight) expect(scroller.scrollTop).toBe(panStartTop + 30);
  if (scroller.scrollWidth > scroller.clientWidth) expect(scroller.scrollLeft).toBe(panStartLeft + 20);
  expect(root.querySelector('.calendar-view-inner.is-panning')).toBeNull();
  expect(root.querySelector('.calendar-slot-preview.is-pending')).toBeNull();
  expect(document.body.querySelector('.calendar-create-dialog')).toBeNull();

  // A click proposes 13:00 – 14:00; its bottom handle stretches the end like an event's (to 15:00)
  // without opening anything.
  col.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 13 * 56 }));
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 13 * 56 }));
  await nextTick();
  const proposal = root.querySelector<HTMLElement>('.calendar-slot-preview.is-pending')!;
  expect(proposal.getAttribute('aria-label')).toContain('13:00 – 14:00');
  const pendingHandle = proposal.querySelector<HTMLElement>('.calendar-slot-pending-handle')!;
  pendingHandle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 14 * 56 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 15 * 56 }));
  await nextTick();
  expect(proposal.classList.contains('is-resizing')).toBe(true);
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 15 * 56 }));
  proposal.click();
  await nextTick();
  expect(root.querySelector('.calendar-slot-preview.is-pending')?.getAttribute('aria-label')).toContain('13:00 – 15:00');
  expect(root.querySelector('.calendar-pending-event')).toBeNull();
  expect(document.body.querySelector('.calendar-create-dialog')).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 0));

  // Dragging the range itself moves it like an event: same length, 15-minute steps, no quick-create.
  vi.spyOn(proposal, 'getBoundingClientRect').mockReturnValue({
    top: 13 * 56, bottom: 15 * 56, left: 3, right: 117, width: 114, height: 112, x: 3, y: 13 * 56, toJSON: () => ({}),
  });
  proposal.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 60, clientY: 13 * 56 + 10 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 60, clientY: 16 * 56 + 10 }));
  await nextTick();
  expect(proposal.classList.contains('is-moving')).toBe(true);
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 60, clientY: 16 * 56 + 10 }));
  proposal.click();
  await nextTick();
  expect(root.querySelector('.calendar-slot-preview.is-pending')).toBe(proposal);
  expect(proposal.getAttribute('aria-label')).toContain('16:00 – 18:00');
  expect(proposal.classList.contains('is-moving')).toBe(false);
  expect(document.body.querySelector('.calendar-create-dialog')).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Escape dismisses the proposal.
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick();
  expect(root.querySelector('.calendar-slot-preview.is-pending')).toBeNull();

  // A range proposed over an existing event shares the row with it (both half width), and the
  // event takes its full width back once the range is dismissed.
  const existing = col.querySelector<HTMLElement>('.calendar-view-event')!;
  expect(existing.style.width).toBe('calc(100% - 4px)');
  col.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 9.5 * 56 }));
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 9.5 * 56 }));
  await nextTick();
  expect(existing.style.width).toBe('calc(50% - 4px)');
  expect(root.querySelector('.calendar-slot-preview.is-pending')).not.toBeNull();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick();
  expect(existing.style.width).toBe('calc(100% - 4px)');

  // First click on empty 11:00 only proposes a range with a "+"; clicking it opens quick-create.
  col.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 11 * 56 }));
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 11 * 56 }));
  await nextTick();
  expect(document.body.querySelector('.calendar-create-dialog')).toBeNull();
  const pending = root.querySelector<HTMLButtonElement>('.calendar-slot-preview.is-pending')!;
  // A light "+" zone: the time is announced, not printed.
  expect(pending.getAttribute('aria-label')).toContain('11:00 – 12:00');
  expect(pending.textContent?.trim()).toBe('');
  pending.click();
  await nextTick();
  // The form opens beside the range as a non-modal popover; the range stays as an untitled placeholder.
  // While editing, the range turns into an event-styled card showing the title as typed.
  expect(root.querySelector('.calendar-slot-preview.is-pending')).toBeNull();
  const placeholder = root.querySelector<HTMLElement>('.calendar-view-event.calendar-pending-event')!;
  expect(placeholder.textContent).toContain('（无标题）');
  expect(placeholder.textContent).toContain('11:00 – 12:00');
  const draftTitle = document.body.querySelector<HTMLInputElement>('.calendar-create-title')!;
  draftTitle.value = '草稿标题';
  draftTitle.dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
  expect(placeholder.textContent).toContain('草稿标题');
  expect(document.body.querySelector('.calendar-create-dialog.is-anchored')?.getAttribute('aria-modal')).toBe('false');
  expect(document.body.querySelector('.workbench-modal-backdrop')).toBeNull();

  // Clicking elsewhere in the calendar only dismisses the popover and its range.
  col.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 18 * 56 }));
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 18 * 56 }));
  await nextTick();
  expect(document.body.querySelector('.calendar-create-dialog')).toBeNull();
  expect(root.querySelector('.calendar-slot-preview.is-pending')).toBeNull();

  col.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 11 * 56 }));
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 11 * 56 }));
  await nextTick();
  root.querySelector<HTMLButtonElement>('.calendar-slot-preview.is-pending')!.click();
  await nextTick();

  const dialog = document.body.querySelector<HTMLElement>('.calendar-create-dialog')!;
  expect(dialog).not.toBeNull();
  const titleInput = dialog.querySelector<HTMLInputElement>('.calendar-create-title')!;
  titleInput.value = '快速新建评审';
  titleInput.dispatchEvent(new Event('input', { bubbles: true }));
  dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  await vi.waitFor(() => expect(planFixture.create).toHaveBeenCalledTimes(1));
  expect(planFixture.create.mock.calls[0]![0]).toMatchObject({ type: 'event', name: '快速新建评审' });
  await vi.waitFor(() => expect(root.querySelector('.calendar-slot-preview.is-pending, .calendar-pending-event')).toBeNull());

  // "Alt + drag" mode: a plain drag does nothing (drags never create); Alt + drag pans.
  setCalendarPanMode('alt-drag');
  await nextTick();
  // Holding Alt alone already shows the grab cursor; releasing it hides it again.
  const inner = root.querySelector<HTMLElement>('.calendar-view-inner')!;
  expect(inner.classList.contains('pans-on-drag')).toBe(false);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
  await nextTick();
  expect(inner.classList.contains('pans-on-drag')).toBe(true);
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }));
  await nextTick();
  expect(inner.classList.contains('pans-on-drag')).toBe(false);
  col.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: 16 * 56 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 17 * 56 }));
  await nextTick();
  expect(root.querySelector('.calendar-view-inner.is-panning')).toBeNull();
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 17 * 56 }));
  await nextTick();
  expect(root.querySelector('.calendar-slot-preview.is-pending')).toBeNull();
  col.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, altKey: true, clientY: 16 * 56 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, altKey: true, clientY: 17 * 56 }));
  await nextTick();
  expect(root.querySelector('.calendar-view-inner.is-panning')).not.toBeNull();
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 17 * 56 }));
  await nextTick();

  // "Off": the mouse never pans, even with Alt.
  setCalendarPanMode('off');
  col.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, altKey: true, clientY: 16 * 56 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, altKey: true, clientY: 17 * 56 }));
  await nextTick();
  expect(root.querySelector('.calendar-view-inner.is-panning')).toBeNull();
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientY: 17 * 56 }));
  await nextTick();
  expect(root.querySelector('.calendar-slot-preview.is-pending')).toBeNull();
  setCalendarPanMode('drag');
  await nextTick();

  // Drop unscheduled sidebar task onto 2026-09-30 at 15:00 (15 * 56 = 840)
  const dropEvent = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(dropEvent, 'clientY', { value: 15 * 56 });
  Object.defineProperty(dropEvent, 'dataTransfer', {
    value: { getData: (type: string) => (type === PLAN_DRAG_MIME ? 'a00002' : ''), types: [PLAN_DRAG_MIME] },
  });
  col.dispatchEvent(dropEvent);
  await vi.waitFor(() => expect(planFixture.update).toHaveBeenCalledTimes(2));
  const timeblocked = planFixture.update.mock.calls[1]![1];
  expect(timeblocked.properties.due).toBe('2026-10-05');
  expect(new Date(String(timeblocked.properties.start)).getHours()).toBe(15);

  // Switch to month view and drop unscheduled task onto 2026-10-02
  mode.value = 'month';
  await render();
  const cell = root.querySelector<HTMLElement>('.calendar-month-cell[data-day="2026-10-02"]')!;
  const monthDrop = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent;
  Object.defineProperty(monthDrop, 'dataTransfer', {
    value: { getData: (type: string) => (type === PLAN_DRAG_MIME ? 'a00002' : ''), types: [PLAN_DRAG_MIME] },
  });
  cell.dispatchEvent(monthDrop);
  await vi.waitFor(() => expect(planFixture.update).toHaveBeenCalledTimes(3));
  expect(planFixture.update.mock.calls[2]![1].properties).toMatchObject({
    checkable: true,
    due: '2026-10-05',
    date: '2026-10-02',
  });
});

it('pointer-drags timed events with preserved grab offset, live preview, no banner shift, and Escape cancel', async () => {
  const makeRecord = (id: string, name: string, properties: Record<string, unknown>): ObjectRecord => ({
    path: `.tano/objects/${id}.tano.json`,
    snapshot: { hash: `h-${id}`, content: '', modified: 1 },
    source: { scope: 'workspace', id: 'ws', name: '项目空间' },
    object: { version: 1, id, type: 'event', name, description: '', archived: false, properties },
  });
  const timed = makeRecord('a00001', '晨会', {
    checkable: false,
    start: new Date(2026, 8, 30, 8, 15).toISOString(),
    end: new Date(2026, 8, 30, 9, 15).toISOString(),
  });
  const selectEvent = vi.fn();

  app.unmount();
  mode.value = 'week';
  app = createApp(() => h(CalendarView, {
    date,
    mode: mode.value,
    records: [timed],
    'onSelect-mode': selectMode,
    'onSelect-date': selectDate,
    'onSelect-event': selectEvent,
    'onVisible-month': selectDate,
    'onVisible-year': selectDate,
    'onVisible-timeline': selectDate,
  }));
  app.mount(root);
  await render();

  const col30 = root.querySelector<HTMLElement>('.calendar-view-day-column[data-day="2026-09-30"]')!;
  const col01 = root.querySelector<HTMLElement>('.calendar-view-day-column[data-day="2026-10-01"]')!;
  vi.spyOn(col30, 'getBoundingClientRect').mockReturnValue({
    top: 0, bottom: 1344, left: 100, right: 200, width: 100, height: 1344, x: 100, y: 0, toJSON: () => ({}),
  });
  vi.spyOn(col01, 'getBoundingClientRect').mockReturnValue({
    top: 0, bottom: 1344, left: 200, right: 300, width: 100, height: 1344, x: 200, y: 0, toJSON: () => ({}),
  });

  const card = root.querySelector<HTMLElement>('.calendar-view-event')!;
  // 08:15 is 8.25 * 56 = 462px, height is 56px -> [462, 518]
  vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({
    top: 462, bottom: 518, left: 102, right: 198, width: 96, height: 56, x: 102, y: 462, toJSON: () => ({}),
  });

  // 1. Grab near the bottom of the card (grabOffsetY = 42px -> clientY = 504) and move down by 14px (+15 min -> 08:30-09:30)
  card.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 150, clientY: 504 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 150, clientY: 518 }));
  await nextTick();

  // No all-day banner row should appear (prevents vertical layout jump)
  expect(root.querySelector('.calendar-view-date-events')).toBeNull();
  // Live drag preview renders in the same column with updated time label 08:30 – 09:30 (NOT jumping to cursor 09:15!)
  const preview = root.querySelector<HTMLElement>('.calendar-drag-preview')!;
  expect(preview).not.toBeNull();
  expect(preview.textContent).toContain('晨会');
  expect(preview.textContent).toContain('08:30 – 09:30');
  // The dragged card leaves the column layout while the ghost stands in for it.
  expect(col30.querySelector('.calendar-view-event')).toBeNull();

  // 2. Press Escape -> cancels drag without calling plans.update
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick();
  expect(root.querySelector('.calendar-drag-preview')).toBeNull();
  expect(planFixture.update).not.toHaveBeenCalled();
  const restored = col30.querySelector<HTMLElement>('.calendar-view-event')!;
  expect(restored.style.top).toBe(`${8.25 * 56}px`);
  vi.spyOn(restored, 'getBoundingClientRect').mockReturnValue({
    top: 462, bottom: 518, left: 102, right: 198, width: 96, height: 56, x: 102, y: 462, toJSON: () => ({}),
  });

  // 3. Drag across to next day (2026-10-01) and down +45 min (42px) -> 09:00-10:00
  // Use a deferred update promise to verify optimistic positioning prevents snapping back to the old slot on drop
  let resolveUpdate!: () => void;
  planFixture.update.mockImplementationOnce(
    (record: ObjectRecord, value: ObjectRecord['object']) =>
      new Promise((resolve) => {
        resolveUpdate = () => resolve({ ...record, object: value });
      }),
  );

  restored.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 150, clientY: 504 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 250, clientY: 546 }));
  await nextTick();
  // The ghost lives in the grid (so it can glide between days) and sits in the 10-01 column at 09:00.
  const crossDayGhost = root.querySelector<HTMLElement>('.calendar-view-grid > .calendar-drag-preview')!;
  expect(crossDayGhost.textContent).toContain('09:00 – 10:00');
  expect(crossDayGhost.style.top).toBe(`${9 * 56}px`);
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 250, clientY: 546 }));
  await nextTick();

  // Immediately after pointerup (while plans.update is still pending), the card must already sit in 2026-10-01 at 09:00
  expect(col30.querySelector('.calendar-view-event')).toBeNull();
  const droppedCard = col01.querySelector<HTMLElement>('.calendar-view-event')!;
  expect(droppedCard).not.toBeNull();
  expect(droppedCard.style.top).toBe(`${9 * 56}px`);
  expect(droppedCard.textContent).toContain('09:00 – 10:00');

  // Trailing synthetic click right after drag must be suppressed
  droppedCard.querySelector<HTMLButtonElement>('.calendar-view-event-body')!.click();
  expect(selectEvent).not.toHaveBeenCalled();

  resolveUpdate();
  await vi.waitFor(() => expect(planFixture.update).toHaveBeenCalledTimes(1));

  const moved = planFixture.update.mock.calls[0]![1];
  const movedStart = new Date(String(moved.properties.start));
  const movedEnd = new Date(String(moved.properties.end));
  expect(movedStart.getDate()).toBe(1);
  expect(movedStart.getHours()).toBe(9);
  expect(movedStart.getMinutes()).toBe(0);
  expect(movedEnd.getHours()).toBe(10);
  expect(movedEnd.getMinutes()).toBe(0);

  // Once the post-drag suppression lapses, a click anywhere on the card (not just on the title
  // text button) opens the detail; the resize handle never does.
  await new Promise((resolve) => setTimeout(resolve, 0));
  const landedCard = root.querySelector<HTMLElement>('.calendar-view-grid .calendar-view-event')!;
  landedCard.querySelector<HTMLElement>('.calendar-event-resize-handle')!.click();
  expect(selectEvent).not.toHaveBeenCalled();
  landedCard.click();
  expect(selectEvent).toHaveBeenCalledTimes(1);
  expect(selectEvent).toHaveBeenCalledWith('a00001');
  landedCard.querySelector<HTMLButtonElement>('.calendar-view-event-body')!.click();
  expect(selectEvent).toHaveBeenCalledTimes(2);
});

it('repositions the timeline scroll once initial loading finishes', async () => {
  app.unmount();
  const loading = ref(true);
  app = createApp(() => h(CalendarView, {
    date,
    mode: 'week',
    loading: loading.value,
    'onSelect-mode': selectMode,
    'onSelect-date': selectDate,
    'onVisible-month': selectDate,
    'onVisible-year': selectDate,
    'onVisible-timeline': selectDate,
  }));
  app.mount(root);
  await render();
  viewport = root.querySelector('.calendar-view')!;
  expect(viewport.scrollLeft).toBe(0);
  expect(viewport.scrollTop).toBe(0);

  loading.value = false;
  await render();
  expect(viewport.scrollLeft).toBeGreaterThan(0);
  expect(viewport.scrollTop).toBe(56 * 7);
});

it('defers timeline edge extension during horizontal scrollbar drags and avoids runaway loops', async () => {
  vi.useFakeTimers();
  try {
    // Week view with 42 initial days (dayWidth = 90px in jsdom, clientWidth = 682 -> ~7 days visible).
    const dayWidth = 90;
    const clientWidth = 682;
    let currentScrollWidth = 52 + 42 * dayWidth;
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: clientWidth });
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(viewport, 'scrollWidth', { configurable: true, get: () => currentScrollWidth });
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 514, left: 0, right: 696, width: 696, height: 514, x: 0, y: 0, toJSON: () => ({}),
    });

    const dayCount = () => viewport.querySelectorAll('.calendar-view-day-column').length;
    expect(dayCount()).toBe(42);

    // 1. Scrolling partway (e.g. 4 days from left edge = 360px, previously < clientWidth) must not extend.
    viewport.scrollLeft = 4 * dayWidth;
    viewport.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(300);
    await render();
    expect(dayCount()).toBe(42);

    // 2. Dragging the horizontal scrollbar thumb all the way to the left edge must NOT extend mid-drag.
    viewport.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 100, clientY: 508 }));
    for (let i = 0; i < 5; i++) {
      viewport.scrollLeft = 20;
      viewport.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(100);
      await render();
    }
    expect(dayCount()).toBe(42);
    expect(viewport.scrollLeft).toBe(20);

    // 3. Releasing the scrollbar extends once by 14 days and shifts scrollLeft inward.
    currentScrollWidth = 52 + 56 * dayWidth;
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    viewport.dispatchEvent(new Event('scrollend'));
    await render();
    expect(dayCount()).toBe(56);
    expect(viewport.scrollLeft).toBe(14 * dayWidth + 20);

    // 4. Shift+wheel scrolling near the right edge still extends immediately.
    now += 500;
    viewport.scrollLeft = currentScrollWidth - clientWidth - 30;
    wheel({ ctrlKey: false, shiftKey: true, deltaY: 20 });
    viewport.dispatchEvent(new Event('scroll'));
    await render();
    expect(dayCount()).toBe(70);
  } finally {
    vi.useRealTimers();
  }
});

it('slides the fixed-width timeline window on overscroll without teleporting and renders minimalist acceleration particles', async () => {
  vi.useFakeTimers();
  try {
    const dayWidth = 90;
    const clientWidth = 682;
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: clientWidth });
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(viewport, 'scrollWidth', {
      configurable: true,
      get: () => 52 + viewport.querySelectorAll('.calendar-view-day-column').length * dayWidth,
    });

    const track = root.querySelector<HTMLElement>('.calendar-escroll-track')!;
    const thumb = root.querySelector<HTMLElement>('.calendar-escroll-thumb')!;
    Object.defineProperty(track, 'clientWidth', { configurable: true, value: 660 });
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({
      top: 500, bottom: 514, left: 0, right: 660, width: 660, height: 14, x: 0, y: 500, toJSON: () => ({}),
    });

    const firstDayKey = () => viewport.querySelector<HTMLElement>('.calendar-view-day-column')?.dataset.day;
    viewport.dispatchEvent(new Event('scroll'));
    await render();
    const initialThumbLeft = parseFloat(thumb.style.left);
    const initialFirstDay = firstDayKey();
    expect(initialThumbLeft).toBeGreaterThan(0);

    // Grab the thumb and drag to the far-left edge (0px): stops cleanly without sliding the window.
    const startX = 200;
    thumb.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: startX }));
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: startX - initialThumbLeft }));
    await render();
    expect(viewport.scrollLeft).toBe(0);
    expect(thumb.classList.contains('is-overscrolling')).toBe(false);
    expect(root.querySelectorAll('.calendar-escroll-particle')).toHaveLength(0);
    expect(firstDayKey()).toBe(initialFirstDay);

    // Pull 40px past the left edge -> left directional gradient + elastic squash + minimalist particles.
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: startX - initialThumbLeft - 40 }));
    await render();
    expect(thumb.classList.contains('is-overscroll-start')).toBe(true);
    expect(thumb.style.transformOrigin).toBe('left center');
    const gentleHeadMix = parseFloat(thumb.style.getPropertyValue('--elastic-head-mix'));
    const gentleParticleCount = root.querySelectorAll('.calendar-escroll-particle').length;
    expect(gentleParticleCount).toBeGreaterThanOrEqual(3);

    // First RAF slides the fixed 42-day window leftward (total day count stays 42, first day moves earlier).
    vi.advanceTimersByTime(20);
    await render();
    expect(viewport.querySelectorAll('.calendar-view-day-column')).toHaveLength(42);
    expect(firstDayKey()! < initialFirstDay!).toBe(true);
    expect(viewport.scrollLeft).toBeLessThan(dayWidth);

    // Pull 160px past the left edge -> deeper directional gradient and more particles.
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: startX - initialThumbLeft - 160 }));
    await render();
    const fastHeadMix = parseFloat(thumb.style.getPropertyValue('--elastic-head-mix'));
    const fastParticleCount = root.querySelectorAll('.calendar-escroll-particle').length;
    expect(fastHeadMix).toBeGreaterThan(gentleHeadMix);
    expect(fastParticleCount).toBeGreaterThan(gentleParticleCount);

    // Releasing right after left overscroll keeps the thumb at the left edge even after
    // trailing scroll/scrollend events arrive (must not trigger 14-day extension or jump).
    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    viewport.dispatchEvent(new Event('scroll'));
    viewport.dispatchEvent(new Event('scrollend'));
    vi.advanceTimersByTime(200);
    await render();
    expect(thumb.classList.contains('is-overscrolling')).toBe(false);
    expect(thumb.classList.contains('is-rebounding')).toBe(true);
    expect(root.querySelectorAll('.calendar-escroll-particle')).toHaveLength(0);
    expect(viewport.querySelectorAll('.calendar-view-day-column')).toHaveLength(42);
    expect(parseFloat(thumb.style.left)).toBeLessThan(20);
  } finally {
    vi.useRealTimers();
  }
});

it('renders vertical elastic overscroll scrollbar for month and year views', async () => {
  vi.useFakeTimers();
  try {
    mode.value = 'year';
    await render();

    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 500 });
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 2400 });

    const track = root.querySelector<HTMLElement>('.calendar-escroll.is-vertical .calendar-escroll-track')!;
    const thumb = root.querySelector<HTMLElement>('.calendar-escroll.is-vertical .calendar-escroll-thumb')!;
    expect(track).not.toBeNull();
    expect(thumb).not.toBeNull();
    Object.defineProperty(track, 'clientHeight', { configurable: true, value: 492 });

    const firstYear = () => Number(viewport.querySelector<HTMLElement>('.calendar-year-section')?.dataset.year);
    const initialYear = firstYear();
    viewport.scrollTop = 700;
    viewport.dispatchEvent(new Event('scroll'));
    await render();
    const initialThumbTop = parseFloat(thumb.style.top);
    expect(initialThumbTop).toBeGreaterThan(0);

    // Drag up past the top edge -> vertical elastic squash + upward particles + fixed 3-year window slides earlier.
    const startY = 200;
    thumb.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientY: startY }));
    window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: startY - initialThumbTop - 80 }));
    await render();
    expect(thumb.classList.contains('is-overscroll-start')).toBe(true);
    expect(thumb.style.transformOrigin).toBe('center top');
    expect(root.querySelectorAll('.calendar-escroll-particle').length).toBeGreaterThan(0);

    viewport.scrollTop = 0;
    vi.advanceTimersByTime(34);
    await render();
    expect(viewport.querySelectorAll('.calendar-year-section')).toHaveLength(3);
    expect(firstYear()).toBeLessThan(initialYear);

    window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    await render();
    expect(thumb.classList.contains('is-overscrolling')).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('emits live visible-range as the timeline scrolls and switches scale, and clears it on unmount', async () => {
  const ranges: Array<{ start: string; end: string } | undefined> = [];
  app.unmount();
  mode.value = 'week';
  app = createApp(() => h(CalendarView, {
    date,
    mode: mode.value,
    'onSelect-mode': selectMode,
    'onSelect-date': selectDate,
    'onVisible-month': selectDate,
    'onVisible-year': selectDate,
    'onVisible-timeline': selectDate,
    'onVisible-range': (range: { start: string; end: string } | undefined) => { ranges.push(range); },
  }));
  app.mount(root);
  await render();
  viewport = root.querySelector('.calendar-view')!;

  // Week of 2026-09-30 (Wed): Mon 2026-09-28 .. Sun 2026-10-04
  expect(ranges.at(-1)).toEqual({ start: '2026-09-28', end: '2026-10-04' });

  // Scroll horizontally by +2 days -> 2026-09-30 .. 2026-10-06
  viewport.scrollLeft += 2 * 90;
  viewport.dispatchEvent(new Event('scroll'));
  await nextTick();
  expect(ranges.at(-1)).toEqual({ start: '2026-09-30', end: '2026-10-06' });

  // Switch to four-days mode -> 4-day range
  mode.value = 'four-days';
  await render();
  expect(ranges.at(-1)).toEqual({ start: '2026-09-30', end: '2026-10-03' });

  // Switch to day mode -> single day
  mode.value = 'day';
  await render();
  expect(ranges.at(-1)).toEqual({ start: '2026-09-30', end: '2026-09-30' });

  // Unmount clears the viewport range
  app.unmount();
  expect(ranges.at(-1)).toBeUndefined();
});

it('hand-pans month and year views from anywhere but keeps still clicks, per the pan setting', async () => {
  mode.value = 'year';
  await render();
  const scroller = root.querySelector<HTMLElement>('.calendar-view.calendar-view-year')!;
  expect(scroller.classList.contains('pans-on-drag')).toBe(true);
  const day = root.querySelector<HTMLButtonElement>('.calendar-year-days button')!;

  // A drag that starts on a day button pans, and the click that follows is swallowed.
  day.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 300 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 260 }));
  await nextTick();
  expect(scroller.classList.contains('is-panning')).toBe(true);
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 260 }));
  day.click();
  await nextTick();
  expect(scroller.classList.contains('is-panning')).toBe(false);
  expect(document.body.querySelector('.calendar-day-popover')).toBeNull();

  // A still press is an ordinary click.
  await new Promise((resolve) => setTimeout(resolve, 0));
  day.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 300 }));
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 101, clientY: 301 }));
  day.click();
  await nextTick();
  expect(document.body.querySelector('.calendar-day-popover')).not.toBeNull();

  // Month view follows the same setting; "off" never pans.
  mode.value = 'month';
  await render();
  const month = root.querySelector<HTMLElement>('.calendar-view.calendar-view-month')!;
  const cell = root.querySelector<HTMLElement>('.calendar-month-cell')!;
  setCalendarPanMode('off');
  await nextTick();
  expect(month.classList.contains('pans-on-drag')).toBe(false);
  cell.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 300 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 200 }));
  await nextTick();
  expect(month.classList.contains('is-panning')).toBe(false);
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 200 }));

  setCalendarPanMode('alt-drag');
  cell.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, altKey: true, clientX: 100, clientY: 300 }));
  window.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, altKey: true, clientX: 100, clientY: 200 }));
  await nextTick();
  expect(month.classList.contains('is-panning')).toBe(true);
  window.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 100, clientY: 200 }));
  setCalendarPanMode('drag');
});

it('renders the dedicated tasks view with unscheduled tasks, status grouping, and no wheel zoom', async () => {
  const localRoot = document.createElement('div');
  document.body.append(localRoot);
  const selected: string[] = [];
  const makeRecord = (id: string, name: string, type: 'event' | 'task', properties: Record<string, unknown>): ObjectRecord => ({
    path: `${id}.tano.json`,
    snapshot: { hash: 'h', content: '', modified: 0 },
    object: { version: 1, id, type, name, archived: false, description: '', properties },
  });
  const records = [
    makeRecord('t00001', '未排期任务', 'task', { status: 'in_progress' }),
    makeRecord('t00002', '逾期任务', 'event', { checkable: true, completed: false, due: '2020-01-01', status: 'blocked' }),
    makeRecord('t00003', '已完成任务', 'task', { status: 'done', completed: true }),
    makeRecord('e00001', '普通日程', 'event', { checkable: false, date: '2026-09-30' }),
  ];
  const localApp = createApp(() => h(CalendarView, {
    date,
    mode: 'week',
    planView: 'tasks',
    records,
    'onSelect-mode': selectMode,
    'onSelect-event': (id: string) => selected.push(id),
  }));
  localApp.mount(localRoot);
  await render();

  const tasksViewport = localRoot.querySelector<HTMLElement>('.calendar-view')!;
  expect(tasksViewport.getAttribute('aria-label')).toBe('任务视图');
  expect(localRoot.querySelector('.calendar-tasks-view')).not.toBeNull();
  expect(localRoot.textContent).toContain('未排期任务');
  expect(localRoot.textContent).toContain('逾期任务');
  expect(localRoot.textContent).not.toContain('普通日程');

  // Wheel zoom does not change calendar mode while in tasks view.
  selectMode.mockClear();
  now += 250;
  expect(wheel({ deltaY: 120 }, tasksViewport).defaultPrevented).toBe(false);
  expect(selectMode).not.toHaveBeenCalled();

  // Clicking a task emits select-event; toggling completion updates via plan store.
  await new Promise((resolve) => setTimeout(resolve, 0));
  localRoot.querySelector<HTMLButtonElement>('[data-task-group="unscheduled"] .calendar-tasks-item')!.click();
  expect(selected).toEqual(['t00001']);

  localRoot.querySelector<HTMLButtonElement>('[data-task-group="unscheduled"] .calendar-inline-check')!.click();
  await nextTick();
  expect(planFixture.update).toHaveBeenCalledTimes(1);

  // Filter menu switches grouping to status.
  localRoot.querySelector<HTMLButtonElement>('.calendar-filter-trigger')!.click();
  await nextTick();
  const byStatus = [...localRoot.querySelectorAll<HTMLButtonElement>('.calendar-filter-kinds button')]
    .find((btn) => btn.textContent?.includes('按状态'))!;
  byStatus.click();
  await nextTick();
  expect(localRoot.querySelector('[data-task-group="in-progress"]')?.textContent).toContain('未排期任务');
  expect(localRoot.querySelector('[data-task-group="blocked"]')?.textContent).toContain('逾期任务');

  localApp.unmount();
  localRoot.remove();
});

it('limits calendar event tooltips to truncated labels or extra details', async () => {
  const localRoot = document.createElement('div');
  document.body.append(localRoot);
  const start = new Date(2026, 8, 30, 10, 15).toISOString();
  const end = new Date(2026, 8, 30, 12, 0).toISOString();
  const start2 = new Date(2026, 8, 30, 14, 0).toISOString();
  const end2 = new Date(2026, 8, 30, 15, 0).toISOString();
  const records: ObjectRecord[] = [
    {
      path: 'e1.tano.json',
      snapshot: { hash: 'h1', content: '', modified: 0 },
      source: { scope: 'workspace', id: 'ws', name: 'markdown-test-workspace' },
      object: {
        version: 1,
        id: 'e00001',
        type: 'event',
        name: 'test',
        archived: false,
        description: '',
        properties: { checkable: false, start, end },
      },
    },
    {
      path: 'e2.tano.json',
      snapshot: { hash: 'h2', content: '', modified: 0 },
      source: { scope: 'workspace', id: 'ws', name: 'markdown-test-workspace' },
      object: {
        version: 1,
        id: 'e00002',
        type: 'event',
        name: '周会',
        archived: false,
        description: '# 议程\n讨论下周发布',
        properties: { checkable: false, start: start2, end: end2, location: '3F 会议室' },
      },
    },
  ];
  const localApp = createApp(() => h(CalendarView, {
    date,
    mode: 'week',
    records,
    'onSelect-mode': selectMode,
  }));
  localApp.mount(localRoot);
  await render();

  const plainCard = localRoot.querySelector<HTMLElement>('.calendar-view-event[data-plan-key="e00001"]')!;
  const richCard = localRoot.querySelector<HTMLElement>('.calendar-view-event[data-plan-key="e00002"]')!;

  expect(plainCard.dataset.tooltip).toBe('test · 10:15 – 12:00');
  expect(plainCard.dataset.tooltipTruncated).toBe('.calendar-view-event-body strong, .calendar-view-event-body span');

  expect(richCard.dataset.tooltip).toBe('周会 · 14:00 – 15:00\n3F 会议室\n议程');
  expect(richCard.dataset.tooltipTruncated).toBeUndefined();

  localApp.unmount();
  localRoot.remove();
});

it('opens event and date context menus across main calendar views', async () => {
  const localRoot = document.createElement('div');
  document.body.append(localRoot);
  const onSelectEvent = vi.fn();
  const onGoToday = vi.fn();
  const onOpenDailyNote = vi.fn();
  const start = new Date(2026, 8, 30, 10, 0).toISOString();
  const end = new Date(2026, 8, 30, 11, 0).toISOString();
  const records: ObjectRecord[] = [
    {
      path: 'task1.tano.json',
      snapshot: { hash: 'h1', content: '', modified: 0 },
      source: { scope: 'workspace', id: 'ws', name: 'ws' },
      object: {
        version: 1,
        id: 't00001',
        type: 'event',
        name: '交付复盘',
        archived: false,
        description: '',
        properties: { checkable: true, completed: false, start, end },
      },
    },
  ];
  const localMode = ref<CalendarViewMode>('week');
  const localApp = createApp(() =>
    h(CalendarView, {
      date,
      mode: localMode.value,
      records,
      canOpenDailyNote: true,
      'onSelect-event': onSelectEvent,
      'onGo-today': onGoToday,
      'onOpen-daily-note': onOpenDailyNote,
    }),
  );
  localApp.mount(localRoot);
  await render();

  // Right-click timeline event card -> PlanEventContextMenu
  const card = localRoot.querySelector<HTMLElement>('.calendar-view-event[data-plan-key="t00001"]')!;
  const cardEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 180 });
  card.dispatchEvent(cardEvent);
  await render();
  expect(cardEvent.defaultPrevented).toBe(true);
  const eventMenu = document.querySelector<HTMLElement>('.plan-event-context-menu')!;
  expect(eventMenu).not.toBeNull();
  const eventItems = [...eventMenu.querySelectorAll<HTMLButtonElement>('[role=menuitem]')];
  expect(eventItems.map((b) => b.textContent?.trim())).toEqual(['编辑任务', '标记完成', '归档任务']);
  eventItems[2]!.click();
  await render();
  expect(planFixture.update).toHaveBeenCalledWith(
    records[0],
    expect.objectContaining({ id: 't00001', archived: true }),
  );

  // Switch to month view and right-click an empty day cell -> PlanDateContextMenu
  localMode.value = 'month';
  await render();
  const cell = localRoot.querySelector<HTMLElement>('.calendar-month-cell[data-day="2026-10-05"]')!;
  const cellEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 220, clientY: 220 });
  cell.dispatchEvent(cellEvent);
  await render();
  expect(cellEvent.defaultPrevented).toBe(true);
  const dateMenu = document.querySelector<HTMLElement>('.plan-date-context-menu')!;
  expect(dateMenu).not.toBeNull();
  const dateItems = [...dateMenu.querySelectorAll<HTMLButtonElement>('[role=menuitem]')];
  expect(dateItems.map((b) => b.textContent?.trim())).toEqual([
    '在此日新建事件',
    '在此日新建任务',
    '打开当天笔记',
    '回到今天',
  ]);
  dateItems[3]!.click();
  await render();
  expect(onGoToday).toHaveBeenCalledTimes(1);

  localApp.unmount();
  localRoot.remove();
});
