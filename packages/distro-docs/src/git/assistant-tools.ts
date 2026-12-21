// SPDX-License-Identifier: Apache-2.0
import type { AssistantProposal, AssistantRequest } from '@tano.page/protocol';
import type { Pinia } from 'pinia';
import type { TrustedAssistantToolsProvider } from '@tano.page/workbench/shell/contributions/assistant-tools';
import { useWorkspaceSyncArbitrator } from '@tano.page/workbench/shell/sync-backend';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { createGitClient } from './client';
import { useGitStore } from './store';
import { GIT_DIFF_PREVIEW_MAX_BYTES } from './types';

export const GIT_EXTENSION_NAMESPACE = 'tano.git';
export const GIT_SYNC_NOW_ACTION = 'git_sync_now';

export const GIT_TOOL_NAMES = new Set([
  'git_status',
  'git_diff',
  'git_log',
  'git_sync_now',
]);

const TOOL_LABELS: Record<string, string> = {
  git_status: '查看 Git 状态',
  git_diff: '查看 Git 文件差异',
  git_log: '查看 Git 提交历史',
  git_sync_now: '立即同步 Git 工作区',
};

export function buildGitAssistantTools(options: {
  includeWrite: boolean;
}): NonNullable<AssistantRequest['tools']> {
  const tools: NonNullable<AssistantRequest['tools']> = [
    {
      type: 'function',
      function: {
        name: 'git_status',
        description:
          '只读查询当前桌面工作区的 Git 分支、暂存区与工作区变更文件列表，以及当前 Git 同步状态与冲突列表。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {},
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'git_diff',
        description:
          '只读查看工作区内单个已跟踪文件的 Git 统一差异（默认工作区差异，可传 staged: true 查看暂存区差异）。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['path'],
          properties: {
            path: { type: 'string', description: '相对于工作区根目录的文件路径，如 notes/todo.md' },
            staged: { type: 'boolean', description: '是否查看暂存区差异（默认 false）' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'git_log',
        description:
          '只读查询当前工作区或指定文件的最近 Git 提交历史（默认 30 条，最多 100 条）。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', description: '可选：仅查询指定文件的提交历史' },
            limit: { type: 'integer', minimum: 1, maximum: 100, description: '返回条数（1–100，默认 30）' },
          },
        },
      },
    },
  ];

  if (options.includeWrite) {
    tools.push({
      type: 'function',
      function: {
        name: 'git_sync_now',
        description:
          '生成立即同步 Git 工作区的写操作提案；经用户确认后保存草稿、提交本地变更、拉取合并远端并推送。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            reason: { type: 'string', description: '可选：说明发起本次同步的原因' },
          },
        },
      },
    });
  }

  return tools;
}

export function createGitAssistantToolsProvider(pinia: Pinia, client = createGitClient()): TrustedAssistantToolsProvider {
  // A retained provider must never dispatch through its successor.
  const git = useGitStore(pinia);
  const { queryGitDiff, queryGitLog, queryGitStatus } = client;
  return {
    id: 'git',
    namespace: GIT_EXTENSION_NAMESPACE,
    summary: 'Git 与同步：只读查询 Git 状态/差异/提交历史，或发起需确认的立即同步提案',
    listTools({ workspaceReadOnly, inline, background }) {
      if (inline || background) return [];
      if (!git.canInspect) return [];
      return buildGitAssistantTools({
        includeWrite: !workspaceReadOnly && git.canSync,
      });
    },
    toolLabel(name) {
      return TOOL_LABELS[name];
    },
    async executeTool(name, args, context) {
      context.signal.throwIfAborted();
      if (!git.canInspect) {
        throw new Error('当前工作区不支持本机 Git 查询或 tano.git 模块未启用');
      }

      if (name === 'git_status') {
        if (Object.keys(args).length > 0) {
          throw new Error('git_status 不接受参数');
        }
        const status = await queryGitStatus(context.workspaceId);
        return {
          kind: 'result',
          data: {
            ...status,
            sync: git.toSyncBackendStatus(),
          },
        };
      }

      if (name === 'git_diff') {
        const path = typeof args.path === 'string' ? args.path.trim() : '';
        if (!path) throw new Error('git_diff 缺少有效的 path');
        if (args.staged !== undefined && typeof args.staged !== 'boolean') {
          throw new Error('git_diff 的 staged 必须为布尔值');
        }
        const diff = await queryGitDiff(
          context.workspaceId,
          path,
          Boolean(args.staged),
          GIT_DIFF_PREVIEW_MAX_BYTES,
        );
        return { kind: 'result', data: diff };
      }

      if (name === 'git_log') {
        let path: string | undefined;
        if (args.path !== undefined) {
          if (typeof args.path !== 'string' || !args.path.trim()) {
            throw new Error('git_log 的 path 必须为非空字符串');
          }
          path = args.path.trim();
        }
        let limit = 30;
        if (args.limit !== undefined) {
          if (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100) {
            throw new Error('git_log 的 limit 必须为 1 至 100 的整数');
          }
          limit = args.limit;
        }
        const log = await queryGitLog(context.workspaceId, { ...(path ? { path } : {}), limit });
        return { kind: 'result', data: log };
      }

      if (name === 'git_sync_now') {
        if (context.readOnly) {
          throw new Error('当前处于只读模式，禁止执行 Git 同步');
        }
        if (!git.canSync) {
          throw new Error('当前工作区不支持本地 Git 自动同步');
        }
        const reason =
          typeof args.reason === 'string' && args.reason.trim()
            ? args.reason.trim()
            : '保存未保存草稿并立即与 Git 远端同步当前工作区';
        const currentStatus = git.toSyncBackendStatus();
        const proposal: AssistantProposal = {
          id: crypto.randomUUID(),
          runId: context.runId,
          workspaceId: context.workspaceId,
          kind: 'extension',
          path: 'git://sync-now',
          base: JSON.stringify(currentStatus, null, 2),
          content: JSON.stringify({ workspaceId: context.workspaceId, action: 'run' }, null, 2),
          reason,
          status: 'ready',
          extensionAction: {
            namespace: GIT_EXTENSION_NAMESPACE,
            action: GIT_SYNC_NOW_ACTION,
            label: '立即同步 Git 工作区',
            effect: 'write',
            payload: { workspaceId: context.workspaceId },
          },
        };
        return { kind: 'proposal', proposal };
      }

      throw new Error(`未知 Git 工具：${name}`);
    },
    async applyProposal(action, payload) {
      if (action !== GIT_SYNC_NOW_ACTION) {
        throw new Error(`不支持的 Git 提案动作：${action}`);
      }
      const store = useWorkspaceStore(pinia);
      const arbitrator = useWorkspaceSyncArbitrator(pinia);
      if (!git.started || !git.canSync) {
        throw new Error('tano.git 模块未启用或当前工作区不支持 Git 同步');
      }
      const requestedId =
        payload && typeof payload === 'object' && typeof (payload as { workspaceId?: unknown }).workspaceId === 'string'
          ? (payload as { workspaceId: string }).workspaceId
          : store.workspace?.id;
      if (!requestedId || requestedId !== store.workspace?.id) {
        throw new Error('所属工作区已切换，已取消同步提案');
      }
      const before = JSON.stringify(git.toSyncBackendStatus(), null, 2);
      const result = await arbitrator.syncNow(requestedId, 'git');
      const after = JSON.stringify(result, null, 2);
      return {
        before,
        after,
        hash: String(result.lastSynced ?? ''),
        fileId: 'git://sync-now',
      };
    },
  };
}
