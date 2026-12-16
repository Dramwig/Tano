import type { TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { laneOf, moveTask, newTask } from './model';

export default async function activate(tano: TanoPluginApi) {
  let cards: { id: string; title: string; lane: string }[] = [];
  let hashes = new Map<string, string>();
  async function refresh() {
    const options = { archived: false, limit: 100, sort: 'name' } as const;
    const pages = await Promise.all([
      tano.objects.query({ ...options, type: 'event', properties: { checkable: true } }),
      tano.objects.query({ ...options, type: 'task' }),
    ]);
    const items = pages.flatMap(page => page.items).sort((a, b) => a.object.name.localeCompare(b.object.name)).slice(0, 100);
    const total = pages.reduce((n, page) => n + (page.total ?? page.items.length), 0);
    hashes = new Map(items.map(({ object, hash }) => [object.id, hash]));
    cards = items.map(({ object }) => ({ id: object.id, title: object.name, lane: laneOf(object) }));
    await tano.views.renderCustom('board', { compact: !!await tano.settings.get('compact-cards'), total, cards });
  }
  let queue = Promise.resolve();
  const enqueue = (run: () => Promise<void>) => {
    const next = queue.then(run);
    queue = next.catch(() => {});
    return next;
  };
  const dispatch = (type: unknown, args: Record<string, unknown>) => enqueue(async () => {
    if (type === 'create') {
      await tano.objects.create(newTask(args.title, await tano.settings.get<string>('default-lane') ?? 'todo'));
    } else if (type === 'move') {
      if (typeof args.id !== 'string' || !hashes.has(args.id)) throw new Error('请刷新看板后再移动');
      const { object, hash } = await tano.objects.read(args.id);
      if (hash !== hashes.get(args.id)) throw new Error('任务已更改，请刷新后再移动');
      await tano.objects.update(moveTask(object, args.lane), hash);
    } else if (type !== 'refresh') throw new Error('不支持此看板操作');
    await refresh();
  });
  const offMessage = tano.views.onMessage('board', message => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('看板消息无效');
    return dispatch(message.type, message);
  });
  const offEvents = tano.events.subscribe(() => enqueue(refresh), { types: ['objects.changed'] });
  const offSettings = tano.settings.onDidChange(() => enqueue(refresh));
  const offTree = tano.views.registerUiTreeProvider?.('board', {
    provideChildren: () => [{
      id: 'board', kind: 'group', label: '任务看板',
      actions: [{ name: 'refresh', description: '刷新', risk: 'read' },
        { name: 'create', description: '新建任务，传入 title', risk: 'confirm' }],
      children: cards.map(card => ({ id: card.id, kind: 'item', label: card.title, state: { lane: card.lane },
        actions: [{ name: 'move', description: '移动到 lane（todo、doing 或 done）', risk: 'confirm' as const }] })),
    }],
    executeAction: (id, action, args) => dispatch(action, { ...args, id }),
  });
  tano.lifecycle.onDeactivate(() => { offMessage(); offEvents(); offSettings(); offTree?.(); });
  await tano.services.register('lane', input => {
    if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.type !== 'string'
      || !input.properties || typeof input.properties !== 'object' || Array.isArray(input.properties)) throw new Error('任务参数无效');
    return { lane: laneOf({ type: input.type, properties: input.properties }) };
  });
  for (const action of ['create', 'move']) {
    await tano.assistant.registerTool(action + '_task', async args => {
      await dispatch(action, args);
      return { ok: true };
    });
  }
  await tano.assistant.registerContextProvider('board', () =>
    cards.slice(0, 30).map(card => [card.id, card.lane, card.title.slice(0, 80)].join(' ')).join('\n') || '暂无任务');
  await tano.commands.register('open', async () => { await enqueue(refresh); await tano.views.open('board'); });
  await enqueue(refresh);
}
