// SPDX-License-Identifier: Apache-2.0
import { nativeInvoke } from '@tano.page/workbench/platform/native-bridge';
import {
  GIT_DIFF_PREVIEW_MAX_BYTES,
  type GitDiff,
  type GitLog,
  type GitQueryKind,
  type GitQueryRequest,
  type GitStatus,
  type GitSyncAction,
  type GitSyncNativeState,
} from './types';

export function truncateUtf8(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) {
    return { text, truncated: false };
  }
  return {
    text: new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, maxBytes)),
    truncated: true,
  };
}

export function createGitClient(invoke = nativeInvoke) {
  function queryWorkspaceGit<T>(
    workspaceId: string,
    kind: GitQueryKind,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    return invoke<T>('workspace_git_query', { workspaceId, kind, args });
  }

  async function queryGitStatus(workspaceId: string): Promise<GitStatus> {
    return queryWorkspaceGit<GitStatus>(workspaceId, 'status', {});
  }

  async function queryGitDiff(
    workspaceId: string,
    path: string,
    staged = false,
    maxBytes = GIT_DIFF_PREVIEW_MAX_BYTES,
  ): Promise<GitDiff> {
    const result = await queryWorkspaceGit<GitDiff>(workspaceId, 'diff', { path, staged });
    const { text, truncated } = truncateUtf8(result.patch ?? '', maxBytes);
    return {
      path: result.path,
      staged: Boolean(result.staged),
      patch: text,
      truncated,
    };
  }

  async function queryGitLog(
    workspaceId: string,
    options: { path?: string; limit?: number } = {},
  ): Promise<GitLog> {
    const args: Record<string, unknown> = {};
    if (options.path !== undefined) args.path = options.path;
    if (options.limit !== undefined) args.limit = options.limit;
    return queryWorkspaceGit<GitLog>(workspaceId, 'log', args);
  }

  async function executeGitQueryRequest(
    workspaceId: string,
    request: GitQueryRequest,
    diffMaxBytes = GIT_DIFF_PREVIEW_MAX_BYTES,
  ): Promise<GitStatus | GitDiff | GitLog> {
    if (request.kind === 'status') {
      return queryGitStatus(workspaceId);
    }
    if (request.kind === 'diff') {
      if (typeof request.path !== 'string' || !request.path.trim()) {
        throw new Error('请选择一个文件');
      }
      return queryGitDiff(workspaceId, request.path, Boolean(request.staged), diffMaxBytes);
    }
    if (request.kind === 'log') {
      return queryGitLog(workspaceId, {
        ...(request.path !== undefined ? { path: request.path } : {}),
        ...(request.limit !== undefined ? { limit: request.limit } : {}),
      });
    }
    throw new Error('未知 Git 查询');
  }

  function invokeWorkspaceSync(
    workspaceId: string,
    action: GitSyncAction,
    remote?: string,
  ): Promise<GitSyncNativeState> {
    return invoke<GitSyncNativeState>('workspace_sync', {
      request: {
        workspaceId,
        action,
        ...(remote === undefined ? {} : { remote }),
      },
    });
  }
  return { queryWorkspaceGit, queryGitStatus, queryGitDiff, queryGitLog, executeGitQueryRequest, invokeWorkspaceSync };
}

export const { queryWorkspaceGit, queryGitStatus, queryGitDiff, queryGitLog, executeGitQueryRequest, invokeWorkspaceSync } = createGitClient();
