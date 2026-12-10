// SPDX-License-Identifier: Apache-2.0
import {
  createDeviceSettingsStorage,
  decodeSettingRawValue,
  encodeSettingRawValue,
} from './storage-device';
import type {
  SettingsChangeSource,
  SettingsRegistry,
  SettingsStorageProvider,
} from './types';

export const WORKSPACE_OVERRIDE_STORAGE_PREFIX = 'tano.setting.override.';

export function workspaceOverrideStorageKey(workspaceId: string, key: string): string {
  return `${WORKSPACE_OVERRIDE_STORAGE_PREFIX}${encodeURIComponent(workspaceId)}.${key}`;
}

export interface UserSettingsStorageBundle {
  readonly user: SettingsStorageProvider;
  getWorkspaceOverride(workspaceId: string, key: string): unknown;
  setWorkspaceOverride(workspaceId: string, key: string, value: unknown): void | Promise<void>;
  removeWorkspaceOverride(workspaceId: string, key: string): void | Promise<void>;
  subscribeWorkspaceOverride(
    getWorkspaceId: () => string | null | undefined,
    listener: (keys: string[], source: SettingsChangeSource) => void,
  ): () => void;
}

function resolveDefaultLocalStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/**
 * User-layer storage provider.
 * Currently backed by localStorage (identical to existing behavior) with an
 * injectable `SettingsStorageProvider` seam for future account-level sync.
 */
export function createUserSettingsStorage(options: {
  registry: SettingsRegistry;
  provider?: SettingsStorageProvider;
  storage?: Storage;
  targetWindow?: Window;
}): UserSettingsStorageBundle {
  const storage = options.storage ?? resolveDefaultLocalStorage();
  const targetWindow = options.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
  const user: SettingsStorageProvider =
    options.provider ??
    createDeviceSettingsStorage({
      registry: options.registry,
      storage,
      targetWindow,
      scopes: ['user'],
    });

  return {
    user,

    getWorkspaceOverride(workspaceId: string, key: string): unknown {
      if (!storage || !workspaceId) return undefined;
      const def = options.registry.getDefinition(key);
      if (!def) return undefined;
      let raw: string | null;
      try {
        raw = storage.getItem(workspaceOverrideStorageKey(workspaceId, key));
      } catch {
        return undefined;
      }
      if (raw === null) return undefined;
      return decodeSettingRawValue(def.type, raw, def);
    },

    setWorkspaceOverride(workspaceId: string, key: string, value: unknown): void {
      if (!storage || !workspaceId) return;
      const def = options.registry.getDefinition(key);
      if (!def) return;
      const raw = encodeSettingRawValue(def.type, value, def);
      storage.setItem(workspaceOverrideStorageKey(workspaceId, key), raw);
    },

    removeWorkspaceOverride(workspaceId: string, key: string): void {
      if (!storage || !workspaceId) return;
      storage.removeItem(workspaceOverrideStorageKey(workspaceId, key));
    },

    subscribeWorkspaceOverride(
      getWorkspaceId: () => string | null | undefined,
      listener: (keys: string[], source: SettingsChangeSource) => void,
    ): () => void {
      if (!targetWindow) return () => {};
      const handler = (event: StorageEvent) => {
        if (event.storageArea && storage && event.storageArea !== storage) return;
        const workspaceId = getWorkspaceId();
        if (!workspaceId) return;
        const prefix = `${WORKSPACE_OVERRIDE_STORAGE_PREFIX}${encodeURIComponent(workspaceId)}.`;
        if (event.key === null) {
          const keys = options.registry
            .listDefinitions()
            .filter((d) => d.workspaceOverridable)
            .map((d) => d.key);
          if (keys.length) listener(keys, 'remote-window');
          return;
        }
        if (event.key.startsWith(prefix)) {
          const key = event.key.slice(prefix.length);
          if (options.registry.getDefinition(key)?.workspaceOverridable) {
            listener([key], 'remote-window');
          }
        }
      };
      targetWindow.addEventListener('storage', handler);
      return () => {
        targetWindow.removeEventListener('storage', handler);
      };
    },
  };
}
