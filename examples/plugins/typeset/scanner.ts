// SPDX-License-Identifier: Apache-2.0
/**
 * Markdown structural scanner that locates protected ignore-regions in exact
 * UTF-16 offsets so formatting rules never corrupt frontmatter, code, math,
 * link URLs, HTML blocks, wiki link targets, or escape sequences.
 */

export type ProtectedKind =
  | 'frontmatter'
  | 'fenced-code'
  | 'indented-code'
  | 'inline-code'
  | 'math-block'
  | 'inline-math'
  | 'html-block'
  | 'html-inline'
  | 'link-url'
  | 'wiki-link'
  | 'escape';

export interface ProtectedSpan {
  readonly from: number;
  readonly to: number;
  readonly kind: ProtectedKind;
  /**
   * True for inline tokens whose outer boundaries participate in CJK-object
   * spacing (inline math `$x$`, `\(x\)`, wiki links `[[...]]`, and object
   * mentions `[[object://...]]<!--tano:mention:...-->`), matching `source-spacing.ts`.
   */
  readonly spacingObject?: boolean;
}

export interface FrontmatterBlock {
  /** UTF-16 start offset of frontmatter (after optional BOM). */
  readonly from: number;
  /** UTF-16 end offset including closing delimiter line and its trailing newline. */
  readonly to: number;
  /** Offset where YAML body starts (line after opening `---`). */
  readonly bodyFrom: number;
  /** Offset where YAML body ends (start of closing `---` line). */
  readonly bodyTo: number;
  /** Line ending used by the frontmatter block (`\r\n` or `\n`). */
  readonly eol: '\r\n' | '\n';
  /** Closing delimiter (`---` or `...`). */
  readonly closingDelimiter: string;
}

export interface ScanResult {
  readonly frontmatter: FrontmatterBlock | null;
  readonly spans: readonly ProtectedSpan[];
  readonly eol: '\r\n' | '\n';
}

export function detectLineEnding(text: string): '\r\n' | '\n' {
  const crlf = text.indexOf('\r\n');
  if (crlf === -1) return '\n';
  const lf = text.indexOf('\n');
  return lf === crlf + 1 ? '\r\n' : '\n';
}

/**
 * Parses YAML frontmatter at the very beginning of the document.
 * Matches Tano's `splitFrontmatter` semantics (`---` opening, `---` or `...` closing).
 */
export function scanFrontmatter(text: string): FrontmatterBlock | null {
  const bom = text.startsWith('\uFEFF') ? 1 : 0;
  const openMatch = /^---[ \t]*(\r?\n)/.exec(text.slice(bom));
  if (!openMatch) return null;
  const eol: '\r\n' | '\n' = openMatch[1] === '\r\n' ? '\r\n' : '\n';
  const bodyFrom = bom + openMatch[0].length;
  let cursor = bodyFrom;
  while (cursor <= text.length) {
    const nextLf = text.indexOf('\n', cursor);
    const lineEnd = nextLf === -1 ? text.length : nextLf;
    const rawLine =
      lineEnd > cursor && text[lineEnd - 1] === '\r'
        ? text.slice(cursor, lineEnd - 1)
        : text.slice(cursor, lineEnd);
    const trimmed = rawLine.trimEnd();
    if (trimmed === '---' || trimmed === '...') {
      const to = nextLf === -1 ? text.length : nextLf + 1;
      return {
        from: bom,
        to,
        bodyFrom,
        bodyTo: cursor,
        eol,
        closingDelimiter: trimmed,
      };
    }
    if (nextLf === -1) break;
    cursor = nextLf + 1;
  }
  return null;
}

const HTML_BLOCK_OPEN_RE =
  /^[ \t]{0,3}<(script|style|pre|textarea|table|div|section|article|aside|header|footer|nav|details|summary|figure|figcaption|iframe|svg|form|ul|ol|li|dl|blockquote|hr|h[1-6]|p)\b[^>]*>/i;
const HTML_RAW_END_TAGS = new Set(['script', 'style', 'pre', 'textarea']);

