// SPDX-License-Identifier: Apache-2.0

/**
 * Pure CSL-JSON data model, BibTeX & CSL-JSON parsers, fuzzy search, and storage compaction
 * for the `zotero-citations` factory sandbox module.
 */

export type CslItemType =
  | 'article-journal'
  | 'paper-conference'
  | 'book'
  | 'thesis'
  | 'webpage'
  | 'chapter'
  | 'report'
  | 'manuscript'
  | string;

export interface CslName {
  family?: string;
  given?: string;
  literal?: string;
}

export interface CslDate {
  'date-parts'?: (number | string)[][];
  raw?: string;
  literal?: string;
}

export interface CslItem {
  id: string;
  type: CslItemType;
  title: string;
  author?: CslName[];
  editor?: CslName[];
  issued?: CslDate;
  accessed?: CslDate;
  'container-title'?: string;
  publisher?: string;
  'publisher-place'?: string;
  volume?: string;
  issue?: string;
  page?: string;
  DOI?: string;
  URL?: string;
  ISBN?: string;
  ISSN?: string;
  genre?: string;
  abstract?: string;
  note?: string;
  language?: string;
}

export interface ParseResult {
  items: CslItem[];
  warnings: string[];
  format: 'bibtex' | 'csl-json';
}

export interface CitationLookupQuery {
  citekey?: string;
  doi?: string;
  query?: string;
  limit?: number;
}

export interface CompactedLibraryPayload {
  version: 1;
  source: string;
  sourcePath?: string;
  sourceFileId?: string;
  updatedAt: string;
  totalCount: number;
  compaction: 'full' | 'trimmed' | 'search-only' | 'truncated';
  items: CslItem[];
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

export function hasCjk(text: string): boolean {
  return CJK_RE.test(text);
}

export function normalizeDoi(raw?: string): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim()
    .toLowerCase();
}

export function extractYear(item: CslItem): string {
  const parts = item.issued?.['date-parts']?.[0];
  if (parts && parts.length > 0 && parts[0] !== undefined && String(parts[0]).trim()) {
    const match = /(\d{4})/.exec(String(parts[0]));
    if (match) return match[1]!;
  }
  const raw = item.issued?.raw ?? item.issued?.literal ?? '';
  const match = /(\d{4})/.exec(raw);
  return match ? match[1]! : '';
}

export function extractDateIso(date?: CslDate): string {
  if (!date) return '';
  const parts = date['date-parts']?.[0];
  if (parts && parts.length > 0) {
    const y = String(parts[0] ?? '').trim();
    if (!y) return '';
    const m = parts[1] !== undefined ? String(parts[1]).padStart(2, '0') : '';
    const d = parts[2] !== undefined ? String(parts[2]).padStart(2, '0') : '';
    if (y && m && d) return `${y}-${m}-${d}`;
    if (y && m) return `${y}-${m}`;
    return y;
  }
  return (date.raw ?? date.literal ?? '').trim();
}

export function formatAuthorShort(name: CslName): string {
  if (name.literal) return name.literal.trim();
  const family = (name.family ?? '').trim();
  const given = (name.given ?? '').trim();
  if (!family) return given;
  if (!given) return family;
  if (hasCjk(family) || hasCjk(given)) {
    return `${family}${given}`;
  }
  return `${family}, ${given}`;
}

export function formatAuthorsSummary(authors?: CslName[], max = 3): string {
  if (!authors?.length) return '';
  const cleaned = authors.filter((a) => a.literal !== 'others');
  if (!cleaned.length) return '';
  const isChinese = cleaned.some((a) => hasCjk(a.literal ?? '') || hasCjk(a.family ?? '') || hasCjk(a.given ?? ''));
  const shown = cleaned.slice(0, max).map(formatAuthorShort);
  const hasOthers = authors.some((a) => a.literal === 'others') || cleaned.length > max;
  const sep = isChinese ? '、' : ', ';
  const tail = hasOthers ? (isChinese ? ' 等' : ' et al.') : '';
  return `${shown.join(sep)}${tail}`;
}

