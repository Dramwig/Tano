// SPDX-License-Identifier: Apache-2.0
/**
 * Clean-room Apache-2.0 parser for SiYuan Note `.sy` JSON AST & `.sy.zip` export archives.
 * Written strictly from the public `.sy` JSON structure specification (zero third-party AGPL/GPL code).
 */

export interface SiyuanNode {
  ID?: string;
  Type?: string;
  Data?: string;
  Tokens?: string;
  HeadingLevel?: number;
  CodeBlockFenceInfo?: string;
  TaskListItemChecked?: boolean;
  ListData?: {
    Typ?: number; // 0 = bullet, 1 = ordered, 3 = task
    Num?: number;
  };
  Properties?: Record<string, string>;
  TextMarkType?: string;
  TextMarkTextContent?: string;
  TextMarkAHref?: string;
  TextMarkATitle?: string;
  TextMarkInlineMathContent?: string;
  TextMarkBlockRefID?: string;
  TextMarkBlockRefSubtype?: string;
  Children?: SiyuanNode[];
}

export interface ConvertedSiyuanDocument {
  path: string;
  sourcePath: string;
  markdown: string;
}

function sanitizeSegment(name: string): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[\\/<>:"|?*\u0000-\u001f]/g, '_')
    .replace(/^\.+|[. ]+$/g, '')
    .trim();
  return cleaned.slice(0, 64) || '未命名';
}

function collectText(node: SiyuanNode | undefined): string {
  if (!node) return '';
  if (typeof node.Data === 'string') return node.Data;
  if (typeof node.Tokens === 'string') return node.Tokens;
  if (typeof node.TextMarkTextContent === 'string') return node.TextMarkTextContent;
  return (node.Children ?? []).map(collectText).join('');
}

function wrapMarkTypes(text: string, markTypes: readonly string[], node: SiyuanNode): string {
  let out = text;
  const types = new Set(markTypes);
  if (types.has('inline-math')) {
    const expr = node.TextMarkInlineMathContent ?? text;
    return `$${expr}$`;
  }
  if (types.has('code')) {
    const ticks = out.includes('`') ? '``' : '`';
    out = `${ticks}${out}${ticks}`;
  }
  if (types.has('strong')) out = `**${out}**`;
  if (types.has('em')) out = `*${out}*`;
  if (types.has('s')) out = `~~${out}~~`;
  if (types.has('mark')) out = `==${out}==`;
  if (types.has('sup')) out = `^${out}^`;
  if (types.has('sub')) out = `~${out}~`;
  if (types.has('tag')) out = `#${out}#`;
  if (types.has('a') && node.TextMarkAHref) {
    const titlePart = node.TextMarkATitle ? ` "${node.TextMarkATitle.replace(/"/g, '\\"')}"` : '';
    out = `[${out || node.TextMarkAHref}](${node.TextMarkAHref}${titlePart})`;
  } else if (types.has('block-ref') && node.TextMarkBlockRefID) {
    out = `[[${out || node.TextMarkBlockRefID}]]`;
  }
  return out;
}

