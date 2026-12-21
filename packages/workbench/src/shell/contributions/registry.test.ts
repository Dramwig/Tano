// SPDX-License-Identifier: Apache-2.0
import { createPinia } from 'pinia';
import { watchEffect } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { createWorkbenchContributionRegistry, useWorkbenchContributions } from './registry';

const component = { render: () => null };

describe('workbench contribution registry', () => {
  it('shares registrations only within one Pinia instance', async () => {
    const pinia = createPinia();
    const registry = useWorkbenchContributions(pinia);
    const seen = vi.fn();
    const watch = watchEffect(() => seen(registry.entries('regions')), { flush: 'sync' });
    const regions = [{ id: 'welcome-actions', component }];
    const withdraw = registry.register({ id: 'layout', contributions: { regions } });
    expect(useWorkbenchContributions(pinia).entries('regions')).toEqual(regions);
    expect(useWorkbenchContributions(createPinia()).entries('regions')).toEqual([]);
    expect(seen).toHaveBeenLastCalledWith(regions);
    await withdraw();
    expect(seen).toHaveBeenLastCalledWith([]);
    watch();
  });

  it('rejects duplicates without adding any of the invalid group', () => {
    const registry = createWorkbenchContributionRegistry();
    const commands = [{ id: 'open', label: '打开', run: vi.fn() }];
    registry.register({ id: 'shell', contributions: { commands } });
    expect(() => registry.register({ id: 'shell', contributions: {} })).toThrow(/shell/);
    expect(() => registry.register({
      id: 'duplicate',
      contributions: { navigation: [{ id: 'files', label: '文件' }], commands },
    })).toThrow(/commands\/open/);
    expect(registry.entries('navigation')).toEqual([]);
    expect(registry.entries('commands')).toEqual(commands);
  });

  it('resolves exact tabs before predicates and higher-priority file handlers first', async () => {
    const registry = createWorkbenchContributionRegistry();
    const exact = { id: 'view:table', component };
    const fallback = { id: 'tables', component, matches: () => true };
    const preferred = { id: 'office', component, matches: () => true, priority: 10 };
    registry.register({ id: 'base', contributions: { views: [fallback], fileHandlers: [fallback] } });
    const withdraw = registry.register({
      id: 'specialized',
      contributions: { views: [exact], fileHandlers: [preferred] },
    });
    const active = { tabId: exact.id };
    expect(registry.resolveTabView(active)).toBe(exact);
    expect(registry.resolveFileHandler(active)).toBe(preferred);
    await withdraw();
    expect(registry.resolveTabView(active)).toBe(fallback);
    expect(registry.resolveFileHandler(active)).toBe(fallback);
  });

  it('keeps file and view contributions during a shared flush and on failure', async () => {
    const registry = createWorkbenchContributionRegistry();
    const tab = { id: 'view:document', component };
    const handler = { id: 'markdown', component, matches: () => true };
    const withdraw = registry.register({
      id: 'editor',
      contributions: { views: [tab], fileHandlers: [handler] },
    });
    let finish!: (saved: boolean) => void;
    const flush = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
    registry.setFileHandlerFlush(flush);
    const attempt = withdraw();
    expect(withdraw()).toBe(attempt);
    await Promise.resolve();
    expect(flush).toHaveBeenCalledExactlyOnceWith([handler]);
    expect(registry.resolveTabView({ tabId: tab.id })).toBe(tab);
    finish(false);
    await expect(attempt).rejects.toThrow('未保存');
    expect(registry.entries('fileHandlers')).toEqual([handler]);

    flush.mockRejectedValueOnce(new Error('写入失败')).mockResolvedValueOnce(true);
    await expect(withdraw()).rejects.toThrow('写入失败');
    expect(registry.entries('views')).toEqual([tab]);
    await withdraw();
    expect(registry.entries('fileHandlers')).toEqual([]);
    expect(registry.resolveTabView({ tabId: tab.id })).toBeUndefined();
  });

  it('invokes group onDispose exactly once after flush succeeds', async () => {
    const registry = createWorkbenchContributionRegistry();
    const handler = { id: 'markdown', component, matches: () => true };
    const onDispose = vi.fn();
    const flush = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    registry.setFileHandlerFlush(flush);
    const withdraw = registry.register({
      id: 'disposable',
      contributions: { fileHandlers: [handler] },
      onDispose,
    });
    await expect(withdraw()).rejects.toThrow('未保存');
    expect(onDispose).not.toHaveBeenCalled();
    await withdraw();
    await withdraw();
    expect(onDispose).toHaveBeenCalledTimes(1);
  });

  it('registers and withdraws intent-based views, navigation, and status contributions (ADR 0007 S1)', async () => {
    const registry = createWorkbenchContributionRegistry();
    const withdrawIntent = registry.register({
      id: 'intent-module',
      contributions: {
        views: [{ id: 'view:board', component, hints: { priority: 'primary' } }],
        navigation: [
          { id: 'nav:board', label: '看板', hints: { priority: 'primary' } },
          { id: 'nav:search', label: '搜索', hints: { priority: 'secondary' } },
        ],
        status: [{ id: 'status:sync', label: '同步状态' }],
      },
    });

    expect(registry.views().map((item) => item.id)).toEqual(['view:board']);
    expect(registry.entries('views').map((item) => item.id)).toEqual(['view:board']);
    expect(registry.resolveView({ tabId: 'view:board' })?.id).toBe('view:board');

    expect(registry.navigation().map((item) => item.id)).toEqual(['nav:board', 'nav:search']);
    expect(registry.statusItems().map((item) => item.id)).toEqual(['status:sync']);
    expect(registry.entries('status').map((item) => item.id)).toEqual(['status:sync']);

    await withdrawIntent();
    expect(registry.views()).toEqual([]);
    expect(registry.navigation()).toEqual([]);
    expect(registry.statusItems()).toEqual([]);
  });
});
