// SPDX-License-Identifier: Apache-2.0
import { MODULE_HISTORY_LIMIT, parseSandboxPackage, type BootGuardStore, type ModuleStore, type ModuleVersion } from '../index.js';

const MODULES_KEY = 'tano.kernel.modules.v1';
const BOOT_KEY = 'tano.kernel.boot.v1';
const FACTORY_DEFAULTS = '$factoryDefaults';
const DISABLED = '$disabledSeeds';
const moduleId = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;

export function createKernelRepository(storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage): { moduleStore: ModuleStore; bootGuard: BootGuardStore } {
  const readModules = (): Record<string, unknown> => {
    const saved: unknown = JSON.parse(storage.getItem(MODULES_KEY) ?? '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Invalid module repository');
    return saved as Record<string, unknown>;
  };
  const readBoot = (): string[] => {
    const saved: unknown = JSON.parse(storage.getItem(BOOT_KEY) ?? '[]');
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
          const { pkg, hash, bytes, approvedAt, privileged } = raw as ModuleVersion;
          const parsed = parseSandboxPackage(pkg);
          if (parsed.manifest.id !== id || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) ||
            !Number.isSafeInteger(bytes) || bytes <= 0 || !Number.isFinite(approvedAt)) {
            throw new Error('Invalid module history');
          }
          return { pkg: parsed, hash, bytes, approvedAt, ...(privileged === true && { privileged }) };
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
        storage.setItem(MODULES_KEY, JSON.stringify({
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
        storage.setItem(BOOT_KEY, JSON.stringify([...ids]));
      },
    },
  };
}
