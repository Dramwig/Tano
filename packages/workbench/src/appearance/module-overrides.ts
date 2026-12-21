// SPDX-License-Identifier: Apache-2.0
import { shallowRef, type InjectionKey } from 'vue';
import { parsePluginAppearance, type PluginAppearance } from '@tano.page/protocol';
import type { InstalledObjectPlugin } from '../stores/ports/workspace-plugins-port';

export type AppearanceOverrides = ReturnType<typeof createAppearanceOverrides>;
export const appearanceOverridesKey: InjectionKey<AppearanceOverrides> =
  Symbol('appearanceOverrides');

/** Committed kernel bindings overlay enabled factory declarations in this workbench only. */
export function createAppearanceOverrides() {
  const current = shallowRef(new Map<string, PluginAppearance>());
  return {
    current,
    bind(id: string, config: unknown) {
      const value = parsePluginAppearance((config as { appearance: unknown }).appearance);
      current.value = new Map(current.value).set(id, value);
      return () => {
        // Swap binds the replacement before disposing the previous scope.
        if (current.value.get(id) !== value) return;
        const next = new Map(current.value);
        next.delete(id);
        current.value = next;
      };
    },
    apply(installed: readonly InstalledObjectPlugin[]) {
      return installed.map(plugin => {
        const { manifest } = plugin;
        const replacement = current.value.get(manifest.id);
        if (!replacement || !plugin.factory || !plugin.enabled || manifest.manifestVersion !== 1 ||
            !manifest.appearance) return plugin;
        // References in the checkout resolve only to this module's verified, offline assets.
        const { iconRefs, ...appearance } = replacement;
        if (iconRefs?.length) {
          const icons = [...(appearance.icons ?? [])];
          for (const ref of iconRefs) {
            const asset = manifest.appearance.icons?.find(icon => icon.id === ref.id);
            if (!asset) return plugin;
            icons.push({ ...asset, label: ref.label });
          }
          appearance.icons = icons;
        }
        return { ...plugin, manifest: { ...manifest, appearance } };
      });
    },
  };
}
