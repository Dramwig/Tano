import type { PluginJson, TanoAutomationApi } from '@tano.page/workbench/plugin-sdk';

const shortId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{6}$/.test(value);

export function formatReport(input: PluginJson) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('日报参数无效');
  const { scheduledAt, tasks, documents, truncated = false } = input;
  if (typeof scheduledAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(scheduledAt)
    || !Array.isArray(tasks) || tasks.length > 200 || !Array.isArray(documents) || documents.length > 20
    || !documents.every(shortId) || typeof truncated !== 'boolean') throw new Error('日报参数无效');
  const completed: string[] = [], pending: string[] = [];
  for (const task of tasks) {
    if (!task || typeof task !== 'object' || Array.isArray(task) || !shortId(task.id) || typeof task.completed !== 'boolean') {
      throw new Error('任务引用无效');
    }
    (task.completed ? completed : pending).push(task.id);
  }
  const lines = [`# 工作区日报 · ${scheduledAt.slice(0, 10)}`, '', `生成时间：${scheduledAt}（UTC）`, '',
    `已完成 ${completed.length} 项，未完成 ${pending.length} 项。`, ...(truncated ? ['仅列出本次读取的任务，最多 200 项。'] : []), '', '## 未完成任务', ''];
  for (const id of pending) lines.push(`- [ ] [[object://event/${id}]]`);
  if (!pending.length) lines.push('暂无未完成任务。');
  lines.push('', '## 已完成任务', '');
  for (const id of completed) lines.push(`- [x] [[object://event/${id}]]`);
  if (!completed.length) lines.push('暂无已完成任务。');
  lines.push('', '## 最近更新的文档', '');
  for (const id of documents) lines.push(`- [[object://document/${id}]]`);
  if (!documents.length) lines.push('暂无其他文档。');
  return { markdown: lines.join('\n') + '\n' };
}

export async function generateReport(tano: Pick<TanoAutomationApi, 'context' | 'objects' | 'documents'>, scheduledAt: string) {
  const { settings } = await tano.context();
  const folder = typeof settings.folder === 'string' && settings.folder.trim() ? settings.folder.trim().replace(/\/+$/, '') : '日报';
  if (/[\\:]/.test(folder) || folder.split('/').some(part => !part || /^(?:\.|\.\.|\.tano)$/i.test(part.trim()))) {
    throw new Error('日报目录必须是普通工作区相对路径');
  }
  const tasks: { id: string; completed: boolean }[] = [];
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await tano.objects.query({ type: 'event', properties: { checkable: true }, sort: 'name',
      limit: Math.min(50, 200 - tasks.length), ...(cursor ? { cursor } : {}) });
    for (const { object } of page.items) {
      const status = String(object.properties.status ?? '').trim().toLowerCase();
      tasks.push({ id: object.id, completed: object.properties.completed === true || ['done', 'completed', '已完成'].includes(status) });
    }
    cursor = page.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error('日报分页未前进');
    if (cursor) cursors.add(cursor);
  } while (cursor && tasks.length < 200 && cursors.size < 40);
  const documents = (await tano.documents.query({ sort: 'modified', direction: 'desc', limit: 20 })).items
    .filter(doc => !doc.path.startsWith(folder + '/')).map(doc => doc.id);
  const { markdown } = formatReport({ scheduledAt, tasks, documents, truncated: !!cursor });
  return { folder, markdown, tasks: tasks.length, truncated: !!cursor };
}
