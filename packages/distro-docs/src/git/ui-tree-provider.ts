// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import { UiTreeError, type UiTreeNode } from '@tano.page/protocol/ui-tree';
import { useWorkspaceSyncArbitrator } from '@tano.page/workbench/shell/sync-backend';
import type { UiTreeSubtreeProvider } from '@tano.page/workbench/ui-tree/registry';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { useGitStore } from './store';

const GIT_NODE_ID = 'git:workspace';

/**
 * AUTP semantic subtree provider for `tano.git`.
 * Exposes repository & sync state plus high-level actions (`open_panel`, `refresh`,
 * `sync_now`, `show_diff`, `enable_sync!confirm`, `disable_sync!confirm`).
 * Automatically withdrawn when `tano.git` is unloaded.
 */
export function createGitUiTreeProvider(pinia: Pinia): UiTreeSubtreeProvider {
  return {
    id: 'git',
    mountNodeId: 'workbench',
    ownsNode: (nodeId) => nodeId === GIT_NODE_ID,
    provideChildren(): UiTreeNode[] {
      const store = useWorkspaceStore(pinia);
      const git = useGitStore(pinia);
      if (!git.started || !store.workspace || store.isWeb || store.isDemo) return [];

      const canSync = git.canSync;
      const syncEnabled = git.syncState.backend === 'git';
      const actions: NonNullable<UiTreeNode['actions']> = [
        {
          name: 'open_panel',
          description: '打开「Git 与同步」面板',
          risk: 'reversible',
          paramsSchema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              tab: { type: 'string', enum: ['git', 'sync'] },
            },
          },
        },
        {
          name: 'refresh',
          description: '刷新当前工作区 Git 状态与最近提交',
          risk: 'read',
        },
        {
          name: 'show_diff',
          description: '查看指定工作区文件的 Git 差异',
          risk: 'read',
          paramsSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['path'],
            properties: {
              path: { type: 'string' },
              staged: { type: 'boolean' },
            },
          },
        },
      ];

      if (canSync) {
        if (syncEnabled) {
          actions.push(
            {
              name: 'sync_now',
              description: '保存草稿并立即执行一次 Git 同步',
              risk: 'reversible',
            },
            {
              name: 'disable_sync',
              description: '停用当前工作区的 Git 自动同步（保留本地文件与提交历史）',
              risk: 'confirm',
            },
          );
        } else if (git.syncState.backend !== 'cloud') {
          actions.push({
            name: 'enable_sync',
            description: '配置远端地址并启用 Git 自动同步',
            risk: 'confirm',
            paramsSchema: {
              type: 'object',
              additionalProperties: false,
              required: ['remote'],
              properties: {
                remote: { type: 'string' },
              },
            },
          });
        }
      }

      return [
        {
          id: GIT_NODE_ID,
          kind: 'panel',
          label: 'Git 与同步',
          state: {
            branch: git.status.branch,
            detached: git.status.detached,
            changedCount: git.status.entries.length,
            backend: git.syncState.backend,
            syncBusy: git.syncBusy,
            lastSynced: git.syncState.lastSynced,
            conflictsCount: git.syncState.conflicts.length,
            panelOpen: git.panelOpen,
          },
          actions,
        },
      ];
    },
    async executeAction(nodeId, action, args) {
      if (nodeId !== GIT_NODE_ID) {
        throw new UiTreeError('node_not_found', `未找到 Git 节点：${nodeId}`);
      }
      const store = useWorkspaceStore(pinia);
      const git = useGitStore(pinia);
      const arbitrator = useWorkspaceSyncArbitrator(pinia);
      const workspaceId = store.workspace?.id;
      if (!workspaceId || !git.started) {
        throw new UiTreeError('node_not_found', '当前工作区未启用 Git 模块');
      }

      if (action === 'open_panel') {
        const tab = args.tab === 'sync' ? 'sync' : 'git';
        git.openPanel(tab);
        return { message: '已打开「Git 与同步」面板' };
      }
      if (action === 'refresh') {
        const next = await git.refreshInspection(workspaceId);
        return { message: `已刷新 Git 状态，共 ${next.entries.length} 项变更` };
      }
      if (action === 'show_diff') {
        const path = typeof args.path === 'string' ? args.path.trim() : '';
        if (!path) throw new UiTreeError('invalid_args', 'show_diff 缺少有效的 path');
        await git.openDiffForFile(path, Boolean(args.staged));
        return { message: `已打开 ${path} 的 Git 差异` };
      }
      if (action === 'sync_now') {
        const result = await arbitrator.syncNow(workspaceId, 'git');
        return { message: result.message || '已执行 Git 同步' };
      }
      if (action === 'enable_sync') {
        const remote = typeof args.remote === 'string' ? args.remote.trim() : '';
        if (!remote) throw new UiTreeError('invalid_args', 'enable_sync 缺少有效的 remote');
        const result = await arbitrator.enable(workspaceId, 'git', { remote });
        return { message: result.message || '已启用 Git 同步' };
      }
      if (action === 'disable_sync') {
        const result = await arbitrator.disable(workspaceId, 'git');
        return { message: result.message || '已停用 Git 同步' };
      }
      throw new UiTreeError('action_not_supported', `Git 节点不支持动作：${action}`);
    },
  };
}