function renderInline(nodes: readonly SiyuanNode[] | undefined): string {
  if (!nodes?.length) return '';
  const parts: string[] = [];
  for (const node of nodes) {
    switch (node.Type) {
      case 'NodeText':
        parts.push(node.Data ?? '');
        break;
      case 'NodeTextMark': {
        const types = (node.TextMarkType ?? '')
          .split(/\s+/)
          .map((item) => item.trim())
          .filter(Boolean);
        const content = node.TextMarkTextContent ?? node.Data ?? collectText(node);
        parts.push(wrapMarkTypes(content, types, node));
        break;
      }
      case 'NodeStrong':
        parts.push(`**${renderInline(node.Children)}**`);
        break;
      case 'NodeEmphasis':
        parts.push(`*${renderInline(node.Children)}*`);
        break;
      case 'NodeCodeSpan': {
        const code = (node.Children ?? [])
          .filter((child) => child.Type === 'NodeCodeSpanContent')
          .map(collectText)
          .join('') || collectText(node);
        parts.push(`\`${code}\``);
        break;
      }
      case 'NodeInlineMath': {
        const math = (node.Children ?? [])
          .filter((child) => child.Type === 'NodeInlineMathContent')
          .map(collectText)
          .join('') || collectText(node);
        parts.push(`$${math}$`);
        break;
      }
      case 'NodeLink': {
        const label = (node.Children ?? [])
          .filter((child) => child.Type === 'NodeLinkText')
          .map((child) => renderInline(child.Children) || child.Data || '')
          .join('');
        const dest = (node.Children ?? [])
          .filter((child) => child.Type === 'NodeLinkDest')
          .map(collectText)
          .join('');
        parts.push(`[${label || dest}](${dest})`);
        break;
      }
      case 'NodeImage': {
        const alt = (node.Children ?? [])
          .filter((child) => child.Type === 'NodeLinkText')
          .map(collectText)
          .join('');
        const dest = (node.Children ?? [])
          .filter((child) => child.Type === 'NodeLinkDest')
          .map(collectText)
          .join('');
        parts.push(`![${alt}](${dest})`);
        break;
      }
      case 'NodeSoftBreak':
      case 'NodeHardBreak':
      case 'NodeBr':
        parts.push('\n');
        break;
      case 'NodeKramdownSpanIAL':
      case 'NodeKramdownBlockIAL':
      case 'NodeOpenBracket':
      case 'NodeCloseBracket':
      case 'NodeOpenParen':
      case 'NodeCloseParen':
      case 'NodeBang':
        break;
      default:
        if (node.Children?.length) parts.push(renderInline(node.Children));
        else if (typeof node.Data === 'string') parts.push(node.Data);
        break;
    }
  }
  return parts.join('');
}

