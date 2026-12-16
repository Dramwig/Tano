// SPDX-License-Identifier: Apache-2.0
/**
 * Pure platform JSON -> Markdown converters executed inside the sandbox worker.
 * OAuth 1.0a/2.0, Thrift binary transport, and HTTPS credentials stay in `tano.import`'s trusted layer.
 */

type Data = Record<string, any>;

const text = (value: unknown) => String(value ?? '').replace(/\r/g, '');
const title = (value: unknown) => text(value).replace(/\n/g, ' ');
const rich = (values: Data[] = []) =>
  values.map((value) => value.plain_text ?? value.text?.content ?? '').join('');

function adf(node: Data | undefined, depth = 0): string {
  if (!node || depth > 100) return '';
  if (node.type === 'text') return text(node.text);
  if (node.type === 'hardBreak') return '\n';
  const value = (node.content ?? []).map((child: Data) => adf(child, depth + 1)).join('');
  return ['paragraph', 'heading', 'listItem', 'codeBlock'].includes(node.type) ? `${value}\n` : value;
}

function formatNotionBlock(block: Data): string {
  const data = block[block.type] ?? {};
  const value = rich(data.rich_text);
  return block.type?.startsWith('heading_')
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
                  ? `${block.type === 'image' ? '!' : ''}[${rich(data.caption) || '附件'}](${data.external?.url ?? data.file?.url ?? ''})`
                  : block.type === 'table_row'
                    ? `| ${(data.cells ?? []).map((values: Data[]) => rich(values).replace(/\|/g, '\\|')).join(' | ')} |`
                    : value || (block.type === 'child_page' ? `子页面：${data.title}` : `[${block.type}]`);
}

export function convertAccountPlatformJson(
  provider: string,
  payload: Data,
): Array<{ path: string; sourcePath: string; markdown: string }> {
  const name = title(payload.name ?? '未命名');
  switch (provider) {
    case 'notion': {
      let count = 0;
      const render = (items: Data[], depth = 0): string => {
        if (depth > 100) throw new Error('Notion 页面层级超过限制');
        const lines: string[] = [];
        for (const block of items) {
          if (++count > 20000) throw new Error('Notion 内容超过 20,000 个块，请分批导入');
          lines.push(formatNotionBlock(block));
          if (Array.isArray(block.__children) && block.__children.length) {
            lines.push(render(block.__children, depth + 1));
          }
        }
        return lines.join('\n\n');
      };
      const blocks = Array.isArray(payload.blocks) ? payload.blocks : [];
      return [{ path: `${name}.md`, sourcePath: `${name}.md`, markdown: `# ${name}\n\n${render(blocks)}\n` }];
    }
    case 'asana': {
      const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
      const body = tasks
        .map(
          (task: Data) =>
            `## ${title(task.name)}\n\n- [${task.completed ? 'x' : ' '}] ${title(task.name)}\n${task.due_on ? `截止日期：${task.due_on}\n` : ''}${task.assignee?.name ? `负责人：${title(task.assignee.name)}\n` : ''}\n${text(task.notes)}\n`,
        )
        .join('\n');
      return [{ path: `${name}.md`, sourcePath: `${name}.md`, markdown: `# ${name}\n\n${body}` }];
    }
    case 'jira': {
      const issues = Array.isArray(payload.issues) ? payload.issues : [];
      const body = issues
        .map(
          (issue: Data) =>
            `## ${title(issue.key)} ${title(issue.fields?.summary)}\n\n状态：${title(issue.fields?.status?.name)}\n\n${adf(issue.fields?.description)}`,
        )
        .join('\n');
      return [{ path: `${name}.md`, sourcePath: `${name}.md`, markdown: `# ${name}\n\n${body}` }];
    }
    case 'monday': {
      const items = Array.isArray(payload.items) ? payload.items : [];
      let lines = `# ${name}\n\n`;
      for (const item of items) {
        const columns = Array.isArray(item.column_values) ? item.column_values : [];
        lines += `## ${title(item.name)}\n\n${item.group?.title ? `分组：${title(item.group.title)}\n` : ''}${columns.map((c: Data) => `- ${title(c.id)}：${text(c.text)}`).join('\n')}\n\n`;
      }
      return [{ path: `${name}.md`, sourcePath: `${name}.md`, markdown: lines }];
    }
    case 'workflowy': {
      let count = 0;
      const render = (node: Data, depth: number): string => {
        if (depth > 100 || ++count > 20000) throw new Error('Workflowy 层级或条目数量超过限制');
        let result = `${'  '.repeat(depth)}- ${node.completed ? '[x] ' : ''}${title(node.name ?? node.text)}\n`;
        if (node.note) {
          result += `${'  '.repeat(depth + 1)}${text(node.note).replace(/\n/g, `\n${'  '.repeat(depth + 1)}`)}\n`;
        }
        for (const child of Array.isArray(node.children) ? node.children : []) {
          result += render(child, depth + 1);
        }
        return result;
      };
      const root = (payload.root ?? {}) as Data;
      return [{ path: `${name}.md`, sourcePath: `${name}.md`, markdown: `# ${name}\n\n${render(root, 0)}` }];
    }
    case 'roam': {
      const rows = Array.isArray(payload.rows) ? payload.rows : [];
      let count = 0;
      const blocks = (nodes: Data[], depth = 0): string => {
        if (depth > 100) throw new Error('Roam 页面层级超过限制');
        return [...nodes]
          .sort((a, b) => Number(a['block/order'] ?? 0) - Number(b['block/order'] ?? 0))
          .map((node) => {
            if (++count > 20000) throw new Error('Roam 内容超过 20,000 个块');
            return `${'  '.repeat(depth)}- ${text(node['block/string']).replace(/\n/g, `\n${'  '.repeat(depth + 1)}`)}\n${blocks(node['block/children'] ?? [], depth + 1)}`;
          })
          .join('');
      };
      return rows.map((row: Data, idx: number) => {
        const page = Array.isArray(row) ? row[0] : row;
        const pageTitle = title(page?.['node/title'] ?? `页面 ${idx + 1}`);
        return {
          path: `${idx + 1}-${pageTitle}.md`,
          sourcePath: `${pageTitle}.md`,
          markdown: `# ${pageTitle}\n\n${blocks(page?.['block/children'] ?? [])}`,
        };
      });
    }
    default:
      throw new Error(`不支持的账号平台转换器：${provider}`);
  }
}
