import { computed, onUnmounted, ref, type ComputedRef, type Ref } from 'vue';
import { isPlanCompletionLocked, withPlanCompleted, type WorkspaceObject } from '@tano.page/protocol';
import { t, uiLocale } from '@tano.page/workbench/i18n';
import type { ObjectRecord } from '@tano.page/protocol';
import type { usePlanStore } from '../state/store';
import { usePlanSyncStore } from '../sync/store';
import {
  hasEventTime,
  isCheckableEvent,
  isEventCompleted,
  isEventOverdue,
  localDayKey,
  type CalendarDayEntry,
} from '../calendar';
import {
  DEFAULT_CLICK_DURATION_MINUTES,
  formatMinutesLabel,
  MIN_DURATION_MINUTES,
  minutesFromOffsetY,
  moveRecordToDay,
  moveRecordToSlot,
  PLAN_DRAG_MIME,
  planDateFromSlot,
  resizeRecordEnd,
  snapMinutes,
  SNAP_MINUTES,
} from '../calendar-interaction';
import type { TimedEventBlock } from '../timeline-layout';
import { planKey, planSourceLabel } from '../personal-plans';
import type { PlanDateValue } from '../plan-date';
import { isVirtualOccurrence } from '../recurrence';
import { CALENDAR_HOUR_HEIGHT } from './use-calendar-scroll';
import { useCalendarPanMode } from '../calendar-preferences';
import { createPanSession, PAN_THRESHOLD_PX, pointerMayPan, stopPanGlide, suppressNextClick as swallowNextClick } from '../drag-pan';

export interface SlotPreview {
  dayKey: string;
  top: number;
  height: number;
  label: string;
  startMinutes: number;
  endMinutes: number;
}

export interface ResizeState {
  record: ObjectRecord;
  key: string;
  day: Date;
  dayKey: string;
  startY: number;
  startMinutes: number;
  initialEndMinutes: number;
  previewEndMinutes: number;
}

export interface DropTarget {
  zone: 'timeline' | 'day';
  dayKey: string;
  minutes?: number;
}

export interface TimelineDragPreview {
  record: ObjectRecord;
  key: string;
  day: Date;
  dayKey: string;
  startMinutes: number;
  endMinutes: number;
  point: boolean;
  compact: boolean;
  top: number;
  height: number;
  timeLabel: string;
  /** The object exactly as it will be saved on drop, so live layout matches the landed state. */
  object: WorkspaceObject;
}

const DRAG_THRESHOLD_PX = 4;
const DAY_MINUTES = 24 * 60;