function renderTable(node: SiyuanNode): string {
  const rows: string[][] = [];
  for (const child of node.Children ?? []) {
    const rowNodes =
      child.Type === 'NodeTableHead' || child.Type === 'NodeTableBody'
        ? (child.Children ?? [])
        : child.Type === 'NodeTableRow'
          ? [child]
          : [];
    for (const row of rowNodes) {
      if (row.Type !== 'NodeTableRow') continue;
      const cells = (row.Children ?? [])
        .filter((cell) => cell.Type === 'NodeTableCell')
        .map((cell) => renderInline(cell.Children).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>').trim());
      if (cells.length) rows.push(cells);
    }
  }
  if (!rows.length) return '';
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const formatRow = (values: string[]) =>
    `| ${Array.from({ length: width }, (_, index) => values[index] ?? '').join(' | ')} |`;
  return [formatRow(rows[0]!), `| ${Array(width).fill('---').join(' | ')} |`, ...rows.slice(1).map(formatRow)].join(
    '\n',
  );
}

function renderList(node: SiyuanNode, depth = 0): string {
  const lines: string[] = [];
  const listType = node.ListData?.Typ ?? 0;
  let itemNum = node.ListData?.Num ?? 1;
  for (const item of node.Children ?? []) {
    if (item.Type !== 'NodeListItem') continue;
    const itemType = item.ListData?.Typ ?? listType;
    const taskMarker = (item.Children ?? []).find((child) => child.Type === 'NodeTaskListItemMarker');
    const prefix =
      itemType === 3 || taskMarker
        ? `- [${taskMarker?.TaskListItemChecked ? 'x' : ' '}] `
        : itemType === 1
          ? `${itemNum++}. `
          : '- ';
    const indent = '  '.repeat(depth);
    const contentBlocks: string[] = [];
    const nestedLists: string[] = [];
    for (const child of item.Children ?? []) {
      if (child.Type === 'NodeTaskListItemMarker' || child.Type === 'NodeKramdownBlockIAL') continue;
      if (child.Type === 'NodeList') {
        nestedLists.push(renderList(child, depth + 1));
      } else {
        const rendered = renderBlock(child, depth + 1).trim();
        if (rendered) contentBlocks.push(rendered);
      }
    }
    const first = contentBlocks[0] ?? '';
    lines.push(`${indent}${prefix}${first.replace(/\n/g, `\n${indent}  `)}`);
    for (const extra of contentBlocks.slice(1)) {
      lines.push(
        extra
          .split('\n')
          .map((line) => `${indent}  ${line}`)
          .join('\n'),
      );
    }
    for (const nested of nestedLists) {
      if (nested) lines.push(nested);
    }
  }
  return lines.join('\n');
}

function renderBlock(node: SiyuanNode, depth = 0): string {
  if (depth > 64) return '';
  switch (node.Type) {
    case 'NodeHeading': {
      const level = Math.min(6, Math.max(1, Number(node.HeadingLevel ?? node.Properties?.level ?? 1) || 1));
      return `${'#'.repeat(level)} ${renderInline(node.Children).trim()}`;
    }
    case 'NodeParagraph':
      return renderInline(node.Children).trim();
    case 'NodeList':
      return renderList(node, 0);
    case 'NodeCodeBlock': {
      const langNode = (node.Children ?? []).find((c) => c.Type === 'NodeCodeBlockFenceInfoMarker');
      const codeNode = (node.Children ?? []).find((c) => c.Type === 'NodeCodeBlockCode');
      const lang = (langNode?.Data ?? node.CodeBlockFenceInfo ?? '').trim();
      const rawCode = codeNode?.Data ?? codeNode?.Tokens ?? '';
      const code = rawCode.replace(/\n$/, '');
      return `\`\`\`${lang}\n${code}\n\`\`\``;
    }
    case 'NodeMathBlock': {
      const contentNode = (node.Children ?? []).find((c) => c.Type === 'NodeMathBlockContent');
      const expr = (contentNode?.Data ?? contentNode?.Tokens ?? collectText(node)).trim();
      return `$$\n${expr}\n$$`;
    }
    case 'NodeBlockquote': {
      const inner = (node.Children ?? [])
        .filter((child) => child.Type !== 'NodeBlockquoteMarker' && child.Type !== 'NodeKramdownBlockIAL')
        .map((child) => renderBlock(child, depth + 1))
        .filter(Boolean)
        .join('\n\n');
      return inner
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
    }
    case 'NodeTable':
      return renderTable(node);
    case 'NodeThematicBreak':
      return '---';
    case 'NodeSuperBlock':
      return (node.Children ?? [])
        .filter(
          (child) =>
            child.Type !== 'NodeSuperBlockOpenMarker' &&
            child.Type !== 'NodeSuperBlockLayoutMarker' &&
            child.Type !== 'NodeSuperBlockCloseMarker' &&
            child.Type !== 'NodeKramdownBlockIAL',
        )
        .map((child) => renderBlock(child, depth + 1))
        .filter(Boolean)
        .join('\n\n');
    case 'NodeKramdownBlockIAL':
      return '';
    default:
      if (node.Children?.length) {
        return node.Children.map((child) => renderBlock(child, depth + 1))
          .filter(Boolean)
          .join('\n\n');
      }
      return '';
  }
}

/**
 * Converts a parsed SiYuan `.sy` JSON document AST into clean Markdown.
 */
export function convertSiyuanJsonToMarkdown(rawJson: string): { title: string; markdown: string } {
  const parsed = JSON.parse(rawJson) as SiyuanNode;
  if (!parsed || typeof parsed !== 'object' || parsed.Type !== 'NodeDocument') {
    throw new Error('不是有效的思源笔记 .sy 文档（缺少 NodeDocument 根节点）');
  }
  const title = (parsed.Properties?.title ?? '').trim() || '未命名思源文档';
  const blocks = (parsed.Children ?? [])
    .map((child) => renderBlock(child, 0))
    .map((block) => block.trim())
    .filter(Boolean);
  const body = blocks.join('\n\n');
  const hasLeadingH1 = /^#\s+/.test(body);
  const markdown = hasLeadingH1 ? `${body}\n` : `# ${title.replace(/[\r\n]+/g, ' ')}\n\n${body ? `${body}\n` : ''}`;
  return { title, markdown };
}

/**
 * Resolves a human-readable destination path for a `.sy` entry inside a `.sy.zip` archive.
 * SiYuan exports store document titles in `Properties.title` while filenames use block IDs.
 */
export function resolveSiyuanOutputPath(
  entryPath: string,
  docTitle: string,
  titleByDirId: ReadonlyMap<string, string>,
): string {
  const segments = entryPath.split('/').filter(Boolean);
  const dirSegments = segments.slice(0, -1).map((seg) => sanitizeSegment(titleByDirId.get(seg) ?? seg));
  const fileName = `${sanitizeSegment(docTitle)}.md`;
  return [...dirSegments, fileName].join('/');
}
