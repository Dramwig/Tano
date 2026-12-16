// SPDX-License-Identifier: Apache-2.0

import {
  extractDateIso,
  extractYear,
  hasCjk,
  normalizeDoi,
  type CslItem,
  type CslName,
} from './model';

export type CitationStyleId = 'gb-t-7714-2015' | 'apa-7';

export interface FormattedBibliographyEntry {
  id: string;
  text: string;
}

export interface FormattedBibliographyResult {
  style: CitationStyleId;
  text: string;
  entries: FormattedBibliographyEntry[];
}

export interface FormatBibliographyOptions {
  /** Sort strategy: default `'appearance'` preserves input order; `'author'` sorts alphabetically. */
  sort?: 'appearance' | 'author';
  /** Include `[1]` numeric prefixes for GB/T 7714-2015 (defaults to `true`). */
  numbered?: boolean;
}

function isChineseItem(item: CslItem): boolean {
  if (item.language && /^zh/i.test(item.language)) return true;
  if (hasCjk(item.title)) return true;
  if (item['container-title'] && hasCjk(item['container-title'])) return true;
  if (item.author?.some((a) => hasCjk(a.literal ?? '') || hasCjk(a.family ?? '') || hasCjk(a.given ?? ''))) {
    return true;
  }
  return false;
}

function cleanAuthors(authors?: CslName[]): { list: CslName[]; hasOthers: boolean } {
  if (!authors?.length) return { list: [], hasOthers: false };
  const hasOthers = authors.some((a) => a.literal === 'others');
  const list = authors.filter((a) => a.literal !== 'others');
  return { list, hasOthers };
}

