// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import { ref, type Ref } from 'vue';
import { distroEntryDomain, type DistroManifest, type DistroModuleEntry } from './distro-manifest-schema';
import { composeDistro, DISTRO_OVERLAY_VERSION, type ComposedDistro } from './distro-overlay';
import { describeWorkbenchDistro, type DescribedWorkbenchDistro } from './distro-describe';
import type { ListedFactoryModule } from './modules';
import type { CompositionSession } from '../../composition/session';

const TRUSTED_MODULE_PREFS_KEY = 'tano.distro.trusted-modules.v1';

export function composeUserDistroOverlay(
  base: DistroManifest,
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
): ComposedDistro {
  const prefs = readTrustedModulePreferences(storage);
  const operations = base.modules
    .filter((entry) => distroEntryDomain(entry) === 'trusted' && Object.hasOwn(prefs, entry.id))
    .map(({ id }) => ({ op: 'set' as const, id, patch: { enabledByDefault: prefs[id] } }));
  return composeDistro(
    base,
    operations.length
      ? [
          {
            overlayVersion: DISTRO_OVERLAY_VERSION,
            layer: 'user',
            id: 'profile',
            extends: base.id,
            operations,
          },
        ]
      : [],
  );
}

export interface FactoryModulesController {
  readonly composition?: CompositionSession;
  readonly version: Ref<number>;
  getManifest?(): DistroManifest;
  list(): readonly ListedFactoryModule[];
  setEnabled(id: string, enabled: boolean): Promise<void>;
  retry?(id: string): Promise<void>;
  describe?(): DescribedWorkbenchDistro;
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
  composition?: CompositionSession;
  manifest?: DistroManifest;
  list: () => readonly ListedFactoryModule[];
  load: (id: string) => Promise<void>;
  unload: (id: string) => Promise<void>;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}): FactoryModulesController {
  const version = ref(0);
  const { manifest } = options;
  function describe(base: DistroManifest) {
    void version.value;
    const composition = options.composition;
    const composed = composition?.composed ?? composeUserDistroOverlay(base, options.storage);
    return describeWorkbenchDistro({ ...composed, runtimeModules: options.list(), composition });
  }
  return {
    composition: options.composition,
    version,
    ...(manifest && {
      describe: () => describe(manifest),
      getManifest: () => options.composition?.composed.manifest ?? manifest,
    }),
    list: () => {
      void version.value;
      return options.list();
    },
    async setEnabled(id: string, enabled: boolean) {
      if (options.composition) {
        const { selection } = options.composition;
        await options.composition.save({ ...selection, modules: { ...selection.modules, [id]: enabled } }, '调整模块选择');
        version.value++;
        return;
      }
      if (enabled) {
        await options.load(id);
      } else {
        await options.unload(id);
      }
      writeTrustedModulePreference(id, enabled, options.storage);
      version.value++;
    },
    async retry(id: string) {
      if (options.composition) {
        await options.composition.propose({ enable: [id], disable: [], reason: '重新启用模块' }, false);
      } else await options.load(id);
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
