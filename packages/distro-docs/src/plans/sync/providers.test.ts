// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { remoteAdapter, readMissingTodoist } from './providers';
import { readPolicy } from './adapters/consumer';
import type { Response, Transport } from './providers';
import type { Account, ItemValue } from './types';
const result = (body: unknown, status = 200, url = 'https://example.test/cal/') => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body), etag: '"v1"', url });
const account = (provider: Account['provider']): Account => ({ id: 'a', provider, label: 'test', server: 'https://example.test/' });
const value: ItemValue = { name: '事项', description: '说明', start: '2026-09-30T03:00:00.000Z', end: '2026-09-30T04:00:00.000Z', archived: false };
describe('calendar and todo service adapters', () => {
  it('uses only bounded read choices and encodes server pagination tokens', async () => {
    const describePolicy = vi.fn(async () => ({
      contract: 1, protocol: 'google-tasks', pageSize: 80, headers: { Authorization: 'evil' }, path: 'https://evil.invalid',
    }));
    const ctx = { signal: new AbortController().signal, optionalCapability: <T>() => ({ describe: describePolicy }) as T };
    const policy = await readPolicy(ctx, 'google_tasks');
    expect(describePolicy.mock.calls).toEqual([[]]);
    expect(policy).toEqual({ pageSize: 80 });
    await expect(readPolicy(ctx, 'google')).resolves.toEqual({});
    const transport = vi.fn<Transport>()
      .mockResolvedValueOnce(result({ items: [], nextPageToken: 'a&b' }))
      .mockResolvedValueOnce(result({ items: [{ id: 'next', title: '第二页' }] }));
    const adapter = remoteAdapter(account('google_tasks'), 'todo', transport, policy);
    expect(await adapter.collections()).toEqual([{ id: 'next', name: '第二页', writable: true }]);
    expect(transport.mock.calls.map(([path, method]) => [path, method])).toEqual([
      ['users/@me/lists?maxResults=80', 'GET'], ['users/@me/lists?maxResults=80&pageToken=a%26b', 'GET'],
    ]);
  });
  it('can restrict incomplete TickTick reads without granting any write permission', async () => {
    const transport = vi.fn<Transport>().mockResolvedValue(result({}));
    const adapter = remoteAdapter(account('ticktick'), 'todo', transport, { rejectPartial: true });
    await expect(adapter.list('private')).rejects.toThrow('未推进同步');
    expect(transport.mock.calls.map(call => call[1])).toEqual(['GET']);
  });
  it('paginates Google lists and uses If-Match without dropping remote fields', async () => {
    const transport = vi.fn<Transport>().mockResolvedValueOnce(result({ items: [{ id: 'first', summary: 'A', accessRole: 'reader' }], nextPageToken: 'next' })).mockResolvedValueOnce(result({ items: [{ id: 'second', summary: 'B', accessRole: 'owner' }] }));
    const adapter = remoteAdapter(account('google'), 'calendar', transport);
    expect(await adapter.collections()).toEqual([{ id: 'first', name: 'A', writable: false }, { id: 'second', name: 'B', writable: true }]);
    transport.mockResolvedValueOnce(result({ id: 'event', etag: '"new"', summary: value.name, start: { dateTime: value.start }, end: { dateTime: value.end } }));
    await adapter.write('second', { id: 'event', version: '"base"', value }, { ...value, name: '只改标题' });
    expect(transport).toHaveBeenLastCalledWith('calendars/second/events/event?sendUpdates=none', 'PATCH', expect.any(String), expect.objectContaining({ 'If-Match': '"base"' }));
    expect(JSON.parse(transport.mock.calls.at(-1)![2]!)).toEqual({ summary: '只改标题' });
    transport.mockResolvedValueOnce(result('', 412));
    await expect(adapter.write('second', { id: 'event', version: '"old"', value }, { ...value, name: '只改标题' })).rejects.toThrow('未覆盖');
  });
  it('does not mistake rate limits or partial pagination for an empty calendar', async () => {
    const transport = vi.fn<Transport>().mockResolvedValue(result('', 429));
    await expect(remoteAdapter(account('google'), 'calendar', transport).list('c')).rejects.toThrow('频繁');
  });
  it('discovers CalDAV principal/home and requires VTODO support for task collections', async () => {
    const multi = (props: string, href = '/user/') => `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
    const responses: Response[] = [result(multi('<d:current-user-principal><d:href>/user/</d:href></d:current-user-principal>')), result(multi('<c:calendar-home-set><d:href>/home/</d:href></c:calendar-home-set>')), result(multi('<d:resourcetype><c:calendar/></d:resourcetype><d:displayname>任务</d:displayname><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>', '/home/tasks/'))];
    const transport = vi.fn<Transport>().mockImplementation(async () => responses.shift()!);
    const found = await remoteAdapter(account('caldav'), 'todo', transport).collections();
    expect(found[0]).toMatchObject({ name: '任务', id: 'https://example.test/home/tasks/' });
    expect(transport.mock.calls[1]![0]).toBe('https://example.test/user/');
  });
  it('reads completed linked Todoist tasks separately from the active list', async () => {
    const transport = vi.fn<Transport>().mockResolvedValueOnce(result({ id: 'done', content: '已完成', checked: true, due: { date: '2026-10-01' } })).mockResolvedValueOnce(result('', 404));
    expect(await readMissingTodoist(account('todoist'), ['done', 'missing'], transport)).toEqual([expect.objectContaining({ value: expect.objectContaining({ completed: true, date: '2026-10-01' }) })]);
  });
  it('completes Todoist tasks without rewriting their content or timed due date', async () => {
    const task = { id: 'task', content: '保留原文', checked: false, due: { date: '2026-10-01T12:00:00', timezone: 'Asia/Shanghai' } };
    const transport = vi.fn<Transport>().mockResolvedValueOnce(result({ results: [task] })).mockResolvedValueOnce(result(task)).mockResolvedValueOnce(result('', 204)).mockResolvedValueOnce(result({ ...task, checked: true }));
    const adapter = remoteAdapter(account('todoist'), 'todo', transport);
    const item = (await adapter.list('project'))[0]!;
    const updated = await adapter.write('project', item, { ...item.value, completed: true });
    expect(updated.value.completed).toBe(true);
    expect(transport.mock.calls.filter(call => call[1] === 'POST').map(call => call[0])).toEqual(['tasks/task/close']);
  });
  it('clears Todoist dates with an acknowledged Sync command', async () => {
    const task = { id: 'task', content: '清除日期', checked: false, due: { date: '2026-10-01' } };
    const transport = vi.fn<Transport>().mockResolvedValueOnce(result({ results: [task] })).mockResolvedValueOnce(result(task)).mockImplementationOnce(async (path, method, body) => {
      const command = JSON.parse(body!).commands[0];
      expect([path, method, command.type, command.args]).toEqual(['sync', 'POST', 'item_update', { id: 'task', due: null }]);
      return result({ sync_status: { [command.uuid]: 'ok' } });
    }).mockResolvedValueOnce(result({ ...task, due: null }));
    const adapter = remoteAdapter(account('todoist'), 'todo', transport);
    const item = (await adapter.list('project'))[0]!;
    expect((await adapter.write('project', item, { ...item.value, date: undefined })).value.date).toBeUndefined();
  });
  it('preserves Microsoft HTML notes and in-progress status when changing only the title', async () => {
    const task = { id: 'task', title: '原标题', body: { content: '<b>说明</b>', contentType: 'html' }, status: 'inProgress', lastModifiedDateTime: 'version' };
    const transport = vi.fn<Transport>().mockResolvedValueOnce(result({ value: [task] })).mockResolvedValueOnce(result(task)).mockResolvedValueOnce(result({ ...task, title: '新标题' }));
    const adapter = remoteAdapter(account('microsoft'), 'todo', transport);
    const item = (await adapter.list('list'))[0]!;
    await adapter.write('list', item, { ...item.value, name: '新标题' });
    expect(JSON.parse(transport.mock.calls.at(-1)![2]!)).toEqual({ title: '新标题' });
  });
  it('detects Microsoft concurrent changes before writing and follows opaque next links', async () => {
    const transport = vi.fn<Transport>().mockResolvedValueOnce(result({ value: [{ id: 'l1', displayName: 'A' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/todo/lists?next=opaque' })).mockResolvedValueOnce(result({ value: [{ id: 'l2', displayName: 'B' }] }));
    const adapter = remoteAdapter(account('microsoft'), 'todo', transport);
    expect(await adapter.collections()).toHaveLength(2);
    transport.mockResolvedValueOnce(result({ id: 'task', title: 'changed', lastModifiedDateTime: 'new' }));
    await expect(adapter.write('l1', { id: 'task', version: 'old', value }, value)).rejects.toThrow('未覆盖');
    expect(transport).toHaveBeenCalledTimes(3);
  });
  it('lists, updates with If-Match, and idempotently creates Outlook Calendar events', async () => {
    const timed = {
      id: 'ev1',
      '@odata.etag': 'W/"v1"',
      subject: '周会',
      body: { contentType: 'text', content: '对齐进度' },
      isAllDay: false,
      type: 'singleInstance',
      isOrganizer: true,
      start: { dateTime: '2026-10-01T08:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-10-01T09:00:00.0000000', timeZone: 'UTC' },
    };
    const recurring = {
      ...timed,
      id: 'ev2',
      subject: '每日站会',
      type: 'occurrence',
      seriesMasterId: 'master-1',
    };
    const transport = vi
      .fn<Transport>()
      .mockResolvedValueOnce(
        result({
          value: [
            { id: 'c1', name: '工作日历', canEdit: true },
            { id: 'c2', name: '节假日', canEdit: false },
          ],
        }),
      )
      .mockResolvedValueOnce(result({ value: [timed, recurring] }))
      .mockResolvedValueOnce(result({ ...timed, '@odata.etag': 'W/"v2"', subject: '周会（改）' }))
      .mockResolvedValueOnce(result({ ...timed, id: 'ev3', subject: '新建会议' }));
    const adapter = remoteAdapter(account('outlook'), 'calendar', transport);
    expect(await adapter.collections()).toEqual([
      { id: 'c1', name: '工作日历', writable: true },
      { id: 'c2', name: '节假日', writable: false },
    ]);
    const items = await adapter.list('c1');
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: 'ev1',
      version: 'W/"v1"',
      readOnly: false,
      value: {
        name: '周会',
        description: '对齐进度',
        start: '2026-10-01T08:00:00.000Z',
        end: '2026-10-01T09:00:00.000Z',
        archived: false,
      },
    });
    expect(items[1]!.readOnly).toBe(true);
    const updated = await adapter.write('c1', items[0]!, { ...items[0]!.value, name: '周会（改）' });
    expect(updated.version).toBe('W/"v2"');
    expect(transport.mock.calls[2]![1]).toBe('PATCH');
    expect(transport.mock.calls[2]![3]).toMatchObject({ 'If-Match': 'W/"v1"' });
    expect(JSON.parse(transport.mock.calls[2]![2]!)).toEqual({ subject: '周会（改）' });
    const created = await adapter.create('c1', { ...value, name: '新建会议' }, 'op-123');
    expect(created.id).toBe('ev3');
    expect(JSON.parse(transport.mock.calls[3]![2]!)).toMatchObject({
      subject: '新建会议',
      transactionId: 'op-123',
    });
  });
  it('fetches read-only ICS / WebCal subscription feeds and blocks writes', async () => {
    const icsBody = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:holiday-1',
      'SUMMARY:元旦',
      'DTSTART;VALUE=DATE:20270101',
      'DTEND;VALUE=DATE:20270102',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const transport = vi
      .fn<Transport>()
      .mockResolvedValueOnce({ status: 200, etag: '"e1"', url: 'https://example.test/holidays.ics', body: icsBody })
      .mockResolvedValueOnce({ status: 200, etag: '"e1"', url: 'https://example.test/holidays.ics', body: icsBody });
    const adapter = remoteAdapter(
      { id: 'a', provider: 'ics', label: '节假日', server: 'https://example.test/holidays.ics' },
      'calendar',
      transport,
    );
    expect(await adapter.collections()).toEqual([
      { id: 'https://example.test/holidays.ics', name: '节假日', writable: false },
    ]);
    const items = await adapter.list('https://example.test/holidays.ics');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ readOnly: true, value: { name: '元旦', allDay: true } });
    await expect(adapter.write('x', items[0]!, items[0]!.value)).rejects.toThrow('只读');
  });
  it('syncs Google Tasks lists, completion, due dates, and concurrency checks', async () => {
    const task = { id: 'gt1', etag: '"v1"', title: '买牛奶', notes: '全脂', status: 'needsAction', due: '2026-10-05T00:00:00.000Z' };
    const transport = vi
      .fn<Transport>()
      .mockResolvedValueOnce(result({ items: [{ id: 'gl1', title: '我的任务' }] }))
      .mockResolvedValueOnce(result({ items: [task] }))
      .mockResolvedValueOnce(result(task))
      .mockResolvedValueOnce(result({ ...task, etag: '"v2"', status: 'completed' }))
      .mockResolvedValueOnce(result({ id: 'gt2', etag: '"v1"', title: '新任务', status: 'needsAction' }));
    const adapter = remoteAdapter(account('google_tasks'), 'todo', transport);
    expect(await adapter.collections()).toEqual([{ id: 'gl1', name: '我的任务', writable: true }]);
    const items = await adapter.list('gl1');
    expect(items[0]).toMatchObject({ id: 'gt1', value: { name: '买牛奶', description: '全脂', date: '2026-10-05', completed: false } });
    const updated = await adapter.write('gl1', items[0]!, { ...items[0]!.value, completed: true });
    expect(updated.value.completed).toBe(true);
    expect(JSON.parse(transport.mock.calls[3]![2]!)).toEqual({ status: 'completed' });
    const created = await adapter.create('gl1', { name: '新任务', description: '', archived: false, completed: false }, 'op1');
    expect(created.id).toBe('gt2');
  });
  it('syncs Dida365 / TickTick projects, tasks, completion, and creation', async () => {
    const task = { id: 'tt1', projectId: 'p1', title: '写周报', content: '总结进展', dueDate: '2026-10-06T00:00:00+0000', status: 0, etag: 'e1' };
    const transport = vi
      .fn<Transport>()
      .mockResolvedValueOnce(result([{ id: 'p1', name: '工作', closed: false }, { id: 'p2', name: '已归档', closed: true }]))
      .mockResolvedValueOnce(result({ tasks: [task] }))
      .mockResolvedValueOnce(result(task))
      .mockResolvedValueOnce(result({ ...task, title: '写周报 v2' }))
      .mockResolvedValueOnce({ status: 200, etag: '', url: '', body: '' })
      .mockResolvedValueOnce(result({ id: 'tt2', projectId: 'p1', title: '新待办', content: '', status: 0 }));
    const adapter = remoteAdapter(account('dida365'), 'todo', transport);
    expect(await adapter.collections()).toEqual([{ id: 'p1', name: '工作', writable: true }]);
    const items = await adapter.list('p1');
    expect(items[0]).toMatchObject({ id: 'tt1', value: { name: '写周报', description: '总结进展', date: '2026-10-06', completed: false } });
    const updated = await adapter.write('p1', items[0]!, { ...items[0]!.value, name: '写周报 v2', completed: true });
    expect(updated.value).toMatchObject({ name: '写周报 v2', completed: true });
    expect(transport.mock.calls[4]![0]).toBe('project/p1/task/tt1/complete');
    const created = await adapter.create('p1', { name: '新待办', description: '', archived: false, completed: false }, 'op2');
    expect(created.id).toBe('tt2');
  });
});
