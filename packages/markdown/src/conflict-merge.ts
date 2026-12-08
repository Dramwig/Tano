// SPDX-License-Identifier: Apache-2.0
import { diffArrays } from 'diff';
import type { MarkdownMergeLimits } from './index';

export type ConflictChoice = 'ours' | 'theirs' | 'both';

export interface ConflictContextSegment {
  kind: 'context';
  lines: string[];
}

export interface ConflictHunkSegment {
  kind: 'conflict';
  id: string;
  base: string[];
  ours: string[];
  theirs: string[];
}

export type ConflictSegment = ConflictContextSegment | ConflictHunkSegment;

interface LineEdit {
  side: 'left' | 'right';
  start: number;
  end: number;
  lines: string[];
}

const splitLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

function computeSideEdits(
  side: 'left' | 'right',
  base: string[],
  next: string[],
  limits?: MarkdownMergeLimits,
): LineEdit[] | null {
  const parts = limits ? diffArrays(base, next, limits) : diffArrays(base, next);
  if (!parts) return null;
  const result: LineEdit[] = [];
  let position = 0;
  let pending: LineEdit | undefined;
  for (const part of parts) {
    if (!part.added && !part.removed) {
      if (pending) result.push(pending);
      pending = undefined;
      position += part.value.length;
    } else {
      pending ??= { side, start: position, end: position, lines: [] };
      if (part.removed) {
        position += part.value.length;
        pending.end = position;
      } else {
        pending.lines.push(...part.value);
      }
    }
  }
  if (pending) result.push(pending);
  return result;
}

function applySpanEdits(
  base: string[],
  spanStart: number,
  spanEnd: number,
  edits: LineEdit[],
): string[] {
  const slice = base.slice(spanStart, spanEnd);
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  for (const edit of sorted) {
    slice.splice(edit.start - spanStart, edit.end - edit.start, ...edit.lines);
  }
  return slice;
}

function pushContext(segments: ConflictSegment[], lines: string[]) {
  if (!lines.length) return;
  const last = segments.at(-1);
  if (last?.kind === 'context') {
    last.lines.push(...lines);
  } else {
    segments.push({ kind: 'context', lines: [...lines] });
  }
}

/**
 * Build an ordered list of auto-merged context segments and interactive conflict
 * hunks from a three-way comparison (common ancestor `base`, local `ours`, and
 * external disk `theirs`). Non-overlapping edits are auto-merged into context;
 * overlapping edits become reviewable conflict hunks.
 */
export function buildConflictSegments(
  base: string,
  ours: string,
  theirs: string,
  limits?: MarkdownMergeLimits,
): { segments: ConflictSegment[]; conflictCount: number } {
  const baseLines = splitLines(base);
  const ourLines = splitLines(ours);
  const theirLines = splitLines(theirs);

  if (ours === theirs) {
    return {
      segments: ourLines.length ? [{ kind: 'context', lines: ourLines }] : [],
      conflictCount: 0,
    };
  }
  if (ours === base) {
    return {
      segments: theirLines.length ? [{ kind: 'context', lines: theirLines }] : [],
      conflictCount: 0,
    };
  }
  if (theirs === base) {
    return {
      segments: ourLines.length ? [{ kind: 'context', lines: ourLines }] : [],
      conflictCount: 0,
    };
  }

  const left = computeSideEdits('left', baseLines, ourLines, limits);
  const right = computeSideEdits('right', baseLines, theirLines, limits);
  if (!left || !right) {
    return {
      segments: [
        {
          kind: 'conflict',
          id: 'conflict-0',
          base: baseLines,
          ours: ourLines,
          theirs: theirLines,
        },
      ],
      conflictCount: 1,
    };
  }

  const all = [...left, ...right].sort(
    (a, b) => a.start - b.start || a.end - b.end || (a.side === 'left' ? -1 : 1),
  );

  const groups: { start: number; end: number; left: LineEdit[]; right: LineEdit[] }[] = [];
  for (const edit of all) {
    const current = groups.at(-1);
    const overlapsCurrent =
      current !== undefined &&
      (edit.start < current.end ||
        (edit.start === current.end &&
          edit.start === edit.end &&
          current.start === current.end));
    if (overlapsCurrent && current) {
      current.end = Math.max(current.end, edit.end);
      if (edit.side === 'left') current.left.push(edit);
      else current.right.push(edit);
    } else {
      groups.push({
        start: edit.start,
        end: edit.end,
        left: edit.side === 'left' ? [edit] : [],
        right: edit.side === 'right' ? [edit] : [],
      });
    }
  }

  const segments: ConflictSegment[] = [];
  let cursor = 0;
  let conflictIndex = 0;

  for (const group of groups) {
    if (group.start > cursor) {
      pushContext(segments, baseLines.slice(cursor, group.start));
    }
    const baseSlice = baseLines.slice(group.start, group.end);
    const oursSlice = group.left.length
      ? applySpanEdits(baseLines, group.start, group.end, group.left)
      : baseSlice;
    const theirsSlice = group.right.length
      ? applySpanEdits(baseLines, group.start, group.end, group.right)
      : baseSlice;

    if (!group.left.length) {
      pushContext(segments, theirsSlice);
    } else if (!group.right.length) {
      pushContext(segments, oursSlice);
    } else if (oursSlice.join('') === theirsSlice.join('')) {
      pushContext(segments, oursSlice);
    } else {
      segments.push({
        kind: 'conflict',
        id: `conflict-${conflictIndex++}`,
        base: baseSlice,
        ours: oursSlice,
        theirs: theirsSlice,
      });
    }
    cursor = group.end;
  }

  if (cursor < baseLines.length) {
    pushContext(segments, baseLines.slice(cursor));
  }

  return { segments, conflictCount: conflictIndex };
}

function joinBothSides(ours: string[], theirs: string[]): string {
  const left = ours.join('');
  const right = theirs.join('');
  if (!left) return right;
  if (!right) return left;
  return left.endsWith('\n') ? `${left}${right}` : `${left}\n${right}`;
}

/** Combine segments into final document content according to per-hunk user choices. */
export function resolveConflictSegments(
  segments: readonly ConflictSegment[],
  choices: Readonly<Record<string, ConflictChoice>>,
): string {
  let out = '';
  for (const segment of segments) {
    if (segment.kind === 'context') {
      out += segment.lines.join('');
      continue;
    }
    const choice = choices[segment.id];
    if (choice === 'ours') {
      out += segment.ours.join('');
    } else if (choice === 'theirs') {
      out += segment.theirs.join('');
    } else if (choice === 'both') {
      out += joinBothSides(segment.ours, segment.theirs);
    } else {
      throw new Error(`Unresolved conflict hunk: ${segment.id}`);
    }
  }
  return out;
}
