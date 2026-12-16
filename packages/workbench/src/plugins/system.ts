// SPDX-License-Identifier: Apache-2.0
import { canonicalPluginJson, type PluginPackage, type WorkspacePluginRule } from '@tano.page/protocol';
import {
  distroEntryEnabledByDefault,
  findDistroSandboxModule,
  listDistroPluginV2Modules,
  listDistroSystemPluginIds,
  onDefaultDistroChanged,
} from '../kernel-host/factory/distro-manifest-schema';

const systemPluginIdsMutable: string[] = [];
const factorySandboxPluginIdsMutable: string[] = [];

function syncSystemPluginIds(): void {
  systemPluginIdsMutable.splice(0, systemPluginIdsMutable.length, ...listDistroSystemPluginIds());
  factorySandboxPluginIdsMutable.splice(
    0,
    factorySandboxPluginIdsMutable.length,
    ...listDistroPluginV2Modules().map((entry) => entry.id),
  );
}

syncSystemPluginIds();
onDefaultDistroChanged(syncSystemPluginIds);

/**
 * Factory sandboxed system plugin IDs derived directly from the active distro manifest.
 * Never supplied by a workspace manifest or external catalog.
 */
export const systemPluginIds: readonly string[] = systemPluginIdsMutable;

/** All factory sandboxed Plugin V2 module IDs derived from the active distro manifest. */
export const factorySandboxPluginIds: readonly string[] = factorySandboxPluginIdsMutable;

export function isFactorySandboxPluginId(id: string): boolean {
  return Boolean(findDistroSandboxModule(id)?.sandboxLoader?.format === 'plugin-v2');
}

export function isSystemFactoryPluginId(id: string): boolean {
  const entry = findDistroSandboxModule(id);
  return Boolean(entry?.sandboxLoader?.format === 'plugin-v2' && entry.sandboxLoader.system);
}

/**
 * Loads a factory sandboxed Plugin V2 module through its distro manifest `sandboxLoader`,
 * computing and locking its SHA-256 content digest on first load.
 */
export async function factorySandboxPlugin(id: string): Promise<{
  pkg: PluginPackage;
  integrity: string;
  system: boolean;
  enabledByDefault: boolean;
}> {
  const entry = findDistroSandboxModule(id);
  if (!entry?.sandboxLoader || entry.sandboxLoader.format !== 'plugin-v2') {
    throw new Error('未知出厂沙箱插件');
  }
  const loaded = await entry.sandboxLoader.load();
  if (!loaded.pluginPackage) {
    throw new Error(`出厂沙箱插件 ${id} 缺少插件包内容`);
  }
  return {
    pkg: loaded.pluginPackage,
    integrity: loaded.digest,
    system: Boolean(entry.sandboxLoader.system),
    enabledByDefault: distroEntryEnabledByDefault(entry),
  };
}

/** Loads a system factory plugin (`system: true`) through the distro manifest loader. */
export async function systemPlugin(id: string): Promise<{ pkg: PluginPackage; integrity: string }> {
  if (!isSystemFactoryPluginId(id)) throw new Error('未知系统插件');
  const { pkg, integrity } = await factorySandboxPlugin(id);
  return { pkg, integrity };
}

/** Resolves and integrity-verifies a factory sandboxed Plugin V2 rule against the distro bundle. */
export async function resolveSystemPlugin(rule: WorkspacePluginRule): Promise<PluginPackage> {
  const { pkg, integrity } = await factorySandboxPlugin(rule.manifest.id);
  if (rule.integrity !== integrity || canonicalPluginJson(rule.manifest) !== canonicalPluginJson(pkg.manifest)) {
    throw new Error('系统插件版本与应用内置版本不一致');
  }
  return pkg;
}
