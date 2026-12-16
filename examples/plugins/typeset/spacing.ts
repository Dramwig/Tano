// SPDX-License-Identifier: Apache-2.0
/**
 * CJK-Latin/digit/object spacing primitives ported verbatim from
 * `packages/editor/src/core/clipboard/text-spacing.ts` so `typeset` spacing
 * decisions stay strictly consistent with the Tano Markdown editor without
 * deep-importing `@tano.page/editor/src/...`.
 */

export const HAN_RE = /\p{Script=Han}/u;
export const WESTERN_RE = /[\p{Script=Latin}0-9]/u;
export const COMBINING_RE = /\p{Mark}/u;

export type SpacingKind = 'han' | 'western' | 'object' | 'other';

export interface SpacingSpan {
  from: number;
  to: number;
  kind: SpacingKind;
}

export function needsTextSpace(left: SpacingKind, right: SpacingKind): boolean {
  return (
    (left === 'han' && (right === 'western' || right === 'object')) ||
    (right === 'han' && (left === 'western' || left === 'object'))
  );
}

/** Unparsed syntax can still be in progress while a user types. */
const unfinishedSyntax = new RegExp(
  [
    /(?:https?:\/\/|www\.)[^\s<>]+/,
    /(?<!\\)`+[^\r\n`]*(?:`+|$)/,
    /(?<!\\)\$+[^\r\n$]*(?:\$+|$)/,
    /(?<!\\)\\\([^\r\n]*?(?:\\\)|$)/,
    /(?<!\\)\[\[?[^\r\n\]]*(?:\]\]|\]\([^\r\n)]*(?:\)|$)|\]|$)/,
    /(?<!\\)<[a-z!/][^\r\n>]*(?:>|$)/,
  ]
    .map((pattern) => pattern.source)
    .join('|'),
  'gim',
);

export function* textSpacingSpans(
  text: string,
  start: number,
  protectSyntax = false,
  includeCombining = protectSyntax,
): Iterable<SpacingSpan> {
  const opaque = protectSyntax ? text.matchAll(unfinishedSyntax) : undefined;
  let match = opaque?.next().value;
  let from = start;
  let previous: SpacingSpan | undefined;
  for (const character of text) {
    const to = from + character.length;
    while (match && match.index + match[0].length <= from - start) match = opaque!.next().value;
    if (COMBINING_RE.test(character)) {
      if (previous && includeCombining) previous.to = to;
    } else {
      if (previous) yield previous;
      const protectedCharacter = match && match.index <= from - start;
      const kind: SpacingKind = protectedCharacter
        ? 'other'
        : HAN_RE.test(character)
          ? 'han'
          : WESTERN_RE.test(character)
            ? 'western'
            : 'other';
      previous = { from, to, kind };
    }
    from = to;
  }
  if (previous) yield previous;
}

export function spacingTouchesEdit(
  left: SpacingSpan,
  right: SpacingSpan,
  from: number,
  to: number,
): boolean {
  return (left.from < to && left.to > from) || (right.from < to && right.to > from);
}

/**
 * Classifies a single Unicode code point (with optional following combining marks)
 * using the same character categories as `textSpacingSpans`.
 */
export function classifyCharKind(ch: string): SpacingKind {
  if (!ch) return 'other';
  if (HAN_RE.test(ch)) return 'han';
  if (WESTERN_RE.test(ch)) return 'western';
  return 'other';
}

/**
 * Reads the Unicode code point starting at UTF-16 offset `index` (handling surrogate pairs).
 */
export function codePointAtOffset(text: string, index: number): { char: string; length: number } {
  const cp = text.codePointAt(index);
  if (cp === undefined) return { char: '', length: 0 };
  const char = String.fromCodePoint(cp);
  return { char, length: char.length };
}

/**
 * Reads the base grapheme ending at UTF-16 offset `end` (skipping trailing combining marks
 * back to their base code point, handling surrogate pairs).
 */
export function prevBaseCharAt(text: string, end: number): { char: string; from: number } {
  let cursor = end;
  while (cursor > 0) {
    const low = text.charCodeAt(cursor - 1);
    let from = cursor - 1;
    if (low >= 0xdc00 && low <= 0xdfff && cursor - 2 >= 0) {
      const high = text.charCodeAt(cursor - 2);
      if (high >= 0xd800 && high <= 0xdbff) from = cursor - 2;
    }
    const char = text.slice(from, cursor);
    if (COMBINING_RE.test(char)) {
      cursor = from;
      continue;
    }
    return { char, from };
  }
  return { char: '', from: 0 };
}
