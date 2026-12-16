// SPDX-License-Identifier: Apache-2.0
/**
 * Worker-safe pure-JS converters for HTML, CSV/TSV, OPML, and Trello/Roam JSON exports.
 */

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

export function sanitizeHtmlToMarkdown(html: string): string {
  let out = html
    .replace(/<(script|style|iframe|object|embed|form|template|head)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(link|meta)\b[^>]*\/?>/gi, '');

  out = out.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, tableInner: string) => {
    const rows: string[][] = [];
    for (const rowMatch of tableInner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      const cells = [...rowMatch[1]!.matchAll(/<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) =>
        decodeHtmlEntities(m[2]!.replace(/<[^>]+>/g, '').trim()).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>'),
      );
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return '';
    const width = rows.reduce((max, r) => Math.max(max, r.length), 0);
    const fmt = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
    return `\n\n${fmt(rows[0]!)}\n| ${Array(width).fill('---').join(' | ')} |\n${rows.slice(1).map(fmt).join('\n')}\n\n`;
  });

  out = out
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl: string, inner: string) => `\n\n${'#'.repeat(Number(lvl))} ${inner.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner: string) => `\n\n\`\`\`\n${decodeHtmlEntities(inner.replace(/<[^>]+>/g, ''))}\n\`\`\`\n\n`)
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner: string) => `\`${inner.replace(/<[^>]+>/g, '')}\``)
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __: string, inner: string) => `**${inner.replace(/<[^>]+>/g, '').trim()}**`)
    .replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __: string, inner: string) => `*${inner.replace(/<[^>]+>/g, '').trim()}*`)
    .replace(/<img\b([^>]*)\/?>/gi, (_, attrs: string) => {
      const src = attrs.match(/\bsrc=["']([^"']+)["']/i)?.[1] ?? '';
      const alt = attrs.match(/\balt=["']([^"']+)["']/i)?.[1] ?? '';
      if (!src || /^data:/i.test(src)) return alt ? `![${alt}]()` : '';
      const normalized = src.replace(/[\u0000-\u0020]/g, '');
      if (/^[\w+.-]+:/.test(normalized) && !/^(https?:)/i.test(normalized)) return '';
      return `![${alt}](${src})`;
    })
    .replace(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, inner: string) => {
      const label = inner.replace(/<[^>]+>/g, '').trim();
      const normalized = href.replace(/[\u0000-\u0020]/g, '');
      if (/^[\w+.-]+:/.test(normalized) && !/^(https?:|mailto:)/i.test(normalized)) return label;
      return `[${label || href}](${href})`;
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner: string) => `- ${inner.replace(/<[^>]+>/g, '').trim()}\n`)
    .replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n')
    .replace(/<br\b[^>]*\/?>/gi, '\n')
    .replace(/<\/(p|div|ul|ol|blockquote|section|article)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '');

  return (
    decodeHtmlEntities(out)
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim() + '\n'
  );
}

export function parseCsvToMarkdownTable(source: string, delimiter = ','): string {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (inQuotes) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((v) => v.trim())) rows.push(row);
  if (!rows.length) throw new Error('表格为空');
  const width = rows.reduce((max, r) => Math.max(max, r.length), 0);
  if (width > 200 || rows.length > 20000) throw new Error('表格不能超过 200 列或 20,000 行');
  const esc = (v: string | undefined) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  const fmt = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => esc(r[i])).join(' | ')} |`;
  return [fmt(rows[0]!), `| ${Array(width).fill('---').join(' | ')} |`, ...rows.slice(1).map(fmt)].join('\n') + '\n';
}

export function convertTrelloOrRoamJson(
  source: string,
  sourcePath: string,
): Array<{ path: string; sourcePath: string; markdown: string }> {
  const value: unknown = JSON.parse(source);
  const prefix = sourcePath.replace(/\.[^.]+$/, '');
  if (value && typeof value === 'object' && 'cards' in value && 'lists' in value) {
    const board = value as {
      name?: string;
      cards: { name: string; desc?: string; idList: string; closed?: boolean; due?: string; id?: string }[];
      lists: { id: string; name: string }[];
      checklists?: { idCard: string; name: string; checkItems: { name: string; state: string }[] }[];
    };
    if (!Array.isArray(board.cards) || !Array.isArray(board.lists)) throw new Error('Trello 导出格式无效');
    const content = [`# ${board.name ?? prefix.split('/').at(-1) ?? 'Trello'}`];
    for (const list of board.lists) {
      content.push(`\n## ${list.name}`);
      for (const card of board.cards.filter((c) => c.idList === list.id)) {
        content.push(`\n### ${card.name}\n`, card.desc ?? '');
        if (card.closed) content.push('\n状态：已归档');
        if (card.due) content.push(`\n截止时间：${card.due}`);
        for (const checklist of board.checklists?.filter((item) => item.idCard === card.id) ?? []) {
          content.push(`\n#### ${checklist.name}\n`);
          for (const item of checklist.checkItems) {
            content.push(`- [${item.state === 'complete' ? 'x' : ' '}] ${item.name}`);
          }
        }
      }
    }
    return [{ path: `${prefix}.md`, sourcePath, markdown: content.join('\n') + '\n' }];
  }
  if (Array.isArray(value) && value.every((p) => p && typeof p.title === 'string' && Array.isArray(p.children))) {
    return value.map((page: { title: string; children: unknown[] }, index) => {
      const lines = [`# ${page.title}\n`];
      let count = 0;
      function visit(children: unknown[], depth: number) {
        if (depth > 100 || count > 20000) throw new Error('Roam 页面层级或块数量超过限制');
        for (const child of children) {
          if (!child || typeof child !== 'object' || !('string' in child) || typeof child.string !== 'string') {
            throw new Error('Roam 块格式无效');
          }
          count++;
          lines.push(
            `${'  '.repeat(depth)}- ${child.string
              .replace(/\{\{\[\[TODO\]\]\}\}/g, '[ ]')
              .replace(/\{\{\[\[DONE\]\]\}\}/g, '[x]')
              .replace(/\n/g, `\n${'  '.repeat(depth + 1)}`)}`,
          );
          if ('children' in child && Array.isArray(child.children)) visit(child.children, depth + 1);
        }
      }
      visit(page.children, 0);
      return {
        path: `${prefix}/${index + 1}-${page.title}.md`,
        sourcePath: `${prefix}/${page.title}.md`,
        markdown: lines.join('\n') + '\n',
      };
    });
  }
  throw new Error('JSON 目前支持 Trello 看板和 Roam Research 导出');
}
