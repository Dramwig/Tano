// SPDX-License-Identifier: Apache-2.0

import type { PluginEditorDecoration } from '@tano.page/workbench/plugin-sdk';
import type { CslItem } from './model';

export const BIBLIOGRAPHY_START_MARKER = '<!-- tano:bibliography -->';
export const BIBLIOGRAPHY_END_MARKER = '<!-- /tano:bibliography -->';

export interface CitationOccurrence {
  citekey: string;
  /** UTF-16 start offset of `@citekey` (or `-@citekey`) inside the Markdown document. */
  from: number;
  /** UTF-16 end offset of `@citekey` inside the Markdown document. */
  to: number;
  /** UTF-16 start offset of the enclosing `[...]` citation group. */
  bracketFrom: number;
  /** UTF-16 end offset of the enclosing `[...]` citation group (exclusive). */
  bracketTo: number;
  raw: string;
}

export interface CitationExtractionResult {
  occurrences: CitationOccurrence[];
  /** Unique citekeys in order of first appearance. */
  orderedCitekeys: string[];
}

export interface BibliographyUpsertResult {
  content: string;
  changed: boolean;
  replacedExisting: boolean;
  edit?: { from: number; to: number; insert: string };
}

interface TextRange {
  from: number;
  to: number;
}

/**
 * Computes UTF-16 ranges that must be ignored when scanning for Pandoc `[@citekey]` citations:
 * - YAML frontmatter (`--- ... ---` at line 0)
 * - Fenced code blocks (``` or ~~~)
 * - Inline code spans (`` `...` ``)
 * - Display math (`$$...$$`) and inline math (`$...$`)
 * - Autolinks (`<https://...>`, `<mailto:...>`)
 * - Markdown link/image destination URLs (`](...)`)
 * - Existing bibliography section (`<!-- tano:bibliography --> ... <!-- /tano:bibliography -->`)
 */
