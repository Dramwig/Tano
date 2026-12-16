export interface ComposerSnapshot {
  text: string;
  start: number;
  end: number;
}

export type ComposerEditKind = 'insert' | 'delete' | 'discrete';

export interface ComposerHistoryOptions {
  /** Maximum number of snapshots kept in history (default: 100). */
  limit?: number;
  /** Coalesce window in ms for consecutive typing or deleting (default: Infinity, matching native text fields). */
  coalesceMs?: number;
  /** Clock provider for deterministic testing. */
  now?: () => number;
}

export interface ComposerHistory {
  current(): ComposerSnapshot;
  canUndo(): boolean;
  canRedo(): boolean;
  record(snapshot: ComposerSnapshot, kind?: ComposerEditKind): void;
  /** Rewrite the current step in place (normalisation that belongs to the edit just made). */
  amend(snapshot: ComposerSnapshot): void;
  syncSelection(start: number, end: number): void;
  undo(): ComposerSnapshot | null;
  redo(): ComposerSnapshot | null;
  reset(snapshot: ComposerSnapshot): void;
}

function clamp(snapshot: ComposerSnapshot): ComposerSnapshot {
  const max = snapshot.text.length;
  const start = Math.max(0, Math.min(max, snapshot.start));
  const end = Math.max(0, Math.min(max, snapshot.end));
  return { text: snapshot.text, start, end };
}

function canCoalesce(prev: ComposerSnapshot, next: ComposerSnapshot, kind: ComposerEditKind): boolean {
  if (kind === 'discrete') return false;
  if (prev.start !== prev.end || next.start !== next.end) return false;
  const delta = next.text.length - prev.text.length;
  if (kind === 'insert') {
    if (delta <= 0 || next.start - prev.start !== delta) return false;
    const inserted = next.text.slice(prev.start, next.start);
    return !inserted.includes('\n');
  }
  if (kind === 'delete') {
    if (delta >= 0) return false;
    const removed = -delta;
    return next.start === prev.start - removed || next.start === prev.start;
  }
  return false;
}

/**
 * Undo/redo stack for the assistant composer. The composer applies every edit
 * itself (see composer-editor.ts), so the browser's own undo stack never sees
 * them; snapshots are recorded here instead. Continuous typing (or deleting)
 * with an unmoved caret coalesces into one step, like a native text field.
 */
export function createComposerHistory(
  initial: ComposerSnapshot | string = '',
  options: ComposerHistoryOptions = {},
): ComposerHistory {
  const limit = Math.max(2, options.limit ?? 100);
  const coalesceMs = options.coalesceMs ?? Infinity;
  const now = options.now ?? (() => Date.now());

  const initialSnapshot = typeof initial === 'string'
    ? { text: initial, start: initial.length, end: initial.length }
    : clamp(initial);

  let entries: ComposerSnapshot[] = [initialSnapshot];
  let index = 0;
  let lastKind: ComposerEditKind = 'discrete';
  let lastEditAt = 0;

  return {
    current() {
      return { ...entries[index]! };
    },
    canUndo() {
      return index > 0;
    },
    canRedo() {
      return index < entries.length - 1;
    },
    record(rawSnapshot, kind = 'discrete') {
      const next = clamp(rawSnapshot);
      const prev = entries[index]!;
      if (next.text === prev.text) {
        entries[index] = next;
        return;
      }
      const timestamp = now();
      if (
        index > 0 &&
        index === entries.length - 1 &&
        kind === lastKind &&
        timestamp - lastEditAt <= coalesceMs &&
        canCoalesce(prev, next, kind)
      ) {
        entries[index] = next;
        lastEditAt = timestamp;
        return;
      }
      if (index < entries.length - 1) entries = entries.slice(0, index + 1);
      entries.push(next);
      if (entries.length > limit) entries.shift();
      index = entries.length - 1;
      lastKind = kind;
      lastEditAt = timestamp;
    },
    amend(snapshot) {
      entries[index] = clamp(snapshot);
    },
    syncSelection(start, end) {
      const current = entries[index]!;
      const clamped = clamp({ text: current.text, start, end });
      if (clamped.start !== current.start || clamped.end !== current.end) {
        entries[index] = clamped;
        lastKind = 'discrete';
      }
    },
    undo() {
      if (index <= 0) return null;
      index -= 1;
      lastKind = 'discrete';
      return { ...entries[index]! };
    },
    redo() {
      if (index >= entries.length - 1) return null;
      index += 1;
      lastKind = 'discrete';
      return { ...entries[index]! };
    },
    reset(snapshot) {
      entries = [clamp(snapshot)];
      index = 0;
      lastKind = 'discrete';
      lastEditAt = 0;
    },
  };
}
