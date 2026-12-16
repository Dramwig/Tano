import type { TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { emptySummary, summarize, distribution, renderDistribution, type Filters } from './model';

export default async function activate(tano: TanoPluginApi) {
  let filters: Filters = { query: '', includeArchived: false }, requested = 0;
  let theme: 'dark' | 'light' = 'light';
  let summary = emptySummary();
  let running: Promise<void> | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    requested++;
    return running ??= (async () => {
      let completed = -1;
      while (completed !== requested) {
        const ticket = requested, current = { ...filters };
        await tano.views.renderCustom('dashboard', { ...emptySummary(), ...current, loading: true, error: '' });
        try {
          const result = await summarize(tano, current);
          if (ticket !== requested) { completed = ticket; continue; }
          const chart = await renderDistribution(tano, result.counts, theme);
          if (ticket === requested) summary = result;
          if (ticket === requested) await tano.views.renderCustom('dashboard', { ...summary, chart, ...current, loading: false, error: '' });
        } catch (error) {
          if (ticket === requested) summary = emptySummary();
          if (ticket === requested) await tano.views.renderCustom('dashboard', { ...emptySummary(), ...current, loading: false,
            error: error instanceof Error ? error.message : '无法读取任务，请刷新重试。' });
        }
        completed = ticket;
      }
    })().finally(() => { running = undefined; });
  };
  const offMessage = tano.views.onMessage('dashboard', async message => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('统计请求无效');
    if (message.type === 'filter') {
      filters = parseFilters(message);
    } else if (message.type === 'theme' && (message.mode === 'dark' || message.mode === 'light')) {
      if (theme === message.mode) return;
      theme = message.mode;
    } else if (message.type !== 'refresh') throw new Error('不支持此统计操作');
    clearTimeout(timer); await refresh();
  });
  const offEvents = tano.events.subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(() => { void refresh().catch(() => {}); }, 250);
  }, { types: ['objects.changed'] });
  await tano.views.setHeader('dashboard', { title: '任务统计', actions: [] });
  const offTree = tano.views.registerUiTreeProvider?.('dashboard', {
    provideChildren: () => [{ id: 'summary', kind: 'group', label: '任务统计摘要',
      state: { loaded: summary.loaded, todo: summary.counts[0], doing: summary.counts[1], done: summary.counts[2], truncated: summary.truncated },
      actions: [{ name: 'refresh', description: '刷新统计', risk: 'read' },
        { name: 'filter', description: '按 query 和 includeArchived 筛选', risk: 'read' }] }],
    executeAction: async (_, action, args) => {
      if (action === 'filter') filters = parseFilters(args);
      else if (action !== 'refresh') throw new Error('未知操作');
      await refresh();
    },
  });
  tano.lifecycle.onDeactivate(() => { clearTimeout(timer); offTree?.(); offEvents(); offMessage(); });
  await tano.services.register('distribution', args => distribution(
    args && typeof args === 'object' && !Array.isArray(args) ? args.counts : null));
  function parseFilters(args: Record<string, unknown>): Filters {
    const { query = '', includeArchived = false } = args;
    if (typeof query !== 'string' || query.length > 200 || typeof includeArchived !== 'boolean') throw new Error('筛选条件无效');
    return { query: query.trim(), includeArchived };
  }
  async function stats(input: Filters) {
    const { rows, ...result } = await summarize(tano, input);
    return { ...result, labels: ['待办', '进行中', '已完成'] };
  }
  await tano.assistant.registerTool('task_summary', args => stats(parseFilters(args)));
  await tano.assistant.registerContextProvider('progress', async () => JSON.stringify(await stats(filters)));
  await tano.commands.register('open', async () => { await refresh(); await tano.views.open('dashboard'); });
  await refresh();
}
