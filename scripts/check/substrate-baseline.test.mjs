// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  NATIVE_BUSINESS_PATHS,
  NATIVE_PRIMITIVE_PATHS,
  T1_EXEMPT_IDENTIFIERS,
  findBusinessTermHitsInLine,
  isExemptIdentifier,
  maskRustCfgTestLines,
  tokenizeIdentifier,
} from './substrate-baseline.mjs';

describe('tokenizeIdentifier', () => {
  it('splits camelCase, PascalCase, snake_case, kebab-case, and acronyms', () => {
    expect(tokenizeIdentifier('MailAccount')).toEqual(['mail', 'account']);
    expect(tokenizeIdentifier('calendar_id')).toEqual(['calendar', 'id']);
    expect(tokenizeIdentifier('calendarId')).toEqual(['calendar', 'id']);
    expect(tokenizeIdentifier('TANO_Q7_IMAP_ENABLE')).toEqual(['tano', 'q7', 'imap', 'enable']);
    expect(tokenizeIdentifier('Tano-ADR5-IMAP')).toEqual(['tano', 'adr5', 'imap']);
    expect(tokenizeIdentifier('IMAPClient')).toEqual(['imap', 'client']);
    expect(tokenizeIdentifier('getSMTPConfig')).toEqual(['get', 'smtp', 'config']);
    expect(tokenizeIdentifier('periodic-notes')).toEqual(['periodic', 'notes']);
    expect(tokenizeIdentifier('is_data_table')).toEqual(['is', 'data', 'table']);
    expect(tokenizeIdentifier('DataTableView')).toEqual(['data', 'table', 'view']);
  });

  it('keeps single-word identifiers intact', () => {
    expect(tokenizeIdentifier('mailto')).toEqual(['mailto']);
    expect(tokenizeIdentifier('thumbnail')).toEqual(['thumbnail']);
    expect(tokenizeIdentifier('markdown')).toEqual(['markdown']);
    expect(tokenizeIdentifier('')).toEqual([]);
  });
});

describe('findBusinessTermHitsInLine', () => {
  it('detects camelCase, PascalCase, snake_case, and kebab-case business identifiers', () => {
    expect(findBusinessTermHitsInLine('const acct: MailAccount = load();')).toEqual([
      { term: 'mail', identifier: 'MailAccount' },
    ]);
    expect(findBusinessTermHitsInLine('let calendar_id = req.calendarId;')).toEqual([
      { term: 'calendar', identifier: 'calendar_id' },
      { term: 'calendar', identifier: 'calendarId' },
    ]);
    expect(findBusinessTermHitsInLine('pub fn write_spreadsheet() {}')).toEqual([
      { term: 'spreadsheet', identifier: 'write_spreadsheet' },
    ]);
    expect(findBusinessTermHitsInLine('const client = new IMAPClient();')).toEqual([
      { term: 'imap', identifier: 'IMAPClient' },
    ]);
    expect(findBusinessTermHitsInLine('const sync = new CalDAVSync();')).toEqual([
      { term: 'caldav', identifier: 'CalDAVSync' },
    ]);
  });

  it('matches multi-word business terms across naming conventions without duplicates', () => {
    expect(findBusinessTermHitsInLine('if is_data_table(path) && DataTableView::ok()')).toEqual([
      { term: 'data-table', identifier: 'is_data_table' },
      { term: 'data-table', identifier: 'DataTableView' },
    ]);
    expect(findBusinessTermHitsInLine('open(periodicNotes, daily_report, MindMapNode)')).toEqual([
      { term: 'periodic-notes', identifier: 'periodicNotes' },
      { term: 'daily-report', identifier: 'daily_report' },
      { term: 'mind-map', identifier: 'MindMapNode' },
    ]);
  });

  it('exempts mailto URL protocol identifiers and avoids substring false positives', () => {
    expect(T1_EXEMPT_IDENTIFIERS).toContain('mailto');
    expect(isExemptIdentifier('mailto')).toBe(true);
    expect(isExemptIdentifier('MAILTO')).toBe(true);
    expect(isExemptIdentifier('MailAccount')).toBe(false);

    expect(findBusinessTermHitsInLine('if (href.startsWith("mailto:")) return openExternal(href);')).toEqual([]);
    expect(findBusinessTermHitsInLine('const scheme = "mailto"; const mailtoUrl = `mailto:a@b.com`;')).toEqual([]);
    expect(findBusinessTermHitsInLine('const mailto_href = buildMailtoHref(addr);')).toEqual([]);
    expect(findBusinessTermHitsInLine('const markdown = renderThumbnail(bitmap, implant);')).toEqual([]);
  });

  it('ignores comment-only lines', () => {
    expect(findBusinessTermHitsInLine('// MailAccount calendar_id imap')).toEqual([]);
    expect(findBusinessTermHitsInLine('/* data_table */')).toEqual([]);
    expect(findBusinessTermHitsInLine('* zotero-citations')).toEqual([]);
  });
});

describe('maskRustCfgTestLines', () => {
  it('masks inline Rust #[cfg(test)] blocks while preserving production line numbers', () => {
    const lines = [
      'pub fn ok() {}',
      '#[cfg(all(test, feature = "mail"))]',
      'mod tests {',
      '    const ID: &str = "test.mail";',
      '    fn check() { assert_eq!(ID, "test.mail"); }',
      '}',
      'pub fn write_spreadsheet() {}',
    ];
    const masked = maskRustCfgTestLines(lines);
    expect(masked).toHaveLength(lines.length);
    expect(masked[0]).toBe('pub fn ok() {}');
    expect(masked.slice(1, 6)).toEqual(['', '', '', '', '']);
    expect(masked[6]).toBe('pub fn write_spreadsheet() {}');
  });
});

describe('crates/tano-native/src classification', () => {
  it('keeps native primitives and pending native business roots disjoint', () => {
    const overlap = NATIVE_PRIMITIVE_PATHS.filter((p) => NATIVE_BUSINESS_PATHS.includes(p));
    expect(overlap).toEqual([]);
  });
});