function latinInitials(given: string, spacedPeriods: boolean): string {
  const parts = given
    .replace(/\./g, ' ')
    .split(/[\s-]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return '';
  if (spacedPeriods) {
    return parts.map((p) => `${p[0]!.toUpperCase()}.`).join(' ');
  }
  return parts.map((p) => p[0]!.toUpperCase()).join(' ');
}

function ensurePeriod(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (/[.!?。！？]$/.test(trimmed)) return trimmed;
  return `${trimmed}.`;
}

// ============================================================================
// GB/T 7714-2015（顺序编码制）
// ============================================================================

function formatGbAuthor(name: CslName): string {
  if (name.literal) return name.literal.trim();
  const family = (name.family ?? '').trim();
  const given = (name.given ?? '').trim();
  if (hasCjk(family) || hasCjk(given)) {
    return `${family}${given}`;
  }
  if (!family) return given;
  if (!given) return family.toUpperCase();
  const initials = latinInitials(given, false);
  return initials ? `${family.toUpperCase()} ${initials}` : family.toUpperCase();
}

function formatGbAuthors(authors?: CslName[], chineseItem = false): string {
  const { list, hasOthers } = cleanAuthors(authors);
  if (!list.length) return '';
  const shown = list.slice(0, 3).map(formatGbAuthor).filter(Boolean);
  if (!shown.length) return '';
  const truncated = list.length > 3 || hasOthers;
  if (!truncated) return shown.join(', ');
  const isZh = chineseItem || list.some((a) => hasCjk(a.literal ?? '') || hasCjk(a.family ?? '') || hasCjk(a.given ?? ''));
  return `${shown.join(', ')}, ${isZh ? '等' : 'et al'}`;
}

function formatGbTypeMarker(type: string): string {
  switch (type) {
    case 'article-journal':
      return '[J]';
    case 'paper-conference':
      return '[C]';
    case 'book':
    case 'chapter':
      return '[M]';
    case 'thesis':
      return '[D]';
    case 'webpage':
      return '[EB/OL]';
    case 'report':
      return '[R]';
    default:
      return '[Z]';
  }
}

export function formatGb7714Entry(item: CslItem, index?: number): string {
  const isZh = isChineseItem(item);
  const authors = formatGbAuthors(item.author, isZh);
  const title = item.title.trim() || item.id;
  const year = extractYear(item);
  const marker = formatGbTypeMarker(item.type);
  const doi = normalizeDoi(item.DOI);
  const url = (item.URL ?? '').trim();
  const prefix = index !== undefined ? `[${index}] ` : '';

  const lead = authors ? `${authors}. ${title}${marker}` : `${title}${marker}`;

  if (item.type === 'article-journal') {
    const journal = (item['container-title'] ?? '').trim();
    const parts: string[] = [];
    if (journal) parts.push(journal);
    if (year) parts.push(year);
    const volIssue = item.volume
      ? item.issue
        ? `${item.volume}(${item.issue})`
        : item.volume
      : item.issue
        ? `(${item.issue})`
        : '';
    if (volIssue) parts.push(volIssue);
    let source = parts.join(', ');
    if (item.page) {
      source = source ? `${source}: ${item.page}` : item.page;
    }
    const segments = [lead];
    if (source) segments.push(source);
    let out = ensurePeriod(segments.join('. '));
    if (doi) out += ` DOI:${doi}.`;
    return `${prefix}${out}`;
  }

  if (item.type === 'paper-conference') {
    const conf = (item['container-title'] ?? '').trim();
    const head = conf ? `${lead}//${conf}` : lead;
    const pub = formatGbPlacePublisherYear(item['publisher-place'], item.publisher, year, item.page);
    const segments = [head];
    if (pub) segments.push(pub);
    let out = ensurePeriod(segments.join('. '));
    if (doi) out += ` DOI:${doi}.`;
    return `${prefix}${out}`;
  }

  if (item.type === 'book' || item.type === 'chapter') {
    const pub = formatGbPlacePublisherYear(item['publisher-place'], item.publisher, year, item.page);
    const segments = [lead];
    if (pub) segments.push(pub);
    return `${prefix}${ensurePeriod(segments.join('. '))}`;
  }

  if (item.type === 'thesis') {
    const pub = formatGbPlacePublisherYear(item['publisher-place'], item.publisher, year);
    const segments = [lead];
    if (pub) segments.push(pub);
    return `${prefix}${ensurePeriod(segments.join('. '))}`;
  }

  if (item.type === 'webpage') {
    const pubDate = extractDateIso(item.issued);
    const accessed = extractDateIso(item.accessed);
    const datePart = `${pubDate ? `(${pubDate})` : ''}${accessed ? `[${accessed}]` : ''}`;
    const segments = [lead];
    if (item['container-title']) segments.push(item['container-title'].trim());
    if (datePart) segments.push(datePart);
    if (url) segments.push(url);
    return `${prefix}${ensurePeriod(segments.join('. '))}`;
  }

  // Fallback for other CSL types
  const pub = formatGbPlacePublisherYear(
    item['publisher-place'],
    item.publisher ?? item['container-title'],
    year,
    item.page,
  );
  const segments = [lead];
  if (pub) segments.push(pub);
  let out = ensurePeriod(segments.join('. '));
  if (doi) out += ` DOI:${doi}.`;
  else if (url) out += ` ${url}.`;
  return `${prefix}${out}`;
}

function formatGbPlacePublisherYear(
  place?: string,
  publisher?: string,
  year?: string,
  page?: string,
): string {
  const p = (place ?? '').trim();
  const pub = (publisher ?? '').trim();
  const y = (year ?? '').trim();
  const pg = (page ?? '').trim();

  let pubPart = '';
  if (p && pub) pubPart = `${p}: ${pub}`;
  else pubPart = pub || p;

  let combined = '';
  if (pubPart && y) combined = `${pubPart}, ${y}`;
  else combined = pubPart || y;

  if (pg) {
    combined = combined ? `${combined}: ${pg}` : pg;
  }
  return combined;
}

// ============================================================================
// APA 7th Edition
// ============================================================================

function formatApaAuthor(name: CslName): string {
  if (name.literal) return name.literal.trim();
  const family = (name.family ?? '').trim();
  const given = (name.given ?? '').trim();
  if (hasCjk(family) || hasCjk(given)) {
    return `${family}${given}`;
  }
  if (!family) return given;
  if (!given) return family;
  const initials = latinInitials(given, true);
  return initials ? `${family}, ${initials}` : family;
}

function formatApaAuthors(authors?: CslName[]): string {
  const { list, hasOthers } = cleanAuthors(authors);
  if (!list.length) return '';
  const allCjk = list.every((a) => hasCjk(a.literal ?? '') || hasCjk(a.family ?? '') || hasCjk(a.given ?? ''));
  const formatted = list.map(formatApaAuthor).filter(Boolean);
  if (!formatted.length) return '';

  if (hasOthers && formatted.length <= 20) {
    return allCjk ? `${formatted.join('、')}等` : `${formatted.join(', ')}, et al.`;
  }

  if (formatted.length === 1) return formatted[0]!;
  if (allCjk) {
    if (formatted.length <= 20) return formatted.join('、');
    return `${formatted.slice(0, 19).join('、')}……${formatted[formatted.length - 1]}`;
  }
  if (formatted.length === 2) {
    return `${formatted[0]}, & ${formatted[1]}`;
  }
  if (formatted.length <= 20) {
    return `${formatted.slice(0, -1).join(', ')}, & ${formatted[formatted.length - 1]}`;
  }
  return `${formatted.slice(0, 19).join(', ')}, ... ${formatted[formatted.length - 1]}`;
}

function formatApaIdentifier(item: CslItem): string {
  const doi = normalizeDoi(item.DOI);
  if (doi) return `https://doi.org/${doi}`;
  const url = (item.URL ?? '').trim();
  return url;
}

export function formatApa7Entry(item: CslItem): string {
  const authors = formatApaAuthors(item.author);
  const year = extractYear(item) || 'n.d.';
  const title = item.title.trim() || item.id;
  const idLink = formatApaIdentifier(item);

  const yearBlock = `(${year}).`;

  if (item.type === 'article-journal') {
    const head = authors ? `${ensurePeriod(authors)} ${yearBlock} ${ensurePeriod(title)}` : `${ensurePeriod(title)} ${yearBlock}`;
    const journal = (item['container-title'] ?? '').trim();
    const parts: string[] = [];
    if (journal) parts.push(`*${journal}*`);
    const volIssue = item.volume
      ? item.issue
        ? `*${item.volume}*(${item.issue})`
        : `*${item.volume}*`
      : item.issue
        ? `(${item.issue})`
        : '';
    if (volIssue) parts.push(volIssue);
    if (item.page) parts.push(item.page);
    const source = parts.length ? ensurePeriod(parts.join(', ')) : '';
    return [head, source, idLink].filter(Boolean).join(' ');
  }

  if (item.type === 'paper-conference') {
    const head = authors ? `${ensurePeriod(authors)} ${yearBlock} ${ensurePeriod(title)}` : `${ensurePeriod(title)} ${yearBlock}`;
    const conf = (item['container-title'] ?? '').trim();
    let inPart = '';
    if (conf) {
      inPart = item.page ? `In *${conf}* (pp. ${item.page}).` : `In *${conf}*.`;
    } else if (item.page) {
      inPart = `(pp. ${item.page}).`;
    }
    const pub = item.publisher?.trim() ? ensurePeriod(item.publisher.trim()) : '';
    return [head, inPart, pub, idLink].filter(Boolean).join(' ');
  }

  if (item.type === 'book' || item.type === 'chapter') {
    const head = authors
      ? `${ensurePeriod(authors)} ${yearBlock} *${title}*.`
      : `*${title}*. ${yearBlock}`;
    const pub = item.publisher?.trim() ? ensurePeriod(item.publisher.trim()) : '';
    return [head, pub, idLink].filter(Boolean).join(' ');
  }

  if (item.type === 'thesis') {
    const isZh = isChineseItem(item);
    const genre = (item.genre ?? '').trim() || (isZh ? '学位论文' : 'Doctoral dissertation');
    const inst = (item.publisher ?? '').trim();
    const bracket = inst ? `[${genre}, ${inst}]` : `[${genre}]`;
    const head = authors
      ? `${ensurePeriod(authors)} ${yearBlock} *${title}* ${bracket}.`
      : `*${title}* ${bracket}. ${yearBlock}`;
    return [head, idLink].filter(Boolean).join(' ');
  }

  if (item.type === 'webpage') {
    const dateIso = extractDateIso(item.issued) || 'n.d.';
    const dateBlock = `(${dateIso}).`;
    const head = authors
      ? `${ensurePeriod(authors)} ${dateBlock} *${title}*.`
      : `*${title}*. ${dateBlock}`;
    const site = (item['container-title'] ?? item.publisher ?? '').trim();
    const sitePart = site ? ensurePeriod(site) : '';
    const accessed = extractDateIso(item.accessed);
    const url = (item.URL ?? '').trim();
    const retrieval = accessed && url ? `Retrieved ${accessed}, from ${url}` : url;
    return [head, sitePart, retrieval].filter(Boolean).join(' ');
  }

  // Fallback
  const head = authors ? `${ensurePeriod(authors)} ${yearBlock} ${ensurePeriod(title)}` : `${ensurePeriod(title)} ${yearBlock}`;
  const venue = (item['container-title'] ?? item.publisher ?? '').trim();
  const venuePart = venue ? ensurePeriod(`*${venue}*`) : '';
  return [head, venuePart, idLink].filter(Boolean).join(' ');
}

function authorSortKey(item: CslItem): string {
  const first = item.author?.[0];
  const base = first?.family ?? first?.literal ?? item.title ?? item.id;
  return `${base.toLowerCase()}\u0000${extractYear(item)}\u0000${item.title.toLowerCase()}`;
}

export function normalizeStyleId(style?: string): CitationStyleId {
  const raw = (style ?? '').trim().toLowerCase();
  if (raw === 'apa-7' || raw === 'apa7' || raw === 'apa') return 'apa-7';
  return 'gb-t-7714-2015';
}

export function formatBibliography(
  items: readonly CslItem[],
  styleInput?: string,
  options?: FormatBibliographyOptions,
): FormattedBibliographyResult {
  const style = normalizeStyleId(styleInput);
  const sort = options?.sort ?? 'appearance';
  const numbered = options?.numbered ?? true;

  const ordered = sort === 'author'
    ? [...items].sort((a, b) => authorSortKey(a).localeCompare(authorSortKey(b), 'zh-Hans-CN'))
    : [...items];

  const entries: FormattedBibliographyEntry[] = ordered.map((item, idx) => ({
    id: item.id,
    text: style === 'apa-7'
      ? formatApa7Entry(item)
      : formatGb7714Entry(item, numbered ? idx + 1 : undefined),
  }));

  const text = entries.map((entry) => entry.text).join('\n\n');
  return { style, text, entries };
}
