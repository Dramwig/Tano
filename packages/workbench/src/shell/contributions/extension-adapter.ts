// SPDX-License-Identifier: Apache-2.0
import { computed } from 'vue';
import type { WorkbenchExtensions } from '../../runtime';
import type { WorkbenchContributionRegistry } from './registry';

const adapters = new WeakMap<WorkbenchContributionRegistry, WorkbenchExtensions>();

/** CloudExtension v1 contributions live for the lifetime of the Pinia instance. */
export function registerWorkbenchExtensionContributions(
  registry: WorkbenchContributionRegistry,
  create: () => WorkbenchExtensions,
): WorkbenchExtensions {
  const existing = adapters.get(registry);
  if (existing) return existing;

  const extensions = create();
  registry.register({
    id: 'workbench.extensions',
    contributions: {
      tabViews: extensions.views?.map(view => ({
        id: view.id,
        component: view.component,
        tab: view,
        extension: view,
        home: true,
      })),
      regions: Object.entries(extensions.regions).map(([id, component]) => ({ id, component })),
      settingsPages: extensions.settingsPages,
      settingSections: extensions.settingSections,
      settings: extensions.settings,
      commands: extensions.commands?.map(command => ({
        id: command.id,
        placement: 'extension',
        resolve: () => command,
      })),
    },
  });

  const regions = computed(() => Object.fromEntries(
    registry.entries('regions').map(({ id, component }) => [id, component]),
  ));
  const settingsPages = computed(() => [...registry.entries('settingsPages')]);
  const settingSections = computed(() => [...registry.entries('settingSections')]);
  const settings = computed(() => [...registry.entries('settings')]);
  // Preserve runtime hooks and their accessors from the existing v1 object.
  const adapted: WorkbenchExtensions = Object.create(extensions, {
    regions: { enumerable: true, get: () => regions.value },
    settingsPages: { enumerable: true, get: () => settingsPages.value },
    settingSections: { enumerable: true, get: () => settingSections.value },
    settings: { enumerable: true, get: () => settings.value },
  });
  adapters.set(registry, adapted);
  return adapted;
}
