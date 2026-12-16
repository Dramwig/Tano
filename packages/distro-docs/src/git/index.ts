// SPDX-License-Identifier: Apache-2.0
export { gitContribution } from './contribution';
export { useGitStore } from './store';
export {
  buildGitAssistantTools,
  createGitAssistantToolsProvider,
  GIT_EXTENSION_NAMESPACE,
  GIT_SYNC_NOW_ACTION,
  GIT_TOOL_NAMES,
} from './assistant-tools';
export {
  executeGitQueryRequest,
  invokeWorkspaceSync,
  queryGitDiff,
  queryGitLog,
  queryGitStatus,
  queryWorkspaceGit,
  truncateUtf8,
} from './client';
export { createGitUiTreeProvider } from './ui-tree-provider';
export {
  GIT_DIFF_PREVIEW_MAX_BYTES,
  GIT_DIFF_SANDBOX_MAX_BYTES,
  GIT_POLL_INTERVAL_MS,
  GIT_QUERY_SANDBOX_SCHEMA,
  GIT_SYNC_EVENT,
  type GitCommit,
  type GitDiff,
  type GitEntry,
  type GitLog,
  type GitQueryCapability,
  type GitQueryKind,
  type GitQueryRequest,
  type GitStatus,
  type GitSyncAction,
  type GitSyncNativeState,
} from './types';
