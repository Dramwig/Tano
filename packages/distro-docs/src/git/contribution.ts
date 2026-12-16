// SPDX-License-Identifier: Apache-2.0
import type { PluginJson } from '@tano.page/protocol';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { t } from '@tano.page/workbench/i18n/i18n';
import { useTrustedAssistantTools } from '@tano.page/workbench/shell/contributions/assistant-tools';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import {
  useWorkspaceSyncArbitrator,
  type SyncBackendCapability,
} from '@tano.page/workbench/shell/sync-backend';
import { createGitAssistantToolsProvider } from './assistant-tools';
import { executeGitQueryRequest, queryGitDiff, queryGitLog, queryGitStatus } from './client';
import GitModalsHost from './components/GitModalsHost.vue';
import GitStatusTopbarItem from './components/GitStatusTopbarItem.vue';
import { useGitStore } from './store';
import {
  GIT_DIFF_PREVIEW_MAX_BYTES,
  GIT_DIFF_SANDBOX_MAX_BYTES,
  GIT_QUERY_SANDBOX_SCHEMA,
  type GitQueryCapability,
  type GitQueryRequest,
} from './types';
import { createGitUiTreeProvider } from './ui-tree-provider';

function parseGitQueryPayload(payload: PluginJson): GitQueryRequest {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Git 查询参数无效');
  }
  const record = payload as Record<string, unknown>;
  const kind = record.kind;
  if (kind === 'status') {
    return { kind: 'status' };
  }
  if (kind === 'diff') {
    if (typeof record.path !== 'string' || !record.path.trim()) {
      throw new Error('请选择一个文件');
    }
    return {
      kind: 'diff',
      path: record.path,
      staged: Boolean(record.staged),
    };
  }
  if (kind === 'log') {
    return {
      kind: 'log',
      ...(typeof record.path === 'string' ? { path: record.path } : {}),
      ...(typeof record.limit === 'number' ? { limit: record.limit } : {}),
    };
  }
  throw new Error('未知 Git 查询');
}

