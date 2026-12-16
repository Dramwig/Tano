// SPDX-License-Identifier: Apache-2.0
import { detectLineEnding, scanMarkdown, type ProtectedSpan, type ScanResult } from './scanner';
import {
  codePointAtOffset,
  HAN_RE,
  needsTextSpace,
  prevBaseCharAt,
  textSpacingSpans,
  type SpacingKind,
} from './spacing';

export const TYPESET_RULE_IDS = [
  'cjk-spacing',
  'cjk-punctuation',
  'dedupe-punctuation',
  'fullwidth-spacing',
  'whitespace-cleanup',
  'heading-blank-lines',
  'unordered-list-marker',
  'sort-frontmatter-keys',
] as const;

export type TypesetRuleId = (typeof TYPESET_RULE_IDS)[number];

export interface TypesetRuleMeta {
  readonly id: TypesetRuleId;
  readonly label: string;
  readonly settingKey: string;
  readonly defaultEnabled: boolean;
}

export const TYPESET_RULES: readonly TypesetRuleMeta[] = Object.freeze([
  { id: 'cjk-spacing', label: '中英文与数字间距', settingKey: 'rule.cjk-spacing', defaultEnabled: true },
  { id: 'cjk-punctuation', label: '中文全角标点', settingKey: 'rule.cjk-punctuation', defaultEnabled: true },
  { id: 'dedupe-punctuation', label: '去除重复标点', settingKey: 'rule.dedupe-punctuation', defaultEnabled: true },
  { id: 'fullwidth-spacing', label: '全角字符间多余空格', settingKey: 'rule.fullwidth-spacing', defaultEnabled: true },
  { id: 'whitespace-cleanup', label: '行尾空格与空行规范', settingKey: 'rule.whitespace-cleanup', defaultEnabled: true },
  { id: 'heading-blank-lines', label: '标题前后空行', settingKey: 'rule.heading-blank-lines', defaultEnabled: true },
  { id: 'unordered-list-marker', label: '统一无序列表标记', settingKey: 'rule.unordered-list-marker', defaultEnabled: false },
  { id: 'sort-frontmatter-keys', label: 'Frontmatter 键名排序', settingKey: 'rule.sort-frontmatter-keys', defaultEnabled: false },
]);

export const RULE_LABEL_BY_ID: Readonly<Record<TypesetRuleId, string>> = Object.freeze(
  Object.fromEntries(TYPESET_RULES.map((r) => [r.id, r.label])) as Record<TypesetRuleId, string>,
);

export interface EditorInputRuleDescriptor {
  readonly id?: string;
  readonly input: string;
  readonly output: string;
  readonly scope?: string;
  readonly enabled?: boolean;
}

export type RulesOverride = Partial<Record<TypesetRuleId, boolean>> | readonly string[];

export interface TypesetFormatOptions {
  rules?: RulesOverride;
  range?: { readonly from: number; readonly to: number };
  keepRepeatedPunctuation?: string;
  unorderedListMarker?: '-' | '*' | '+';
  properNounWhitelist?: readonly string[];
  /** Optional read-only input rules from `editor.input-rules` to avoid fighting user punctuation mappings. */
  inputRules?: readonly EditorInputRuleDescriptor[];
  /** When true (selection formatting), skip file-level trailing newline enforcement. */
  selectionMode?: boolean;
}

export interface TypesetChange {
  readonly from: number;
  readonly to: number;
  readonly rule: TypesetRuleId;
}

export interface TypesetEdit extends TypesetChange {
  readonly insert: string;
}

export interface TypesetFormatResult {
  readonly text: string;
  readonly changes: readonly TypesetChange[];
  readonly edits: readonly TypesetEdit[];
  readonly ruleCounts: Readonly<Partial<Record<TypesetRuleId, number>>>;
}

export interface TypesetSettings {
  ruleCjkSpacing: boolean;
  ruleCjkPunctuation: boolean;
  ruleDedupePunctuation: boolean;
  keepRepeatedPunctuation: string;
  ruleFullwidthSpacing: boolean;
  ruleWhitespaceCleanup: boolean;
  ruleHeadingBlankLines: boolean;
  ruleUnorderedListMarker: boolean;
  unorderedListMarker: '-' | '*' | '+';
  ruleSortFrontmatterKeys: boolean;
  ignoredFolderPrefixes: string[];
  properNounWhitelist: string[];
}

export const DEFAULT_PROPER_NOUN_WHITELIST: readonly string[] = Object.freeze([
  'iPhone',
  'iPad',
  'macOS',
  'iOS',
  'GitHub',
  'TypeScript',
  'JavaScript',
  'Node.js',
  'Next.js',
  'Vue.js',
]);

export const DEFAULT_TYPESET_SETTINGS: Readonly<TypesetSettings> = Object.freeze({
  ruleCjkSpacing: true,
  ruleCjkPunctuation: true,
  ruleDedupePunctuation: true,
  keepRepeatedPunctuation: '',
  ruleFullwidthSpacing: true,
  ruleWhitespaceCleanup: true,
  ruleHeadingBlankLines: true,
  ruleUnorderedListMarker: false,
  unorderedListMarker: '-',
  ruleSortFrontmatterKeys: false,
  ignoredFolderPrefixes: [],
  properNounWhitelist: [...DEFAULT_PROPER_NOUN_WHITELIST],
});

export function normalizeSettings(raw: Record<string, unknown> | undefined): TypesetSettings {
  const src = raw ?? {};
  const bool = (key: string, fallback: boolean) =>
    typeof src[key] === 'boolean' ? (src[key] as boolean) : fallback;
  const list = (key: string, fallback: readonly string[]) =>
    Array.isArray(src[key])
      ? (src[key] as unknown[])
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim())
      : [...fallback];
  const marker = src['unordered-list-marker'];
  return {
    ruleCjkSpacing: bool('rule.cjk-spacing', DEFAULT_TYPESET_SETTINGS.ruleCjkSpacing),
    ruleCjkPunctuation: bool('rule.cjk-punctuation', DEFAULT_TYPESET_SETTINGS.ruleCjkPunctuation),
    ruleDedupePunctuation: bool('rule.dedupe-punctuation', DEFAULT_TYPESET_SETTINGS.ruleDedupePunctuation),
    keepRepeatedPunctuation:
      typeof src['keep-repeated-punctuation'] === 'string' ? (src['keep-repeated-punctuation'] as string) : '',
    ruleFullwidthSpacing: bool('rule.fullwidth-spacing', DEFAULT_TYPESET_SETTINGS.ruleFullwidthSpacing),
    ruleWhitespaceCleanup: bool('rule.whitespace-cleanup', DEFAULT_TYPESET_SETTINGS.ruleWhitespaceCleanup),
    ruleHeadingBlankLines: bool('rule.heading-blank-lines', DEFAULT_TYPESET_SETTINGS.ruleHeadingBlankLines),
    ruleUnorderedListMarker: bool('rule.unordered-list-marker', DEFAULT_TYPESET_SETTINGS.ruleUnorderedListMarker),
    unorderedListMarker: marker === '*' || marker === '+' || marker === '-' ? marker : '-',
    ruleSortFrontmatterKeys: bool('rule.sort-frontmatter-keys', DEFAULT_TYPESET_SETTINGS.ruleSortFrontmatterKeys),
    ignoredFolderPrefixes: list('ignored-folder-prefixes', DEFAULT_TYPESET_SETTINGS.ignoredFolderPrefixes),
    properNounWhitelist: list('proper-noun-whitelist', DEFAULT_TYPESET_SETTINGS.properNounWhitelist),
  };
}

