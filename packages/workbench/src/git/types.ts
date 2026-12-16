// SPDX-License-Identifier: Apache-2.0
import type { PluginJson } from '@tano.page/protocol';

export interface GitEntry {
  path: string;
  index: string;
  worktree: string;
  originalPath: string | null;
}

export interface GitStatus {
  branch: string | null;
  detached: boolean;
  entries: GitEntry[];
}

export interface GitDiff {
  path: string;
  staged: boolean;
  patch: string;
  truncated?: boolean;
}

export interface GitCommit {
  id: string;
  shortId: string;
  author: string;
  date: string;
  subject: string;
}

export interface GitLog {
  path: string | null;
  commits: GitCommit[];
}

export interface GitSyncNativeState {
  backend: 'git' | 'cloud' | null;
  lastSynced: number | null;
  message: string;
  conflicts: string[];
}

export type GitSyncAction = 'status' | 'configure' | 'run' | 'disable' | 'claimCloud' | 'releaseCloud';

export type GitQueryKind = 'status' | 'diff' | 'log';

export type GitQueryRequest =
  | { kind: 'status' }
  | { kind: 'diff'; path: string; staged?: boolean }
  | { kind: 'log'; path?: string; limit?: number };

export interface GitQueryCapability {
  status(workspaceId?: string): Promise<GitStatus>;
  diff(path: string, staged?: boolean, workspaceId?: string): Promise<GitDiff>;
  log(options?: { path?: string; limit?: number }, workspaceId?: string): Promise<GitLog>;
  query(request: GitQueryRequest, workspaceId?: string): Promise<PluginJson>;
}

/**
 * JSON Schema validating payloads passed to the sandbox-exposed `git.query` capability.
 */
export const GIT_QUERY_SANDBOX_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['kind'],
  properties: {
    kind: {
      type: 'string',
      enum: ['status', 'diff', 'log'],
    },
    path: {
      type: 'string',
    },
    staged: {
      type: 'boolean',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 100,
    },
  },
};

export const GIT_SYNC_EVENT = 'tano:workspace-sync';
export const GIT_POLL_INTERVAL_MS = 30_000;
export const GIT_DIFF_PREVIEW_MAX_BYTES = 48 * 1024;
/** Keeps sandbox JSON responses safely under the 64 KiB CapabilityBridge payload ceiling. */
export const GIT_DIFF_SANDBOX_MAX_BYTES = 40 * 1024;
