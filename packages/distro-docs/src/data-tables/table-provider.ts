// SPDX-License-Identifier: Apache-2.0
import type { DataTable } from '@tano.page/protocol';
import { UiTreeError, type UiTreeNode } from '@tano.page/protocol/ui-tree';
import type { UiTreeSubtreeProvider } from '@tano.page/workbench/protocol-registry';

export interface DataTableUiProviderDeps {
  getTableByTabId(tabId: string): DataTable | undefined;
  getActiveViewId?(tabId: string): string | undefined;
  switchView?(tabId: string, viewId: string): void;
}

const VIEW_NODE_MARKER = ':view:';

/**
 * Layer 3 built-in provider: mounts saved views and schema summary under any
 * `table_tab` node on demand, exposing `switch_view` actions for non-active views.
 */
export function createDataTableUiProvider(
  deps: DataTableUiProviderDeps,
): UiTreeSubtreeProvider {
  const viewLookup = new Map<string, { rawTabId: string; viewId: string; viewName: string }>();

  return {
    id: 'core:data-table',
    matchNode: (node) => node.kind === 'table_tab',
    ownsNode: (nodeId) => nodeId.includes(VIEW_NODE_MARKER),
    provideChildren(mountNodeId) {
      const rawTabId = mountNodeId.startsWith('tab:') ? mountNodeId.slice('tab:'.length) : mountNodeId;
      const table = deps.getTableByTabId(rawTabId);
      if (!table) return [];

      const activeViewId = deps.getActiveViewId?.(rawTabId) || table.views[0]?.id || '';
      const children: UiTreeNode[] = [
        {
          id: `${mountNodeId}:schema`,
          kind: 'section',
          label: '表结构概览',
          state: {
            fields: table.fields.length,
            rows: table.rows.length,
            views: table.views.length,
          },
        },
      ];

      for (const view of table.views.slice(0, 30)) {
        const safeViewId = view.id.replace(/[^a-zA-Z0-9._:/-]/g, '_');
        const nodeId = `${mountNodeId}${VIEW_NODE_MARKER}${safeViewId}`;
        const isActive = view.id === activeViewId;
        viewLookup.set(nodeId, { rawTabId, viewId: view.id, viewName: view.name || view.id });
        children.push({
          id: nodeId,
          kind: 'item',
          label: view.name || view.id,
          state: {
            viewId: view.id,
            type: view.type,
            active: isActive,
            filters: view.filters?.length ?? 0,
            sorts: view.sorts?.length ?? 0,
          },
          ...(deps.switchView && !isActive
            ? {
                actions: [
                  {
                    name: 'switch_view',
                    description: `切换到数据表视图「${view.name || view.id}」`,
                    risk: 'reversible',
                  },
                ],
              }
            : {}),
        });
      }

      return children;
    },
    executeAction(nodeId, action) {
      if (action !== 'switch_view' || !deps.switchView) {
        throw new UiTreeError('action_not_supported', `数据表视图节点 ${nodeId} 不支持动作 ${action}`);
      }
      const target = viewLookup.get(nodeId);
      if (!target) {
        throw new UiTreeError('node_not_found', `未找到数据表视图节点：${nodeId}`);
      }
      deps.switchView(target.rawTabId, target.viewId);
      return { message: `已切换至数据表视图「${target.viewName}」` };
    },
  };
}
