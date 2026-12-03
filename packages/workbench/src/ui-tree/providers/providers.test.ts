// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { DataTable, PluginViewNode } from '@tano/protocol';
import { WorkbenchUiTreeHost } from '../registry';
import {
  createDataTableUiProvider,
  createDocumentOutlineProvider,
  createPluginViewUiProvider,
} from './index';

describe('AUTP Layer 3 Composable Providers', () => {
  it('drills down into Markdown document headings and executes scroll_to', async () => {
    const jumpSpy = vi.fn();
    let activeTab = 'doc-2';

    const host = new WorkbenchUiTreeHost({
      buildRoot: () => ({
        focusedNodeId: `tab:${activeTab}`,
        root: {
          id: 'workbench',
          kind: 'app',
          children: [
            { id: 'tab:doc-1', kind: 'document_tab', label: '设计.md' },
            { id: 'tab:doc-2', kind: 'document_tab', label: '记录.md' },
          ],
        },
      }),
      executeAction: () => {},
    });

    host.registerProvider(
      createDocumentOutlineProvider({
        getDocumentContent: (id) =>
          id === 'doc-1' ? '# 背景\n\n正文\n\n## 核心架构\n\n### 安全模型\n' : '',
        isActiveTab: (id) => activeTab === id,
        activateTab: (id) => { activeTab = id; },
        jumpToHeading: jumpSpy,
      }),
    );

    // Top-level inspect marks document_tab as lazy *hasMore without dumping headings
    const overview = await host.inspect({ format: 'compact', depth: 4 });
    expect(overview.compact).toContain('document_tab#tab:doc-1 "设计.md" *hasMore');
    expect(overview.compact).not.toContain('核心架构');

    // Drill down into tab:doc-1
    const drilled = await host.inspect({ nodeId: 'tab:doc-1', format: 'compact', depth: 2 });
    expect(drilled.compact).toContain('heading#tab:doc-1:h0 "背景" (level=1, index=0) [scroll_to]');
    expect(drilled.compact).toContain('heading#tab:doc-1:h1 "核心架构" (level=2, index=1) [scroll_to]');

    // Execute scroll_to activates tab and jumps to heading index 1
    const actRes = await host.act(
      { nodeId: 'tab:doc-1:h1', action: 'scroll_to' },
      { access: 'review' },
    );
    expect(actRes.ok).toBe(true);
    expect(activeTab).toBe('doc-1');
    expect(jumpSpy).toHaveBeenCalledWith(1);
  });

  it('drills down into data-table schema and views', async () => {
    const sampleTable = {
      version: 1,
      id: 'tbl1',
      name: '里程碑',
      archived: false,
      fields: [{ id: 'f1', name: '标题', type: 'text' }],
      rows: [{ id: 'r1', values: { f1: 'M1' } }],
      views: [
        { id: 'v1', name: '全部任务', type: 'table', filters: [], sorts: [] },
        { id: 'v2', name: '看板', type: 'board', filters: [], sorts: [] },
      ],
    } as unknown as DataTable;

    const host = new WorkbenchUiTreeHost({
      buildRoot: () => ({
        root: {
          id: 'workbench',
          kind: 'app',
          children: [{ id: 'tab:table:tbl1', kind: 'table_tab', label: '里程碑' }],
        },
      }),
      executeAction: () => {},
    });

    let activeView = 'v1';
    const switchSpy = vi.fn((_tabId: string, viewId: string) => {
      activeView = viewId;
    });

    host.registerProvider(
      createDataTableUiProvider({
        getTableByTabId: (id) => (id === 'table:tbl1' ? sampleTable : undefined),
        getActiveViewId: () => activeView,
        switchView: switchSpy,
      }),
    );

    const drilled = await host.inspect({ nodeId: 'tab:table:tbl1', format: 'compact', depth: 2 });
    expect(drilled.compact).toContain('section#tab:table:tbl1:schema "表结构概览" (fields=1, rows=1, views=2)');
    expect(drilled.compact).toContain('item#tab:table:tbl1:view:v1 "全部任务" (viewId=v1, type=table, active=true, filters=0, sorts=0)');
    expect(drilled.compact).toContain('item#tab:table:tbl1:view:v2 "看板" (viewId=v2, type=board, active=false, filters=0, sorts=0) [switch_view]');

    const switched = await host.act(
      { nodeId: 'tab:table:tbl1:view:v2', action: 'switch_view' },
      { access: 'review' },
    );
    expect(switched.ok).toBe(true);
    expect(switchSpy).toHaveBeenCalledWith('table:tbl1', 'v2');
    expect(activeView).toBe('v2');
  });

  it('projects v2 plugin PluginViewNode with untrustedSource and confirmation gate on button actions', async () => {
    const triggerSpy = vi.fn();
    const pluginTree: PluginViewNode = {
      type: 'stack',
      children: [
        { type: 'heading', text: '项目看板' },
        { type: 'button', label: '创建卡片', action: 'create_card' },
      ],
    };

    const host = new WorkbenchUiTreeHost({
      buildRoot: () => ({
        root: {
          id: 'workbench',
          kind: 'app',
          children: [{ id: 'tab:plugin:kanban:board', kind: 'plugin_tab', label: '看板' }],
        },
      }),
      executeAction: () => {},
    });

    host.registerProvider(
      createPluginViewUiProvider({
        getPluginView: (id) =>
          id === 'plugin:kanban:board'
            ? { pluginId: 'kanban', viewId: 'board', instanceId: 'i1', status: 'running', tree: pluginTree }
            : undefined,
        triggerPluginAction: triggerSpy,
      }),
    );

    const drilled = await host.inspect({ nodeId: 'tab:plugin:kanban:board', format: 'compact', depth: 4 });
    expect(drilled.compact).toContain('plugin:heading#tab:plugin:kanban:board:pv:2 "项目看板" *untrusted:kanban');
    expect(drilled.compact).toContain('plugin:button#tab:plugin:kanban:board:pv:3 "创建卡片" (pluginAction=create_card) [trigger_action!confirm] *untrusted:kanban');

    // Without confirmation, plugin button action returns confirmation_required
    const gated = await host.act(
      { nodeId: 'tab:plugin:kanban:board:pv:3', action: 'trigger_action' },
      { access: 'review', allowConfirmed: false },
    );
    expect(gated.ok).toBe(false);
    expect(gated.status).toBe('confirmation_required');
    expect(triggerSpy).not.toHaveBeenCalled();

    // After explicit confirmation, plugin action executes
    const confirmed = await host.act(
      { nodeId: 'tab:plugin:kanban:board:pv:3', action: 'trigger_action', args: { values: { title: 'A' } } },
      { access: 'write', allowConfirmed: true },
    );
    expect(confirmed.ok).toBe(true);
    expect(triggerSpy).toHaveBeenCalledWith('kanban', 'i1', 'board', 'create_card', { title: 'A' });
  });

  it('sanitizes custom v2 plugin UiTreeProvider nodes and elevates non-read risks to confirm', async () => {
    const execCustomSpy = vi.fn(async () => ({ message: '已归档卡片' }));
    const host = new WorkbenchUiTreeHost({
      buildRoot: () => ({
        root: {
          id: 'workbench',
          kind: 'app',
          children: [{ id: 'tab:plugin:kanban:custom', kind: 'plugin_tab', label: '自定义看板' }],
        },
      }),
      executeAction: () => {},
    });

    host.registerProvider(
      createPluginViewUiProvider({
        getPluginView: (id) =>
          id === 'plugin:kanban:custom'
            ? { pluginId: 'kanban', viewId: 'custom', instanceId: 'i2', status: 'running', hasUiTreeProvider: true }
            : undefined,
        triggerPluginAction: vi.fn(),
        queryCustomUiTree: async () => [
          {
            id: 'card-42',
            kind: 'card',
            label: '发布 v1.0',
            state: { column: 'doing' },
            actions: [
              // Plugin claims reversible, host must elevate to confirm
              { name: 'archive', description: '归档卡片', risk: 'reversible' },
            ],
          },
        ],
        executeCustomUiTreeAction: execCustomSpy,
      }),
    );

    const drilled = await host.inspect({ nodeId: 'tab:plugin:kanban:custom', format: 'compact', depth: 3 });
    expect(drilled.compact).toContain('plugin:card#tab:plugin:kanban:custom:cpv:1_card-42 "发布 v1.0" (column=doing) [archive!confirm] *untrusted:kanban');

    // Non-confirmed call is blocked with confirmation_required
    const gated = await host.act(
      { nodeId: 'tab:plugin:kanban:custom:cpv:1_card-42', action: 'archive' },
      { access: 'review', allowConfirmed: false },
    );
    expect(gated.ok).toBe(false);
    expect(gated.status).toBe('confirmation_required');
    expect(execCustomSpy).not.toHaveBeenCalled();

    // Confirmed call forwards original localNodeId (`card-42`) to Worker
    const confirmed = await host.act(
      { nodeId: 'tab:plugin:kanban:custom:cpv:1_card-42', action: 'archive', args: { force: false } },
      { access: 'write', allowConfirmed: true },
    );
    expect(confirmed.ok).toBe(true);
    expect(execCustomSpy).toHaveBeenCalledWith('kanban', 'custom', 'card-42', 'archive', { force: false });
  });
});