function parseDayKey(dayKey: string): Date {
  const [y, m, d] = dayKey.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export interface CalendarInteractionOptions {
  plans: ReturnType<typeof usePlanStore>;
  records: () => ObjectRecord[] | undefined;
  today: ComputedRef<string>;
  canCreate: ComputedRef<boolean>;
  window: Window;
  openQuickCreate: (planDate: PlanDateValue, checkable?: boolean, anchored?: boolean) => void | Promise<void>;
}

export function useCalendarInteractions(options: CalendarInteractionOptions) {
  const { plans, today, canCreate, window } = options;
  const hourHeight = CALENDAR_HOUR_HEIGHT;

  const pending = ref<string[]>([]);
  const interactionError = ref('');
  const optimisticObjects = ref<Record<string, WorkspaceObject>>({});

  function applyOptimistic(records: readonly ObjectRecord[]): readonly ObjectRecord[] {
    const overrides = optimisticObjects.value;
    if (!Object.keys(overrides).length) return records;
    let changed = false;
    const mapped = records.map((record) => {
      const override = overrides[planKey(record)];
      if (!override) return record;
      changed = true;
      return { ...record, object: override };
    });
    return changed ? mapped : records;
  }

  function canEditRecord(record: ObjectRecord) {
    if (isVirtualOccurrence(record)) return false;
    return typeof plans.canEdit === 'function' ? plans.canEdit(record) : false;
  }

  function canDragRecord(record: ObjectRecord) {
    return (
      canEditRecord(record) &&
      typeof plans.update === 'function' &&
      !pending.value.includes(planKey(record))
    );
  }

  function canToggleComplete(record: ObjectRecord) {
    return (
      isCheckableEvent(record) &&
      !isPlanCompletionLocked(record.object) &&
      canEditRecord(record) &&
      typeof plans.update === 'function' &&
      !pending.value.includes(planKey(record))
    );
  }

  async function updateRecordObject(record: ObjectRecord, next: WorkspaceObject) {
    const key = planKey(record);
    if (!canEditRecord(record) || typeof plans.update !== 'function' || pending.value.includes(key)) return;
    pending.value.push(key);
    optimisticObjects.value = { ...optimisticObjects.value, [key]: next };
    interactionError.value = '';
    try {
      await plans.update(record, next);
    } catch (reason) {
      interactionError.value = String(reason);
    } finally {
      pending.value = pending.value.filter((id) => id !== key);
      const { [key]: _removed, ...rest } = optimisticObjects.value;
      optimisticObjects.value = rest;
    }
  }

  function toggleComplete(record: ObjectRecord) {
    if (!canToggleComplete(record)) return;
    return updateRecordObject(record, withPlanCompleted(record.object, !isEventCompleted(record)));
  }

  function archiveRecord(record: ObjectRecord) {
    if (!canEditRecord(record)) return;
    return updateRecordObject(record, { ...record.object, archived: true });
  }

  // --- Timeline Blank-Space Gestures ---
  // Click: proposes a pending 1-hour range (with a "+"); its bottom handle stretches the end
  // like an event's, and clicking the range opens quick-create beside it.
  // Drag (per the "calendar pan" setting): pans the timeline in both axes with a short
  // inertial glide on release — on a plain drag, only with Alt held, or never. A drag never
  // creates anything; a drag that may not pan simply does nothing.

  /** `confirmed`: the quick-create popover is open for it, so it reads as an untitled event. */
  /** `seq` identifies one proposal: moving or stretching it keeps the same element. */
  const pendingSlot = ref<SlotPreview & { day: Date; seq: number; confirmed?: boolean }>();
  let pendingSeq = 0;
  const pendingResizing = ref(false);
  const pendingMoving = ref(false);
  const panning = ref(false);
  const panMode = useCalendarPanMode();
  // In "Alt + drag" mode, holding Alt alone already shows the grab cursor over pannable space.
  const altHeld = ref(false);
  const panReady = computed(() => panMode.value === 'drag' || (panMode.value === 'alt-drag' && altHeld.value));
  function onModifierKey(event: KeyboardEvent) {
    altHeld.value = event.key === 'Alt' ? event.type === 'keydown' : event.altKey;
  }
  // The key may be released while another window has focus; the next pointer move tells.
  function onModifierPointer(event: PointerEvent) {
    if (event.altKey !== altHeld.value) altHeld.value = event.altKey;
  }
  function clearModifier() {
    altHeld.value = false;
  }
  window.addEventListener('keydown', onModifierKey);
  window.addEventListener('keyup', onModifierKey);
  window.addEventListener('pointermove', onModifierPointer, { passive: true });
  window.addEventListener('blur', clearModifier);

  function slotFromMinutes(dayKey: string, startMinutes: number, endMinutes: number): SlotPreview {
    return {
      dayKey,
      top: (startMinutes / 60) * hourHeight,
      height: Math.max(22, ((endMinutes - startMinutes) / 60) * hourHeight),
      label: `${formatMinutesLabel(startMinutes)} – ${formatMinutesLabel(endMinutes)}`,
      startMinutes,
      endMinutes,
    };
  }

  function columnOffsetY(column: HTMLElement, clientY: number) {
    const rect = column.getBoundingClientRect();
    return Math.max(0, Math.min(rect.height || 24 * hourHeight, clientY - rect.top));
  }

  interface BlankGesture {
    day: Date;
    dayKey: string;
    column: HTMLElement;
    scroller: HTMLElement | null;
    touch: boolean;
    canPan: boolean;
    startX: number;
    startY: number;
    pan?: ReturnType<typeof createPanSession>;
    mode: 'pending' | 'pan';
  }
  let blankGesture: BlankGesture | undefined;

  function startSlotSelection(day: Date, event: PointerEvent) {
    if (event.button !== 0 || event.target !== event.currentTarget || resizing.value) return;
    stopPanGlide(window);
    const column = event.currentTarget as HTMLElement;
    const touch = event.pointerType === 'touch';
    // Mouse/pen pans by hand; keep the browser from starting a text selection meanwhile.
    if (!touch) event.preventDefault();
    blankGesture = {
      day,
      dayKey: localDayKey(day),
      column,
      scroller: column.closest<HTMLElement>('.calendar-view'),
      touch,
      canPan: pointerMayPan(panMode.value, event),
      startX: event.clientX,
      startY: event.clientY,
      mode: 'pending',
    };
    window.addEventListener('pointermove', moveSlotSelection);
    window.addEventListener('pointerup', endSlotSelection);
    window.addEventListener('pointercancel', cancelSlotSelection);
  }

  function moveSlotSelection(event: PointerEvent) {
    const gesture = blankGesture;
    if (!gesture) return;
    if (gesture.mode === 'pending') {
      if (Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) < PAN_THRESHOLD_PX) return;
      // Touch scrolls natively; a drag that may not pan is not a click either.
      if (gesture.touch || !gesture.canPan || !gesture.scroller) {
        cancelSlotSelection();
        return;
      }
      gesture.mode = 'pan';
      gesture.pan = createPanSession(window, gesture.scroller, gesture.startX, gesture.startY, event.timeStamp || performance.now());
      panning.value = true;
    }
    gesture.pan?.move(event.clientX, event.clientY, event.timeStamp || performance.now());
  }

  function cleanupSlotListeners() {
    window.removeEventListener('pointermove', moveSlotSelection);
    window.removeEventListener('pointerup', endSlotSelection);
    window.removeEventListener('pointercancel', cancelSlotSelection);
  }
  function cancelSlotSelection() {
    cleanupSlotListeners();
    blankGesture = undefined;
    panning.value = false;
  }
  function endSlotSelection(event: PointerEvent) {
    const gesture = blankGesture;
    cancelSlotSelection();
    if (!gesture) return;
    if (gesture.mode === 'pan') {
      gesture.pan?.release(event.timeStamp || performance.now());
      return;
    }
    if (!canCreate.value) return;
    const raw = Math.max(0, Math.min(DAY_MINUTES - SNAP_MINUTES, (columnOffsetY(gesture.column, gesture.startY) / hourHeight) * 60));
    const startMinutes = Math.floor(raw / SNAP_MINUTES) * SNAP_MINUTES;
    const endMinutes = Math.min(DAY_MINUTES, startMinutes + DEFAULT_CLICK_DURATION_MINUTES);
    pendingSlot.value = { ...slotFromMinutes(gesture.dayKey, startMinutes, endMinutes), day: gesture.day, seq: ++pendingSeq };
  }

  // Dragging the pending range moves it like an event (any day, 15-minute steps, same length).
  interface PendingMove {
    startX: number;
    startY: number;
    grabOffsetY: number;
    duration: number;
    gridEl: HTMLElement | null;
    moved: boolean;
  }
  let pendingMove: PendingMove | undefined;

  function startPendingMove(event: PointerEvent) {
    const pending = pendingSlot.value;
    if (event.button !== 0 || !pending) return;
    if (event.pointerType !== 'touch') event.preventDefault();
    stopPanGlide(window);
    const element = event.currentTarget as HTMLElement;
    const rect = element.getBoundingClientRect();
    pendingMove = {
      startX: event.clientX,
      startY: event.clientY,
      grabOffsetY: Math.max(0, Math.min(rect.height || 0, event.clientY - rect.top)),
      duration: pending.endMinutes - pending.startMinutes,
      gridEl: element.closest<HTMLElement>('.calendar-view-grid'),
      moved: false,
    };
    window.addEventListener('pointermove', movePendingMove);
    window.addEventListener('pointerup', endPendingMove);
    window.addEventListener('pointercancel', endPendingMove);
  }
  function movePendingMove(event: PointerEvent) {
    const state = pendingMove;
    const pending = pendingSlot.value;
    if (!state || !pending) return;
    if (!state.moved) {
      if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < PAN_THRESHOLD_PX) return;
      state.moved = true;
      pendingMoving.value = true;
    }
    const col = resolveTimelineColumnAtX(state.gridEl, event.clientX);
    const dayKey = col?.dataset.day;
    if (!col || !dayKey) return;
    const offsetY = event.clientY - col.getBoundingClientRect().top - state.grabOffsetY;
    const startMinutes = Math.max(0, Math.min(DAY_MINUTES - state.duration, minutesFromOffsetY(offsetY, hourHeight)));
    if (dayKey === pending.dayKey && startMinutes === pending.startMinutes) return;
    pendingSlot.value = {
      ...pending,
      ...slotFromMinutes(dayKey, startMinutes, startMinutes + state.duration),
      day: dayKey === pending.dayKey ? pending.day : parseDayKey(dayKey),
    };
  }
  function cleanupPendingMoveListeners() {
    window.removeEventListener('pointermove', movePendingMove);
    window.removeEventListener('pointerup', endPendingMove);
    window.removeEventListener('pointercancel', endPendingMove);
  }
  function endPendingMove() {
    const state = pendingMove;
    cleanupPendingMoveListeners();
    pendingMove = undefined;
    pendingMoving.value = false;
    // A move is not a click: keep quick-create closed.
    if (state?.moved) swallowNextClick(window);
  }

  // Bottom-edge handle of the pending range: stretches its end time like an event's handle.
  interface PendingResize {
    startY: number;
    initialEnd: number;
    moved: boolean;
  }
  let pendingResize: PendingResize | undefined;

  function startPendingResize(event: PointerEvent) {
    const pending = pendingSlot.value;
    if (event.button !== 0 || !pending) return;
    stopPanGlide(window);
    pendingResize = { startY: event.clientY, initialEnd: pending.endMinutes, moved: false };
    pendingResizing.value = true;
    window.addEventListener('pointermove', movePendingResize);
    window.addEventListener('pointerup', endPendingResize);
    window.addEventListener('pointercancel', endPendingResize);
  }
  function movePendingResize(event: PointerEvent) {
    const state = pendingResize;
    const pending = pendingSlot.value;
    if (!state || !pending) return;
    const delta = ((event.clientY - state.startY) / hourHeight) * 60;
    const endMinutes = Math.max(
      pending.startMinutes + MIN_DURATION_MINUTES,
      Math.min(DAY_MINUTES, snapMinutes(state.initialEnd + delta)),
    );
    if (endMinutes === pending.endMinutes) return;
    state.moved = true;
    pendingSlot.value = {
      ...pending,
      ...slotFromMinutes(pending.dayKey, pending.startMinutes, endMinutes),
    };
  }
  function cleanupPendingResizeListeners() {
    window.removeEventListener('pointermove', movePendingResize);
    window.removeEventListener('pointerup', endPendingResize);
    window.removeEventListener('pointercancel', endPendingResize);
  }
  function endPendingResize() {
    const state = pendingResize;
    cleanupPendingResizeListeners();
    pendingResize = undefined;
    pendingResizing.value = false;
    // Releasing over the range itself must not also open quick-create.
    if (state?.moved) swallowNextClick(window);
  }

  // --- Month / Year Hand-Panning ---
  // These views are mostly day cells and buttons, so a pan may start anywhere except on
  // something that drags or edits itself. A still press stays a normal click; once the
  // pointer travels, the view follows it and the trailing click is swallowed.
  interface ViewPan {
    scroller: HTMLElement;
    startX: number;
    startY: number;
    session?: ReturnType<typeof createPanSession>;
  }
  let viewPan: ViewPan | undefined;

  function startViewPan(event: PointerEvent) {
    if (event.button !== 0 || !pointerMayPan(panMode.value, event)) return;
    const target = event.target as Element | null;
    if (target?.closest('[draggable="true"], input, textarea, select, [contenteditable="true"]')) return;
    stopPanGlide(window);
    viewPan = { scroller: event.currentTarget as HTMLElement, startX: event.clientX, startY: event.clientY };
    window.addEventListener('pointermove', moveViewPan);
    window.addEventListener('pointerup', endViewPan);
    window.addEventListener('pointercancel', cancelViewPan);
  }
  function moveViewPan(event: PointerEvent) {
    const pan = viewPan;
    if (!pan) return;
    const now = event.timeStamp || performance.now();
    if (!pan.session) {
      if (Math.hypot(event.clientX - pan.startX, event.clientY - pan.startY) < PAN_THRESHOLD_PX) return;
      window.getSelection?.()?.removeAllRanges();
      pan.session = createPanSession(window, pan.scroller, pan.startX, pan.startY, now);
      panning.value = true;
    }
    pan.session.move(event.clientX, event.clientY, now);
  }
  function cleanupViewPanListeners() {
    window.removeEventListener('pointermove', moveViewPan);
    window.removeEventListener('pointerup', endViewPan);
    window.removeEventListener('pointercancel', cancelViewPan);
  }
  function cancelViewPan() {
    cleanupViewPanListeners();
    viewPan = undefined;
    panning.value = false;
  }
  function endViewPan(event: PointerEvent) {
    const pan = viewPan;
    cancelViewPan();
    if (!pan?.session) return;
    swallowNextClick(window);
    pan.session.release(event.timeStamp || performance.now());
  }

  function confirmPendingSlot() {
    const pending = pendingSlot.value;
    if (!pending || pending.confirmed) return;
    if (!canCreate.value) {
      pendingSlot.value = undefined;
      return;
    }
    // Keep the range on screen as the draft's placeholder; the form opens beside it.
    pendingSlot.value = { ...pending, confirmed: true };
    void options.openQuickCreate(planDateFromSlot(pending.day, pending.startMinutes, pending.endMinutes), false, true);
  }
  function dismissPendingSlot() {
    pendingSlot.value = undefined;
  }

  function onPendingKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && pendingSlot.value) pendingSlot.value = undefined;
  }
  window.addEventListener('keydown', onPendingKeydown);

  // --- Bottom-Edge Resize ---
  const resizing = ref<ResizeState>();

  function startResize(item: TimedEventBlock, day: Date, event: PointerEvent) {
    if (event.button !== 0 || !canDragRecord(item.record) || item.point) return;
    const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
    const startMinutes = Math.max(0, Math.round((item.visibleStart - dayStart) / 60_000));
    const initialEndMinutes = Math.max(
      startMinutes + MIN_DURATION_MINUTES,
      Math.round((item.visibleEnd - dayStart) / 60_000),
    );
    resizing.value = {
      record: item.record,
      key: planKey(item.record),
      day,
      dayKey: localDayKey(day),
      startY: event.clientY,
      startMinutes,
      initialEndMinutes,
      previewEndMinutes: initialEndMinutes,
    };
    window.addEventListener('pointermove', moveResize);
    window.addEventListener('pointerup', endResize);
    window.addEventListener('pointercancel', cancelResize);
  }
  function moveResize(event: PointerEvent) {
    if (!resizing.value) return;
    const deltaMinutes = ((event.clientY - resizing.value.startY) / hourHeight) * 60;
    resizing.value.previewEndMinutes = Math.max(
      resizing.value.startMinutes + MIN_DURATION_MINUTES,
      Math.min(24 * 60, snapMinutes(resizing.value.initialEndMinutes + deltaMinutes)),
    );
  }
  function cleanupResizeListeners() {
    window.removeEventListener('pointermove', moveResize);
    window.removeEventListener('pointerup', endResize);
    window.removeEventListener('pointercancel', cancelResize);
  }
  function cancelResize() {
    cleanupResizeListeners();
    resizing.value = undefined;
  }
  function endResize() {
    const state = resizing.value;
    cleanupResizeListeners();
    resizing.value = undefined;
    if (!state || state.previewEndMinutes === state.initialEndMinutes) return;
    const next = resizeRecordEnd(state.record.object, state.day, state.previewEndMinutes);
    void updateRecordObject(state.record, next);
  }

  // --- Drag Move (Pointer for Timeline Timed Events, HTML5 DnD for Sidebar / All-Day / Month) ---
  const draggingKey = ref<string>();
  const dropTarget = ref<DropTarget>();
  const dragPreview = ref<TimelineDragPreview>();
  const justDroppedKey = ref<string>();
  let justDroppedRaf1 = 0;
  let justDroppedRaf2 = 0;
  let suppressNextClick = false;

  function clearJustDropped() {
    if (justDroppedRaf1) window.cancelAnimationFrame(justDroppedRaf1);
    if (justDroppedRaf2) window.cancelAnimationFrame(justDroppedRaf2);
    justDroppedRaf1 = 0;
    justDroppedRaf2 = 0;
    justDroppedKey.value = undefined;
  }

  function markJustDropped(key: string) {
    clearJustDropped();
    justDroppedKey.value = key;
    if (typeof window.requestAnimationFrame === 'function') {
      justDroppedRaf1 = window.requestAnimationFrame(() => {
        justDroppedRaf1 = 0;
        justDroppedRaf2 = window.requestAnimationFrame(() => {
          justDroppedRaf2 = 0;
          if (justDroppedKey.value === key) justDroppedKey.value = undefined;
        });
      });
    } else {
      window.setTimeout(() => {
        if (justDroppedKey.value === key) justDroppedKey.value = undefined;
      }, 32);
    }
  }

  interface PointerDragState {
    record: ObjectRecord;
    key: string;
    sourceDay: Date;
    sourceDayKey: string;
    startX: number;
    startY: number;
    grabOffsetY: number;
    initialStartMinutes: number;
    durationMinutes: number;
    point: boolean;
    active: boolean;
    gridEl: HTMLElement | null;
    daysHeaderEl: HTMLElement | null;
  }
  let pointerDrag: PointerDragState | undefined;

  function consumeSuppressedClick() {
    if (!suppressNextClick) return false;
    suppressNextClick = false;
    return true;
  }

  function resolveTimelineColumnAtX(gridEl: HTMLElement | null, clientX: number): HTMLElement | null {
    if (!gridEl) return null;
    const cols = gridEl.querySelectorAll<HTMLElement>('.calendar-view-day-column[data-day]');
    if (!cols.length) return null;
    let first: HTMLElement | null = null;
    let last: HTMLElement | null = null;
    for (const col of cols) {
      const rect = col.getBoundingClientRect();
      if (!first) first = col;
      last = col;
      if (clientX >= rect.left && clientX <= rect.right) return col;
    }
    if (first && clientX < first.getBoundingClientRect().left) return first;
    return last;
  }

  function resolveBannerCellAt(daysHeaderEl: HTMLElement | null, clientX: number, clientY: number): HTMLElement | null {
    if (!daysHeaderEl) return null;
    const cells = daysHeaderEl.querySelectorAll<HTMLElement>('.calendar-view-date-events[data-day]');
    for (const cell of cells) {
      const rect = cell.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return cell;
      }
    }
    return null;
  }

  function buildDragPreview(state: PointerDragState, day: Date, dayKey: string, startMinutes: number): TimelineDragPreview {
    const endMinutes = state.point
      ? startMinutes
      : Math.min(DAY_MINUTES, startMinutes + Math.max(MIN_DURATION_MINUTES, state.durationMinutes));
    const height = state.point ? 24 : Math.max(22, ((endMinutes - startMinutes) / 60) * hourHeight);
    return {
      record: state.record,
      key: state.key,
      day,
      dayKey,
      startMinutes,
      endMinutes,
      point: state.point,
      compact: !state.point && height < 44,
      top: (startMinutes / 60) * hourHeight,
      height,
      timeLabel: state.point
        ? formatMinutesLabel(startMinutes)
        : `${formatMinutesLabel(startMinutes)} – ${formatMinutesLabel(endMinutes)}`,
      object: moveRecordToSlot(state.record.object, day, startMinutes),
    };
  }

  function startEventDrag(item: TimedEventBlock, day: Date, event: PointerEvent) {
    if (event.button !== 0 || !canDragRecord(item.record) || resizing.value) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('.calendar-inline-check, .calendar-event-resize-handle')) return;
    clearJustDropped();
    const cardEl = event.currentTarget as HTMLElement;
    const cardRect = cardEl.getBoundingClientRect();
    const grabOffsetY = Math.max(0, Math.min(cardRect.height || 0, event.clientY - cardRect.top));
    const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
    const initialStartMinutes = Math.max(0, Math.round((item.visibleStart - dayStart) / 60_000));
    const props = item.record.object.properties;
    const rawDuration =
      !item.point && props.start && props.end
        ? Math.round((Date.parse(String(props.end)) - Date.parse(String(props.start))) / 60_000)
        : 0;
    const durationMinutes = item.point ? 0 : Math.max(MIN_DURATION_MINUTES, rawDuration || 60);
    const innerEl = cardEl.closest<HTMLElement>('.calendar-view-inner');
    pointerDrag = {
      record: item.record,
      key: planKey(item.record),
      sourceDay: day,
      sourceDayKey: localDayKey(day),
      startX: event.clientX,
      startY: event.clientY,
      grabOffsetY,
      initialStartMinutes,
      durationMinutes,
      point: item.point,
      active: false,
      gridEl: innerEl?.querySelector<HTMLElement>('.calendar-view-grid') ?? null,
      daysHeaderEl: innerEl?.querySelector<HTMLElement>('.calendar-view-days') ?? null,
    };
    window.addEventListener('pointermove', moveEventDrag);
    window.addEventListener('pointerup', endEventDrag);
    window.addEventListener('pointercancel', cancelEventDrag);
    window.addEventListener('keydown', onEventDragKeydown);
  }

  function moveEventDrag(event: PointerEvent) {
    const state = pointerDrag;
    if (!state) return;
    if (!state.active) {
      if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < DRAG_THRESHOLD_PX) return;
      state.active = true;
      draggingKey.value = state.key;
    }
    const bannerCell = resolveBannerCellAt(state.daysHeaderEl, event.clientX, event.clientY);
    if (bannerCell?.dataset.day) {
      dragPreview.value = undefined;
      dropTarget.value = { zone: 'day', dayKey: bannerCell.dataset.day };
      return;
    }
    const col = resolveTimelineColumnAtX(state.gridEl, event.clientX);
    if (!col?.dataset.day) return;
    const colRect = col.getBoundingClientRect();
    const rawOffsetY = event.clientY - colRect.top - state.grabOffsetY;
    const maxStart = state.point ? DAY_MINUTES : DAY_MINUTES - MIN_DURATION_MINUTES;
    const startMinutes = Math.max(0, Math.min(maxStart, minutesFromOffsetY(rawOffsetY, hourHeight)));
    const targetDayKey = col.dataset.day;
    const targetDay = targetDayKey === state.sourceDayKey ? state.sourceDay : parseDayKey(targetDayKey);
    dropTarget.value = undefined;
    const current = dragPreview.value;
    // Only publish a new preview when the snapped slot changes; every new preview re-lays out
    // the affected day columns and restarts the avoidance transitions.
    if (current && current.dayKey === targetDayKey && current.startMinutes === startMinutes) return;
    dragPreview.value = buildDragPreview(state, targetDay, targetDayKey, startMinutes);
  }

  function cleanupEventDragListeners() {
    window.removeEventListener('pointermove', moveEventDrag);
    window.removeEventListener('pointerup', endEventDrag);
    window.removeEventListener('pointercancel', cancelEventDrag);
    window.removeEventListener('keydown', onEventDragKeydown);
  }

  function onEventDragKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelEventDrag();
    }
  }

  function cancelEventDrag() {
    const wasActive = Boolean(pointerDrag?.active);
    cleanupEventDragListeners();
    pointerDrag = undefined;
    draggingKey.value = undefined;
    dragPreview.value = undefined;
    dropTarget.value = undefined;
    if (wasActive) {
      suppressNextClick = true;
      window.setTimeout(() => { suppressNextClick = false; }, 0);
    }
  }

  function endEventDrag() {
    const state = pointerDrag;
    const preview = dragPreview.value;
    const target = dropTarget.value;
    cleanupEventDragListeners();
    pointerDrag = undefined;
    draggingKey.value = undefined;
    dragPreview.value = undefined;
    dropTarget.value = undefined;
    if (!state || !state.active) return;
    markJustDropped(state.key);
    suppressNextClick = true;
    window.setTimeout(() => { suppressNextClick = false; }, 0);
    if (preview) {
      if (preview.dayKey === state.sourceDayKey && preview.startMinutes === state.initialStartMinutes) return;
      void updateRecordObject(state.record, preview.object);
      return;
    }
    if (target?.zone === 'day' && target.dayKey !== state.sourceDayKey) {
      const next = moveRecordToDay(state.record.object, parseDayKey(target.dayKey));
      void updateRecordObject(state.record, next);
    }
  }

  function allEditablePool(): readonly ObjectRecord[] {
    const fromStore = typeof plans.recordsFor === 'function' ? plans.recordsFor('all') : [];
    if (fromStore.length) return fromStore;
    return options.records() ?? plans.records;
  }
  function resolveDraggedRecord(event: DragEvent): ObjectRecord | undefined {
    const key = event.dataTransfer?.getData(PLAN_DRAG_MIME) || draggingKey.value;
    if (!key) return undefined;
    return allEditablePool().find((record) => planKey(record) === key);
  }
  function hasPlanDrag(event: DragEvent) {
    const types = event.dataTransfer?.types;
    return Boolean(draggingKey.value || (types && [...types].includes(PLAN_DRAG_MIME)));
  }
  function onEventDragStart(record: ObjectRecord, event: DragEvent) {
    if (!canDragRecord(record) || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    const key = planKey(record);
    draggingKey.value = key;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(PLAN_DRAG_MIME, key);
    event.dataTransfer.setData('text/plain', record.object.name);
  }
  function onEventDragEnd() {
    draggingKey.value = undefined;
    dropTarget.value = undefined;
  }
  function onTimelineDragOver(day: Date, event: DragEvent) {
    if (!hasPlanDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const minutes = Math.max(
      0,
      Math.min(DAY_MINUTES - MIN_DURATION_MINUTES, minutesFromOffsetY(event.clientY - rect.top, hourHeight)),
    );
    dropTarget.value = { zone: 'timeline', dayKey: localDayKey(day), minutes };
  }
  function onTimelineDrop(day: Date, event: DragEvent) {
    const record = resolveDraggedRecord(event);
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const minutes = Math.max(
      0,
      Math.min(DAY_MINUTES - MIN_DURATION_MINUTES, minutesFromOffsetY(event.clientY - rect.top, hourHeight)),
    );
    draggingKey.value = undefined;
    dropTarget.value = undefined;
    if (!record || !canDragRecord(record)) return;
    const next = moveRecordToSlot(record.object, day, minutes);
    void updateRecordObject(record, next);
  }
  function onDayDragOver(day: Date, event: DragEvent) {
    if (!hasPlanDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    dropTarget.value = { zone: 'day', dayKey: localDayKey(day) };
  }
  function onDayDrop(day: Date, event: DragEvent) {
    const record = resolveDraggedRecord(event);
    draggingKey.value = undefined;
    dropTarget.value = undefined;
    if (!record || !canDragRecord(record)) return;
    const next = moveRecordToDay(record.object, day);
    void updateRecordObject(record, next);
  }
  function onDragLeave(zone: 'timeline' | 'day', dayKey: string, event: DragEvent) {
    const related = event.relatedTarget as Node | null;
    if (!related || !(event.currentTarget as HTMLElement).contains(related)) {
      if (dropTarget.value?.zone === zone && dropTarget.value?.dayKey === dayKey) {
        dropTarget.value = undefined;
      }
    }
  }

  let planSync: ReturnType<typeof usePlanSyncStore> | undefined;
  try {
    planSync = usePlanSyncStore();
  } catch {
    planSync = undefined;
  }

  // --- Shared Presentation Helpers ---
  function itemToneStyle(record: ObjectRecord): Record<string, string> | undefined {
    const tone = planSync?.sourceColorCssOfRecord(record);
    return tone ? { '--tone': tone } : undefined;
  }

  function itemClasses(record: ObjectRecord, kind?: CalendarDayEntry['kind']) {
    const checkable = isCheckableEvent(record);
    const completed = isEventCompleted(record);
    const overdue = isEventOverdue(record, today.value);
    return {
      'is-task': checkable,
      'is-schedule': !checkable,
      'is-completed': completed,
      'is-overdue': overdue,
      'is-due': kind === 'due',
      'is-timed': kind === 'timed',
      'is-personal': record.source?.scope === 'personal',
      'is-synced': !!record.object.properties.syncConnection,
      'is-draggable': kind !== 'due' && canDragRecord(record),
      'is-dragging': draggingKey.value === planKey(record),
    };
  }

  function clockLabel(value: unknown) {
    return new Date(String(value)).toLocaleTimeString(uiLocale.value, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  function entryTime(entry: CalendarDayEntry) {
    if (entry.kind === 'due') return t('截止');
    const { record } = entry;
    if (record.object.properties.allDay === true) return t('全天');
    if (!hasEventTime(record)) return t('仅日期');
    return new Date(String(record.object.properties.start)).toLocaleTimeString(uiLocale.value, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  function descriptionSummary(text: unknown) {
    if (typeof text !== 'string') return '';
    const line = text
      .split(/\r?\n/)
      .map((part) => part.replace(/^\s*(?:[#>*+-]+|\d+\.)\s+/, '').trim())
      .find(Boolean);
    if (!line) return '';
    return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
  }

  function entryStatusLabel(entry: CalendarDayEntry) {
    if (isEventOverdue(entry.record, today.value)) return t('逾期');
    if (isEventCompleted(entry.record)) return t('已完成');
    if (isCheckableEvent(entry.record)) {
      const status = typeof entry.record.object.properties.status === 'string'
        ? entry.record.object.properties.status.trim()
        : '';
      if (status && status !== '待处理' && status !== '已完成') return status;
    }
    return '';
  }

  function entryTooltip(
    entry: CalendarDayEntry,
    options: { time?: string; surface: 'timeline' | 'banner' | 'month' },
  ) {
    const { record } = entry;
    const location = typeof record.object.properties.location === 'string'
      ? record.object.properties.location.trim()
      : '';
    const summary = descriptionSummary(record.object.description);
    const status = entryStatusLabel(entry);
    const source =
      planSync?.connectionOfRecord(record)
        ? planSync.sourceLabelOfRecord(record)
        : plans.view === 'all'
          ? planSourceLabel(record)
          : '';

    let time = options.time ?? '';
    let timeIsExtra = false;
    if (options.surface === 'month') {
      if (entry.kind === 'due') {
        time = t('截止');
        timeIsExtra = true;
      } else if (entry.kind === 'timed') {
        const { start, end } = record.object.properties;
        const startLabel = entryTime(entry);
        const hasRange = Boolean(end) && Date.parse(String(end)) > Date.parse(String(start));
        time = hasRange ? `${startLabel} – ${clockLabel(end)}` : startLabel;
        timeIsExtra = hasRange;
      } else {
        time = '';
      }
    } else if (options.surface === 'banner') {
      if (entry.kind === 'due') {
        time = t('截止');
        timeIsExtra = true;
      } else {
        time = '';
      }
    }

    const header = [record.object.name, time, source, status].filter(Boolean).join(' · ');
    const text = [header, location, summary].filter(Boolean).join('\n');
    const hasExtra = Boolean(status || source || location || summary || timeIsExtra);
    return {
      text,
      onlyWhenTruncated: !hasExtra,
    };
  }

  function entryTooltipAttrs(
    entry: CalendarDayEntry,
    options: { time?: string; surface: 'timeline' | 'banner' | 'month'; truncateSelector: string },
  ) {
    const { text, onlyWhenTruncated } = entryTooltip(entry, options);
    return {
      'data-tooltip': text || undefined,
      'data-tooltip-truncated': onlyWhenTruncated ? options.truncateSelector : undefined,
    };
  }

  function timedEventStyle(item: TimedEventBlock, day: Date) {
    const widthPct = 100 / item.columnCount;
    const leftPct = item.column * widthPct;
    let height = item.height;
    if (
      resizing.value &&
      resizing.value.key === planKey(item.record) &&
      resizing.value.dayKey === localDayKey(day)
    ) {
      height = Math.max(
        22,
        ((resizing.value.previewEndMinutes - resizing.value.startMinutes) / 60) * hourHeight,
      );
    }
    const tone = planSync?.sourceColorCssOfRecord(item.record);
    return {
      top: `${item.top}px`,
      height: `${height}px`,
      left: `calc(${leftPct}% + 2px)`,
      width: `calc(${widthPct}% - 4px)`,
      ...(tone ? { '--tone': tone } : {}),
    };
  }

  onUnmounted(() => {
    cleanupSlotListeners();
    cleanupPendingResizeListeners();
    cleanupPendingMoveListeners();
    cleanupViewPanListeners();
    stopPanGlide(window);
    window.removeEventListener('keydown', onPendingKeydown);
    window.removeEventListener('keydown', onModifierKey);
    window.removeEventListener('keyup', onModifierKey);
    window.removeEventListener('pointermove', onModifierPointer);
    window.removeEventListener('blur', clearModifier);
    cleanupResizeListeners();
    cleanupEventDragListeners();
    clearJustDropped();
  });

  return {
    pending,
    interactionError,
    applyOptimistic,
    canEditRecord,
    canDragRecord,
    canToggleComplete,
    toggleComplete,
    archiveRecord,
    pendingSlot,
    pendingResizing,
    pendingMoving,
    startPendingResize,
    startPendingMove,
    panning,
    panReady,
    startViewPan,
    startSlotSelection,
    confirmPendingSlot,
    dismissPendingSlot,
    resizing: resizing as Ref<ResizeState | undefined>,
    startResize,
    draggingKey,
    dropTarget,
    dragPreview,
    justDroppedKey,
    startEventDrag,
    consumeSuppressedClick,
    onEventDragStart,
    onEventDragEnd,
    onTimelineDragOver,
    onTimelineDrop,
    onDayDragOver,
    onDayDrop,
    onDragLeave,
    itemToneStyle,
    itemClasses,
    clockLabel,
    entryTime,
    entryTooltip,
    entryTooltipAttrs,
    timedEventStyle,
  };
}

export type CalendarInteractions = ReturnType<typeof useCalendarInteractions>;
