// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { convertTrelloOrRoamJson, parseCsvToMarkdownTable, sanitizeHtmlToMarkdown } from './model';

describe('import-source-documents model', () => {
  it('sanitizes HTML and converts headings, bold, links, and tables to Markdown', () => {
    const md = sanitizeHtmlToMarkdown(
      '<h1>Title</h1><script>alert(1)</script><p><strong>Bold</strong> <a href="javascript:alert(1)">Bad</a> <a href="https://tano.page">Good</a></p><table><tr><th>A</th></tr><tr><td>B</td></tr></table>',
    );
    expect(md).toContain('# Title');
    expect(md).toContain('**Bold**');
    expect(md).toContain('[Good](https://tano.page)');
    expect(md).not.toContain('alert(1)');
    expect(md).toContain('| A |');
    expect(md).toContain('| B |');
  });

  it('converts CSV with quoted cells and Trello/Roam JSON', () => {
    const table = parseCsvToMarkdownTable('Name,Note\nAlice,"hello, world"');
    expect(table).toContain('| Alice | hello, world |');
    const docs = convertTrelloOrRoamJson(
      JSON.stringify([{ title: 'Page', children: [{ string: '{{[[TODO]]}} Task' }] }]),
      'roam.json',
    );
    expect(docs[0]!.markdown).toContain('- [ ] Task');
  });
});
