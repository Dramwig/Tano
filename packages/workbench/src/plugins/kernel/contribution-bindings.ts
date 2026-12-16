// SPDX-License-Identifier: Apache-2.0
import type { CapabilityConfig, Disposer } from '@tano.page/kernel';
import { TANO_DECLARATIVE_CAPABILITIES } from '@tano.page/protocol';
import type { PluginRuntimeState } from '../host';

export interface DeclarativeContributionBindingRecord {
  readonly capability: string;
  readonly config: CapabilityConfig;
}

export interface PluginContributionBinderDeps {
  getState(moduleId: string): PluginRuntimeState | undefined;
  publish(): void;
}

export interface PluginContributionBinder {
  onBind(capability: string, moduleId: string, config: CapabilityConfig): Disposer;
  listBindings(moduleId: string): readonly DeclarativeContributionBindingRecord[];
  clearDynamicContributions(moduleId: string): void;
}

/**
 * Binds `TANO_DECLARATIVE_CAPABILITIES` (`commands`, `views`, `codeBlockRenderers`,
 * `assistantExtensions`, `objectTypes`, `relationTypes`, `appearance`, `fileHandlers`,
 * `settingsSchema`) into the workbench plugin state projection via `@tano.page/kernel`
 * `CapabilityBinding.bind()` disposers.
 *
 * When a module stops, unloads, hot-reloads, or rolls back, `@tano.page/kernel` invokes every
 * returned disposer so all declarative and runtime-dynamic contributions (commands, views,
 * headers, decorations, statusBar, assistantTools, assistantContextProviders, uiBundles)
 * are deterministically withdrawn.
 */
export function createPluginContributionBinder(
  deps: PluginContributionBinderDeps,
): PluginContributionBinder {
  const activeByModule = new Map<string, Map<string, DeclarativeContributionBindingRecord>>();

  function clearDynamicContributions(moduleId: string) {
    const state = deps.getState(moduleId);
    if (!state) return;
    state.commands = [];
    state.views = [];
    state.assistantTools = [];
    state.assistantContextProviders = [];
    state.statusBar = [];
    state.decorations = undefined;
    state.uiBundles = undefined;
  }

  return {
    onBind(capability, moduleId, config) {
      let moduleBindings = activeByModule.get(moduleId);
      if (!moduleBindings) {
        moduleBindings = new Map();
        activeByModule.set(moduleId, moduleBindings);
      }
      const record: DeclarativeContributionBindingRecord = { capability, config };
      moduleBindings.set(capability, record);

      return () => {
        const current = activeByModule.get(moduleId);
        if (current?.get(capability) === record) {
          current.delete(capability);
          if (current.size === 0) activeByModule.delete(moduleId);
        }

        const state = deps.getState(moduleId);
        if (!state) return;
        switch (capability) {
          case TANO_DECLARATIVE_CAPABILITIES.commands:
            state.commands = [];
            state.statusBar = [];
            break;
          case TANO_DECLARATIVE_CAPABILITIES.views:
            state.views = [];
            state.uiBundles = undefined;
            break;
          case TANO_DECLARATIVE_CAPABILITIES.assistantExtensions:
            state.assistantTools = [];
            state.assistantContextProviders = [];
            break;
          case 'tano.documents.read':
            state.decorations = undefined;
            break;
          case 'tano.ui':
            state.views = state.views.map((view) => ({
              ...view,
              header: undefined,
              custom: undefined,
            }));
            break;
          default:
            break;
        }
        deps.publish();
      };
    },

    listBindings(moduleId) {
      return [...(activeByModule.get(moduleId)?.values() ?? [])];
    },

    clearDynamicContributions,
  };
}
