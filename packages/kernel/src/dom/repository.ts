// SPDX-License-Identifier: Apache-2.0
import { MODULE_HISTORY_LIMIT, parseSandboxPackage, type BootGuardStore, type ModuleStore, type ModuleVersion } from '../index.js';

const DEFAULT_MODULES_KEY = 'tano.kernel.modules.v1';
const DEFAULT_BOOT_KEY = 'tano.kernel.boot.v1';
const FACTORY_DEFAULTS = '$factoryDefaults';
const DISABLED = '$disabledSeeds';
const moduleId = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;

export interface KernelRepositoryOptions {
  /** Override the storage key used for module history (defaults to ABI 1 key `tano.kernel.modules.v1`). */
  modulesKey?: string;
  /** Override the storage key used for pending boot guards (defaults to ABI 1 key `tano.kernel.boot.v1`). */
  bootKey?: string;
}

export function createKernelRepository(
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
  options: KernelRepositoryOptions = {},
): { moduleStore: ModuleStore; bootGuard: BootGuardStore } {
  const modulesKey = options.modulesKey || DEFAULT_MODULES_KEY;
  const bootKey = options.bootKey || DEFAULT_BOOT_KEY;
  const readModules = (): Record<string, unknown> => {
    const saved: unknown = JSON.parse(storage.getItem(modulesKey) ?? '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Invalid module repository');
    return saved as Record<string, unknown>;
  };
  const readBoot = (): string[] => {
    const saved: unknown = JSON.parse(storage.getItem(bootKey) ?? '[]');
    if (!Array.isArray(saved) || saved.some(id => typeof id !== 'string' || !moduleId.test(id))) {
      throw new Error('Invalid boot guard');
    }
    return saved;
  };
  function savedIds(modules: Record<string, unknown>, key: string): string[] {
    const ids = modules[key] ?? [];
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !moduleId.test(id))) {
      throw new Error('Invalid selected module versions');
    }
    return ids;
  }
  return {
    moduleStore: {
      ids: () => Object.keys(readModules()).filter(id => moduleId.test(id)),
      history(id) {
        const modules = readModules();
        const saved = Object.hasOwn(modules, id) ? modules[id] : undefined;
        if (saved === undefined) return [];
        if (!Array.isArray(saved) || saved.length > MODULE_HISTORY_LIMIT) throw new Error('Invalid module history');
        return saved.map((raw: unknown): ModuleVersion => {
          if (!raw || typeof raw !== 'object') throw new Error('Invalid module history');
          const { pkg, hash, bytes, approvedAt, privileged, approvedBindings } = raw as ModuleVersion;
          const parsed = parseSandboxPackage(pkg);
          if (parsed.manifest.id !== id || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) ||
            !Number.isSafeInteger(bytes) || bytes <= 0 || !Number.isFinite(approvedAt) ||
            (approvedBindings !== undefined && (!Array.isArray(approvedBindings) || approvedBindings.some(item => typeof item !== 'string')))) {
            throw new Error('Invalid module history');
          }
          return {
            pkg: parsed, hash, bytes, approvedAt,
            ...(privileged === true && { privileged }),
            ...(approvedBindings !== undefined && { approvedBindings: Object.freeze([...approvedBindings]) }),
          };
        });
      },
      selectsFactory: id => savedIds(readModules(), FACTORY_DEFAULTS).includes(id),
      isDisabled: id => savedIds(readModules(), DISABLED).includes(id),
      save(id, versions, selected) {
        const modules = readModules();
        const factory = new Set(savedIds(modules, FACTORY_DEFAULTS));
        const disabled = new Set(savedIds(modules, DISABLED));
        if (selected === 'disabled') disabled.add(id);
        else if (selected) disabled.delete(id);
        if (selected === 'factory') factory.add(id);
        if (selected === 'history') factory.delete(id);
        storage.setItem(modulesKey, JSON.stringify({
          ...modules, [id]: versions.slice(0, MODULE_HISTORY_LIMIT), [FACTORY_DEFAULTS]: [...factory], [DISABLED]: [...disabled],
        }));
      },
    },
    bootGuard: {
      read: readBoot,
      setPending(id, pending) {
        const ids = new Set(readBoot());
        if (pending) ids.add(id);
        else ids.delete(id);
        storage.setItem(bootKey, JSON.stringify([...ids]));
      },
    },
  };
}
