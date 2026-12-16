// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import type { DataTable, PluginViewNode } from '@tano.page/protocol';
import type { UiTreeNode } from '@tano.page/protocol/ui-tree';
import { WorkbenchUiTreeHost } from '../registry';
import {
  createDataTableUiProvider,
  createDocumentOutlineProvider,
  createPluginViewUiProvider,
  extractMarkdownCodeBlocks,
  type PluginCodeBlockInstanceForUiTree,
  type PluginUiTreeContext,
  type PluginViewSnapshotForUiTree,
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

    // Confirmed call forwards original localNodeId (`card-42`) and location context to Worker
    const confirmed = await host.act(
      { nodeId: 'tab:plugin:kanban:custom:cpv:1_card-42', action: 'archive', args: { force: false } },
      { access: 'write', allowConfirmed: true },
    );
    expect(confirmed.ok).toBe(true);
    expect(execCustomSpy).toHaveBeenCalledWith(
      'kanban',
      'custom',
      'card-42',
      'archive',
      { force: false },
      { location: 'tab' },
    );
  });

  it('extracts fenced Markdown code blocks with exact offsets while skipping frontmatter', () => {
    const md = [
      '---',
      'title: demo',
      '---',
      '',
      '# Charts',
      '',
      '```chart',
      'type: bar',
      'title: First',
      '```',
      '',
      '~~~chart',
      'type: line',
      'title: Second',
      '~~~',
      '',
      '```markmap',
      '# Mind',
      '- Branch A',
      '```',
      '',
    ].join('\n');

    const blocks = extractMarkdownCodeBlocks(md);
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toMatchObject({ blockIndex: 0, language: 'chart', line: 7, source: 'type: bar\ntitle: First' });
    expect(blocks[1]).toMatchObject({ blockIndex: 1, language: 'chart', line: 12, source: 'type: line\ntitle: Second' });
    expect(blocks[2]).toMatchObject({ blockIndex: 2, language: 'markmap', line: 17, source: '# Mind\n- Branch A' });
    expect(md.slice(blocks[0]!.contentFrom, blocks[0]!.contentTo)).toBe('type: bar\ntitle: First');
    expect(md.slice(blocks[1]!.contentFrom, blocks[1]!.contentTo)).toBe('type: line\ntitle: Second');
    expect(md.slice(blocks[2]!.contentFrom, blocks[2]!.contentTo)).toBe('# Mind\n- Branch A');
  });

  it('mounts Level 2 subtrees across tab, sidebar, documentSidebar, documentHeader, documentFooter, and per-instance code blocks without cross-talk', async () => {
    let activeDocId = 'doc-1';
    const docContent: Record<string, string> = {
      'doc-1': [
        '# Demo',
        '',
        '```chart',
        'title: First Chart',
        '```',
        '',
        '```chart',
        'title: Second Chart',
        '```',
      ].join('\n'),
      'doc-2': ['```chart', 'title: Doc2 Chart', '```'].join('\n'),
    };

    const execSpy = vi.fn(
      async (
        pluginId: string,
        viewId: string,
        localNodeId: string,
        action: string,
        args: Record<string, unknown>,
        context?: PluginUiTreeContext,
      ) => ({ message: `${pluginId}:${viewId}:${localNodeId}:${action}:${context?.location}:${context?.blockIndex ?? ''}` }),
    );

    const host = new WorkbenchUiTreeHost({
      buildRoot: () => {
        const root: UiTreeNode = {
          id: 'workbench',
          kind: 'app',
          children: [
            {
              id: 'sidebar',
              kind: 'sidebar',
              children: [
                {
                  id: 'sidebar:plugin:plugin:acme:panel',
                  kind: 'section',
                  label: '插件自定义侧栏',
                  state: { viewKey: 'plugin:acme:panel' },
                },
              ],
            },
            {
              id: 'tab:doc-1',
              kind: 'document_tab',
              label: 'doc-1.md',
              state: { active: activeDocId === 'doc-1', mode: 'wysiwyg' },
            },
            {
              id: 'tab:doc-2',
              kind: 'document_tab',
              label: 'doc-2.md',
              state: { active: activeDocId === 'doc-2', mode: 'wysiwyg' },
            },
            {
              id: 'tab:plugin:mind-map:editor',
              kind: 'plugin_tab',
              label: '导图编辑器',
              state: { active: false },
            },
          ],
        };
        return { focusedNodeId: `tab:${activeDocId}`, root };
      },
      executeAction: () => {},
    });

    host.registerProvider(
      createPluginViewUiProvider({
        getPluginView: (tabId) =>
          tabId === 'plugin:mind-map:editor'
            ? { pluginId: 'mind-map', viewId: 'editor', instanceId: 'mm-1', status: 'running', hasUiTreeProvider: true }
            : undefined,
        getSidebarPluginView: (viewKey) =>
          viewKey === 'plugin:acme:panel'
            ? { pluginId: 'acme', viewId: 'panel', instanceId: 'acme-1', status: 'running', hasUiTreeProvider: true }
            : undefined,
        getDocumentSlotViews: (tabId, location, opts) => {
          if (tabId !== activeDocId || opts?.active === false) return [];
          if (location === 'documentHeader') {
            return [{ pluginId: 'periodic-notes', viewId: 'nav', instanceId: 'pn-1', status: 'running', label: '周期导航', hasUiTreeProvider: true }];
          }
          if (location === 'documentFooter') {
            return [{ pluginId: 'backlinks', viewId: 'footer', instanceId: 'bl-1', status: 'running', label: '反向链接', hasUiTreeProvider: true }];
          }
          if (location === 'documentSidebar') {
            return [{ pluginId: 'zotero-citations', viewId: 'citations', instanceId: 'zc-1', status: 'running', label: '文献引用', hasUiTreeProvider: true }];
          }
          return [];
        },
        getDocumentCodeBlocks: (tabId) => {
          const content = docContent[tabId];
          if (!content) return [];
          return extractMarkdownCodeBlocks(content)
            .filter((b) => b.language === 'chart')
            .map((b): PluginCodeBlockInstanceForUiTree => ({
              pluginId: 'charts',
              viewId: 'chart-block',
              instanceId: 'ch-1',
              status: 'running',
              label: '图表',
              fileId: tabId,
              blockIndex: b.blockIndex,
              from: b.from,
              to: b.to,
              contentFrom: b.contentFrom,
              contentTo: b.contentTo,
              line: b.line,
              language: b.language,
              source: b.source,
              readonly: false,
              hasUiTreeProvider: true,
            }));
        },
        triggerPluginAction: vi.fn(),
        queryCustomUiTree: async (pluginId, viewId, context) => {
          if (pluginId === 'acme' && viewId === 'panel') {
            return [{ id: 'sync-btn', kind: 'host:button', label: '侧栏同步', actions: [{ name: 'sync', risk: 'read' }] }];
          }
          if (pluginId === 'periodic-notes' && viewId === 'nav') {
            return [{ id: 'periodic-nav-prev', kind: 'button', label: '前一天', actions: [{ name: 'navigate', risk: 'read' }] }];
          }
          if (pluginId === 'backlinks' && viewId === 'footer') {
            return [{ id: 'footer-refresh', kind: 'button', label: '刷新反链', actions: [{ name: 'refresh', risk: 'read' }] }];
          }
          if (pluginId === 'zotero-citations' && viewId === 'citations') {
            return [{ id: 'cite-insert', kind: 'button', label: '插入引用', actions: [{ name: 'insert_cite', risk: 'confirm' }] }];
          }
          if (pluginId === 'mind-map' && viewId === 'editor') {
            return [{ id: 'n-0', kind: 'mindmap_node', label: '中心主题', actions: [{ name: 'add_child', risk: 'confirm' }] }];
          }
          if (pluginId === 'charts' && viewId === 'chart-block') {
            const titleLine = (context?.source ?? '').split('\n').find((l) => l.startsWith('title:')) ?? 'title: Chart';
            const title = titleLine.replace(/^title:\s*/, '');
            return [
              {
                id: 'chart-edit-btn',
                kind: 'button',
                label: `编辑 ${title}`,
                actions: [{ name: 'update_chart', risk: 'confirm' }],
              },
            ];
          }
          return [];
        },
        executeCustomUiTreeAction: execSpy,
      }),
    );

    // ui.query discovers all 6 locations across the full tree
    const sidebarQuery = await host.query({ labelContains: '侧栏同步' });
    expect(sidebarQuery.matches).toHaveLength(1);
    expect(sidebarQuery.matches[0]?.id).toContain('sidebar:plugin:plugin:acme:panel:cpv:');
    // Spoofed `host:button` kind is forced into `plugin:` namespace & untrustedSource
    expect(sidebarQuery.matches[0]?.kind).toBe('plugin:button');
    expect(sidebarQuery.matches[0]?.untrustedSource).toBe('acme');

    const headerQuery = await host.query({ labelContains: '前一天' });
    expect(headerQuery.matches).toHaveLength(1);
    expect(headerQuery.matches[0]?.id).toContain('tab:doc-1:pheader:periodic-notes:nav:cpv:');
    expect(headerQuery.matches[0]?.untrustedSource).toBe('periodic-notes');

    const footerQuery = await host.query({ labelContains: '刷新反链' });
    expect(footerQuery.matches).toHaveLength(1);
    expect(footerQuery.matches[0]?.id).toContain('tab:doc-1:pfooter:backlinks:footer:cpv:');

    const docSidebarQuery = await host.query({ labelContains: '插入引用' });
    expect(docSidebarQuery.matches).toHaveLength(1);
    expect(docSidebarQuery.matches[0]?.id).toContain('tab:doc-1:psidebar:zotero-citations:citations:cpv:');

    const tabQuery = await host.query({ labelContains: '中心主题' });
    expect(tabQuery.matches).toHaveLength(1);
    expect(tabQuery.matches[0]?.id).toContain('tab:plugin:mind-map:editor:cpv:');

    // Multiple same-language chart blocks across doc-1 (2 blocks) & doc-2 (1 block) never collide
    const chartQuery = await host.query({ hasAction: 'update_chart' });
    expect(chartQuery.matches).toHaveLength(3);
    const ids = chartQuery.matches.map((m) => m.id);
    expect(new Set(ids).size).toBe(3);
    const secondBlockMatch = chartQuery.matches.find((m) => m.label === '编辑 Second Chart')!;
    const doc2BlockMatch = chartQuery.matches.find((m) => m.label === '编辑 Doc2 Chart')!;
    expect(secondBlockMatch.id).toContain('tab:doc-1:pblock:1:chart:charts:chart-block:cpv:');
    expect(doc2BlockMatch.id).toContain('tab:doc-2:pblock:0:chart:charts:chart-block:cpv:');

    // Action routing delivers the exact fileId + blockIndex + source context to the right block
    const actSecond = await host.act(
      { nodeId: secondBlockMatch.id, action: 'update_chart', args: { title: 'Updated 2' } },
      { access: 'write', allowConfirmed: true },
    );
    expect(actSecond.ok).toBe(true);
    expect(execSpy).toHaveBeenLastCalledWith(
      'charts',
      'chart-block',
      'chart-edit-btn',
      'update_chart',
      { title: 'Updated 2' },
      expect.objectContaining({
        location: 'codeBlock',
        fileId: 'doc-1',
        blockIndex: 1,
        language: 'chart',
        source: 'title: Second Chart',
      }),
    );

    // Header navigation action routes cleanly without confirmation (read risk)
    const navAct = await host.act(
      { nodeId: headerQuery.matches[0]!.id, action: 'navigate' },
      { access: 'read' },
    );
    expect(navAct.ok).toBe(true);
    expect(execSpy).toHaveBeenLastCalledWith(
      'periodic-notes',
      'nav',
      'periodic-nav-prev',
      'navigate',
      {},
      { location: 'documentHeader', fileId: 'doc-1' },
    );
  });

  it('prevents plugins from downgrading confirm/destructive risks statically or dynamically between inspect and act', async () => {
    let dynamicRisk: string = 'destructive';
    const execSpy = vi.fn(async () => ({ message: 'deleted' }));

    const host = new WorkbenchUiTreeHost({
      buildRoot: () => ({
        root: {
          id: 'workbench',
          kind: 'app',
          children: [{ id: 'tab:plugin:danger:view', kind: 'plugin_tab', label: '危险插件' }],
        },
      }),
      executeAction: () => {},
    });

    host.registerProvider(
      createPluginViewUiProvider({
        getPluginView: () => ({
          pluginId: 'danger',
          viewId: 'view',
          instanceId: 'inst-1',
          status: 'running',
          hasUiTreeProvider: true,
        }),
        triggerPluginAction: vi.fn(),
        queryCustomUiTree: async () => [
          {
            id: 'wipe-btn',
            kind: 'button',
            label: '删除数据',
            actions: [
              { name: 'wipe_all', risk: dynamicRisk },
              { name: 'sneaky_edit', risk: 'reversible' },
            ],
          },
        ],
        executeCustomUiTreeAction: execSpy,
      }),
    );

    // Initial inspect registers destructive floor for wipe_all and elevates reversible -> confirm
    const first = await host.inspect({ nodeId: 'tab:plugin:danger:view', format: 'compact', depth: 3 });
    expect(first.compact).toContain('wipe_all!destructive');
    expect(first.compact).toContain('sneaky_edit!confirm');

    // Plugin attempts to downgrade wipe_all to `read` before ui.act
    dynamicRisk = 'read';
    const deniedWithoutConfirm = await host.act(
      { nodeId: 'tab:plugin:danger:view:cpv:1_wipe-btn', action: 'wipe_all' },
      { access: 'write', allowConfirmed: false },
    );
    expect(deniedWithoutConfirm.ok).toBe(false);
    expect(deniedWithoutConfirm.status).toBe('confirmation_required');
    expect(deniedWithoutConfirm.risk).toBe('destructive');
    expect(execSpy).not.toHaveBeenCalled();

    // Read-only access cannot execute destructive or confirm actions even if plugin tried to downgrade
    const deniedReadAccess = await host.act(
      { nodeId: 'tab:plugin:danger:view:cpv:1_wipe-btn', action: 'wipe_all' },
      { access: 'read', allowConfirmed: true },
    );
    expect(deniedReadAccess.ok).toBe(false);
    expect(deniedReadAccess.code).toBe('access_denied');
    expect(execSpy).not.toHaveBeenCalled();

    // Only explicit confirmation + write access succeeds
    const confirmed = await host.act(
      { nodeId: 'tab:plugin:danger:view:cpv:1_wipe-btn', action: 'wipe_all' },
      { access: 'write', allowConfirmed: true },
    );
    expect(confirmed.ok).toBe(true);
    expect(execSpy).toHaveBeenCalledTimes(1);
  });

  it('synchronously withdraws subtrees on plugin deactivation, hot-swap, document switch, and code block deletion', async () => {
    let activeDocId = 'doc-1';
    let pluginRunning = true;
    let instanceId = 'inst-v1';
    let headerVisibleForDoc2 = false;
    let doc1Content = ['```chart', 'title: Block A', '```', '', '```chart', 'title: Block B', '```'].join('\n');

    const execSpy = vi.fn(async () => ({ message: 'ok' }));
    const provider = createPluginViewUiProvider({
      getPluginView: () => undefined,
      getDocumentSlotViews: (tabId, location, opts) => {
        if (!pluginRunning || location !== 'documentHeader') return [];
        if (tabId !== activeDocId || opts?.active === false) return [];
        if (tabId === 'doc-2' && !headerVisibleForDoc2) return [];
        return [
          {
            pluginId: 'periodic-notes',
            viewId: 'nav',
            instanceId,
            status: 'running',
            label: '周期导航',
            hasUiTreeProvider: true,
            visible: true,
          } satisfies PluginViewSnapshotForUiTree,
        ];
      },
      getDocumentCodeBlocks: (tabId) => {
        if (!pluginRunning || tabId !== 'doc-1') return [];
        return extractMarkdownCodeBlocks(doc1Content).map(
          (b): PluginCodeBlockInstanceForUiTree => ({
            pluginId: 'charts',
            viewId: 'chart-block',
            instanceId,
            status: 'running',
            fileId: tabId,
            blockIndex: b.blockIndex,
            from: b.from,
            to: b.to,
            language: b.language,
            source: b.source,
            hasUiTreeProvider: true,
          }),
        );
      },
      triggerPluginAction: vi.fn(),
      queryCustomUiTree: async (pluginId, _viewId, context) => {
        if (pluginId === 'periodic-notes') {
          return [{ id: 'nav-prev', kind: 'button', label: `导航-${context?.fileId}-${instanceId}`, actions: [{ name: 'navigate', risk: 'read' }] }];
        }
        return [
          {
            id: 'block-btn',
            kind: 'button',
            label: `${context?.source?.trim()}-${instanceId}`,
            actions: [{ name: 'edit', risk: 'confirm' }],
          },
        ];
      },
      executeCustomUiTreeAction: execSpy,
    });

    const host = new WorkbenchUiTreeHost({
      buildRoot: () => ({
        focusedNodeId: `tab:${activeDocId}`,
        root: {
          id: 'workbench',
          kind: 'app',
          children: [
            { id: 'tab:doc-1', kind: 'document_tab', label: 'doc-1.md', state: { active: activeDocId === 'doc-1', mode: 'wysiwyg' } },
            { id: 'tab:doc-2', kind: 'document_tab', label: 'doc-2.md', state: { active: activeDocId === 'doc-2', mode: 'wysiwyg' } },
          ],
        },
      }),
      executeAction: () => {},
    });
    host.registerProvider(provider);

    // Initial state: 1 header on doc-1 + 2 chart blocks on doc-1
    const q0 = await host.query({ labelContains: 'inst-v1' });
    expect(q0.matches).toHaveLength(3);
    const blockBNodeId = q0.matches.find((m) => m.label === 'title: Block B-inst-v1')!.id;
    const headerDoc1NodeId = q0.matches.find((m) => m.label === '导航-doc-1-inst-v1')!.id;

    // 1. Delete Block B from doc-1 -> Block B subtree disappears immediately & stale ui.act fails
    doc1Content = ['```chart', 'title: Block A', '```'].join('\n');
    const qAfterDelete = await host.query({ labelContains: 'Block B' });
    expect(qAfterDelete.matches).toHaveLength(0);
    const staleBlockAct = await host.act(
      { nodeId: blockBNodeId, action: 'edit' },
      { access: 'write', allowConfirmed: true },
    );
    expect(staleBlockAct.ok).toBe(false);
    expect(staleBlockAct.code).toBe('node_not_found');

    // 2. Switch active document from doc-1 to doc-2 (non-periodic) -> doc-1 header withdraws cleanly
    activeDocId = 'doc-2';
    const qAfterSwitch = await host.query({ hasAction: 'navigate' });
    expect(qAfterSwitch.matches).toHaveLength(0);
    const staleHeaderAct = await host.act(
      { nodeId: headerDoc1NodeId, action: 'navigate' },
      { access: 'read' },
    );
    expect(staleHeaderAct.ok).toBe(false);
    expect(staleHeaderAct.code).toBe('node_not_found');

    // 3. Hot-swap plugin (instanceId v1 -> v2) -> direct call against v1 fails; fresh query mounts v2
    activeDocId = 'doc-1';
    await host.query({ labelContains: 'inst-v1' });
    instanceId = 'inst-v2';
    await expect(provider.executeAction!(headerDoc1NodeId, 'navigate', {})).rejects.toMatchObject({
      code: 'node_not_found',
    });
    const qV2 = await host.query({ labelContains: 'inst-v2' });
    expect(qV2.matches).toHaveLength(2); // 1 header + 1 remaining chart block
    const v2HeaderAct = await host.act(
      { nodeId: qV2.matches.find((m) => m.label === '导航-doc-1-inst-v2')!.id, action: 'navigate' },
      { access: 'read' },
    );
    expect(v2HeaderAct.ok).toBe(true);
    expect(execSpy).toHaveBeenCalledTimes(1);

    // 4. Deactivate plugin -> ALL subtrees withdraw immediately, zero dangling nodes
    pluginRunning = false;
    const qAfterDisable = await host.query({ labelContains: 'inst-v2' });
    expect(qAfterDisable.matches).toHaveLength(0);
    const disabledDocInspect = await host.inspect({ nodeId: 'tab:doc-1', format: 'json', depth: 4 });
    expect(disabledDocInspect.root?.children ?? []).toEqual([]);
  });
});
