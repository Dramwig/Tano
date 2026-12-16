// SPDX-License-Identifier: Apache-2.0
/**
 * Pure platform JSON / HTML / ENML -> Markdown converters for account-based imports.
 * Authentication, OAuth 1.0a/2.0, Thrift binary transport, and HTTPS requests stay in the
 * trusted native connection layer; data conversion itself is pure and stateless.
 */

type Data = Record<string, any>;

const text = (value: unknown) => String(value ?? '').replace(/\r/g, '');
const title = (value: unknown) => text(value).replace(/\n/g, ' ');
export const notionRichText = (values: Data[] = []) =>
  values.map((value) => value.plain_text ?? value.text?.content ?? '').join('');

export function convertAdfToText(node: Data | undefined, depth = 0): string {
  if (!node || depth > 100) return '';
  if (node.type === 'text') return text(node.text);
  if (node.type === 'hardBreak') return '\n';
  const value = (node.content ?? []).map((child: Data) => convertAdfToText(child, depth + 1)).join('');
  return ['paragraph', 'heading', 'listItem', 'codeBlock'].includes(node.type) ? `${value}\n` : value;
}

export function formatNotionBlockLine(block: Data): string {
  const data = block[block.type] ?? {};
  const value = notionRichText(data.rich_text);
  return block.type.startsWith('heading_')
    ? `${'#'.repeat(Number(block.type.at(-1)))} ${value}`
    : block.type === 'to_do'
      ? `- [${data.checked ? 'x' : ' '}] ${value}`
      : block.type === 'bulleted_list_item'
        ? `- ${value}`
        : block.type === 'numbered_list_item'
          ? `1. ${value}`
          : block.type === 'code'
            ? `\`\`\`${data.language ?? ''}\n${value}\n\`\`\``
            : block.type === 'equation'
              ? `$$\n${data.expression}\n$$`
              : block.type === 'divider'
                ? '---'
                : block.type === 'image' || block.type === 'file'
                  ? `${block.type === 'image' ? '!' : ''}[${notionRichText(data.caption) || '附件'}](${data.external?.url ?? data.file?.url ?? ''})`
                  : block.type === 'table_row'
                    ? `| ${(data.cells ?? []).map((values: Data[]) => notionRichText(values).replace(/\|/g, '\\|')).join(' | ')} |`
                    : value || (block.type === 'child_page' ? `子页面：${data.title}` : `[${block.type}]`);
}

export function convertNotionBlockTreeToMarkdown(
  name: string,
  blocks: readonly Data[],
): string {
  let count = 0;
  function render(items: readonly Data[], depth = 0): string {
    if (depth > 100) throw new Error('Notion 页面层级超过限制');
    const lines: string[] = [];
    for (const block of items) {
      if (++count > 20000) throw new Error('Notion 内容超过 20,000 个块，请分批导入');
      lines.push(formatNotionBlockLine(block));
      if (Array.isArray(block.__children) && block.__children.length) {
        lines.push(render(block.__children, depth + 1));
      }
    }
    return lines.join('\n\n');
  }
  return `# ${title(name)}\n\n${render(blocks)}`;
}

export function convertAsanaTasksToMarkdown(name: string, tasks: readonly Data[]): string {
  return (
    `# ${title(name)}\n\n` +
    tasks
      .map(
        (task) =>
          `## ${title(task.name)}\n\n- [${task.completed ? 'x' : ' '}] ${title(task.name)}\n${task.due_on ? `截止日期：${task.due_on}\n` : ''}${task.assignee?.name ? `负责人：${title(task.assignee.name)}\n` : ''}\n${text(task.notes)}\n`,
      )
      .join('\n')
  );
}

export function convertJiraIssuesToMarkdown(name: string, issues: readonly Data[]): string {
  return (
    `# ${title(name)}\n\n` +
    issues
      .map(
        (issue) =>
          `## ${title(issue.key)} ${title(issue.fields?.summary)}\n\n状态：${title(issue.fields?.status?.name)}\n\n${convertAdfToText(issue.fields?.description)}`,
      )
      .join('\n')
  );
}

export function convertMondayItemsToMarkdown(name: string, items: readonly Data[]): string {
  let lines = `# ${title(name)}\n\n`;
  for (const item of items) {
    const columns = Array.isArray(item.column_values) ? item.column_values : [];
    lines += `## ${title(item.name)}\n\n${item.group?.title ? `分组：${title(item.group.title)}\n` : ''}${columns.map((column: Data) => `- ${title(column.id)}：${text(column.text)}`).join('\n')}\n\n`;
  }
  return lines;
}

export function convertWorkflowyTreeToMarkdown(name: string, root: Data): string {
  let count = 0;
  function render(node: Data, depth: number): string {
    if (depth > 100 || ++count > 20000) throw new Error('Workflowy 层级或条目数量超过限制');
    let result = `${'  '.repeat(depth)}- ${node.completed ? '[x] ' : ''}${title(node.name ?? node.text)}\n`;
    if (node.note) {
      result += `${'  '.repeat(depth + 1)}${text(node.note).replace(/\n/g, `\n${'  '.repeat(depth + 1)}`)}\n`;
    }
    const children = Array.isArray(node.children) ? node.children : [];
    for (const child of children) result += render(child, depth + 1);
    return result;
  }
  return `# ${title(name)}\n\n${render(root, 0)}`;
}

export function convertRoamGraphRowsToPages(rows: readonly Data[]): { title: string; markdown: string }[] {
  let count = 0;
  function blocks(nodes: Data[], depth = 0): string {
    if (depth > 100) throw new Error('Roam 页面层级超过限制');
    return [...nodes]
      .sort((left, right) => Number(left['block/order'] ?? 0) - Number(right['block/order'] ?? 0))
      .map((node) => {
        if (++count > 20000) throw new Error('Roam 内容超过 20,000 个块');
        return `${'  '.repeat(depth)}- ${text(node['block/string']).replace(/\n/g, `\n${'  '.repeat(depth + 1)}`)}\n${blocks(node['block/children'] ?? [], depth + 1)}`;
      })
      .join('');
  }
  return rows.map((row) => {
    const page = Array.isArray(row) ? row[0] : row;
    const pageTitle = String(page['node/title'] ?? '');
    return {
      title: pageTitle,
      markdown: `# ${title(pageTitle)}\n\n${blocks(page['block/children'] ?? [])}`,
    };
  });
}

export function escapeAccountHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function convertEvernoteEnmlToHtml(enml: string): string {
  return text(enml)
    .replace(/<en-todo checked="true"\s*\/?\s*>/g, '[x] ')
    .replace(/<en-todo[^>]*>/g, '[ ] ');
}
