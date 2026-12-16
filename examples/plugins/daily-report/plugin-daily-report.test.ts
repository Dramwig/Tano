import activate from './main';
import { formatReport } from './model';
import type { TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { expect, it, vi } from 'vitest';
import run from './automation';
import type { PluginAutomationExecution, TanoAutomationApi } from '@tano.page/workbench/plugin-sdk';

it('paginates report tasks, stores identity-only references and creates a distinct file for each run', async () => {
  const create = vi.fn(async (path: string) => ({ id: 'ee1234', path }));
  const query = vi.fn().mockResolvedValueOnce({ items: [{ object: { id: 'aa1234', name: '任务 [A]', properties: { completed: false } } }], nextCursor: 'page-2' })
    .mockResolvedValueOnce({ items: [{ object: { id: 'bb1234', name: '任务 B', properties: { completed: true } } }] })
    .mockResolvedValueOnce({ items: [] });
  const tano = { context: async () => ({ settings: { folder: '团队日报' } }), objects: { query },
    documents: { query: async () => ({ items: [{ id: 'cc1234', name: '笔记.md', path: '笔记.md' }, { id: 'dd1234', name: '旧日报.md', path: '团队日报/旧日报.md' }] }), create } } as unknown as TanoAutomationApi;
  const execution: PluginAutomationExecution = { runId: 'first-run', automationId: 'daily', trigger: 'schedule', scheduledAt: '2026-10-09T08:00:00.000Z', payload: null };
  expect(await run(tano, execution)).toMatchObject({ tasks: 2, truncated: false, path: '团队日报/2026-10-09-first-run.md' });
  expect(query.mock.calls[1]![0].cursor).toBe('page-2');
  expect(create).toHaveBeenCalledWith(expect.any(String), expect.any(String), { createParents: true });
  const content = (create.mock.calls[0] as unknown as [string, string])[1];
  expect(content).toContain('- [ ] [[object://event/aa1234]]');
  expect(content).toContain('已完成 1 项，未完成 1 项'); expect(content).not.toContain('旧日报');
  await run(tano, { ...execution, runId: 'second-run' });
  expect(create.mock.calls[1]![0]).toBe('团队日报/2026-10-09-second-run.md');
});

it('rejects invalid reference IDs, unsafe paths and repeated cursors without writing', async () => {
  const scheduledAt = '2026-12-15T10:00:00Z';
  expect(() => formatReport({ scheduledAt, tasks: [], documents: ['😀]]'] })).toThrow();
  const create = vi.fn();
  const api = { context: vi.fn().mockResolvedValueOnce({ settings: { folder: '../outside' } }).mockResolvedValue({ settings: {} }),
    objects: { query: async () => ({ items: [], nextCursor: 'same' }) }, documents: { create } } as unknown as TanoAutomationApi;
  const job: PluginAutomationExecution = { scheduledAt, automationId: 'daily', runId: 'manual', trigger: 'manual', payload: null };
  await expect(run(api, job)).rejects.toThrow('相对路径');
  await expect(run(api, job)).rejects.toThrow('分页');
  expect(create).not.toHaveBeenCalled();
});

it('offers a read-only local preview and assistant draft with a separate pure service', async () => {
  const registerTool = vi.fn(), register = vi.fn(), create = vi.fn(), render = vi.fn();
  const query = async () => ({ items: [] });
  const api = { context: async () => ({ settings: {} }), objects: { query }, documents: { query, create },
    services: { register }, lifecycle: { onDeactivate: vi.fn() }, commands: { register: vi.fn() },
    views: { render, onAction: vi.fn() }, assistant: { registerTool, registerContextProvider: vi.fn() } } as unknown as TanoPluginApi;
  await activate(api);
  expect(register).toHaveBeenCalledWith('format', formatReport);
  expect((await registerTool.mock.calls[0]![1]()).markdown).toContain('暂无未完成任务');
  expect(JSON.stringify(render.mock.lastCall)).toContain('仅限在线工作区');
  expect(create).not.toHaveBeenCalled();
});