export function settingsToFormatOptions(
  settings: TypesetSettings,
  extra?: Partial<TypesetFormatOptions>,
): TypesetFormatOptions {
  const baseRules: Record<TypesetRuleId, boolean> = {
    'cjk-spacing': settings.ruleCjkSpacing,
    'cjk-punctuation': settings.ruleCjkPunctuation,
    'dedupe-punctuation': settings.ruleDedupePunctuation,
    'fullwidth-spacing': settings.ruleFullwidthSpacing,
    'whitespace-cleanup': settings.ruleWhitespaceCleanup,
    'heading-blank-lines': settings.ruleHeadingBlankLines,
    'unordered-list-marker': settings.ruleUnorderedListMarker,
    'sort-frontmatter-keys': settings.ruleSortFrontmatterKeys,
  };
  return {
    rules: extra?.rules ?? baseRules,
    keepRepeatedPunctuation: extra?.keepRepeatedPunctuation ?? settings.keepRepeatedPunctuation,
    unorderedListMarker: extra?.unorderedListMarker ?? settings.unorderedListMarker,
    properNounWhitelist: extra?.properNounWhitelist ?? settings.properNounWhitelist,
    inputRules: extra?.inputRules,
    range: extra?.range,
    selectionMode: extra?.selectionMode,
  };
}

export function resolveEnabledRules(
  override?: RulesOverride,
  base?: Partial<Record<TypesetRuleId, boolean>>,
): Record<TypesetRuleId, boolean> {
  const resolved: Record<TypesetRuleId, boolean> = {
    'cjk-spacing': base?.['cjk-spacing'] ?? true,
    'cjk-punctuation': base?.['cjk-punctuation'] ?? true,
    'dedupe-punctuation': base?.['dedupe-punctuation'] ?? true,
    'fullwidth-spacing': base?.['fullwidth-spacing'] ?? true,
    'whitespace-cleanup': base?.['whitespace-cleanup'] ?? true,
    'heading-blank-lines': base?.['heading-blank-lines'] ?? true,
    'unordered-list-marker': base?.['unordered-list-marker'] ?? false,
    'sort-frontmatter-keys': base?.['sort-frontmatter-keys'] ?? false,
  };
  if (!override) return resolved;
  if (Array.isArray(override)) {
    const allowed = new Set(override);
    for (const id of TYPESET_RULE_IDS) {
      resolved[id] = allowed.has(id);
    }
    return resolved;
  }
  const map = override as Record<string, unknown>;
  for (const id of TYPESET_RULE_IDS) {
    if (typeof map[id] === 'boolean') {
      resolved[id] = map[id] as boolean;
    }
  }
  return resolved;
}

// ---- Segment-based Exact UTF-16 Edit Composer ----

interface Segment {
  origFrom: number;
  origTo: number;
  text: string;
  changed: boolean;
  rule: TypesetRuleId | null;
}

interface PassEdit {
  from: number;
  to: number;
  insert: string;
  rule: TypesetRuleId;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function splitsSurrogatePair(text: string, offset: number): boolean {
  return offset > 0 && offset < text.length && isHighSurrogate(text.charCodeAt(offset - 1)) && isLowSurrogate(text.charCodeAt(offset));
}

function clampRangeSafe(
  text: string,
  range: { readonly from: number; readonly to: number },
): { from: number; to: number } {
  let from = Math.max(0, Math.min(text.length, Math.floor(range.from)));
  let to = Math.max(from, Math.min(text.length, Math.floor(range.to)));
  if (splitsSurrogatePair(text, from)) from--;
  if (splitsSurrogatePair(text, to)) to++;
  return { from, to };
}

class SegmentComposer {
  private readonly orig: string;
  private segments: Segment[];
  private current: string;

  constructor(original: string) {
    this.orig = original;
    this.current = original;
    this.segments =
      original.length > 0
        ? [{ origFrom: 0, origTo: original.length, text: original, changed: false, rule: null }]
        : [];
  }

  get text(): string {
    return this.current;
  }

  applyPass(rawEdits: readonly PassEdit[]): void {
    if (!rawEdits.length) return;
    // Filter out no-ops, invalid ranges, overlapping edits, or surrogate splits.
    const sorted = [...rawEdits]
      .filter((e) => {
        if (e.from < 0 || e.to < e.from || e.to > this.current.length) return false;
        if (splitsSurrogatePair(this.current, e.from) || splitsSurrogatePair(this.current, e.to)) return false;
        return this.current.slice(e.from, e.to) !== e.insert;
      })
      .sort((a, b) => a.from - b.from || a.to - b.to);

    const edits: PassEdit[] = [];
    for (const e of sorted) {
      const prev = edits.at(-1);
      if (prev && e.from < prev.to) continue;
      if (prev && e.from === prev.to && e.from === e.to && prev.from === prev.to) continue;
      edits.push(e);
    }
    if (!edits.length) return;

    const nextSegments: Segment[] = [];
    let segIdx = 0;
    let curOffset = 0;
    let segLocalStart = 0; // offset already consumed within segments[segIdx]

    const pushSeg = (seg: Segment) => {
      if (!seg.changed && seg.origFrom === seg.origTo) return;
      if (seg.changed && seg.origFrom === seg.origTo && seg.text.length === 0) return;
      const last = nextSegments.at(-1);
      if (last && !last.changed && !seg.changed && last.origTo === seg.origFrom) {
        last.origTo = seg.origTo;
        last.text += seg.text;
        return;
      }
      nextSegments.push(seg);
    };

    const advanceTo = (target: number, emit: boolean): { origStart: number; origEnd: number } => {
      let minOrig = -1;
      let maxOrig = -1;
      const recordOrig = (a: number, b: number) => {
        if (minOrig === -1) minOrig = a;
        maxOrig = b;
      };

      while (segIdx < this.segments.length && curOffset < target) {
        const seg = this.segments[segIdx];
        const segRemaining = seg.text.length - segLocalStart;
        const need = target - curOffset;

        if (!seg.changed) {
          const take = Math.min(segRemaining, need);
          const partOrigFrom = seg.origFrom + segLocalStart;
          const partOrigTo = partOrigFrom + take;
          if (emit) {
            pushSeg({
              origFrom: partOrigFrom,
              origTo: partOrigTo,
              text: seg.text.slice(segLocalStart, segLocalStart + take),
              changed: false,
              rule: null,
            });
          } else {
            recordOrig(partOrigFrom, partOrigTo);
          }
          curOffset += take;
          segLocalStart += take;
          if (segLocalStart >= seg.text.length) {
            segIdx++;
            segLocalStart = 0;
          }
        } else {
          // A previously changed segment cannot be split sub-character back to orig;
          // if target cuts into it, emit before-part or consume whole changed segment when editing.
          if (emit && need < segRemaining) {
            // Only happens when an edit starts inside an already-changed segment:
            // keep prefix text attached to this changed segment by absorbing the edit together.
            // To preserve exact orig bounds, emit nothing here and let caller absorb full segment.
            break;
          }
          if (emit) {
            pushSeg({ ...seg });
          } else {
            recordOrig(seg.origFrom, seg.origTo);
          }
          curOffset += segRemaining;
          segIdx++;
          segLocalStart = 0;
        }
      }

      if (minOrig === -1) {
        // Zero-width edit at current position
        const anchor =
          segIdx < this.segments.length
            ? this.segments[segIdx].changed
              ? this.segments[segIdx].origFrom
              : this.segments[segIdx].origFrom + segLocalStart
            : this.orig.length;
        return { origStart: anchor, origEnd: anchor };
      }
      return { origStart: minOrig, origEnd: maxOrig };
    };

    for (const edit of edits) {
      // Advance emitting untouched segments up to edit.from.
      // If edit.from falls strictly inside an already-changed segment, absorb that whole segment!
      advanceTo(edit.from, true);

      let prefixText = '';
      let suffixText = '';
      let origStart = -1;
      let origEnd = -1;

      if (curOffset < edit.from && segIdx < this.segments.length && this.segments[segIdx].changed) {
        const seg = this.segments[segIdx];
        const offsetInSeg = edit.from - curOffset;
        prefixText = seg.text.slice(0, offsetInSeg);
        origStart = seg.origFrom;
        origEnd = seg.origTo;
        if (edit.to <= curOffset + seg.text.length) {
          suffixText = seg.text.slice(edit.to - curOffset);
          curOffset += seg.text.length;
          segIdx++;
          segLocalStart = 0;
        } else {
          curOffset += seg.text.length;
          segIdx++;
          segLocalStart = 0;
          const rest = advanceTo(edit.to, false);
          origEnd = rest.origEnd;
          if (curOffset < edit.to && segIdx < this.segments.length && this.segments[segIdx].changed) {
            const tailSeg = this.segments[segIdx];
            suffixText = tailSeg.text.slice(edit.to - curOffset);
            origEnd = tailSeg.origTo;
            curOffset += tailSeg.text.length;
            segIdx++;
            segLocalStart = 0;
          }
        }
      } else {
        // Check if a zero-width edit sits right at the boundary of a previous changed segment
        const span = advanceTo(edit.to, false);
        origStart = span.origStart;
        origEnd = span.origEnd;
        if (curOffset < edit.to && segIdx < this.segments.length && this.segments[segIdx].changed) {
          const tailSeg = this.segments[segIdx];
          suffixText = tailSeg.text.slice(edit.to - curOffset);
          origEnd = tailSeg.origTo;
          curOffset += tailSeg.text.length;
          segIdx++;
          segLocalStart = 0;
        }
      }

      const combinedText = prefixText + edit.insert + suffixText;
      const origSlice = this.orig.slice(origStart, origEnd);
      if (combinedText === origSlice) {
        pushSeg({ origFrom: origStart, origTo: origEnd, text: origSlice, changed: false, rule: null });
      } else {
        // Merge with immediately preceding changed segment if adjacent with no gap
        const prev = nextSegments.at(-1);
        if (prev && prev.changed && prev.origTo === origStart) {
          prev.origTo = origEnd;
          prev.text += combinedText;
          if (prev.text === this.orig.slice(prev.origFrom, prev.origTo)) {
            prev.changed = false;
            prev.rule = null;
          }
        } else {
          pushSeg({
            origFrom: origStart,
            origTo: origEnd,
            text: combinedText,
            changed: true,
            rule: edit.rule,
          });
        }
      }
    }

    // Emit any remaining segments
    while (segIdx < this.segments.length) {
      const seg = this.segments[segIdx];
      if (!seg.changed && segLocalStart > 0) {
        pushSeg({
          origFrom: seg.origFrom + segLocalStart,
          origTo: seg.origTo,
          text: seg.text.slice(segLocalStart),
          changed: false,
          rule: null,
        });
      } else {
        pushSeg({ ...seg });
      }
      segIdx++;
      segLocalStart = 0;
    }

    this.segments = nextSegments;
    this.current = nextSegments.map((s) => s.text).join('');
  }

