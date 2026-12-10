// SPDX-License-Identifier: Apache-2.0
import type { SettingsPageContext } from '../../runtime';
import type { SettingsStorageProvider } from './types';

export interface WorkspaceSettingsAccess {
  getWorkspace(): SettingsPageContext['workspace'];
  getMode?(): SettingsPageContext['mode'];
  /** Optional custom write guard error message (e.g. capability saving / rules disabled) */
  getWriteDisabledReason?(): string | undefined;
}

export class WorkspaceSettingsPermissionError extends Error {
  readonly code = 'settings_forbidden';
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceSettingsPermissionError';
  }
}

/**
 * Single source of truth for whether the current host context may write workspace-scoped settings.
 * In `web` mode, `canManageSettings` must be explicitly `true`; in `local`/`demo` mode, `undefined` defaults to writable.
 */
export function canManageWorkspaceSettings(
  context: Pick<SettingsPageContext, 'mode' | 'workspace'>,
): boolean {
  const { workspace, mode } = context;
  if (!workspace || workspace.readOnly) return false;
  return workspace.canManageSettings ?? mode !== 'web';
}

export function workspaceSettingsWriteDisabledReason(
  context: Pick<SettingsPageContext, 'mode' | 'workspace'>,
): string | undefined {
  if (!context.workspace) return '尚未打开工作区';
  if (context.workspace.readOnly) return '当前工作区为只读状态，无法修改共享设置。';
  if (!(context.workspace.canManageSettings ?? context.mode !== 'web')) {
    return '当前账号没有修改此工作区设置的权限。';
  }
  return undefined;
}

export function assertWorkspaceSettingsWritable(access: WorkspaceSettingsAccess, key: string): void {
  const workspace = access.getWorkspace();
  const mode = access.getMode?.() ?? 'local';
  if (!workspace) {
    throw new WorkspaceSettingsPermissionError(
      `Cannot write workspace setting "${key}": no workspace is currently open.`,
    );
  }
  if (workspace.readOnly) {
    throw new WorkspaceSettingsPermissionError(
      `Cannot write workspace setting "${key}": workspace is read-only.`,
    );
  }
  if (!canManageWorkspaceSettings({ workspace, mode })) {
    throw new WorkspaceSettingsPermissionError(
      `Cannot write workspace setting "${key}": insufficient permissions to manage workspace settings.`,
    );
  }
  const customReason = access.getWriteDisabledReason?.();
  if (customReason) {
    throw new WorkspaceSettingsPermissionError(customReason);
  }
}

/**
 * Workspace-layer storage guard.
 * Workspace-scoped settings must provide a persistent `backing` adapter (or an explicit `store` in tests);
 * silent ephemeral in-memory storage is intentionally disallowed to prevent data loss on reload.
 */
export function createWorkspaceSettingsStorage(options: {
  access: WorkspaceSettingsAccess;
  store?: Map<string, unknown>;
}): SettingsStorageProvider {
  const store = options.store;

  function scopedKey(key: string): string | null {
    const ws = options.access.getWorkspace();
    return ws ? `${ws.id}:${key}` : null;
  }

  return {
    get(key: string): unknown {
      if (!store) return undefined;
      const fullKey = scopedKey(key);
      if (!fullKey) return undefined;
      return store.get(fullKey);
    },
    set(key: string, value: unknown): void {
      assertWorkspaceSettingsWritable(options.access, key);
      if (!store) {
        throw new Error(
          `Workspace setting "${key}" has no persistent backing adapter and cannot be stored in memory.`,
        );
      }
      const fullKey = scopedKey(key)!;
      store.set(fullKey, value);
    },
    remove(key: string): void {
      assertWorkspaceSettingsWritable(options.access, key);
      if (!store) {
        throw new Error(
          `Workspace setting "${key}" has no persistent backing adapter and cannot be reset in memory.`,
        );
      }
      const fullKey = scopedKey(key)!;
      store.delete(fullKey);
    },
  };
}