function findIgnoredRanges(markdown: string): TextRange[] {
  const ranges: TextRange[] = [];
  const len = markdown.length;
  let i = 0;

  // 1. YAML frontmatter at top of document
  if (markdown.startsWith('---\n') || markdown.startsWith('---\r\n')) {
    const closeMatch = /\r?\n---(?:\r?\n|$)/.exec(markdown.slice(3));
    if (closeMatch) {
      const end = 3 + closeMatch.index + closeMatch[0].length;
      ranges.push({ from: 0, to: end });
      i = end;
    }
  }

  // Track line-start constructs (fenced code blocks) and inline constructs
  let atLineStart = i === 0 || markdown[i - 1] === '\n';

  while (i < len) {
    // Existing bibliography marker block
    if (markdown.startsWith(BIBLIOGRAPHY_START_MARKER, i)) {
      const endIdx = markdown.indexOf(BIBLIOGRAPHY_END_MARKER, i + BIBLIOGRAPHY_START_MARKER.length);
      if (endIdx >= 0) {
        const to = endIdx + BIBLIOGRAPHY_END_MARKER.length;
        ranges.push({ from: i, to });
        i = to;
        atLineStart = i > 0 && markdown[i - 1] === '\n';
        continue;
      }
    }

    // Fenced code blocks at start of line (optional up to 3 leading spaces)
    if (atLineStart) {
      const lineRest = markdown.slice(i);
      const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(lineRest);
      if (fenceMatch) {
        const fenceChar = fenceMatch[1]![0]!;
        const fenceLen = fenceMatch[1]!.length;
        const start = i;
        const nl = markdown.indexOf('\n', i);
        i = nl < 0 ? len : nl + 1;
        const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*(?:\\r?\\n|$)`);
        while (i < len) {
          const rest = markdown.slice(i);
          const closeHit = closeRe.exec(rest);
          if (closeHit) {
            i += closeHit[0].length;
            break;
          }
          const nextNl = markdown.indexOf('\n', i);
          i = nextNl < 0 ? len : nextNl + 1;
        }
        ranges.push({ from: start, to: i });
        atLineStart = true;
        continue;
      }
    }

    const ch = markdown[i]!;

    // Backslash escape
    if (ch === '\\' && i + 1 < len) {
      i += 2;
      atLineStart = false;
      continue;
    }

    // Inline code span
    if (ch === '`') {
      const start = i;
      let ticks = 0;
      while (i < len && markdown[i] === '`') {
        ticks++;
        i++;
      }
      const closer = '`'.repeat(ticks);
      const endIdx = markdown.indexOf(closer, i);
      if (endIdx >= 0) {
        i = endIdx + ticks;
        ranges.push({ from: start, to: i });
      }
      atLineStart = false;
      continue;
    }

    // Display math $$...$$
    if (ch === '$' && markdown[i + 1] === '$') {
      const start = i;
      const endIdx = markdown.indexOf('$$', i + 2);
      if (endIdx >= 0) {
        i = endIdx + 2;
        ranges.push({ from: start, to: i });
        atLineStart = false;
        continue;
      }
    }

    // Inline math $...$ (single line, non-empty, not preceded by digit/currency heuristic)
    if (ch === '$' && markdown[i + 1] !== '$' && markdown[i + 1] !== ' ' && markdown[i + 1] !== '\n') {
      let j = i + 1;
      let found = -1;
      while (j < len && markdown[j] !== '\n') {
        if (markdown[j] === '\\') {
          j += 2;
          continue;
        }
        if (markdown[j] === '$' && markdown[j - 1] !== ' ') {
          found = j;
          break;
        }
        j++;
      }
      if (found > i + 1) {
        ranges.push({ from: i, to: found + 1 });
        i = found + 1;
        atLineStart = false;
        continue;
      }
    }

    // Autolinks <https://...> or <user@host.com>
    if (ch === '<') {
      const autoMatch = /^<(?:https?:\/\/[^\s<>]+|mailto:[^\s<>]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>/i.exec(
        markdown.slice(i),
      );
      if (autoMatch) {
        ranges.push({ from: i, to: i + autoMatch[0].length });
        i += autoMatch[0].length;
        atLineStart = false;
        continue;
      }
    }

    // Markdown link/image destination `](...)`
    if (ch === ']' && markdown[i + 1] === '(') {
      const start = i + 1;
      let j = i + 2;
      let parenDepth = 1;
      while (j < len && parenDepth > 0 && markdown[j] !== '\n') {
        if (markdown[j] === '\\') {
          j += 2;
          continue;
        }
        if (markdown[j] === '(') parenDepth++;
        else if (markdown[j] === ')') parenDepth--;
        j++;
      }
      if (parenDepth === 0) {
        ranges.push({ from: start, to: j });
        i = j;
        atLineStart = false;
        continue;
      }
    }

    atLineStart = ch === '\n';
    i++;
  }

  return ranges;
}

function isInsideRanges(offset: number, ranges: readonly TextRange[]): boolean {
  for (const r of ranges) {
    if (offset >= r.from && offset < r.to) return true;
  }
  return false;
}

const CITEKEY_CHAR_RE = /[A-Za-z0-9_\u3400-\u9fff.:+/\-]/;
const CITEKEY_START_RE = /[A-Za-z0-9_\u3400-\u9fff]/;
const TRAILING_PUNCT_RE = /[.,;:!?-]+$/;
const PRE_AT_WORD_RE = /[A-Za-z0-9._%+-]/;

/**
 * Extracts Pandoc bracketed citations such as `[@smith2020]`, `[@a; @b]`, `[-@zhang2024]`,
 * and `[see @smith2020, p. 42; @jones2021]`, skipping code blocks, inline code, math,
 * frontmatter, links, and email addresses.
 */
export function extractCitations(markdown: string): CitationExtractionResult {
  const ignored = findIgnoredRanges(markdown);
  const occurrences: CitationOccurrence[] = [];
  const seen = new Set<string>();
  const orderedCitekeys: string[] = [];

  const len = markdown.length;
  let i = 0;

  while (i < len) {
    if (isInsideRanges(i, ignored)) {
      const range = ignored.find((r) => i >= r.from && i < r.to)!;
      i = range.to;
      continue;
    }

    if (markdown[i] !== '[') {
      i++;
      continue;
    }

    // Skip WikiLinks `[[...]]` and image/reference links `[...](...)`
    if (markdown[i + 1] === '[') {
      i += 2;
      continue;
    }

    // Find matching closing `]` on the same paragraph (no blank line, no nested `[`)
    let j = i + 1;
    let validBracket = false;
    while (j < len) {
      if (isInsideRanges(j, ignored)) {
        const range = ignored.find((r) => j >= r.from && j < r.to)!;
        j = range.to;
        continue;
      }
      const ch = markdown[j]!;
      if (ch === ']') {
        validBracket = true;
        break;
      }
      if (ch === '[' || (ch === '\n' && markdown[j + 1] === '\n')) {
        break;
      }
      j++;
    }

    if (!validBracket) {
      i++;
      continue;
    }

    // Skip Markdown links `[text](url)` or reference links `[text][ref]`
    const afterClose = markdown[j + 1];
    if (afterClose === '(' || afterClose === '[') {
      i = j + 1;
      continue;
    }

    const bracketFrom = i;
    const bracketTo = j + 1;
    const inner = markdown.slice(i + 1, j);

    // Must contain `@` and split cleanly into `;`-separated citation items
    if (inner.includes('@')) {
      let segmentStart = 0;
      const segments: { text: string; offset: number }[] = [];
      for (let k = 0; k <= inner.length; k++) {
        if (k === inner.length || inner[k] === ';') {
          segments.push({ text: inner.slice(segmentStart, k), offset: i + 1 + segmentStart });
          segmentStart = k + 1;
        }
      }

      // Every non-empty segment in a Pandoc citation group must contain a valid `@citekey`
      const groupHits: CitationOccurrence[] = [];
      let allSegmentsHaveCitation = true;
      for (const seg of segments) {
        if (!seg.text.trim()) continue;
        let foundInSegment = false;
        for (let p = 0; p < seg.text.length; p++) {
          if (seg.text[p] !== '@') continue;
          const prevChar = p > 0 ? seg.text[p - 1]! : '';
          // Reject email addresses (`alice@example.com` has word char directly before `@`)
          if (prevChar && prevChar !== '-' && PRE_AT_WORD_RE.test(prevChar)) {
            continue;
          }
          // If preceded by `-`, ensure `-` is at start or preceded by whitespace (suppress-author `[-@key]`)
          const suppressAuthor = prevChar === '-' && (p === 1 || /\s/.test(seg.text[p - 2]!));
          if (prevChar === '-' && !suppressAuthor) {
            continue;
          }

          const keyStart = p + 1;
          if (keyStart >= seg.text.length || !CITEKEY_START_RE.test(seg.text[keyStart]!)) {
            continue;
          }
          let keyEnd = keyStart;
          while (keyEnd < seg.text.length && CITEKEY_CHAR_RE.test(seg.text[keyEnd]!)) {
            keyEnd++;
          }
          let rawKey = seg.text.slice(keyStart, keyEnd);
          const trimmedKey = rawKey.replace(TRAILING_PUNCT_RE, '');
          if (!trimmedKey) continue;
          const adjustedEnd = keyStart + trimmedKey.length;

          // Reject bare domain/email-like suffix if immediately followed by `@`
          if (seg.text[adjustedEnd] === '@') continue;

          const from = seg.offset + (suppressAuthor ? p - 1 : p);
          const to = seg.offset + adjustedEnd;
          groupHits.push({
            citekey: trimmedKey,
            from,
            to,
            bracketFrom,
            bracketTo,
            raw: markdown.slice(from, to),
          });
          foundInSegment = true;
          break;
        }
        if (!foundInSegment) {
          allSegmentsHaveCitation = false;
          break;
        }
      }

      if (allSegmentsHaveCitation && groupHits.length > 0) {
        for (const hit of groupHits) {
          occurrences.push(hit);
          if (!seen.has(hit.citekey)) {
            seen.add(hit.citekey);
            orderedCitekeys.push(hit.citekey);
          }
        }
      }
    }

    i = bracketTo;
  }

  return { occurrences, orderedCitekeys };
}

export function formatPandocCitation(citekeys: readonly string[]): string {
  const unique = [...new Set(citekeys.map((k) => k.trim().replace(/^@+/, '')).filter(Boolean))];
  if (!unique.length) return '';
  return `[${unique.map((key) => `@${key}`).join('; ')}]`;
}

/**
 * Inserts or idempotently replaces content strictly between `<!-- tano:bibliography -->`
 * and `<!-- /tano:bibliography -->`, ignoring markers inside fenced code blocks.
 */
export function upsertBibliographySection(
  markdown: string,
  bibliographyBody: string,
): BibliographyUpsertResult {
  const normalizedBody = bibliographyBody.replace(/\r\n?/g, '\n').trim();
  const useCrlf = markdown.includes('\r\n');
  const eol = useCrlf ? '\r\n' : '\n';
  const bodyWithEol = useCrlf ? normalizedBody.replace(/\n/g, '\r\n') : normalizedBody;

  // Locate markers outside fenced code blocks
  const ignoredFences = findFencedCodeRanges(markdown);
  const startIdx = findMarkerOutsideRanges(markdown, BIBLIOGRAPHY_START_MARKER, 0, ignoredFences);
  const endIdx =
    startIdx >= 0
      ? findMarkerOutsideRanges(
          markdown,
          BIBLIOGRAPHY_END_MARKER,
          startIdx + BIBLIOGRAPHY_START_MARKER.length,
          ignoredFences,
        )
      : -1;

  if (startIdx >= 0 && endIdx >= 0) {
    const replaceFrom = startIdx + BIBLIOGRAPHY_START_MARKER.length;
    const replaceTo = endIdx;
    const insert = `${eol}${bodyWithEol}${eol}`;
    const existing = markdown.slice(replaceFrom, replaceTo);
    const normalizeRich = (value: string) =>
      value.replace(/\r\n?/g, '\n').replace(/\\\[/g, '[').trim();
    if (existing === insert || normalizeRich(existing) === normalizeRich(insert)) {
      return { content: markdown, changed: false, replacedExisting: true };
    }
    const content = markdown.slice(0, replaceFrom) + insert + markdown.slice(replaceTo);
    return {
      content,
      changed: true,
      replacedExisting: true,
      edit: { from: replaceFrom, to: replaceTo, insert },
    };
  }

  // Append a new bibliography block at the end of the document
  const trimmedEnd = markdown.trimEnd();
  const prefix = trimmedEnd.length === 0 ? '' : `${eol}${eol}`;
  const block = `${prefix}## 参考文献${eol}${eol}${BIBLIOGRAPHY_START_MARKER}${eol}${bodyWithEol}${eol}${BIBLIOGRAPHY_END_MARKER}${eol}`;
  const from = trimmedEnd.length;
  const to = markdown.length;
  const content = trimmedEnd + block;
  return {
    content,
    changed: content !== markdown,
    replacedExisting: false,
    edit: { from, to, insert: block },
  };
}

function findFencedCodeRanges(markdown: string): TextRange[] {
  const ranges: TextRange[] = [];
  const len = markdown.length;
  let i = 0;
  while (i < len) {
    const rest = markdown.slice(i);
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(rest);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
      const start = i;
      const nl = markdown.indexOf('\n', i);
      i = nl < 0 ? len : nl + 1;
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*(?:\\r?\\n|$)`);
      while (i < len) {
        const line = markdown.slice(i);
        const closeHit = closeRe.exec(line);
        if (closeHit) {
          i += closeHit[0].length;
          break;
        }
        const nextNl = markdown.indexOf('\n', i);
        i = nextNl < 0 ? len : nextNl + 1;
      }
      ranges.push({ from: start, to: i });
      continue;
    }
    const nextNl = markdown.indexOf('\n', i);
    i = nextNl < 0 ? len : nextNl + 1;
  }
  return ranges;
}

function findMarkerOutsideRanges(
  markdown: string,
  marker: string,
  fromIndex: number,
  ranges: readonly TextRange[],
): number {
  let cursor = fromIndex;
  while (cursor < markdown.length) {
    const idx = markdown.indexOf(marker, cursor);
    if (idx < 0) return -1;
    if (!isInsideRanges(idx, ranges)) return idx;
    cursor = idx + marker.length;
  }
  return -1;
}

/**
 * Builds `editor.setDecorations` items highlighting unresolved `[@citekey]` spans (max 200 per doc).
 */
export function buildMissingCitationDecorations(
  occurrences: readonly CitationOccurrence[],
  byKey: ReadonlyMap<string, CslItem>,
  commandId?: string,
): PluginEditorDecoration[] {
  const decorations: PluginEditorDecoration[] = [];
  for (let idx = 0; idx < occurrences.length && decorations.length < 200; idx++) {
    const occ = occurrences[idx]!;
    if (byKey.has(occ.citekey)) continue;
    decorations.push({
      id: `missing-cite-${idx}`,
      from: occ.from,
      to: occ.to,
      tone: 'warning',
      badge: '未找到文献',
      tooltip: `文献库中未找到 @${occ.citekey}，请检查 citekey 或同步文献库`,
      ...(commandId ? { command: commandId } : {}),
    });
  }
  return decorations;
}
