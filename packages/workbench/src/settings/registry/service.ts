// SPDX-License-Identifier: Apache-2.0
import { getCurrentScope, onScopeDispose, readonly, ref, type Ref } from 'vue';
import { validateSettingValue } from '@tano.page/protocol';
import type { SettingsPageContext } from '../../runtime';
import { createDeviceSettingsStorage } from './storage-device';
import { createUserSettingsStorage, type UserSettingsStorageBundle } from './storage-user';
import {
  assertWorkspaceSettingsWritable,
  createWorkspaceSettingsStorage,
  type WorkspaceSettingsAccess,
} from './storage-workspace';
import type {
  SettingInspection,
  SettingsChangeEvent,
  SettingsChangeSource,
  SettingsRegistry,
  SettingsService,
  SettingsStorageProvider,
  SettingWriteTarget,
  TrustedSettingDefinition,
} from './types';

export interface CreateSettingsServiceOptions {
  registry: SettingsRegistry;
  deviceStorage?: SettingsStorageProvider;
  userStorage?: UserSettingsStorageBundle;
  workspaceStorage?: SettingsStorageProvider;
  workspaceAccess?: WorkspaceSettingsAccess;
  storage?: Storage;
  targetWindow?: Window;
}

function resolveOptionsForValidation(def: TrustedSettingDefinition) {
  if (def.type === 'select' && def.getOptions) {
    return { ...def, options: def.getOptions() };
  }
  return def;
}

function sanitizeStoredValue(def: TrustedSettingDefinition, candidate: unknown): unknown {
  if (candidate === undefined) return undefined;
  const result = validateSettingValue(resolveOptionsForValidation(def), candidate);
  return result.ok ? result.value : undefined;
}