  buildResult(range?: { readonly from: number; readonly to: number }): TypesetFormatResult {
    const allEdits: TypesetEdit[] = this.segments
      .filter((s) => s.changed && s.rule !== null)
      .map((s) => ({
        from: s.origFrom,
        to: s.origTo,
        insert: s.text,
        rule: s.rule!,
      }));

    let edits = allEdits;
    let text = this.current;

    if (range) {
      const clamped = clampRangeSafe(this.orig, range);
      edits = allEdits.filter((e) =>
        e.from === e.to
          ? e.from >= clamped.from && e.from <= clamped.to
          : e.from >= clamped.from && e.to <= clamped.to,
      );
      text = applyEditsToText(this.orig, edits);
    }

    const ruleCounts: Partial<Record<TypesetRuleId, number>> = {};
    for (const edit of edits) {
      ruleCounts[edit.rule] = (ruleCounts[edit.rule] ?? 0) + 1;
    }
    const changes: TypesetChange[] = edits.map(({ from, to, rule }) => ({ from, to, rule }));
    return { text, changes, edits, ruleCounts };
  }
}

export function applyEditsToText(
  text: string,
  edits: readonly { from: number; to: number; insert: string }[],
): string {
  if (!edits.length) return text;
  let out = '';
  let cursor = 0;
  for (const edit of edits) {
    out += text.slice(cursor, edit.from) + edit.insert;
    cursor = edit.to;
  }
  return out + text.slice(cursor);
}

// ---- Helper: Protected / Whitelist Range Lookup ----

interface OffsetRange {
  readonly from: number;
  readonly to: number;
}

function findProtectedAt(spans: readonly ProtectedSpan[], offset: number): ProtectedSpan | undefined {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const span = spans[mid];
    if (offset < span.from) hi = mid - 1;
    else if (offset >= span.to) lo = mid + 1;
    else return span;
  }
  return undefined;
}

function isInsideRanges(ranges: readonly OffsetRange[], offset: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (offset < r.from) hi = mid - 1;
    else if (offset >= r.to) lo = mid + 1;
    else return true;
  }
  return false;
}

function isStrictlyInsideRanges(ranges: readonly OffsetRange[], offset: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (offset <= r.from) hi = mid - 1;
    else if (offset >= r.to) lo = mid + 1;
    else return true;
  }
  return false;
}

function findWhitelistRanges(
  text: string,
  whitelist: readonly string[] | undefined,
  protectedSpans: readonly ProtectedSpan[],
): OffsetRange[] {
  if (!whitelist?.length) return [];
  const unique = [...new Set(whitelist.map((w) => w.trim()).filter((w) => w.length > 0))].sort(
    (a, b) => b.length - a.length,
  );
  if (!unique.length) return [];
  const ranges: OffsetRange[] = [];
  for (const term of unique) {
    let idx = text.indexOf(term);
    while (idx !== -1) {
      const end = idx + term.length;
      const asciiStart = /^[A-Za-z0-9]/.test(term);
      const asciiEnd = /[A-Za-z0-9]$/.test(term);
      const leftOk = !asciiStart || idx === 0 || !/[A-Za-z0-9_]/.test(text[idx - 1]);
      const rightOk = !asciiEnd || end >= text.length || !/[A-Za-z0-9_]/.test(text[end]);
      if (leftOk && rightOk && !findProtectedAt(protectedSpans, idx)) {
        ranges.push({ from: idx, to: end });
      }
      idx = text.indexOf(term, idx + 1);
    }
  }
  ranges.sort((a, b) => a.from - b.from || b.to - a.to);
  const merged: OffsetRange[] = [];
  for (const r of ranges) {
    const prev = merged.at(-1);
    if (!prev || r.from >= prev.to) merged.push(r);
    else if (r.to > prev.to) merged[merged.length - 1] = { from: prev.from, to: r.to };
  }
  return merged;
}

function isBlockProtectedKind(kind: ProtectedSpan['kind']): boolean {
  return (
    kind === 'frontmatter' ||
    kind === 'fenced-code' ||
    kind === 'indented-code' ||
    kind === 'math-block' ||
    kind === 'html-block'
  );
}