/** Decode common LaTeX diacritics and escaped symbols while preserving Unicode text. */
const LATEX_ACCENTS: Record<string, Record<string, string>> = {
  "'": { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', y: 'ý', c: 'ć', n: 'ń', s: 'ś', z: 'ź', A: 'Á', E: 'É', I: 'Í', O: 'Ó', U: 'Ú', Y: 'Ý', C: 'Ć', N: 'Ń' },
  '`': { a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù', A: 'À', E: 'È', I: 'Ì', O: 'Ò', U: 'Ù' },
  '"': { a: 'ä', e: 'ë', i: 'ï', o: 'ö', u: 'ü', y: 'ÿ', A: 'Ä', E: 'Ë', I: 'Ï', O: 'Ö', U: 'Ü' },
  '^': { a: 'â', e: 'ê', i: 'î', o: 'ô', u: 'û', A: 'Â', E: 'Ê', I: 'Î', O: 'Ô', U: 'Û' },
  '~': { a: 'ã', n: 'ñ', o: 'õ', A: 'Ã', N: 'Ñ', O: 'Õ' },
  '=': { a: 'ā', e: 'ē', i: 'ī', o: 'ō', u: 'ū', A: 'Ā', E: 'Ē', I: 'Ī', O: 'Ō', U: 'Ū' },
  c: { c: 'ç', C: 'Ç', s: 'ş', S: 'Ş' },
  v: { c: 'č', s: 'š', z: 'ž', C: 'Č', S: 'Š', Z: 'Ž' },
  u: { a: 'ă', g: 'ğ', A: 'Ă', G: 'Ğ' },
  r: { a: 'å', A: 'Å' },
};

export function cleanLatexText(raw: string): string {
  let out = raw.replace(/\r\n?/g, '\n');
  // Accent macros like {\'e}, \'{e}, \'e, {\c{c}}, \c{c}
  out = out.replace(/\{\\(['"`^~=])\{?([A-Za-z])\}?\}/g, (full, acc: string, ch: string) => LATEX_ACCENTS[acc]?.[ch] ?? full);
  out = out.replace(/\\(['"`^~=])\{([A-Za-z])\}/g, (full, acc: string, ch: string) => LATEX_ACCENTS[acc]?.[ch] ?? full);
  out = out.replace(/\\(['"`^~=])([A-Za-z])/g, (full, acc: string, ch: string) => LATEX_ACCENTS[acc]?.[ch] ?? full);
  out = out.replace(/\{\\([cvur])\{([A-Za-z])\}\}/g, (full, acc: string, ch: string) => LATEX_ACCENTS[acc]?.[ch] ?? full);
  out = out.replace(/\\([cvur])\{([A-Za-z])\}/g, (full, acc: string, ch: string) => LATEX_ACCENTS[acc]?.[ch] ?? full);
  // Common LaTeX special letters & punctuation
  out = out
    .replace(/\{\\aa\}/g, 'å')
    .replace(/\{\\AA\}/g, 'Å')
    .replace(/\{\\o\}/g, 'ø')
    .replace(/\{\\O\}/g, 'Ø')
    .replace(/\{\\ae\}/g, 'æ')
    .replace(/\{\\AE\}/g, 'Æ')
    .replace(/\{\\ss\}/g, 'ß')
    .replace(/\\&/g, '&')
    .replace(/\\%/g, '%')
    .replace(/\\_/g, '_')
    .replace(/\\\$/g, '$')
    .replace(/\\#/g, '#')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/~/g, ' ');
  // Strip protective curly braces
  out = out.replace(/[{}]/g, '');
  // Collapse internal whitespace/newlines
  out = out.replace(/\s+/g, ' ').trim();
  return out;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

export function parseDateString(raw: string): CslDate | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const iso = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?/.exec(trimmed);
  if (iso) {
    const parts: number[] = [Number(iso[1])];
    if (iso[2]) parts.push(Number(iso[2]));
    if (iso[3]) parts.push(Number(iso[3]));
    return { 'date-parts': [parts] };
  }
  const yearOnly = /(\d{4})/.exec(trimmed);
  if (yearOnly) {
    return { 'date-parts': [[Number(yearOnly[1])]] };
  }
  return { literal: trimmed };
}

function splitTopLevelAnd(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '{') depth++;
    else if (ch === '}' && depth > 0) depth--;
    else if (depth === 0 && (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r')) {
      const rest = raw.slice(i);
      const match = /^\s+and(?:\s+|$)/i.exec(rest);
      if (match) {
        parts.push(raw.slice(start, i).trim());
        i += match[0].length - 1;
        start = i + 1;
      }
    }
  }
  const tail = raw.slice(start).trim();
  if (tail) parts.push(tail);
  return parts.filter(Boolean);
}

export function parseSingleBibTeXAuthor(raw: string): CslName | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^others$/i.test(trimmed)) return { literal: 'others' };

  // Corporate / braced literal name like {World Health Organization}
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    let depth = 0;
    let wrapsEntire = true;
    for (let i = 0; i < trimmed.length; i++) {
      if (trimmed[i] === '{') depth++;
      else if (trimmed[i] === '}') depth--;
      if (depth === 0 && i < trimmed.length - 1) {
        wrapsEntire = false;
        break;
      }
    }
    if (wrapsEntire) {
      const literal = cleanLatexText(trimmed);
      return literal ? { literal } : null;
    }
  }

  // Split commas at brace depth 0
  const commaParts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '{') depth++;
    else if (trimmed[i] === '}' && depth > 0) depth--;
    else if (trimmed[i] === ',' && depth === 0) {
      commaParts.push(trimmed.slice(start, i).trim());
      start = i + 1;
    }
  }
  commaParts.push(trimmed.slice(start).trim());

  if (commaParts.length >= 2) {
    const family = cleanLatexText(commaParts[0] ?? '');
    const given = cleanLatexText(commaParts[commaParts.length - 1] ?? '');
    if (!family && !given) return null;
    return { ...(family ? { family } : {}), ...(given ? { given } : {}) };
  }

  const cleaned = cleanLatexText(trimmed);
  if (!cleaned) return null;

  // Single CJK name without whitespace (e.g. 张三, 欧阳修) -> keep as literal to avoid splitting compound surnames
  if (hasCjk(cleaned) && !/\s/.test(cleaned)) {
    return { literal: cleaned };
  }

  // "Given Middle Family"
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 1) {
    return { literal: tokens[0]! };
  }
  const family = tokens.pop()!;
  const given = tokens.join(' ');
  return { family, given };
}

export function parseBibTeXAuthors(raw: string): CslName[] {
  const parts = splitTopLevelAnd(raw);
  const result: CslName[] = [];
  for (const part of parts) {
    const parsed = parseSingleBibTeXAuthor(part);
    if (parsed) result.push(parsed);
  }
  return result;
}

function mapBibTeXType(rawType: string, fields: Record<string, string>): CslItemType {
  const t = rawType.toLowerCase();
  if (t === 'article') return 'article-journal';
  if (t === 'inproceedings' || t === 'conference' || t === 'proceedings') return 'paper-conference';
  if (t === 'book' || t === 'booklet' || t === 'inbook' || t === 'incollection') return 'book';
  if (t === 'phdthesis' || t === 'mastersthesis' || t === 'thesis') return 'thesis';
  if (t === 'online' || t === 'webpage' || t === 'electronic') return 'webpage';
  if (t === 'techreport' || t === 'report') return 'report';
  if (t === 'misc') {
    if (fields.url || /https?:\/\//i.test(fields.howpublished ?? '')) return 'webpage';
  }
  return 'article-journal';
}

function readBibTeXValue(
  input: string,
  startIndex: number,
  macros: Map<string, string>,
): { value: string; nextIndex: number } {
  let i = startIndex;
  const segments: string[] = [];

  const skipWs = () => {
    while (i < input.length && /\s/.test(input[i]!)) i++;
  };

  while (i < input.length) {
    skipWs();
    if (i >= input.length) break;
    const ch = input[i]!;
    if (ch === '{') {
      let depth = 0;
      const start = i + 1;
      while (i < input.length) {
        if (input[i] === '\\' && i + 1 < input.length) {
          i += 2;
          continue;
        }
        if (input[i] === '{') depth++;
        else if (input[i] === '}') {
          depth--;
          if (depth === 0) {
            segments.push(input.slice(start, i));
            i++;
            break;
          }
        }
        i++;
      }
    } else if (ch === '"') {
      i++;
      let depth = 0;
      const start = i;
      while (i < input.length) {
        if (input[i] === '\\' && i + 1 < input.length) {
          i += 2;
          continue;
        }
        if (input[i] === '{') depth++;
        else if (input[i] === '}' && depth > 0) depth--;
        else if (input[i] === '"' && depth === 0) {
          segments.push(input.slice(start, i));
          i++;
          break;
        }
        i++;
      }
    } else {
      const start = i;
      while (i < input.length && !/[\s,})#]/.test(input[i]!)) i++;
      const token = input.slice(start, i);
      const lower = token.toLowerCase();
      segments.push(macros.get(lower) ?? token);
    }

    skipWs();
    if (i < input.length && input[i] === '#') {
      i++;
      continue;
    }
    break;
  }

  return { value: segments.join(''), nextIndex: i };
}

export function parseBibTeX(input: string): ParseResult {
  const text = input.replace(/^\uFEFF/, '');
  const macros = new Map<string, string>(
    Object.entries({
      jan: '1', feb: '2', mar: '3', apr: '4', may: '5', jun: '6',
      jul: '7', aug: '8', sep: '9', oct: '10', nov: '11', dec: '12',
    }),
  );
  const items: CslItem[] = [];
  const warnings: string[] = [];
  const seenKeys = new Set<string>();

  let i = 0;
  const len = text.length;

  const skipWs = () => {
    while (i < len && /\s/.test(text[i]!)) i++;
  };

  while (i < len) {
    const at = text.indexOf('@', i);
    if (at < 0) break;
    i = at + 1;

    // Read entry type
    const typeStart = i;
    while (i < len && /[A-Za-z0-9_-]/.test(text[i]!)) i++;
    const rawType = text.slice(typeStart, i).trim();
    const lowerType = rawType.toLowerCase();
    skipWs();
    if (!rawType || i >= len || (text[i] !== '{' && text[i] !== '(')) {
      continue;
    }
    const openDelim = text[i]!;
    const closeDelim = openDelim === '{' ? '}' : ')';
    i++; // consume opening delimiter

    // Skip @comment and @preamble blocks cleanly
    if (lowerType === 'comment' || lowerType === 'preamble') {
      let depth = 1;
      while (i < len && depth > 0) {
        if (text[i] === openDelim) depth++;
        else if (text[i] === closeDelim) depth--;
        i++;
      }
      continue;
    }

    // Parse @string{key = "val"}
    if (lowerType === 'string') {
      skipWs();
      const kStart = i;
      while (i < len && /[A-Za-z0-9_.-]/.test(text[i]!)) i++;
      const macroKey = text.slice(kStart, i).trim().toLowerCase();
      skipWs();
      if (text[i] === '=') {
        i++;
        const { value, nextIndex } = readBibTeXValue(text, i, macros);
        i = nextIndex;
        if (macroKey) macros.set(macroKey, value);
      }
      while (i < len && text[i] !== closeDelim) i++;
      if (i < len) i++;
      continue;
    }

    // Read citekey up to first comma or closing delimiter
    skipWs();
    const keyStart = i;
    while (i < len && text[i] !== ',' && text[i] !== closeDelim && !/\s/.test(text[i]!)) i++;
    const citekey = text.slice(keyStart, i).trim();
    skipWs();
    if (text[i] === ',') i++;

    const fields: Record<string, string> = {};
    while (i < len) {
      skipWs();
      if (i >= len || text[i] === closeDelim) {
        if (i < len) i++;
        break;
      }
      const fieldStart = i;
      while (i < len && /[A-Za-z0-9_:-]/.test(text[i]!)) i++;
      const fieldName = text.slice(fieldStart, i).trim().toLowerCase();
      skipWs();
      if (!fieldName) {
        // Recover from stray token
        i++;
        continue;
      }
      if (text[i] !== '=') {
        // Skip until next comma or closing delimiter
        while (i < len && text[i] !== ',' && text[i] !== closeDelim) i++;
        if (text[i] === ',') i++;
        continue;
      }
      i++; // consume '='
      const { value, nextIndex } = readBibTeXValue(text, i, macros);
      i = nextIndex;
      fields[fieldName] = value;
      skipWs();
      if (text[i] === ',') i++;
    }

    if (!citekey) {
      warnings.push(`跳过缺少 citekey 的 @${rawType} 条目`);
      continue;
    }
    if (seenKeys.has(citekey)) {
      warnings.push(`发现重复 citekey：${citekey}，已保留后出现条目`);
      const existingIdx = items.findIndex((item) => item.id === citekey);
      if (existingIdx >= 0) items.splice(existingIdx, 1);
    }
    seenKeys.add(citekey);

    const type = mapBibTeXType(rawType, fields);
    const title = cleanLatexText(fields.title ?? '');
    const author = fields.author ? parseBibTeXAuthors(fields.author) : undefined;
    const editor = fields.editor ? parseBibTeXAuthors(fields.editor) : undefined;

    let issued: CslDate | undefined;
    if (fields.date) {
      issued = parseDateString(cleanLatexText(fields.date));
    } else if (fields.year) {
      const yearNum = Number(/(\d{4})/.exec(cleanLatexText(fields.year))?.[1] ?? '');
      if (Number.isFinite(yearNum) && yearNum > 0) {
        const parts: number[] = [yearNum];
        if (fields.month) {
          const monthClean = cleanLatexText(fields.month).toLowerCase();
          const m = MONTH_MAP[monthClean] ?? Number(monthClean);
          if (Number.isInteger(m) && m >= 1 && m <= 12) {
            parts.push(m);
            const d = Number(cleanLatexText(fields.day ?? ''));
            if (Number.isInteger(d) && d >= 1 && d <= 31) parts.push(d);
          }
        }
        issued = { 'date-parts': [parts] };
      } else {
        issued = { literal: cleanLatexText(fields.year) };
      }
    }

    const accessed = fields.urldate ? parseDateString(cleanLatexText(fields.urldate)) : undefined;
    const containerTitle = cleanLatexText(
      fields.journaltitle ?? fields.journal ?? fields.booktitle ?? fields.organization ?? '',
    );
    const publisher = cleanLatexText(fields.publisher ?? fields.school ?? fields.institution ?? '');
    const publisherPlace = cleanLatexText(fields.address ?? fields.location ?? '');
    const volume = cleanLatexText(fields.volume ?? '');
    const issue = cleanLatexText(fields.number ?? fields.issue ?? '');
    const page = cleanLatexText(fields.pages ?? '').replace(/–/g, '-');
    const doi = normalizeDoi(cleanLatexText(fields.doi ?? ''));
    const rawUrl = cleanLatexText(fields.url ?? '');
    const howpubUrl = /https?:\/\/[^\s}]+/i.exec(fields.howpublished ?? '')?.[0] ?? '';
    const url = rawUrl || howpubUrl;
    const isbn = cleanLatexText(fields.isbn ?? '');
    const issn = cleanLatexText(fields.issn ?? '');
    const abstractText = cleanLatexText(fields.abstract ?? '');
    const note = cleanLatexText(fields.note ?? '');
    const language = cleanLatexText(fields.language ?? fields.langid ?? '');

    let genre = cleanLatexText(fields.type ?? '');
    if (!genre && type === 'thesis') {
      const isZh = hasCjk(title) || hasCjk(publisher) || (author?.some((a) => hasCjk(a.literal ?? '') || hasCjk(a.family ?? '')) ?? false);
      if (lowerType === 'phdthesis') genre = isZh ? '博士学位论文' : 'Doctoral dissertation';
      else if (lowerType === 'mastersthesis') genre = isZh ? '硕士学位论文' : "Master's thesis";
      else genre = isZh ? '学位论文' : 'Thesis';
    }

    const item: CslItem = {
      id: citekey,
      type,
      title,
      ...(author?.length ? { author } : {}),
      ...(editor?.length ? { editor } : {}),
      ...(issued ? { issued } : {}),
      ...(accessed ? { accessed } : {}),
      ...(containerTitle ? { 'container-title': containerTitle } : {}),
      ...(publisher ? { publisher } : {}),
      ...(publisherPlace ? { 'publisher-place': publisherPlace } : {}),
      ...(volume ? { volume } : {}),
      ...(issue ? { issue } : {}),
      ...(page ? { page } : {}),
      ...(doi ? { DOI: doi } : {}),
      ...(url ? { URL: url } : {}),
      ...(isbn ? { ISBN: isbn } : {}),
      ...(issn ? { ISSN: issn } : {}),
      ...(genre ? { genre } : {}),
      ...(abstractText ? { abstract: abstractText } : {}),
      ...(note ? { note } : {}),
      ...(language ? { language } : {}),
    };
    items.push(item);
  }

  return { items, warnings, format: 'bibtex' };
}

function normalizeCslName(raw: unknown): CslName | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? parseSingleBibTeXAuthor(trimmed) : null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const literal = typeof obj.literal === 'string' ? obj.literal.trim() : '';
  const family = typeof obj.family === 'string' ? obj.family.trim() : '';
  const given = typeof obj.given === 'string' ? obj.given.trim() : '';
  if (literal) return { literal };
  if (family || given) {
    return { ...(family ? { family } : {}), ...(given ? { given } : {}) };
  }
  return null;
}

function normalizeCslDate(raw: unknown): CslDate | undefined {
  if (typeof raw === 'string' || typeof raw === 'number') {
    return parseDateString(String(raw));
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj['date-parts']) && Array.isArray(obj['date-parts'][0])) {
    const first = (obj['date-parts'][0] as unknown[])
      .map((part) => (typeof part === 'number' || typeof part === 'string' ? part : ''))
      .filter((part) => String(part).trim() !== '');
    if (first.length) return { 'date-parts': [first] };
  }
  if (typeof obj.raw === 'string' && obj.raw.trim()) return parseDateString(obj.raw);
  if (typeof obj.literal === 'string' && obj.literal.trim()) return parseDateString(obj.literal);
  return undefined;
}

export function generateFallbackCitekey(item: Partial<CslItem>, index: number): string {
  const first = item.author?.[0];
  const authorRaw = first?.family ?? first?.literal ?? 'ref';
  const authorSlug = authorRaw
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, '')
    .slice(0, 16) || 'ref';
  const year = extractYear(item as CslItem) || 'nd';
  const word = (item.title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .find((w) => w.length >= 2 && !['the', 'and', 'for', 'with', 'from', 'into'].includes(w))
    ?.slice(0, 14) ?? `item${index + 1}`;
  return `${authorSlug}${year}${word}`;
}

export function normalizeCslItem(raw: unknown, index = 0): CslItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawTitle = typeof obj.title === 'string' ? obj.title.trim() : '';
  const rawAuthors = Array.isArray(obj.author)
    ? obj.author.map(normalizeCslName).filter((n): n is CslName => n !== null)
    : undefined;
  const rawEditors = Array.isArray(obj.editor)
    ? obj.editor.map(normalizeCslName).filter((n): n is CslName => n !== null)
    : undefined;
  const issued = normalizeCslDate(obj.issued ?? obj.year ?? obj.date);
  const accessed = normalizeCslDate(obj.accessed);
  const doi = normalizeDoi(typeof obj.DOI === 'string' ? obj.DOI : typeof obj.doi === 'string' ? obj.doi : undefined);
  const url = typeof obj.URL === 'string' ? obj.URL.trim() : typeof obj.url === 'string' ? obj.url.trim() : '';

  const rawId =
    typeof obj['citation-key'] === 'string' && obj['citation-key'].trim()
      ? obj['citation-key'].trim()
      : typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim()
        : typeof obj.id === 'number'
          ? String(obj.id)
          : '';

  const draft: Partial<CslItem> = {
    title: rawTitle,
    author: rawAuthors,
    issued,
  };
  const id = rawId || generateFallbackCitekey(draft, index);
  const type = typeof obj.type === 'string' && obj.type.trim() ? obj.type.trim() : 'article-journal';

  const str = (key: string): string => (typeof obj[key] === 'string' ? (obj[key] as string).trim() : '');
  const numOrStr = (key: string): string =>
    typeof obj[key] === 'string' || typeof obj[key] === 'number' ? String(obj[key]).trim() : '';

  const containerTitle = str('container-title') || str('journal') || str('booktitle');
  const publisher = str('publisher');
  const publisherPlace = str('publisher-place');
  const volume = numOrStr('volume');
  const issue = numOrStr('issue');
  const page = numOrStr('page');
  const isbn = str('ISBN') || str('isbn');
  const issn = str('ISSN') || str('issn');
  const genre = str('genre');
  const abstractText = str('abstract');
  const note = str('note');
  const language = str('language');

  return {
    id,
    type,
    title: rawTitle,
    ...(rawAuthors?.length ? { author: rawAuthors } : {}),
    ...(rawEditors?.length ? { editor: rawEditors } : {}),
    ...(issued ? { issued } : {}),
    ...(accessed ? { accessed } : {}),
    ...(containerTitle ? { 'container-title': containerTitle } : {}),
    ...(publisher ? { publisher } : {}),
    ...(publisherPlace ? { 'publisher-place': publisherPlace } : {}),
    ...(volume ? { volume } : {}),
    ...(issue ? { issue } : {}),
    ...(page ? { page } : {}),
    ...(doi ? { DOI: doi } : {}),
    ...(url ? { URL: url } : {}),
    ...(isbn ? { ISBN: isbn } : {}),
    ...(issn ? { ISSN: issn } : {}),
    ...(genre ? { genre } : {}),
    ...(abstractText ? { abstract: abstractText } : {}),
    ...(note ? { note } : {}),
    ...(language ? { language } : {}),
  };
}

export function parseCslJson(input: string): ParseResult {
  const text = input.replace(/^\uFEFF/, '').trim();
  const warnings: string[] = [];
  if (!text) return { items: [], warnings: ['CSL-JSON 内容为空'], format: 'csl-json' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`CSL-JSON 解析失败：${error instanceof Error ? error.message : String(error)}`);
  }

  let list: unknown[];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const record = parsed as Record<string, unknown>;
    if (Array.isArray(record.items)) list = record.items;
    else if (Array.isArray(record.references)) list = record.references;
    else list = [parsed];
  } else {
    throw new Error('CSL-JSON 根结构必须为数组或对象');
  }

  const items: CslItem[] = [];
  const seen = new Set<string>();
  for (let idx = 0; idx < list.length; idx++) {
    const normalized = normalizeCslItem(list[idx], idx);
    if (!normalized) {
      warnings.push(`跳过第 ${idx + 1} 条无效的 CSL-JSON 记录`);
      continue;
    }
    if (seen.has(normalized.id)) {
      warnings.push(`发现重复 citekey：${normalized.id}，已保留后出现条目`);
      const prev = items.findIndex((entry) => entry.id === normalized.id);
      if (prev >= 0) items.splice(prev, 1);
    }
    seen.add(normalized.id);
    items.push(normalized);
  }

  return { items, warnings, format: 'csl-json' };
}

export function parseLibraryContent(content: string, filenameHint?: string): ParseResult {
  const lower = (filenameHint ?? '').toLowerCase();
  if (lower.endsWith('.json') || lower.endsWith('.csl')) {
    return parseCslJson(content);
  }
  if (lower.endsWith('.bib') || lower.endsWith('.bibtex')) {
    return parseBibTeX(content);
  }
  const trimmed = content.replace(/^\uFEFF/, '').trimStart();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    return parseCslJson(content);
  }
  return parseBibTeX(content);
}

