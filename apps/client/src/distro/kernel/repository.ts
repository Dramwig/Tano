// SPDX-License-Identifier: MIT
import { MODULE_HISTORY_LIMIT, parseSandboxPackage, type BootGuardStore, type ModuleStore, type ModuleVersion } from '@tano/kernel';
import { pluginApplicationStorage } from '@tano/workbench/plugins/packages';

const MODULES_KEY = 'tano.kernel.modules.v1';
const BOOT_KEY = 'tano.kernel.boot.v1';
const moduleId = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;

export function createKernelRepository(storage = pluginApplicationStorage()): { moduleStore: ModuleStore; bootGuard: BootGuardStore } {
  const readModules = (): Record<string, unknown> => {
    const saved: unknown = JSON.parse(storage.getItem(MODULES_KEY) ?? '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('内核模块仓库格式无效');
    return saved as Record<string, unknown>;
  };
  const readBoot = (): string[] => {
    const saved: unknown = JSON.parse(storage.getItem(BOOT_KEY) ?? '[]');
    if (!Array.isArray(saved) || saved.some(id => typeof id !== 'string' || !moduleId.test(id))) {
      throw new Error('内核启动保护标记无效');
    }
    return saved;
  };
  return {
    moduleStore: {
      ids: () => Object.keys(readModules()).filter(id => moduleId.test(id)),
      history(id) {
        const modules = readModules();
        const saved = Object.hasOwn(modules, id) ? modules[id] : undefined;
        if (saved === undefined) return [];
        if (!Array.isArray(saved) || saved.length > MODULE_HISTORY_LIMIT) throw new Error('内核模块历史无效');
        return saved.map((raw: unknown): ModuleVersion => {
          if (!raw || typeof raw !== 'object') throw new Error('内核模块历史无效');
          const { pkg, hash, bytes, approvedAt } = raw as ModuleVersion;
          const parsed = parseSandboxPackage(pkg);
          if (parsed.manifest.id !== id || typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) ||
            !Number.isSafeInteger(bytes) || bytes <= 0 || !Number.isFinite(approvedAt)) {
            throw new Error('内核模块历史无效');
          }
          return { pkg: parsed, hash, bytes, approvedAt };
        });
      },
      save(id, versions) {
        const modules = readModules();
        storage.setItem(MODULES_KEY, JSON.stringify({ ...modules, [id]: versions.slice(0, MODULE_HISTORY_LIMIT) }));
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
