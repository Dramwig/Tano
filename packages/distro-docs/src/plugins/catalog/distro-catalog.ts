// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import { computed } from 'vue';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { resolveDefaultDistroManifest, resolveDistroPlatform, resolveFactoryModulesController } from '@tano.page/workbench/kernel-host';
import { buildBundledPluginCatalog } from '@tano.page/workbench/plugins/catalog/plugin-catalog';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';

export function resolvePluginDistro(pinia: Pinia | undefined = getActivePinia()) {
  return resolveFactoryModulesController(pinia)?.getManifest?.() ?? resolveDefaultDistroManifest();
}

export function useDistroPluginCatalog(pinia = getActivePinia()) {
  const runtime = useWorkbenchRuntime(pinia);
  const manifest = computed(() => resolvePluginDistro(pinia));
  const env = {
    platform: resolveDistroPlatform(runtime.native, runtime.mobile),
    onlineWorkspace: runtime.adapter?.mode === 'web',
    isFeatureEnabled: (feature: string) => isFeatureEnabled(feature as never),
  };
  const bundled = computed(() => buildBundledPluginCatalog(manifest.value, env));
  return { manifest, env, bundled };
}