// ---- Rule 6: Frontmatter Key Sorting ----

function runSortFrontmatterKeys(text: string, scan: ScanResult): PassEdit[] {
  const fm = scan.frontmatter;
  if (!fm || fm.bodyFrom >= fm.bodyTo) return [];
  const body = text.slice(fm.bodyFrom, fm.bodyTo);
  const eol = fm.eol;
  const rawLines = body.split(/\r?\n/);
  // Trailing empty element because body ends with a newline before closing `---`
  const hasTrailingEmpty = rawLines.length > 0 && rawLines[rawLines.length - 1] === '';
  const lines = hasTrailingEmpty ? rawLines.slice(0, -1) : rawLines;
  if (lines.length === 0) return [];

  const leadingComments: string[] = [];
  const entries: { key: string; lines: string[] }[] = [];
  const seenKeys = new Set<string>();
  const topKeyRe = /^([A-Za-z0-9_.-]+|"[^"\r\n]+"|'[^'\r\n]+')[ \t]*:/;

  for (const line of lines) {
    // Bail out on YAML anchors/aliases or document separators to guarantee zero value corruption.
    if (/^\s*(?:---|\.\.\.)\s*$/.test(line) || /(?:^|\s)[&*][A-Za-z0-9_-]+/.test(line)) {
      return [];
    }
    if (entries.length === 0 && (/^[ \t]*#/.test(line) || line.trim() === '')) {
      leadingComments.push(line);
      continue;
    }
    const keyMatch = topKeyRe.exec(line);
    if (keyMatch && !/^[ \t]/.test(line)) {
      const rawKey = keyMatch[1];
      const normalizedKey =
        (rawKey.startsWith('"') && rawKey.endsWith('"')) || (rawKey.startsWith("'") && rawKey.endsWith("'"))
          ? rawKey.slice(1, -1)
          : rawKey;
      if (seenKeys.has(normalizedKey)) return [];
      seenKeys.add(normalizedKey);
      entries.push({ key: normalizedKey, lines: [line] });
    } else if (entries.length > 0 && (/^[ \t]/.test(line) || line.trim() === '' || /^[ \t]*#/.test(line))) {
      entries[entries.length - 1].lines.push(line);
    } else {
      // Unrecognized top-level YAML structure — leave untouched.
      return [];
    }
  }

  if (entries.length < 2) return [];
  const sorted = [...entries].sort((a, b) => {
    const lowA = a.key.toLowerCase();
    const lowB = b.key.toLowerCase();
    if (lowA !== lowB) return lowA < lowB ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  const reassembledLines = [...leadingComments, ...sorted.flatMap((e) => e.lines)];
  const nextBody = reassembledLines.join(eol) + (hasTrailingEmpty ? eol : '');
  if (nextBody === body) return [];
  return [{ from: fm.bodyFrom, to: fm.bodyTo, insert: nextBody, rule: 'sort-frontmatter-keys' }];
}

// ---- Rule 2: CJK Punctuation ----

const HALF_TO_FULL_MAP: Readonly<Record<string, string>> = {
  ',': '，',
  '.': '。',
  '?': '？',
  '!': '！',
  ':': '：',
  ';': '；',
};

const FULL_TO_HALF_INPUT_CHECK: Readonly<Record<string, string>> = {
  '，': ',',
  '。': '.',
  '？': '?',
  '！': '!',
  '：': ':',
  '；': ';',
  '（': '(',
  '）': ')',
};

const CJK_CLOSING_PUNCT = /[」』】）》”’]/;

function buildSkippedHalfPunctuation(inputRules?: readonly EditorInputRuleDescriptor[]): Set<string> {
  const skipped = new Set<string>();
  if (!inputRules?.length) return skipped;
  for (const rule of inputRules) {
    if (rule.enabled === false) continue;
    // Only skip if the user explicitly maps a full-width Chinese punctuation to its half-width equivalent
    // in prose (`scope` omitted or `'anywhere'`).
    if (rule.scope && rule.scope !== 'anywhere') continue;
    const expectedHalf = FULL_TO_HALF_INPUT_CHECK[rule.input];
    if (expectedHalf && rule.output === expectedHalf) {
      skipped.add(expectedHalf);
    }
  }
  return skipped;
}

function isTableDelimiterLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  return /^\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?$/.test(trimmed);
}

function runCjkPunctuation(
  text: string,
  scan: ScanResult,
  whitelist: readonly OffsetRange[],
  inputRules?: readonly EditorInputRuleDescriptor[],
): PassEdit[] {
  const skippedHalf = buildSkippedHalfPunctuation(inputRules);
  const edits: PassEdit[] = [];
  const spans = scan.spans;

  // Process line by line so line-start Markdown syntax & balanced parentheses stay scoped per line.
  let lineStart = 0;
  while (lineStart < text.length) {
    const lf = text.indexOf('\n', lineStart);
    const lineEnd = lf === -1 ? text.length : lf > lineStart && text[lf - 1] === '\r' ? lf - 1 : lf;
    const nextLineStart = lf === -1 ? text.length : lf + 1;

    const blockProt = findProtectedAt(spans, lineStart);
    if (blockProt && isBlockProtectedKind(blockProt.kind) && blockProt.to >= lineEnd) {
      lineStart = nextLineStart;
      continue;
    }

    const line = text.slice(lineStart, lineEnd);
    if (!HAN_RE.test(line) || isTableDelimiterLine(line)) {
      lineStart = nextLineStart;
      continue;
    }

    // Compute line prefix offset to skip blockquote/heading/list/footnote markers
    let contentOffset = 0;
    const prefixMatch =
      /^[ \t]*(?:>[ \t]?)*(?:(?:#{1,6}[ \t]+)|(?:[-*+][ \t]+(?:\[[ xX]\][ \t]+)?)|(?:\d+[.)][ \t]+)|(?:\[\^[^\]]+\]:[ \t]*))?/.exec(
        line,
      );
    if (prefixMatch) contentOffset = prefixMatch[0].length;
    // Skip callout header line like `> [!NOTE] ...`
    if (/^[ \t]*(?:>[ \t]?)*\[![A-Za-z0-9_-]+\]/.test(line)) {
      const calloutEnd = line.indexOf(']') + 1;
      if (calloutEnd > contentOffset) contentOffset = calloutEnd;
    }

    // Track parentheses pairs on this line
    const parenStack: number[] = [];
    const parenPairs: { open: number; close: number }[] = [];

    for (let i = lineStart + contentOffset; i < lineEnd; i++) {
      if (findProtectedAt(spans, i) || isInsideRanges(whitelist, i)) continue;
      const ch = text[i];

      if (ch === '(') {
        parenStack.push(i);
        continue;
      }
      if (ch === ')') {
        const open = parenStack.pop();
        if (open !== undefined) {
          parenPairs.push({ open, close: i });
        }
        continue;
      }

      const full = HALF_TO_FULL_MAP[ch];
      if (!full || skippedHalf.has(ch)) continue;

      const prevChar = i > lineStart ? text[i - 1] : '';
      const nextChar = i + 1 < lineEnd ? text[i + 1] : '';

      // Hard exceptions that must NEVER become full-width:
      // 1. Decimal / version / thousands / time / ratio / port
      if (/\d/.test(prevChar) && /\d/.test(nextChar)) continue;
      if (ch === '.' && (prevChar === '.' || nextChar === '.')) continue;
      if (ch === '.' && /[A-Za-z0-9]/.test(nextChar)) continue; // file extensions like 中文.md or Node.js
      if (ch === ':' && nextChar === '/' && text[i + 2] === '/') continue; // protocol
      if (ch === ':' && /^:[A-Za-z0-9_+-]+:/.test(text.slice(i, lineEnd))) continue; // emoji shortcode start
      if (ch === ':' && /:[A-Za-z0-9_+-]+:$/.test(text.slice(lineStart, i + 1))) continue; // emoji shortcode end
      if (ch === '!' && nextChar === '[') continue; // image `![alt](url)`
      if (ch === '!' && prevChar === '[') continue; // callout `[!NOTE]`
      if (ch === ',' && /\d/.test(prevChar) && /\d/.test(nextChar)) continue;

      // Determine previous meaningful character (skipping closing emphasis/link bracket markers, repeated identical punct, & trailing emoji)
      let lookBack = i;
      while (lookBack > lineStart + contentOffset) {
        if (text[lookBack - 1] === ch && ch !== '.') {
          lookBack--;
          continue;
        }
        if (/[*_~\]`]/.test(text[lookBack - 1])) {
          lookBack--;
          continue;
        }
        const prevCp = prevBaseCharAt(text, lookBack);
        if (prevCp.char && /[\p{Extended_Pictographic}\u200d\ufe0e\ufe0f]/u.test(prevCp.char)) {
          lookBack = prevCp.from;
          continue;
        }
        break;
      }
      const { char: prevBase } = prevBaseCharAt(text, lookBack);

      // Look ahead past optional spaces to see next meaningful character
      let lookAhead = i + 1;
      while (lookAhead < lineEnd && (text[lookAhead] === ' ' || text[lookAhead] === '\t')) {
        lookAhead++;
      }
      const { char: nextBase } = lookAhead < lineEnd ? codePointAtOffset(text, lookAhead) : { char: '' };

      const prevIsCjk = HAN_RE.test(prevBase) || CJK_CLOSING_PUNCT.test(prevBase);
      const nextIsCjk = HAN_RE.test(nextBase);

      if (ch === '.') {
        // Period only converts when directly following Chinese context (never after Latin/digit!)
        if (prevIsCjk && !/[A-Za-z0-9.]/.test(nextChar)) {
          edits.push({ from: i, to: i + 1, insert: full, rule: 'cjk-punctuation' });
        }
        continue;
      }

      if (prevIsCjk) {
        edits.push({ from: i, to: i + 1, insert: full, rule: 'cjk-punctuation' });
        continue;
      }

      // Embedded English/number inside a Chinese clause followed immediately (or after spaces) by Chinese:
      // e.g. `使用 TypeScript, 效果很好` -> `使用 TypeScript， 效果很好` (then fullwidth-spacing cleans space)
      // Exclude pure English quotes/sentences (`他说 "Hello, world!"` has nextBase Latin, so untouched).
      if (
        (ch === ',' || ch === ';' || ch === ':' || ch === '?' || ch === '!') &&
        nextIsCjk &&
        HAN_RE.test(text.slice(lineStart + contentOffset, i)) &&
        // Don't convert `:` in `key: 中文` at start of line if key is pure ASCII identifier (e.g. `Note: 中文` -> wait: `提示: 中文` has prevIsCjk; `GitHub: 中文` could be key:value)
        !(ch === ':' && /^[A-Za-z0-9_-]+$/.test(text.slice(lineStart + contentOffset, i).trim()))
      ) {
        edits.push({ from: i, to: i + 1, insert: full, rule: 'cjk-punctuation' });
      }
    }

    // Evaluate balanced parentheses pairs
    if (!skippedHalf.has('(') && !skippedHalf.has(')')) {
      for (const pair of parenPairs) {
        // Never touch markdown link `](...)` (already protected, double-check)
        if (pair.open > lineStart && text[pair.open - 1] === ']') continue;
        // Never touch function call identifiers like `foo(参数)` where identifier touches `(`
        if (pair.open > lineStart && /[A-Za-z0-9_$]/.test(text[pair.open - 1])) {
          // Exception: `Tano(同页)` — if inside is purely Chinese / has Han, check if preceded by word without space vs code-like call
          const inside = text.slice(pair.open + 1, pair.close);
          const looksLikeCodeCall = /^[a-z_][a-zA-Z0-9_]*$/.test(
            text.slice(lineStart, pair.open).match(/[A-Za-z0-9_]+$/)?.[0] ?? '',
          );
          if (looksLikeCodeCall && !HAN_RE.test(inside)) continue;
        }
        const inside = text.slice(pair.open + 1, pair.close);
        const insideHasHan = HAN_RE.test(inside);
        const beforeBase = prevBaseCharAt(text, pair.open).char;
        const afterBase = pair.close + 1 < lineEnd ? codePointAtOffset(text, pair.close + 1).char : '';
        const surroundedByHan = HAN_RE.test(beforeBase) && (HAN_RE.test(afterBase) || pair.close + 1 === lineEnd || /[，。！？；：、]/.test(afterBase));
        if (insideHasHan || surroundedByHan) {
          edits.push({ from: pair.open, to: pair.open + 1, insert: '（', rule: 'cjk-punctuation' });
          edits.push({ from: pair.close, to: pair.close + 1, insert: '）', rule: 'cjk-punctuation' });
        }
      }
    }

    lineStart = nextLineStart;
  }

  return edits;
}

// ---- Rule 3a: Dedupe Repeated Punctuation ----

const DEDUPE_TARGETS = new Set(['，', '。', '！', '？', '；', '：', '、', ',', '!', '?', ';', ':']);

function runDedupePunctuation(
  text: string,
  scan: ScanResult,
  whitelist: readonly OffsetRange[],
  keepRepeatedPunctuation: string,
): PassEdit[] {
  const keepSet = new Set([...keepRepeatedPunctuation]);
  const edits: PassEdit[] = [];
  const spans = scan.spans;

  let i = 0;
  while (i < text.length) {
    const prot = findProtectedAt(spans, i);
    if (prot) {
      i = prot.to;
      continue;
    }
    if (isInsideRanges(whitelist, i)) {
      i++;
      continue;
    }
    const ch = text[i];
    if (!DEDUPE_TARGETS.has(ch) || keepSet.has(ch)) {
      i++;
      continue;
    }
    let end = i + 1;
    while (
      end < text.length &&
      text[end] === ch &&
      !findProtectedAt(spans, end) &&
      !isInsideRanges(whitelist, end)
    ) {
      end++;
    }
    if (end - i > 1) {
      edits.push({ from: i, to: end, insert: ch, rule: 'dedupe-punctuation' });
    }
    i = end;
  }
  return edits;
}

// ---- Rule 3b: Remove Redundant Spaces Between Full-width Characters ----

const FULLWIDTH_ANY_PUNCT = /[，。！？；：、（）「」『』【】《》“”‘’]/;

function isMarkdownLinePrefixEnd(line: string, relPos: number): boolean {
  const before = line.slice(0, relPos);
  // Leading indentation or spaces right after Markdown block markers (`# `, `> `, `- `, `* `, `+ `, `1. `, `- [ ] `)
  if (/^[ \t]*$/.test(before)) return true;
  if (/^[ \t]*(?:>[ \t]?)+$/.test(before)) return true;
  if (/^[ \t]*(?:>[ \t]?)*(?:#{1,6}|[-*+]|\d+[.)])$/.test(before)) return true;
  if (/^[ \t]*(?:>[ \t]?)*[-*+][ \t]+\[[ xX]\]$/.test(before)) return true;
  return false;
}

function runFullwidthSpacing(text: string, scan: ScanResult): PassEdit[] {
  const edits: PassEdit[] = [];
  const spans = scan.spans;

  let lineStart = 0;
  while (lineStart < text.length) {
    const lf = text.indexOf('\n', lineStart);
    const lineEnd = lf === -1 ? text.length : lf > lineStart && text[lf - 1] === '\r' ? lf - 1 : lf;
    const nextLineStart = lf === -1 ? text.length : lf + 1;

    const blockProt = findProtectedAt(spans, lineStart);
    if (blockProt && isBlockProtectedKind(blockProt.kind) && blockProt.to >= lineEnd) {
      lineStart = nextLineStart;
      continue;
    }

    const line = text.slice(lineStart, lineEnd);
    let i = lineStart;
    while (i < lineEnd) {
      const prot = findProtectedAt(spans, i);
      if (prot) {
        i = Math.min(prot.to, lineEnd);
        continue;
      }
      if (text[i] !== ' ' && text[i] !== '\t') {
        i++;
        continue;
      }
      const spaceStart = i;
      while (i < lineEnd && (text[i] === ' ' || text[i] === '\t') && !findProtectedAt(spans, i)) {
        i++;
      }
      const spaceEnd = i;

      // Keep leading indentation and spaces immediately after block markers or trailing spaces (handled by whitespace-cleanup)
      if (spaceStart === lineStart || spaceEnd === lineEnd) continue;
      if (isMarkdownLinePrefixEnd(line, spaceStart - lineStart)) continue;

      const leftChar = prevBaseCharAt(text, spaceStart).char;
      const rightChar = codePointAtOffset(text, spaceEnd).char;
      // Preserve Markdown table cell pipe padding (`| 中文 |`)
      if (leftChar === '|' || rightChar === '|') continue;

      const leftIsHan = HAN_RE.test(leftChar);
      const rightIsHan = HAN_RE.test(rightChar);
      const leftIsFullPunct = FULLWIDTH_ANY_PUNCT.test(leftChar);
      const rightIsFullPunct = FULLWIDTH_ANY_PUNCT.test(rightChar);

      const redundant =
        // Between two Han characters (`中文  排版` -> `中文排版`)
        (leftIsHan && rightIsHan) ||
        // Adjacent to full-width CJK punctuation (`你好 ， 世界` -> `你好，世界`, `「 示例 」` -> `「示例」`)
        leftIsFullPunct ||
        rightIsFullPunct;

      if (redundant) {
        edits.push({ from: spaceStart, to: spaceEnd, insert: '', rule: 'fullwidth-spacing' });
      }
    }

    lineStart = nextLineStart;
  }

  return edits;
}

// ---- Rule 1: CJK-Latin / Digit / Inline-Object Spacing (Editor-Consistent) ----

/**
 * Computes CJK spacing insertion edits matching `packages/editor/src/core/clipboard/text-spacing.ts`
 * and `packages/editor/src/core/clipboard/source-spacing.ts`.
 */
function runCjkSpacing(
  text: string,
  scan: ScanResult,
  whitelist: readonly OffsetRange[],
): PassEdit[] {
  const edits: PassEdit[] = [];
  const spans = scan.spans;
  const insertionOffsets = new Set<number>();

  let lineStart = 0;
  while (lineStart < text.length) {
    const lf = text.indexOf('\n', lineStart);
    const lineEnd = lf === -1 ? text.length : lf > lineStart && text[lf - 1] === '\r' ? lf - 1 : lf;
    const nextLineStart = lf === -1 ? text.length : lf + 1;

    const blockProt = findProtectedAt(spans, lineStart);
    if (blockProt && isBlockProtectedKind(blockProt.kind) && blockProt.to >= lineEnd) {
      lineStart = nextLineStart;
      continue;
    }

    // Build token stream on this line using `textSpacingSpans` (exact parity with text-spacing.ts)
    // while bridging inline formatting markers (`**`, `__`, `*`, `_`, `~~`) and spacing objects
    // (`inline-math`, `wiki-link` / object mention).
    interface LineToken {
      from: number;
      to: number;
      kind: SpacingKind;
      /** For emphasis-wrapped text boundaries, insertion happens outside the delimiter. */
      boundaryLeft: number;
      boundaryRight: number;
    }

    const tokens: LineToken[] = [];
    let cursor = lineStart;

    while (cursor < lineEnd) {
      const prot = findProtectedAt(spans, cursor);
      if (prot) {
        const stop = Math.min(prot.to, lineEnd);
        tokens.push({
          from: cursor,
          to: stop,
          kind: prot.spacingObject ? 'object' : 'other',
          boundaryLeft: cursor,
          boundaryRight: stop,
        });
        cursor = stop;
        continue;
      }

      // Find end of unprotected chunk on this line
      let chunkEnd = cursor;
      while (chunkEnd < lineEnd && !findProtectedAt(spans, chunkEnd)) {
        chunkEnd++;
      }

      const chunk = text.slice(cursor, chunkEnd);
      for (const sp of textSpacingSpans(chunk, cursor, false, true)) {
        tokens.push({
          from: sp.from,
          to: sp.to,
          kind: sp.kind,
          boundaryLeft: sp.from,
          boundaryRight: sp.to,
        });
      }
      cursor = chunkEnd;
    }

    // Check adjacent tokens AND inline style delimiter bridges (e.g. `中**Word**文` -> `中 **Word** 文`).
    let idx = 0;
    while (idx < tokens.length) {
      const left = tokens[idx];
      if (idx + 1 >= tokens.length) break;
      const right = tokens[idx + 1];

      // Case A: Directly adjacent tokens (e.g. `中文2026年`, `𠀀e\u0301文`, `中$x+1$文`, `中[[页面A]]文`)
      if (left.to === right.from && needsTextSpace(left.kind, right.kind)) {
        const at = right.from;
        if (!isStrictlyInsideRanges(whitelist, at)) {
          insertionOffsets.add(at);
        }
        idx++;
        continue;
      }

      // Case B: Inline emphasis/strong/strikethrough delimiters (`**`, `__`, `*`, `_`, `~~`)
      // Match `source-spacing.ts` behavior: `中**Word**文` -> `中 **Word** 文`, `中 **Word**文` -> `中 **Word** 文`
      if (left.kind === 'han' || left.kind === 'western') {
        const delimRun = matchInlineStyleDelimiter(text, left.to, lineEnd, spans);
        if (delimRun && delimRun.end < lineEnd) {
          // Find token immediately after delimiter run
          const afterDelimIdx = findTokenIndexAt(tokens, delimRun.end);
          if (afterDelimIdx !== -1) {
            const afterTok = tokens[afterDelimIdx];
            if (needsTextSpace(left.kind, afterTok.kind)) {
              // Determine whether this delimiter is an opening delimiter (`中**Word`) or closing delimiter (`Word**文`).
              // Opening delimiter: insert space BEFORE delimiter (`left.to`).
              // Closing delimiter: insert space AFTER delimiter (`delimRun.end`).
              const insertAt = delimRun.isClosing ? delimRun.end : left.to;
              if (!isStrictlyInsideRanges(whitelist, insertAt)) {
                insertionOffsets.add(insertAt);
              }
            }
          }
        }
      }

      idx++;
    }

    lineStart = nextLineStart;
  }

  for (const offset of [...insertionOffsets].sort((a, b) => a - b)) {
    edits.push({ from: offset, to: offset, insert: ' ', rule: 'cjk-spacing' });
  }
  return edits;
}

function matchInlineStyleDelimiter(
  text: string,
  pos: number,
  lineEnd: number,
  spans: readonly ProtectedSpan[],
): { end: number; isClosing: boolean } | null {
  if (pos >= lineEnd || findProtectedAt(spans, pos)) return null;
  const ch = text[pos];
  if (ch !== '*' && ch !== '_' && ch !== '~') return null;
  let end = pos;
  while (end < lineEnd && text[end] === ch && !findProtectedAt(spans, end)) end++;
  const len = end - pos;
  if (ch === '~' && len !== 2) return null;
  if ((ch === '*' || ch === '_') && len > 3) return null;
  // Determine if closing delimiter by checking whether a matching opening delimiter exists earlier on the same line
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  const delim = text.slice(pos, end);
  const beforeOnLine = text.slice(lineStart, pos);
  const occurrences = countDelimiterOccurrences(beforeOnLine, delim);
  const isClosing = occurrences % 2 === 1;
  return { end, isClosing };
}

function countDelimiterOccurrences(segment: string, delim: string): number {
  let count = 0;
  let idx = 0;
  const ch = delim[0];
  while (idx < segment.length) {
    if (segment[idx] === ch) {
      let runEnd = idx;
      while (runEnd < segment.length && segment[runEnd] === ch) runEnd++;
      if (runEnd - idx === delim.length) count++;
      idx = runEnd;
    } else {
      idx++;
    }
  }
  return count;
}

function findTokenIndexAt(tokens: readonly { from: number }[], offset: number): number {
  let lo = 0;
  let hi = tokens.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid].from === offset) return mid;
    if (tokens[mid].from < offset) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

// ---- Rule 5b: Unify Unordered List Markers ----

function runUnorderedListMarker(
  text: string,
  scan: ScanResult,
  targetMarker: '-' | '*' | '+',
): PassEdit[] {
  const edits: PassEdit[] = [];
  const spans = scan.spans;

  let lineStart = 0;
  while (lineStart < text.length) {
    const lf = text.indexOf('\n', lineStart);
    const lineEnd = lf === -1 ? text.length : lf > lineStart && text[lf - 1] === '\r' ? lf - 1 : lf;
    const nextLineStart = lf === -1 ? text.length : lf + 1;

    const blockProt = findProtectedAt(spans, lineStart);
    if (blockProt && isBlockProtectedKind(blockProt.kind) && blockProt.to >= lineEnd) {
      lineStart = nextLineStart;
      continue;
    }

    const line = text.slice(lineStart, lineEnd);
    const match = /^([ \t]*(?:>[ \t]?)*[ \t]*)([-*+])([ \t]+)(.*)$/.exec(line);
    if (match) {
      const marker = match[2];
      const restTrimmed = match[4].trim();
      // Exclude thematic breaks like `* * *` or `- - -`
      const isThematicBreak =
        (marker === '*' || marker === '-') &&
        new RegExp(`^(?:\\${marker}[ \\t]*){2,}$`).test(restTrimmed);
      if (!isThematicBreak && marker !== targetMarker) {
        const markerOffset = lineStart + match[1].length;
        edits.push({
          from: markerOffset,
          to: markerOffset + 1,
          insert: targetMarker,
          rule: 'unordered-list-marker',
        });
      }
    }

    lineStart = nextLineStart;
  }

  return edits;
}

// ---- Rule 5a: Heading Blank Lines ----

function runHeadingBlankLines(text: string, scan: ScanResult): PassEdit[] {
  const spans = scan.spans;
  const eol = scan.eol;

  interface LineInfo {
    start: number;
    contentEnd: number;
    nextStart: number;
    raw: string;
    isBlank: boolean;
    isProtected: boolean;
    isHeading: boolean;
  }

  const lines: LineInfo[] = [];
  let pos = 0;
  while (pos < text.length) {
    const lf = text.indexOf('\n', pos);
    const contentEnd = lf === -1 ? text.length : lf > pos && text[lf - 1] === '\r' ? lf - 1 : lf;
    const nextStart = lf === -1 ? text.length : lf + 1;
    const raw = text.slice(pos, contentEnd);
    const prot = findProtectedAt(spans, pos);
    const isProtected = Boolean(prot && isBlockProtectedKind(prot.kind) && prot.to >= contentEnd);
    const isBlank = raw.trim().length === 0;
    const isHeading = !isProtected && /^[ \t]{0,3}#{1,6}(?:[ \t]+.*|[ \t]*)$/.test(raw);
    lines.push({ start: pos, contentEnd, nextStart, raw, isBlank, isProtected, isHeading });
    pos = nextStart;
  }

  const insertBeforeLine = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.isHeading) continue;
    // Need blank line before heading (unless first line in file or previous line is already blank)
    if (i > 0 && !lines[i - 1].isBlank) {
      insertBeforeLine.add(i);
    }
    // Need blank line after heading (unless last line in file or next line is already blank)
    if (i + 1 < lines.length && !lines[i + 1].isBlank) {
      insertBeforeLine.add(i + 1);
    }
  }

  const edits: PassEdit[] = [];
  for (const lineIdx of [...insertBeforeLine].sort((a, b) => a - b)) {
    const offset = lines[lineIdx].start;
    edits.push({ from: offset, to: offset, insert: eol, rule: 'heading-blank-lines' });
  }
  return edits;
}

// ---- Rule 4: Trailing Whitespace, Consecutive Blank Lines, Final Newline ----

function runWhitespaceCleanup(text: string, scan: ScanResult, selectionMode: boolean): PassEdit[] {
  if (text.length === 0) return [];
  const spans = scan.spans;
  const eol = scan.eol;
  const edits: PassEdit[] = [];

  interface LineInfo {
    start: number;
    contentEnd: number;
    nextStart: number;
    isBlank: boolean;
    isProtected: boolean;
  }

  const lines: LineInfo[] = [];
  let pos = 0;
  while (pos < text.length) {
    const lf = text.indexOf('\n', pos);
    const contentEnd = lf === -1 ? text.length : lf > pos && text[lf - 1] === '\r' ? lf - 1 : lf;
    const nextStart = lf === -1 ? text.length : lf + 1;
    const prot = findProtectedAt(spans, pos);
    const isProtected = Boolean(prot && isBlockProtectedKind(prot.kind) && prot.to >= contentEnd);
    const raw = text.slice(pos, contentEnd);
    lines.push({
      start: pos,
      contentEnd,
      nextStart,
      isBlank: !isProtected && raw.trim().length === 0,
      isProtected,
    });
    pos = nextStart;
  }

  // 1. Collapse 2+ consecutive blank lines & strip trailing whitespace on non-blank lines
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.isProtected) {
      i++;
      continue;
    }
    if (line.isBlank) {
      let runEnd = i;
      while (runEnd < lines.length && lines[runEnd].isBlank) runEnd++;
      // If blank run reaches end of file (in full-document mode), drop all extra trailing blank lines
      if (!selectionMode && runEnd === lines.length) {
        // Keep only the newline terminating the previous line (handled below)
        const delFrom = lines[i].start;
        const delTo = text.length;
        if (delTo > delFrom) {
          edits.push({ from: delFrom, to: delTo, insert: '', rule: 'whitespace-cleanup' });
        }
        i = runEnd;
        continue;
      }
      // Collapse blank run into a single empty line (no spaces/tabs on it)
      const firstLine = lines[i];
      if (firstLine.contentEnd > firstLine.start) {
        edits.push({
          from: firstLine.start,
          to: firstLine.contentEnd,
          insert: '',
          rule: 'whitespace-cleanup',
        });
      }
      if (runEnd - i > 1) {
        edits.push({
          from: lines[i + 1].start,
          to: lines[runEnd - 1].nextStart,
          insert: '',
          rule: 'whitespace-cleanup',
        });
      }
      i = runEnd;
      continue;
    }

    // Non-blank unprotected line: trim trailing spaces/tabs
    let trimPos = line.contentEnd;
    while (trimPos > line.start && (text[trimPos - 1] === ' ' || text[trimPos - 1] === '\t')) {
      trimPos--;
    }
    if (trimPos < line.contentEnd) {
      edits.push({
        from: trimPos,
        to: line.contentEnd,
        insert: '',
        rule: 'whitespace-cleanup',
      });
    }
    i++;
  }

  // 2. Ensure single trailing newline at EOF (only for non-whitespace full documents, not selectionMode)
  const allWhitespace = lines.every((l) => l.isBlank);
  if (!selectionMode && !allWhitespace) {
    const lastSpan = spans.at(-1);
    const eofProtected = Boolean(lastSpan && isBlockProtectedKind(lastSpan.kind) && lastSpan.to === text.length && !text.endsWith('\n'));
    if (!eofProtected) {
      const endsWithNewline = text.endsWith('\n');
      if (!endsWithNewline) {
        edits.push({ from: text.length, to: text.length, insert: eol, rule: 'whitespace-cleanup' });
      }
    }
  }

  return edits;
}

// ---- Main Pure Entry: formatMarkdown ----

/**
 * Pure Markdown Chinese typesetting formatter.
 * Produces formatted text, exact original-text UTF-16 `{ from, to, rule }` changes,
 * non-overlapping `edits` suitable for `documents.edit`, and per-rule counts.
 */
export function formatMarkdown(text: string, options: TypesetFormatOptions = {}): TypesetFormatResult {
  if (typeof text !== 'string' || text.length === 0) {
    return { text: '', changes: [], edits: [], ruleCounts: {} };
  }

  const rules = resolveEnabledRules(options.rules);
  const keepRepeated = options.keepRepeatedPunctuation ?? '';
  const marker = options.unorderedListMarker ?? '-';
  const whitelistTerms = options.properNounWhitelist;
  const selectionMode = Boolean(options.selectionMode);

  const composer = new SegmentComposer(text);

  // Pass 1: Frontmatter key sorting (only touches frontmatter block)
  if (rules['sort-frontmatter-keys']) {
    const scan = scanMarkdown(composer.text);
    composer.applyPass(runSortFrontmatterKeys(composer.text, scan));
  }

  // Pass 2: Chinese full-width punctuation
  if (rules['cjk-punctuation']) {
    const scan = scanMarkdown(composer.text);
    const wl = findWhitelistRanges(composer.text, whitelistTerms, scan.spans);
    composer.applyPass(runCjkPunctuation(composer.text, scan, wl, options.inputRules));
  }

  // Pass 3: Dedupe repeated punctuation
  if (rules['dedupe-punctuation']) {
    const scan = scanMarkdown(composer.text);
    const wl = findWhitelistRanges(composer.text, whitelistTerms, scan.spans);
    composer.applyPass(runDedupePunctuation(composer.text, scan, wl, keepRepeated));
  }

  // Pass 4: Remove redundant spaces between full-width characters/punctuation
  if (rules['fullwidth-spacing']) {
    const scan = scanMarkdown(composer.text);
    composer.applyPass(runFullwidthSpacing(composer.text, scan));
  }

  // Pass 5: CJK-Latin / digit / object spacing (consistent with editor text-spacing.ts)
  if (rules['cjk-spacing']) {
    const scan = scanMarkdown(composer.text);
    const wl = findWhitelistRanges(composer.text, whitelistTerms, scan.spans);
    composer.applyPass(runCjkSpacing(composer.text, scan, wl));
  }

  // Pass 6: Unify unordered list markers
  if (rules['unordered-list-marker']) {
    const scan = scanMarkdown(composer.text);
    composer.applyPass(runUnorderedListMarker(composer.text, scan, marker));
  }

  // Pass 7: Blank lines around headings
  if (rules['heading-blank-lines']) {
    const scan = scanMarkdown(composer.text);
    composer.applyPass(runHeadingBlankLines(composer.text, scan));
  }

  // Pass 8: Trailing whitespace, consecutive blank lines, single final newline
  if (rules['whitespace-cleanup']) {
    const scan = scanMarkdown(composer.text);
    composer.applyPass(runWhitespaceCleanup(composer.text, scan, selectionMode));
  }

  return composer.buildResult(options.range);
}

// ---- Folder / Preview Helpers ----

export interface DiffLinePreview {
  readonly lineNumber: number;
  readonly before: string;
  readonly after: string;
}

/**
 * Generates compact line-level before/after diff previews for a formatted document.
 */
export function buildLineDiffPreview(
  original: string,
  formatted: string,
  maxHunks = 20,
): DiffLinePreview[] {
  if (original === formatted) return [];
  const origLines = original.split(/\r?\n/);
  const nextLines = formatted.split(/\r?\n/);
  const previews: DiffLinePreview[] = [];

  let i = 0;
  let j = 0;
  while ((i < origLines.length || j < nextLines.length) && previews.length < maxHunks) {
    const a = origLines[i];
    const b = nextLines[j];
    if (a === b) {
      i++;
      j++;
      continue;
    }
    // Inserted blank line(s)
    if (b === '' && a !== undefined && nextLines[j + 1] === a) {
      previews.push({ lineNumber: i + 1, before: '（无空行）', after: '（插入空行）' });
      j++;
      continue;
    }
    // Removed blank line(s)
    if (a === '' && b !== undefined && origLines[i + 1] === b) {
      previews.push({ lineNumber: i + 1, before: '（多余空行）', after: '（已删除）' });
      i++;
      continue;
    }
    previews.push({
      lineNumber: i + 1,
      before: a ?? '',
      after: b ?? '',
    });
    i++;
    j++;
  }
  return previews;
}

export function extractFolderPrefixes(paths: readonly string[]): string[] {
  const prefixes = new Set<string>();
  for (const path of paths) {
    const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = normalized.split('/');
    parts.pop(); // file name
    let acc = '';
    for (const part of parts) {
      if (!part) continue;
      acc = acc ? `${acc}/${part}` : part;
      prefixes.add(`${acc}/`);
    }
  }
  return [...prefixes].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function matchesIgnoredPrefix(path: string, ignoredPrefixes: readonly string[]): string | null {
  const normalized = path.replace(/\\/g, '/').replace(/^\/+/, '');
  for (const raw of ignoredPrefixes) {
    const prefix = raw.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!prefix) continue;
    const withSlash = prefix.endsWith('/') ? prefix : `${prefix}/`;
    if (normalized === prefix || normalized.startsWith(withSlash)) {
      return prefix;
    }
  }
  return null;
}

export function formatRuleBreakdownText(
  ruleCounts: Readonly<Partial<Record<TypesetRuleId, number>>>,
): string {
  const lines: string[] = [];
  for (const rule of TYPESET_RULES) {
    const count = ruleCounts[rule.id] ?? 0;
    if (count > 0) {
      lines.push(`• ${rule.label}：${count} 处`);
    }
  }
  return lines.join('\n');
}

export function summarizeRuleCounts(
  ruleCounts: Readonly<Partial<Record<TypesetRuleId, number>>>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const rule of TYPESET_RULES) {
    const count = ruleCounts[rule.id] ?? 0;
    if (count > 0) out[rule.id] = count;
  }
  return out;
}

export { detectLineEnding };
