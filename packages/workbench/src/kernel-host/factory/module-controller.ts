// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import { ref, type Ref } from 'vue';
import type { DistroModuleEntry } from './distro-manifest-schema';
import type { ListedFactoryModule } from './modules';

const TRUSTED_MODULE_PREFS_KEY = 'tano.distro.trusted-modules.v1';

export interface FactoryModulesController {
  readonly version: Ref<number>;
  list(): readonly ListedFactoryModule[];
  setEnabled(id: string, enabled: boolean): Promise<void>;
  retry?(id: string): Promise<void>;
}

function getStorage(storage?: Pick<Storage, 'getItem' | 'setItem'>): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  if (storage) return storage;
  return typeof localStorage !== 'undefined' ? localStorage : undefined;
}

export function readTrustedModulePreferences(
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): Record<string, boolean> {
  const store = getStorage(storage);
  if (!store) return {};
  try {
    const raw = store.getItem(TRUSTED_MODULE_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'boolean') result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

export function writeTrustedModulePreference(
  id: string,
  enabled: boolean,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): void {
  const store = getStorage(storage);
  if (!store) return;
  const prefs = readTrustedModulePreferences(store);
  prefs[id] = enabled;
  try {
    store.setItem(TRUSTED_MODULE_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota errors on device preference persistence.
  }
}

export function isTrustedDistroModuleEnabled(
  entry: DistroModuleEntry,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): boolean {
  const prefs = readTrustedModulePreferences(storage);
  if (Object.hasOwn(prefs, entry.id)) return prefs[entry.id]!;
  return entry.enabledByDefault ?? true;
}

export function createFactoryModulesController(options: {
  list: () => readonly ListedFactoryModule[];
  load: (id: string) => Promise<void>;
  unload: (id: string) => Promise<void>;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}): FactoryModulesController {
  const version = ref(0);
  return {
    version,
    list: () => {
      void version.value;
      return options.list();
    },
    async setEnabled(id: string, enabled: boolean) {
      if (enabled) {
        await options.load(id);
      } else {
        await options.unload(id);
      }
      writeTrustedModulePreference(id, enabled, options.storage);
      version.value++;
    },
    async retry(id: string) {
      await options.load(id);
      version.value++;
    },
  };
}

const controllers = new WeakMap<Pinia, FactoryModulesController>();
let latestController: FactoryModulesController | undefined;

export function registerFactoryModulesController(
  pinia: Pinia,
  controller: FactoryModulesController,
): () => void {
  controllers.set(pinia, controller);
  latestController = controller;
  return () => {
    if (controllers.get(pinia) === controller) controllers.delete(pinia);
    if (latestController === controller) latestController = undefined;
  };
}

export function resolveFactoryModulesController(
  pinia?: Pinia | null,
): FactoryModulesController | undefined {
  if (pinia) return controllers.get(pinia);
  return latestController;
}
