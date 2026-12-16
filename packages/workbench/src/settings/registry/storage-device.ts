// SPDX-License-Identifier: Apache-2.0
import type { SettingType } from '@tano.page/protocol';
import type {
  SettingsChangeSource,
  SettingsRegistry,
  SettingsStorageProvider,
  TrustedSettingDefinition,
} from './types';

export const DEFAULT_SETTING_STORAGE_PREFIX = 'tano.setting.';

export function defaultStorageKeyFor(key: string): string {
  return `${DEFAULT_SETTING_STORAGE_PREFIX}${key}`;
}

export function storageKeyForDefinition(def: Pick<TrustedSettingDefinition, 'key' | 'storage'>): string {
  return def.storage?.legacyKey ?? defaultStorageKeyFor(def.key);
}

export function encodeSettingRawValue(
  type: SettingType,
  value: unknown,
  def?: Pick<TrustedSettingDefinition, 'storage'>,
): string {
  if (def?.storage?.codec) {
    return def.storage.codec.encode(value);
  }
  switch (type) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      return String(value);
    case 'string':
    case 'text':
    case 'select':
    case 'color':
      return String(value);
    case 'string-list':
    case 'custom':
    default:
      return JSON.stringify(value);
  }
}

export function decodeSettingRawValue(
  type: SettingType,
  raw: string,
  def?: Pick<TrustedSettingDefinition, 'storage'>,
): unknown {
  if (def?.storage?.codec) {
    try {
      return def.storage.codec.decode(raw);
    } catch {
      return undefined;
    }
  }
  switch (type) {
    case 'boolean':
      if (raw === 'true') return true;
      if (raw === 'false') return false;
      return undefined;
    case 'number': {
      if (raw.trim() === '') return undefined;
      const num = Number(raw);
      return Number.isFinite(num) ? num : undefined;
    }
    case 'string':
    case 'text':
    case 'select':
    case 'color':
      return raw;
    case 'string-list':
    case 'custom':
    default:
      try {
        return JSON.parse(raw);
      } catch {
        return undefined;
      }
  }
}

function resolveDefaultLocalStorage(): Storage | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function createDeviceSettingsStorage(options: {
  registry: SettingsRegistry;
  storage?: Storage;
  targetWindow?: Window;
  scopes?: readonly ('device' | 'user')[];
}): SettingsStorageProvider {
  const storage = options.storage ?? resolveDefaultLocalStorage();
  const targetWindow = options.targetWindow ?? (typeof window !== 'undefined' ? window : undefined);
  const allowedScopes = new Set(options.scopes ?? ['device']);

  function resolveDef(key: string): TrustedSettingDefinition | undefined {
    return options.registry.getDefinition(key);
  }

  return {
    get(key: string): unknown {
      if (!storage) return undefined;
      const def = resolveDef(key);
      const storageKey = def ? storageKeyForDefinition(def) : defaultStorageKeyFor(key);
      let raw: string | null;
      try {
        raw = storage.getItem(storageKey);
      } catch {
        return undefined;
      }
      if (raw === null) return undefined;
      if (!def) {
        try {
          return JSON.parse(raw);
        } catch {
          return raw;
        }
      }
      return decodeSettingRawValue(def.type, raw, def);
    },

    set(key: string, value: unknown): void {
      if (!storage) return;
      const def = resolveDef(key);
      const storageKey = def ? storageKeyForDefinition(def) : defaultStorageKeyFor(key);
      const raw = def ? encodeSettingRawValue(def.type, value, def) : JSON.stringify(value);
      storage.setItem(storageKey, raw);
    },

    remove(key: string): void {
      if (!storage) return;
      const def = resolveDef(key);
      const storageKey = def ? storageKeyForDefinition(def) : defaultStorageKeyFor(key);
      storage.removeItem(storageKey);
    },

    subscribe(listener: (keys: string[], source: SettingsChangeSource) => void): () => void {
      if (!targetWindow) return () => {};
      const handler = (event: StorageEvent) => {
        if (event.storageArea && storage && event.storageArea !== storage) return;
        const defs = options.registry.listDefinitions().filter((d) => allowedScopes.has(d.scope as 'device' | 'user'));
        if (event.key === null) {
          const allKeys = defs.map((d) => d.key);
          if (allKeys.length) listener(allKeys, 'remote-window');
          return;
        }
        const matched = defs
          .filter((d) => storageKeyForDefinition(d) === event.key)
          .map((d) => d.key);
        if (matched.length) {
          listener(matched, 'remote-window');
        }
      };
      targetWindow.addEventListener('storage', handler);
      return () => {
        targetWindow.removeEventListener('storage', handler);
      };
    },
  };
}
