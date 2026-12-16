/**
 * Inline references live in the composer text as `@token` runs (`@path/to/doc.md`,
 * `@provider`). The text is the source of truth: the panel renders matching runs
 * as icon + name and keeps the attached files / plugin contexts in step with them.
 */
export interface InlineReferenceTarget {
  kind: 'file' | 'plugin' | 'attachment';
  /** File id, plugin context key, or pasted attachment id. */
  id: string;
  /** Full token including the leading `@`. */
  token: string;
}

export interface InlineReferenceRange<T extends InlineReferenceTarget = InlineReferenceTarget> {
  start: number;
  end: number;
  target: T;
}

export type InlineSegment<T extends InlineReferenceTarget = InlineReferenceTarget> =
  | { kind: 'text'; text: string }
  | { kind: 'reference'; text: string; target: T };

const boundaryBefore = /[\s,，。；;：:、（([{"'「『]/;
const boundaryAfter = /[\s,，。；;：:、!?！？）)\]}"'」』]/;

/** Index targets by the first character after `@` so long workspaces stay cheap to scan. */
export function indexInlineTargets<T extends InlineReferenceTarget>(targets: readonly T[]): Map<string, T[]> {
  const index = new Map<string, T[]>();
  for (const target of targets) {
    if (target.token.length < 2 || !target.token.startsWith('@')) continue;
    const key = target.token[1]!.toLocaleLowerCase();
    const list = index.get(key) ?? [];
    list.push(target);
    index.set(key, list);
  }
  // Longest token first, so `@notes/a b.md` wins over a sibling `@notes/a`.
  for (const list of index.values()) list.sort((a, b) => b.token.length - a.token.length);
  return index;
}

export function findInlineReferences<T extends InlineReferenceTarget>(
  text: string,
  index: Map<string, T[]>,
): InlineReferenceRange<T>[] {
  const ranges: InlineReferenceRange<T>[] = [];
  let at = text.indexOf('@');
  while (at >= 0) {
    let next = at + 1;
    if (at === 0 || boundaryBefore.test(text[at - 1]!)) {
      const candidates = index.get((text[at + 1] ?? '').toLocaleLowerCase()) ?? [];
      for (const target of candidates) {
        const end = at + target.token.length;
        if (!text.startsWith(target.token, at)) continue;
        if (end < text.length && !boundaryAfter.test(text[end]!)) continue;
        ranges.push({ start: at, end, target });
        next = end;
        break;
      }
    }
    at = text.indexOf('@', next);
  }
  return ranges;
}

export function splitInlineReferences<T extends InlineReferenceTarget>(
  text: string,
  ranges: readonly InlineReferenceRange<T>[],
): InlineSegment<T>[] {
  const segments: InlineSegment<T>[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) segments.push({ kind: 'text', text: text.slice(cursor, range.start) });
    segments.push({ kind: 'reference', text: text.slice(range.start, range.end), target: range.target });
    cursor = range.end;
  }
  if (cursor < text.length) segments.push({ kind: 'text', text: text.slice(cursor) });
  return segments;
}

/**
 * Each reference owns one EN SPACE on either side, so a token always ends at a
 * boundary and neighbouring references never share a separator. The composer
 * renders the whole padded run as one atomic reference element.
 */
export const REFERENCE_PAD = '\u2002';

/** Widen ranges over the pads they own; a pad already claimed by the previous reference stays with it. */
export function paddedInlineRanges<T extends InlineReferenceTarget>(
  text: string,
  ranges: readonly InlineReferenceRange<T>[],
): InlineReferenceRange<T>[] {
  let claimed = -1;
  return ranges.map(range => {
    const start = range.start > 0 && text[range.start - 1] === REFERENCE_PAD && range.start - 1 > claimed ? range.start - 1 : range.start;
    const end = text[range.end] === REFERENCE_PAD ? range.end + 1 : range.end;
    claimed = end - 1;
    return { ...range, start, end };
  });
}

/**
 * Give every reference its own pad on both sides, turning an adjacent plain
 * space into the pad. `map` translates an old offset into the new text.
 */
export function padInlineReferences(text: string, ranges: readonly InlineReferenceRange[]): { text: string; map: (position: number) => number } {
  const inserts: number[] = [];
  let result = '';
  let cursor = 0;
  for (const range of ranges) {
    const before = text[range.start - 1];
    // A plain space or an unclaimed pad right before the reference becomes its leading pad.
    const ownsBefore = (before === ' ' || before === REFERENCE_PAD) && range.start - 1 >= cursor;
    if (!ownsBefore) inserts.push(range.start);
    result += text.slice(cursor, ownsBefore ? range.start - 1 : range.start) + REFERENCE_PAD + text.slice(range.start, range.end) + REFERENCE_PAD;
    const after = text[range.end];
    cursor = range.end;
    if (after === ' ' || after === REFERENCE_PAD) cursor++;
    else inserts.push(range.end);
  }
  result += text.slice(cursor);
  return { text: result, map: position => position + inserts.filter(at => at <= position).length };
}

/** Insert `token` at `[start, end)` with its pads, absorbing one plain space on each side. */
export function insertInlineReference(text: string, start: number, end: number, token: string): { text: string; caret: number } {
  return insertInlineReferences(text, start, end, [token]);
}

/** Insert one or more tokens at `[start, end)` with their pads, absorbing one plain space on each side. */
export function insertInlineReferences(
  text: string,
  start: number,
  end: number,
  tokens: readonly string[],
): { text: string; caret: number } {
  if (!tokens.length) return { text, caret: end };
  const before = text.slice(0, start).replace(/ $/, '');
  const after = text.slice(end).replace(/^ /, '');
  const inserted = tokens.map(token => `${REFERENCE_PAD}${token}${REFERENCE_PAD}`).join('');
  return { text: `${before}${inserted}${after}`, caret: before.length + inserted.length };
}

/** Append tokens at the end of the draft (used when context is attached from outside the text). */
export function appendInlineReferences(text: string, tokens: readonly string[]): string {
  if (!tokens.length) return text;
  return `${text.replace(/ +$/, '')}${tokens.map(token => `${REFERENCE_PAD}${token}${REFERENCE_PAD}`).join('')}`;
}

/** Remove whole (padded) reference runs. */
export function removeInlineReferences(text: string, ranges: readonly InlineReferenceRange[]): string {
  let result = text;
  for (const range of [...ranges].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, range.start) + result.slice(range.end);
  }
  return result;
}