export const gitContribution: FactoryContributionDefinition = {
  id: 'git',
  provides: ['git.query', 'sync.backend'],
  create: ({ pinia, store, native, mobile }) => {
    if (!native || mobile || store.isWeb || !isFeatureEnabled('desktopGitSync')) return;
    const git = useGitStore(pinia);
    const arbitrator = useWorkspaceSyncArbitrator(pinia);

    return {
      topbarItems: [
        {
          id: 'git-status',
          section: 'trailing',
          component: GitStatusTopbarItem,
          matches: () => Boolean(store.workspace && !store.isWeb && !store.isDemo),
        },
      ],
      regions: [
        {
          id: 'git-modals',
          component: GitModalsHost,
          isModalOpen: () => git.started && git.panelOpen,
        },
      ],
      uiTreeProviders: [
        {
          id: 'git',
          create: () => createGitUiTreeProvider(pinia),
        },
      ],
      commands: [
        {
          id: 'workbench.git.open',
          resolve: () => ({
            id: 'workbench.git.open',
            category: t('工作区'),
            get label() { return t('Git 与同步'); },
            keywords: 'git sync status diff history branch 版本 同步 差异 历史',
            available: git.canInspect && !store.busy,
            run: () => git.openPanel('git'),
          }),
        },
        {
          id: 'workbench.git.sync-settings',
          resolve: () => ({
            id: 'workbench.git.sync-settings',
            category: t('工作区'),
            get label() { return t('打开 Git 同步设置'); },
            keywords: 'git sync settings remote 同步 设置 远端',
            available: git.canSync && !store.busy,
            run: () => git.openPanel('sync'),
          }),
        },
        {
          id: 'workbench.git.sync-now',
          resolve: () => ({
            id: 'workbench.git.sync-now',
            category: t('工作区'),
            get label() { return t('立即同步'); },
            keywords: 'git sync now push pull 立即同步 推送 拉取',
            available: git.canSync && git.syncState.backend === 'git' && !git.syncBusy && !store.busy,
            run: async () => {
              const id = store.workspace?.id;
              if (!id) return;
              await arbitrator.syncNow(id, 'git');
            },
          }),
        },
        {
          id: 'workbench.git.diff-active',
          resolve: () => ({
            id: 'workbench.git.diff-active',
            category: t('工作区'),
            get label() { return t('查看当前文件 Git 差异'); },
            keywords: 'git diff file 差异 对比',
            available: git.canInspect && Boolean(store.active?.path) && !store.busy,
            run: async () => {
              const path = store.active?.path;
              if (!path) return;
              await git.openDiffForFile(path, false);
            },
          }),
        },
        {
          id: 'workbench.git.refresh',
          resolve: () => ({
            id: 'workbench.git.refresh',
            category: t('工作区'),
            get label() { return t('刷新 Git 状态'); },
            keywords: 'git refresh status 刷新 状态',
            available: git.canInspect && !git.inspectionBusy && !store.busy,
            run: async () => {
              await git.refreshInspection();
            },
          }),
        },
      ],
    };
  },
  activate: ({ pinia, store, native, mobile }, moduleCtx) => {
    if (!native || mobile || store.isWeb || !isFeatureEnabled('desktopGitSync')) return;

    const git = useGitStore(pinia);
    const arbitrator = useWorkspaceSyncArbitrator(pinia);
    const assistantTools = useTrustedAssistantTools(pinia);

    const resolveWorkspaceId = (explicitId?: string): string => {
      const id = explicitId ?? store.workspace?.id;
      if (!id || store.isWeb) {
        throw new Error('当前没有可查询的本地桌面工作区');
      }
      return id;
    };

    const gitQueryCapability: GitQueryCapability = {
      status: (workspaceId) => queryGitStatus(resolveWorkspaceId(workspaceId)),
      diff: (path, staged = false, workspaceId) =>
        queryGitDiff(resolveWorkspaceId(workspaceId), path, staged, GIT_DIFF_PREVIEW_MAX_BYTES),
      log: (options, workspaceId) => queryGitLog(resolveWorkspaceId(workspaceId), options),
      async query(request, workspaceId) {
        const result = await executeGitQueryRequest(
          resolveWorkspaceId(workspaceId),
          request,
          GIT_DIFF_PREVIEW_MAX_BYTES,
        );
        return result as unknown as PluginJson;
      },
    };

    const syncBackendCapability: SyncBackendCapability = {
      id: 'git',
      label: 'Git',
      isAvailable: (workspaceId) =>
        git.started &&
        !store.isWeb &&
        !store.isDemo &&
        store.workspace?.id === workspaceId &&
        store.workspace?.remote?.kind !== 'ssh',
      status: (workspaceId) => git.refreshSyncStatus(workspaceId),
      enable: (workspaceId, config) => {
        const remote = typeof config?.remote === 'string' ? config.remote : '';
        if (!remote.trim()) {
          return Promise.reject(new Error('请填写远端地址'));
        }
        return git.enableSync(remote, workspaceId);
      },
      disable: (workspaceId) => git.disableSync(workspaceId),
      syncNow: (workspaceId) => git.syncNow(workspaceId),
      async conflicts(workspaceId) {
        const snapshot = await git.refreshSyncStatus(workspaceId);
        return snapshot.conflicts;
      },
      openPanel: (_workspaceId, tab) => {
        git.openPanel(tab ?? 'git');
      },
    };

    // Provide `git.query` (explicitly exposed to sandboxed modules via CapabilityBridge)
    moduleCtx?.provide('git.query', gitQueryCapability, {
      sandbox: {
        enabled: true,
        approvalSummary: '只读查询当前工作区 Git 状态、单文件差异与提交历史（不修改工作区或索引）',
        parameters: GIT_QUERY_SANDBOX_SCHEMA,
        invoke: async (payload) => {
          const request = parseGitQueryPayload(payload);
          const id = resolveWorkspaceId();
          const result = await executeGitQueryRequest(id, request, GIT_DIFF_SANDBOX_MAX_BYTES);
          return result as unknown as PluginJson;
        },
      },
    });

    // Provide `sync.backend` (trusted-only: NEVER exposed to sandboxed modules)
    moduleCtx?.provide('sync.backend', syncBackendCapability);

    const unregisterSyncBackend = arbitrator.register(syncBackendCapability);
    const unregisterAssistantTools = assistantTools.register(createGitAssistantToolsProvider(pinia));

    git.start();

    return () => {
      unregisterAssistantTools();
      unregisterSyncBackend();
      git.dispose();
    };
  },
};
