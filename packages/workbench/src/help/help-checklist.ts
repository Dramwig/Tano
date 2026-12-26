import { onBeforeUnmount, onMounted, ref } from 'vue';
import { isActionableTask, isPlanCompleted, isPlanObject, validEventDate, validEventTime, type WorkspaceObject } from '@tano.page/protocol';
import { helpChecklist, selectHelpLesson, type HelpAvailability, type HelpChecklistId, type HelpContext, type HelpLessonCursor } from './help-content';
export type { HelpChecklistId } from './help-content';

// Automatic milestones do not inherit the old manually checked v1 progress.
export const helpChecklistKey = 'tano.preference.helpChecklist.v2';
export const helpLessonKey = 'tano.preference.helpLesson.v1';
// Source/reading modes are part of the same document activity, not a new course.
const lessonScope = (context: HelpContext) => ['plan', 'plugins', 'graph', 'assistant', 'tables'].includes(context) ? context : 'document';
const sessionLessons = new Map<string, HelpLessonCursor>();

export function resumeHelpLesson(completed: readonly HelpChecklistId[], context: HelpContext, availability: HelpAvailability = {}) {
  const key = `${helpLessonKey}.${lessonScope(context)}`;
  let current: HelpLessonCursor | undefined;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) current = sessionLessons.get(key);
    const value: unknown = JSON.parse(raw ?? 'null');
    if (value && typeof value === 'object' && 'stage' in value && 'first' in value &&
        helpChecklist.some(step => step.stage === value.stage && step.id === value.first)) current = value as HelpLessonCursor;
  } catch { current = sessionLessons.get(key); }
  const lesson = selectHelpLesson(completed, context, availability, current);
  if (lesson) {
    try {
      const encoded = JSON.stringify(lesson.cursor);
      if (localStorage.getItem(key) !== encoded) localStorage.setItem(key, encoded);
      sessionLessons.delete(key);
    } catch { sessionLessons.set(key, lesson.cursor); }
  }
  return lesson;
}
const changedEvent = 'tano:help-checklist-completed';
const storageKey = (id: HelpChecklistId) => helpChecklistKey + '.' + id;
export function readHelpCompleted(): HelpChecklistId[] {
  try { return helpChecklist.filter(item => localStorage.getItem(storageKey(item.id)) === '1').map(item => item.id); }
  catch { return []; }
}

// One monotonic marker per step avoids losing another window's completion.
// Nothing about document contents or workspace paths is stored here.
export function recordHelpCompleted(...ids: HelpChecklistId[]) {
  if (typeof window === 'undefined') return;
  const saved = readHelpCompleted();
  const fresh = ids.filter(id => !saved.includes(id));
  if (!fresh.length) return;
  for (const id of fresh) {
    try { localStorage.setItem(storageKey(id), '1'); }
    catch { /* Mounted launchers still receive the completion for this session. */ }
  }
  window.dispatchEvent(new CustomEvent(changedEvent, { detail: fresh }));
}

/** Receives only successfully saved user changes, not hydrated or remote records. */
export function planMilestones(before: WorkspaceObject | undefined, after: WorkspaceObject): HelpChecklistId[] {
  if (!isPlanObject(after)) return [];
  const result: HelpChecklistId[] = before ? [] : ['plan'];
  const previous = before?.properties ?? {}, current = after.properties;
  if ((validEventDate(current.date) && current.date !== previous.date) ||
      (validEventTime(current.start) && validEventTime(current.end) &&
       (current.start !== previous.start || current.end !== previous.end))) result.push('plan-date');
  if (after.description.trim() && after.description !== before?.description) result.push('plan-description');
  if (isActionableTask(after) && isPlanCompleted(after) && !(before && isPlanCompleted(before))) result.push('plan-complete');
  return result;
}

export function recordHelpPlanEdit(before: WorkspaceObject | undefined, after: WorkspaceObject) {
  recordHelpCompleted(...planMilestones(before, after));
}

export function useHelpChecklist() {
  const completed = ref(readHelpCompleted());
  const merge = (ids: HelpChecklistId[]) => { completed.value = [...new Set([...completed.value, ...ids])]; };
  function storage(event: StorageEvent) {
    if (event.key === null) completed.value = readHelpCompleted();
    else if (event.key.startsWith(helpChecklistKey + '.')) merge(readHelpCompleted());
  }
  function localChange(event: Event) {
    const ids: unknown = (event as CustomEvent).detail;
    if (Array.isArray(ids)) merge(ids.filter((id): id is HelpChecklistId => helpChecklist.some(item => item.id === id)));
  }
  onMounted(() => {
    window.addEventListener('storage', storage);
    window.addEventListener(changedEvent, localChange);
  });
  onBeforeUnmount(() => {
    window.removeEventListener('storage', storage);
    window.removeEventListener(changedEvent, localChange);
  });
  return { completed };
}
