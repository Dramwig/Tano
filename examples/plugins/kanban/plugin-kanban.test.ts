import { expect, it, vi } from 'vitest';
import type { TanoPluginApi, PluginJson } from '@tano.page/workbench/plugin-sdk';
import { laneOf, moveTask, newTask } from './model';
import activate from './main';

const task = { ...newTask('测试', 'todo'), version: 1 as const, id: 'ab1234' };

it('matches plans completion and review rules and preserves unrelated properties', () => {
  expect(laneOf({ type: 'task', properties: { status: 'completed' } })).toBe('done');
  expect(laneOf({ type: 'event', properties: { checkable: true, kanbanLane: 'doing' } })).toBe('doing');
  expect(() => laneOf({ type: 'event' })).toThrow();
  expect(() => moveTask({ ...task, archived: true }, 'done')).toThrow();
  expect(() => moveTask({ ...task, properties: { checkable: true, deliveryReview: {} } }, 'done')).toThrow();
  const next = moveTask({ ...task, properties: { checkable: true, status: '已完成', start: '2026-12-15' } }, 'doing');
  expect(next.properties).toEqual({ checkable: true, completed: false, status: '进行中', start: '2026-12-15' });
  expect(newTask('😀'.repeat(100), 'todo').name).toHaveLength(200);
  expect(() => newTask('😀'.repeat(101), 'todo')).toThrow();
});

it('refuses stale moves, writes once with the base hash, releases handlers and reloads', async () => {
  let message!: (input: PluginJson) => Promise<void>, dispose!: () => void;
  const off = vi.fn(), renderCustom = vi.fn(), update = vi.fn();
  const snapshot = { object: task, hash: 'original' };
  const api = {
    settings: { get: vi.fn(), onDidChange: () => off },
    events: { subscribe: () => off }, commands: { register: vi.fn() },
    services: { register: vi.fn() }, assistant: { registerTool: vi.fn(), registerContextProvider: vi.fn() },
    lifecycle: { onDeactivate: (handler: typeof dispose) => { dispose = handler; } },
    views: { renderCustom, registerUiTreeProvider: () => off,
      onMessage: (_: string, fn: typeof message) => { message = fn; return off; } },
    objects: { query: async ({ type }: { type: string }) => ({ items: type === 'event' ? [snapshot] : [] }),
      read: async () => snapshot, update },
  } as unknown as TanoPluginApi;
  await activate(api);
  const move = { type: 'move', id: task.id, lane: 'done' };
  snapshot.hash = 'external';
  await expect(message(move)).rejects.toThrow('任务已更改');
  expect(update).not.toHaveBeenCalled();
  dispose();
  expect(off).toHaveBeenCalledTimes(4);
  await activate(api);
  await message(move);
  expect(update).toHaveBeenCalledExactlyOnceWith(moveTask(task, 'done'), 'external');
});