/** Compact subsequence fuzzy matching score (> 0 when matched within a tight span). */
function fuzzySubsequenceScore(haystack: string, needle: string): number {
  if (needle.length < 2) return 0;
  let firstIdx = -1;
  let lastIdx = -1;
  let hi = 0;
  let consecutive = 0;
  let bonus = 0;
  for (let ni = 0; ni < needle.length; ni++) {
    const idx = haystack.indexOf(needle[ni]!, hi);
    if (idx < 0) return 0;
    if (firstIdx < 0) firstIdx = idx;
    lastIdx = idx;
    if (idx === hi) {
      consecutive++;
      bonus += consecutive * 2;
    } else {
      consecutive = 0;
    }
    hi = idx + 1;
  }
  const span = lastIdx - firstIdx + 1;
  if (span > Math.max(needle.length * 2, needle.length + 6)) return 0;
  return 10 + bonus;
}

export function scoreCitationMatch(item: CslItem, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;

  const idLower = item.id.toLowerCase();
  const titleLower = item.title.toLowerCase();
  const doiLower = normalizeDoi(item.DOI);
  const year = extractYear(item);
  const authorsText = (item.author ?? []).map(formatAuthorShort).join(' ').toLowerCase();
  const venue = `${item['container-title'] ?? ''} ${item.publisher ?? ''} ${item['publisher-place'] ?? ''}`.toLowerCase();

  if (idLower === q) return 1000;
  if (doiLower && doiLower === normalizeDoi(q)) return 950;
  if (idLower.startsWith(q)) return 800;

  const tokens = q.split(/\s+/).filter(Boolean);
  let total = 0;
  const fuzzyTargets = [idLower, titleLower, authorsText, venue].filter(Boolean);

  for (const token of tokens) {
    let tokenScore = 0;
    if (idLower.includes(token)) tokenScore = Math.max(tokenScore, idLower.startsWith(token) ? 300 : 220);
    if (titleLower.includes(token)) tokenScore = Math.max(tokenScore, 200);
    if (authorsText.includes(token)) tokenScore = Math.max(tokenScore, 180);
    if (year && year === token) tokenScore = Math.max(tokenScore, 160);
    if (venue.includes(token)) tokenScore = Math.max(tokenScore, 120);
    if (doiLower && doiLower.includes(token)) tokenScore = Math.max(tokenScore, 140);
    if (tokenScore === 0) {
      let bestSub = 0;
      for (const field of fuzzyTargets) {
        bestSub = Math.max(bestSub, fuzzySubsequenceScore(field, token));
      }
      if (bestSub === 0) return 0;
      tokenScore = bestSub;
    }
    total += tokenScore;
  }
  return total;
}

