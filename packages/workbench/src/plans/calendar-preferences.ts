import { ref, type Ref } from 'vue';

/**
 * How a mouse/pen drag on empty timeline space behaves.
 * - `drag`: a plain drag pans the view; press and hold, then drag, proposes a range.
 * - `alt-drag`: Alt + drag pans; a plain drag proposes a range.
 * - `off`: the mouse never pans; a plain drag proposes a range.
 * Touch always scrolls natively. Device-local, like other pointer preferences.
 */
export type CalendarPanMode = 'drag' | 'alt-drag' | 'off';

export const calendarPanModes: readonly CalendarPanMode[] = ['drag', 'alt-drag', 'off'];
export const calendarPanModeKey = 'tano.preference.calendarPanMode';

export function normalizeCalendarPanMode(value: unknown): CalendarPanMode {
  return calendarPanModes.includes(value as CalendarPanMode) ? (value as CalendarPanMode) : 'drag';
}

function readPanMode(): CalendarPanMode {
  try {
    return normalizeCalendarPanMode(globalThis.localStorage?.getItem(calendarPanModeKey));
  } catch {
    return 'drag';
  }
}

let panMode: Ref<CalendarPanMode> | undefined;

/** Shared, reactive pan mode; follows changes made in other windows (e.g. a detached settings window). */
export function useCalendarPanMode(): Ref<CalendarPanMode> {
  if (!panMode) {
    panMode = ref(readPanMode());
    globalThis.addEventListener?.('storage', (event: StorageEvent) => {
      if (event.key === calendarPanModeKey || event.key === null) panMode!.value = readPanMode();
    });
  }
  return panMode;
}

export function setCalendarPanMode(value: CalendarPanMode) {
  useCalendarPanMode().value = value;
  try {
    globalThis.localStorage?.setItem(calendarPanModeKey, value);
  } catch {
    // Still applies for this session when device storage is unavailable.
  }
}