function isEscaped(text: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) slashes++;
  return slashes % 2 === 1;
}

function findLineEnd(text: string, start: number): { contentEnd: number; nextLineStart: number } {
  const lf = text.indexOf('\n', start);
  if (lf === -1) return { contentEnd: text.length, nextLineStart: text.length };
  const contentEnd = lf > start && text[lf - 1] === '\r' ? lf - 1 : lf;
  return { contentEnd, nextLineStart: lf + 1 };
}

/**
 * Scans block-level and inline-level Markdown ignore regions in exact UTF-16 offsets.
 */
export function scanMarkdown(text: string): ScanResult {
  const eol = detectLineEnding(text);
  const spans: ProtectedSpan[] = [];
  const frontmatter = scanFrontmatter(text);

  let pos = 0;
  if (frontmatter) {
    spans.push({ from: frontmatter.from, to: frontmatter.to, kind: 'frontmatter' });
    pos = frontmatter.to;
  } else {
    // Also protect unclosed YAML `---` or TOML `+++` frontmatter at file start.
    const bom = text.startsWith('\uFEFF') ? 1 : 0;
    if (/^\+\+\+[ \t]*\r?\n/.test(text.slice(bom))) {
      const openEnd = text.indexOf('\n', bom) + 1;
      let cursor = openEnd;
      let closed = text.length;
      while (cursor < text.length) {
        const { contentEnd, nextLineStart } = findLineEnd(text, cursor);
        if (text.slice(cursor, contentEnd).trimEnd() === '+++') {
          closed = nextLineStart;
          break;
        }
        cursor = nextLineStart;
      }
      spans.push({ from: bom, to: closed, kind: 'frontmatter' });
      pos = closed;
    } else if (/^---[ \t]*\r?\n/.test(text.slice(bom))) {
      // Unclosed frontmatter (no closing `---` found by scanFrontmatter)
      // Protect only if there's a key: value line right after `---` (not a thematic break)
      const firstLineEnd = text.indexOf('\n', bom);
      if (firstLineEnd !== -1) {
        const secondLine = text.slice(firstLineEnd + 1, findLineEnd(text, firstLineEnd + 1).contentEnd);
        if (/^[A-Za-z0-9_-]+\s*:/.test(secondLine)) {
          spans.push({ from: bom, to: text.length, kind: 'frontmatter' });
          return { frontmatter: null, spans, eol };
        }
      }
    }
  }

  // ---- Pass 1: Block-level protected regions (fenced code, math blocks, HTML blocks, reference defs, indented code) ----
  const blockRanges: ProtectedSpan[] = [];
  let prevLineBlank = true;
  let prevLineWasListOrIndented = false;

  while (pos < text.length) {
    const lineStart = pos;
    const { contentEnd, nextLineStart } = findLineEnd(text, lineStart);
    const line = text.slice(lineStart, contentEnd);

    // Strip optional blockquote prefix(es) when detecting fenced code or math blocks inside quotes
    const quotePrefixMatch = /^([ \t]{0,3}(?:>[ \t]?)*)/.exec(line);
    const quotePrefix = quotePrefixMatch ? quotePrefixMatch[1] : '';
    const afterQuote = line.slice(quotePrefix.length);

    // 1. Fenced code block (``` or ~~~)
    const fenceMatch = /^([ \t]{0,3})(`{3,}|~{3,})/.exec(afterQuote);
    if (fenceMatch) {
      const fenceChar = fenceMatch[2][0];
      const fenceLen = fenceMatch[2].length;
      const info = afterQuote.slice(fenceMatch[0].length);
      // CommonMark: backtick fence info string cannot contain backticks
      if (fenceChar !== '`' || !info.includes('`')) {
        let endPos = nextLineStart;
        let scan = nextLineStart;
        const quoteDepth = (quotePrefix.match(/>/g) ?? []).length;
        while (scan < text.length) {
          const next = findLineEnd(text, scan);
          const scanLine = text.slice(scan, next.contentEnd);
          const scanQuote = /^([ \t]{0,3}(?:>[ \t]?)*)/.exec(scanLine)?.[1] ?? '';
          const scanDepth = (scanQuote.match(/>/g) ?? []).length;
          if (quoteDepth > 0 && scanDepth < quoteDepth) {
            break;
          }
          const scanRest = scanLine.slice(scanQuote.length);
          const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
          endPos = next.nextLineStart;
          scan = next.nextLineStart;
          if (closeRe.test(scanRest)) break;
        }
        blockRanges.push({ from: lineStart, to: endPos, kind: 'fenced-code' });
        pos = endPos;
        prevLineBlank = false;
        prevLineWasListOrIndented = false;
        continue;
      }
    }

    // 2. Display math block ($$ ... $$)
    const mathOpen = /^[ \t]{0,3}\$\$[ \t]*(.*)$/.exec(afterQuote);
    if (mathOpen) {
      const rest = mathOpen[1].trim();
      if (rest.length > 0 && rest.endsWith('$$')) {
        // Single-line $$ ... $$
        blockRanges.push({ from: lineStart, to: nextLineStart, kind: 'math-block' });
        pos = nextLineStart;
        prevLineBlank = false;
        prevLineWasListOrIndented = false;
        continue;
      }
      if (rest.length === 0) {
        let endPos = nextLineStart;
        let scan = nextLineStart;
        while (scan < text.length) {
          const next = findLineEnd(text, scan);
          const scanLine = text.slice(scan, next.contentEnd);
          const scanQuote = /^([ \t]{0,3}(?:>[ \t]?)*)/.exec(scanLine)?.[1] ?? '';
          const scanRest = scanLine.slice(scanQuote.length);
          endPos = next.nextLineStart;
          scan = next.nextLineStart;
          if (/^[ \t]{0,3}\$\$[ \t]*$/.test(scanRest)) break;
        }
        blockRanges.push({ from: lineStart, to: endPos, kind: 'math-block' });
        pos = endPos;
        prevLineBlank = false;
        prevLineWasListOrIndented = false;
        continue;
      }
    }

    // 3. HTML comment block <!-- ... --> (when starting a line)
    if (/^[ \t]{0,3}<!--/.test(line)) {
      let endPos = nextLineStart;
      if (!line.includes('-->')) {
        let scan = nextLineStart;
        while (scan < text.length) {
          const next = findLineEnd(text, scan);
          endPos = next.nextLineStart;
          if (text.slice(scan, next.contentEnd).includes('-->')) break;
          scan = next.nextLineStart;
        }
      }
      blockRanges.push({ from: lineStart, to: endPos, kind: 'html-block' });
      pos = endPos;
      prevLineBlank = false;
      prevLineWasListOrIndented = false;
      continue;
    }

    // 4. HTML block tag at start of line
    const htmlOpen = HTML_BLOCK_OPEN_RE.exec(line);
    if (htmlOpen) {
      const tagName = htmlOpen[1].toLowerCase();
      let endPos = nextLineStart;
      if (HTML_RAW_END_TAGS.has(tagName)) {
        const closeTagRe = new RegExp(`</${tagName}\\s*>`, 'i');
        if (!closeTagRe.test(line)) {
          let scan = nextLineStart;
          while (scan < text.length) {
            const next = findLineEnd(text, scan);
            endPos = next.nextLineStart;
            if (closeTagRe.test(text.slice(scan, next.contentEnd))) break;
            scan = next.nextLineStart;
          }
        }
      } else {
        // CommonMark type 6 HTML block ends at blank line
        let scan = nextLineStart;
        while (scan < text.length) {
          const next = findLineEnd(text, scan);
          if (text.slice(scan, next.contentEnd).trim() === '') break;
          endPos = next.nextLineStart;
          scan = next.nextLineStart;
        }
      }
      blockRanges.push({ from: lineStart, to: endPos, kind: 'html-block' });
      pos = endPos;
      prevLineBlank = false;
      prevLineWasListOrIndented = false;
      continue;
    }

    // 5. Link reference definition: [label]: url "optional title"
    if (/^[ \t]{0,3}\[[^\]]+\]:[ \t]+\S+/.test(line)) {
      blockRanges.push({ from: lineStart, to: contentEnd, kind: 'link-url' });
      pos = nextLineStart;
      prevLineBlank = false;
      prevLineWasListOrIndented = false;
      continue;
    }

    // 6. Indented code block (4 spaces or leading tab when preceded by blank line or previous indented code)
    if (
      (prevLineBlank || prevLineWasListOrIndented === false) &&
      line.trim().length > 0 &&
      /^(?: {4}|\t)/.test(line) &&
      !prevLineWasListOrIndented &&
      prevLineBlank
    ) {
      let endPos = nextLineStart;
      let scan = nextLineStart;
      while (scan < text.length) {
        const next = findLineEnd(text, scan);
        const scanLine = text.slice(scan, next.contentEnd);
        if (scanLine.trim().length === 0) {
          // Look ahead to see if indented code continues
          let peek = next.nextLineStart;
          while (peek < text.length) {
            const pNext = findLineEnd(text, peek);
            if (text.slice(peek, pNext.contentEnd).trim().length > 0) break;
            peek = pNext.nextLineStart;
          }
          if (peek < text.length && /^(?: {4}|\t)/.test(text.slice(peek, findLineEnd(text, peek).contentEnd))) {
            endPos = next.nextLineStart;
            scan = next.nextLineStart;
            continue;
          }
          break;
        }
        if (/^(?: {4}|\t)/.test(scanLine)) {
          endPos = next.nextLineStart;
          scan = next.nextLineStart;
        } else {
          break;
        }
      }
      blockRanges.push({ from: lineStart, to: endPos, kind: 'indented-code' });
      pos = endPos;
      prevLineBlank = false;
      prevLineWasListOrIndented = false;
      continue;
    }

    const trimmed = line.trim();
    const isBlank = trimmed.length === 0;
    const isList = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/.test(afterQuote);
    if (!isBlank) {
      prevLineWasListOrIndented = isList || (prevLineWasListOrIndented && /^[ \t]+/.test(line));
    }
    prevLineBlank = isBlank;
    pos = nextLineStart;
  }

  for (const r of blockRanges) spans.push(r);

  // ---- Pass 2: Inline-level protected regions in gaps between block ranges ----
  const sortedBlocks = [...spans].sort((a, b) => a.from - b.from);
  const inlineSpans: ProtectedSpan[] = [];
  let gapStart = 0;
  for (const blk of sortedBlocks) {
    if (blk.from > gapStart) {
      scanInlineProtected(text, gapStart, blk.from, inlineSpans);
    }
    if (blk.to > gapStart) gapStart = blk.to;
  }
  if (gapStart < text.length) {
    scanInlineProtected(text, gapStart, text.length, inlineSpans);
  }

  const merged = [...sortedBlocks, ...inlineSpans].sort((a, b) => a.from - b.from || b.to - a.to);
  return { frontmatter, spans: normalizeNonOverlapping(merged), eol };
}

function normalizeNonOverlapping(sorted: ProtectedSpan[]): ProtectedSpan[] {
  const out: ProtectedSpan[] = [];
  for (const span of sorted) {
    if (span.from >= span.to) continue;
    const prev = out.at(-1);
    if (!prev || span.from >= prev.to) {
      out.push(span);
    } else if (span.to > prev.to) {
      out[out.length - 1] = { ...prev, to: span.to };
    }
  }
  return out;
}

function scanInlineProtected(
  text: string,
  start: number,
  end: number,
  out: ProtectedSpan[],
): void {
  let i = start;
  while (i < end) {
    const ch = text[i];

    // 1. Backslash escape (skip `\(`, `\[` which may open LaTeX math!)
    if (ch === '\\' && i + 1 < end) {
      const next = text[i + 1];
      if (next === '(') {
        const close = findInlineMathClose(text, i + 2, end, '\\)');
        if (close !== -1) {
          out.push({ from: i, to: close, kind: 'inline-math', spacingObject: true });
          i = close;
          continue;
        }
      } else if (next === '[') {
        const close = findInlineMathClose(text, i + 2, end, '\\]');
        if (close !== -1) {
          out.push({ from: i, to: close, kind: 'math-block', spacingObject: true });
          i = close;
          continue;
        }
      }
      if (/^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/.test(next)) {
        out.push({ from: i, to: i + 2, kind: 'escape' });
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    // 2. Inline code span (`...`)
    if (ch === '`') {
      let ticks = 0;
      while (i + ticks < end && text[i + ticks] === '`') ticks++;
      const close = findClosingBackticks(text, i + ticks, end, ticks);
      if (close !== -1) {
        out.push({ from: i, to: close, kind: 'inline-code' });
        i = close;
        continue;
      }
      // Unclosed backtick run — protect to end of line just like editor unfinishedSyntax
      const lineEnd = text.indexOf('\n', i);
      const stop = lineEnd === -1 || lineEnd > end ? end : lineEnd;
      out.push({ from: i, to: stop, kind: 'inline-code' });
      i = stop;
      continue;
    }

    // 3. Inline math ($...$ or $$...$$ inline)
    if (ch === '$') {
      const isDouble = i + 1 < end && text[i + 1] === '$';
      if (isDouble) {
        const close = findDollarClose(text, i + 2, end, true);
        if (close !== -1) {
          out.push({ from: i, to: close, kind: 'math-block', spacingObject: true });
          i = close;
          continue;
        }
      } else {
        // Single `$`: must not be immediately followed by whitespace or `$`
        const after = text[i + 1];
        if (after && after !== ' ' && after !== '\t' && after !== '\r' && after !== '\n' && after !== '$') {
          const close = findDollarClose(text, i + 1, end, false);
          if (close !== -1) {
            out.push({ from: i, to: close, kind: 'inline-math', spacingObject: true });
            i = close;
            continue;
          }
          // Unclosed `$` on line: protect to line end (matches source-spacing.ts)
          const lineEnd = text.indexOf('\n', i);
          const stop = lineEnd === -1 || lineEnd > end ? end : lineEnd;
          out.push({ from: i, to: stop, kind: 'inline-math' });
          i = stop;
          continue;
        }
      }
      i++;
      continue;
    }

    // 4. Wiki link [[target]] or [[target|alias]] (+ optional attached Tano mention comment)
    if (ch === '[' && i + 1 < end && text[i + 1] === '[') {
      const closeIdx = text.indexOf(']]', i + 2);
      const lineEnd = text.indexOf('\n', i);
      const maxEnd = lineEnd === -1 || lineEnd > end ? end : lineEnd;
      if (closeIdx !== -1 && closeIdx + 2 <= maxEnd) {
        const inner = text.slice(i + 2, closeIdx);
        if (inner.trim().length > 0 && !/[\[\]\r\n]/.test(inner)) {
          let spanEnd = closeIdx + 2;
          // Attach trailing `<!--tano:mention:...-->` comment as a single object span
          const mentionMatch = /^<!--tano:mention:[a-zA-Z0-9_-]+-->/.exec(text.slice(spanEnd, maxEnd));
          if (mentionMatch) {
            spanEnd += mentionMatch[0].length;
          }
          out.push({ from: i, to: spanEnd, kind: 'wiki-link', spacingObject: true });
          i = spanEnd;
          continue;
        }
      } else {
        // Unclosed `[[`: protect to end of line
        out.push({ from: i, to: maxEnd, kind: 'wiki-link' });
        i = maxEnd;
        continue;
      }
    }

    // 5. Markdown inline link/image destination: `](url "title")`
    if (ch === ']' && i + 1 < end && text[i + 1] === '(') {
      const closeParen = findLinkDestinationClose(text, i + 2, end);
      if (closeParen !== -1) {
        out.push({ from: i + 1, to: closeParen, kind: 'link-url' });
        i = closeParen;
        continue;
      }
      // Unclosed link destination `(https://...` — protect to end of line
      const lineEnd = text.indexOf('\n', i);
      const stop = lineEnd === -1 || lineEnd > end ? end : lineEnd;
      out.push({ from: i + 1, to: stop, kind: 'link-url' });
      i = stop;
      continue;
    }

    // 6. Inline HTML comments, autolinks, and HTML tags
    if (ch === '<') {
      if (text.startsWith('<!--', i)) {
        const close = text.indexOf('-->', i + 4);
        const stop = close !== -1 && close + 3 <= end ? close + 3 : end;
        out.push({ from: i, to: stop, kind: 'html-inline' });
        i = stop;
        continue;
      }
      const autoLink = /^<(?:https?:\/\/|mailto:|ftp:\/\/)[^\s<>]+>/i.exec(text.slice(i, end));
      if (autoLink) {
        out.push({ from: i, to: i + autoLink[0].length, kind: 'link-url' });
        i += autoLink[0].length;
        continue;
      }
      const tagMatch = /^<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/.exec(text.slice(i, end));
      if (tagMatch) {
        out.push({ from: i, to: i + tagMatch[0].length, kind: 'html-inline' });
        i += tagMatch[0].length;
        continue;
      }
    }

    // 7. Bare URLs (https://..., http://..., www....)
    if (
      (ch === 'h' || ch === 'H' || ch === 'w' || ch === 'W') &&
      (i === start || !/[A-Za-z0-9_]/.test(text[i - 1]))
    ) {
      const urlMatch = /^(?:https?:\/\/|www\.)[^\s<>\r\n]+/i.exec(text.slice(i, end));
      if (urlMatch) {
        // Trim trailing CJK/ASCII sentence punctuation that is not part of the URL
        let raw = urlMatch[0];
        while (raw.length > 0 && /[.,;:!?，。；：！？、）)」』】]$/.test(raw)) {
          // Keep balanced ')' inside Wikipedia-style URLs
          if (raw.endsWith(')') && (raw.match(/\(/g)?.length ?? 0) >= (raw.match(/\)/g)?.length ?? 0)) {
            break;
          }
          raw = raw.slice(0, -1);
        }
        if (raw.length > 0) {
          out.push({ from: i, to: i + raw.length, kind: 'link-url' });
          i += raw.length;
          continue;
        }
      }
    }

    i++;
  }
}

function findClosingBackticks(text: string, start: number, end: number, count: number): number {
  let i = start;
  while (i < end) {
    if (text[i] === '`') {
      let run = 0;
      while (i + run < end && text[i + run] === '`') run++;
      if (run === count) return i + run;
      i += run;
      continue;
    }
    i++;
  }
  return -1;
}

function findDollarClose(text: string, start: number, end: number, double: boolean): number {
  let i = start;
  while (i < end) {
    if (text[i] === '\n' && !double) return -1;
    if (text[i] === '$' && !isEscaped(text, i)) {
      if (double) {
        if (i + 1 < end && text[i + 1] === '$') return i + 2;
      } else {
        const before = text[i - 1];
        if (before !== ' ' && before !== '\t' && before !== '\r' && before !== '\n') {
          return i + 1;
        }
      }
    }
    i++;
  }
  return -1;
}

function findInlineMathClose(text: string, start: number, end: number, closeToken: string): number {
  let i = start;
  while (i < end) {
    if (text[i] === '\n' && closeToken === '\\)') return -1;
    if (text.startsWith(closeToken, i) && !isEscaped(text, i)) {
      return i + closeToken.length;
    }
    i++;
  }
  return -1;
}

function findLinkDestinationClose(text: string, start: number, end: number): number {
  let depth = 1;
  let i = start;
  let inQuotes: '"' | "'" | null = null;
  while (i < end) {
    const ch = text[i];
    if (ch === '\n') return -1;
    if (ch === '\\' && i + 1 < end) {
      i += 2;
      continue;
    }
    if (inQuotes) {
      if (ch === inQuotes) inQuotes = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuotes = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return -1;
}