export function createSettingsService(options: CreateSettingsServiceOptions): SettingsService {
  const { registry } = options;
  const workspaceAccess: WorkspaceSettingsAccess = options.workspaceAccess ?? {
    getWorkspace: () => null as SettingsPageContext['workspace'],
    getMode: () => 'local',
  };

  const deviceStorage =
    options.deviceStorage ??
    createDeviceSettingsStorage({
      registry,
      storage: options.storage,
      targetWindow: options.targetWindow,
      scopes: ['device'],
    });

  const userStorage =
    options.userStorage ??
    createUserSettingsStorage({
      registry,
      storage: options.storage,
      targetWindow: options.targetWindow,
    });

  const workspaceStorage =
    options.workspaceStorage ??
    createWorkspaceSettingsStorage({
      access: workspaceAccess,
    });

  const listeners = new Set<(event: SettingsChangeEvent) => void>();
  const backingDisposers = new Map<string, () => void>();
  const cleanups: (() => void)[] = [];

  function emitChange(keys: string[], source: SettingsChangeSource) {
    if (!keys.length) return;
    const unique = [...new Set(keys)];
    const event: SettingsChangeEvent = { keys: unique, source };
    for (const listener of [...listeners]) {
      listener(event);
    }
  }

  function syncBackingSubscriptions() {
    const activeKeys = new Set<string>();
    for (const def of registry.listDefinitions()) {
      if (!def.backing?.subscribe) continue;
      activeKeys.add(def.key);
      if (!backingDisposers.has(def.key)) {
        const dispose = def.backing.subscribe(() => {
          emitChange([def.key], 'local');
        });
        backingDisposers.set(def.key, dispose);
      }
    }
    for (const [key, dispose] of [...backingDisposers.entries()]) {
      if (!activeKeys.has(key)) {
        dispose();
        backingDisposers.delete(key);
      }
    }
  }

  syncBackingSubscriptions();
  cleanups.push(registry.onDidChange(syncBackingSubscriptions));

  if (deviceStorage.subscribe) {
    cleanups.push(deviceStorage.subscribe((keys, source) => emitChange(keys, source)));
  }
  if (userStorage.user.subscribe) {
    cleanups.push(userStorage.user.subscribe((keys, source) => emitChange(keys, source)));
  }
  cleanups.push(
    userStorage.subscribeWorkspaceOverride(
      () => workspaceAccess.getWorkspace()?.id,
      (keys, source) => emitChange(keys, source),
    ),
  );
  if (workspaceStorage.subscribe) {
    cleanups.push(workspaceStorage.subscribe((keys, source) => emitChange(keys, source)));
  }

  function requireDefinition(key: string): TrustedSettingDefinition {
    const def = registry.getDefinition(key);
    if (!def) {
      throw new Error(`Unknown setting key: "${key}".`);
    }
    return def;
  }

  function resolveTarget(
    def: TrustedSettingDefinition,
    explicitTarget?: SettingWriteTarget,
  ): SettingWriteTarget {
    if (!explicitTarget) return def.scope;
    if (explicitTarget === 'workspaceOverride') {
      if (!def.workspaceOverridable || def.scope !== 'user') {
        throw new Error(`Setting "${def.key}" does not support workspaceOverride.`);
      }
      return 'workspaceOverride';
    }
    if (explicitTarget !== def.scope) {
      throw new Error(
        `Setting "${def.key}" has scope "${def.scope}" and cannot be written to target "${explicitTarget}".`,
      );
    }
    return explicitTarget;
  }

  function inspect(key: string): SettingInspection {
    const def = requireDefinition(key);
    const result: SettingInspection = {
      default: def.default,
      effectiveFrom: 'default',
    };

    if (def.backing) {
      if (def.scope === 'user' && def.workspaceOverridable && def.backing.isOverridden?.()) {
        const overrideVal = sanitizeStoredValue(
          def,
          def.backing.getOverride ? def.backing.getOverride() : def.backing.get(),
        );
        if (overrideVal !== undefined) {
          result.workspaceOverride = overrideVal;
          result.effectiveFrom = 'workspaceOverride';
        }
      }
      const rawVal = sanitizeStoredValue(def, def.backing.get());
      if (rawVal !== undefined) {
        if (def.scope === 'device') {
          result.device = rawVal;
          result.effectiveFrom = 'device';
        } else if (def.scope === 'workspace') {
          result.workspace = rawVal;
          result.effectiveFrom = 'workspace';
        } else {
          result.user = rawVal;
          if (result.effectiveFrom === 'default') {
            result.effectiveFrom = 'user';
          }
        }
      }
      return result;
    }

    if (def.scope === 'device') {
      const deviceVal = sanitizeStoredValue(def, deviceStorage.get(key));
      if (deviceVal !== undefined) {
        result.device = deviceVal;
        result.effectiveFrom = 'device';
      }
      return result;
    }

    if (def.scope === 'workspace') {
      const wsVal = sanitizeStoredValue(def, workspaceStorage.get(key));
      if (wsVal !== undefined) {
        result.workspace = wsVal;
        result.effectiveFrom = 'workspace';
      }
      return result;
    }

    // scope === 'user'
    const userVal = sanitizeStoredValue(def, userStorage.user.get(key));
    if (userVal !== undefined) {
      result.user = userVal;
      result.effectiveFrom = 'user';
    }

    if (def.workspaceOverridable) {
      const workspaceId = workspaceAccess.getWorkspace()?.id;
      if (workspaceId) {
        const overrideVal = sanitizeStoredValue(
          def,
          userStorage.getWorkspaceOverride(workspaceId, key),
        );
        if (overrideVal !== undefined) {
          result.workspaceOverride = overrideVal;
          result.effectiveFrom = 'workspaceOverride';
        }
      }
    }

    return result;
  }

  function get<T = unknown>(key: string): T {
    const info = inspect(key);
    switch (info.effectiveFrom) {
      case 'workspaceOverride':
        return info.workspaceOverride as T;
      case 'user':
        return info.user as T;
      case 'workspace':
        return info.workspace as T;
      case 'device':
        return info.device as T;
      default:
        return info.default as T;
    }
  }

  async function set(
    key: string,
    value: unknown,
    explicitTarget?: SettingWriteTarget,
  ): Promise<void> {
    const def = requireDefinition(key);
    const target = resolveTarget(def, explicitTarget);

    const validation = validateSettingValue(resolveOptionsForValidation(def), value);
    if (!validation.ok) {
      throw new Error(validation.error);
    }
    const normalized = validation.value;

    if (target === 'workspace') {
      assertWorkspaceSettingsWritable(workspaceAccess, key);
    }

    if (def.backing) {
      if (target === 'workspaceOverride') {
        if (!workspaceAccess.getWorkspace()?.id) {
          throw new Error(`Cannot set workspaceOverride for "${key}" without an active workspace.`);
        }
        if (def.backing.setOverride) {
          await def.backing.setOverride(normalized);
        } else {
          await def.backing.set(normalized);
        }
      } else {
        await def.backing.set(normalized);
      }
      emitChange([key], 'local');
      return;
    }

    if (target === 'device') {
      await deviceStorage.set(key, normalized);
    } else if (target === 'workspace') {
      await workspaceStorage.set(key, normalized);
    } else if (target === 'workspaceOverride') {
      const workspaceId = workspaceAccess.getWorkspace()?.id;
      if (!workspaceId) {
        throw new Error(`Cannot set workspaceOverride for "${key}" without an active workspace.`);
      }
      await userStorage.setWorkspaceOverride(workspaceId, key, normalized);
    } else {
      await userStorage.user.set(key, normalized);
    }

    emitChange([key], 'local');
  }

  async function reset(key: string, explicitTarget?: SettingWriteTarget): Promise<void> {
    const def = requireDefinition(key);
    const target = resolveTarget(def, explicitTarget);

    if (target === 'workspace') {
      assertWorkspaceSettingsWritable(workspaceAccess, key);
    }

    if (def.backing) {
      if (target === 'workspaceOverride') {
        if (def.backing.resetOverride) {
          await def.backing.resetOverride();
        }
      } else if (def.backing.reset) {
        await def.backing.reset();
      } else if (def.default !== undefined) {
        await def.backing.set(def.default);
      }
      emitChange([key], 'local');
      return;
    }

    if (target === 'device') {
      await deviceStorage.remove(key);
    } else if (target === 'workspace') {
      await workspaceStorage.remove(key);
    } else if (target === 'workspaceOverride') {
      const workspaceId = workspaceAccess.getWorkspace()?.id;
      if (workspaceId) {
        await userStorage.removeWorkspaceOverride(workspaceId, key);
      }
    } else {
      await userStorage.user.remove(key);
    }

    emitChange([key], 'local');
  }

  function onDidChange(listener: (event: SettingsChangeEvent) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function settingRef<T = unknown>(key: string): Readonly<Ref<T>> {
    const state = ref(get<T>(key)) as Ref<T>;
    let disposed = false;
    const rawUnsubscribe = onDidChange((event) => {
      if (event.keys.includes(key)) {
        state.value = get<T>(key);
      }
    });
    const unsubscribe = () => {
      if (disposed) return;
      disposed = true;
      rawUnsubscribe();
      const idx = cleanups.indexOf(unsubscribe);
      if (idx >= 0) cleanups.splice(idx, 1);
    };
    cleanups.push(unsubscribe);
    if (getCurrentScope()) {
      onScopeDispose(unsubscribe);
    }
    return readonly(state) as Readonly<Ref<T>>;
  }

  function notifyExternalChange(keys: string[], source: SettingsChangeSource) {
    emitChange(keys, source);
  }

  function dispose() {
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
    for (const disposeBacking of backingDisposers.values()) {
      disposeBacking();
    }
    backingDisposers.clear();
    listeners.clear();
  }

  return {
    registry,
    get,
    inspect,
    set,
    reset,
    onDidChange,
    ref: settingRef,
    notifyExternalChange,
    dispose,
  };
}