export function lookupCitations(items: readonly CslItem[], query: CitationLookupQuery): CslItem[] {
  const limit = Math.max(1, Math.min(100, query.limit ?? 20));
  if (query.citekey?.trim()) {
    const target = query.citekey.trim();
    const exact = items.find((item) => item.id === target);
    if (exact) return [exact];
    const ci = items.find((item) => item.id.toLowerCase() === target.toLowerCase());
    return ci ? [ci] : [];
  }
  if (query.doi?.trim()) {
    const targetDoi = normalizeDoi(query.doi);
    return items.filter((item) => normalizeDoi(item.DOI) === targetDoi).slice(0, limit);
  }
  if (!query.query?.trim()) {
    return items.slice(0, limit);
  }
  const scored: { item: CslItem; score: number }[] = [];
  for (const item of items) {
    const score = scoreCitationMatch(item, query.query);
    if (score > 0) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
  return scored.slice(0, limit).map((row) => row.item);
}

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

function stripBulkyFields(item: CslItem): CslItem {
  const copy = { ...item };
  delete copy.abstract;
  delete copy.note;
  return copy;
}

function toSearchOnlyItem(item: CslItem): CslItem {
  return {
    id: item.id,
    type: item.type,
    title: item.title.slice(0, 180),
    ...(item.author?.length ? { author: item.author.slice(0, 4) } : {}),
    ...(item.issued ? { issued: item.issued } : {}),
    ...(item.DOI ? { DOI: item.DOI } : {}),
  };
}

/**
 * Compacts library items so the serialized payload fits safely inside the 256 KiB plugin storage limit.
 * Default budget is 200 KiB to leave comfortable headroom for metadata and settings state.
 */
export function compactLibraryForStorage(
  items: readonly CslItem[],
  meta: { source: string; sourcePath?: string; sourceFileId?: string; updatedAt: string },
  budgetBytes = 200 * 1024,
): CompactedLibraryPayload {
  const makePayload = (
    compaction: CompactedLibraryPayload['compaction'],
    rows: CslItem[],
  ): CompactedLibraryPayload => ({
    version: 1,
    source: meta.source,
    ...(meta.sourcePath ? { sourcePath: meta.sourcePath } : {}),
    ...(meta.sourceFileId ? { sourceFileId: meta.sourceFileId } : {}),
    updatedAt: meta.updatedAt,
    totalCount: items.length,
    compaction,
    items: rows,
  });

  const full = makePayload('full', [...items]);
  if (utf8ByteLength(JSON.stringify(full)) <= budgetBytes) return full;

  const trimmed = makePayload('trimmed', items.map(stripBulkyFields));
  if (utf8ByteLength(JSON.stringify(trimmed)) <= budgetBytes) return trimmed;

  const searchItems = items.map(toSearchOnlyItem);
  const searchOnly = makePayload('search-only', searchItems);
  if (utf8ByteLength(JSON.stringify(searchOnly)) <= budgetBytes) return searchOnly;

  // Binary search maximum prefix of search-only entries that fits within budget
  let lo = 0;
  let hi = searchItems.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = makePayload('truncated', searchItems.slice(0, mid));
    if (utf8ByteLength(JSON.stringify(candidate)) <= budgetBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return makePayload('truncated', searchItems.slice(0, lo));
}
