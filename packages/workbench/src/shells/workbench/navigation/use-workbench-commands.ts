import { computed, type Ref } from 'vue';
import { getActivePinia } from 'pinia';
import { useWorkbenchContributions } from '../../../shell/contributions/registry';
import type { CommandSource } from '../../../shell/contributions/types';
import type { WorkbenchCommandsStorePort } from '../../../shell/contracts/workbench-store';
import type { WorkbenchCommand, WorkbenchCommandsDeps } from '../../../shell/contracts/commands';

export type { WorkbenchCommandsDeps };

/**
 * Unified command runner shared by the status bar pinned-commands rail and
 * command palette: resolves built-in workbench commands first, then falls back
 * to registered workspace plugin commands.
 */
export function runWorkbenchCommandOrPlugin(
  commandId: string,
  commands: readonly WorkbenchCommand[],
  store: Pick<WorkbenchCommandsStorePort, 'workspace' | 'active' | 'pluginCommands' | 'interactWithPlugin'>,
) {
  const builtin = commands.find((item) => item.id === commandId);
  if (builtin) {
    void builtin.run();
    return;
  }
  const ws = store.workspace;
  if (!ws) return;
  const cmd = store.pluginCommands.find(
    (item) => `${item.pluginId}:${item.id}` === commandId || item.id === commandId,
  );
  if (!cmd) return;
  void store
    .interactWithPlugin({
      workspaceId: ws.id,
      pluginId: cmd.pluginId,
      instanceId: cmd.instanceId,
      kind: 'command',
      name: cmd.id,
      payload: {
        workspaceId: ws.id,
        ...(store.active?.id ? { fileId: store.active.id } : {}),
      },
    })
    .catch(() => {});
}

export function useWorkbenchCommands(deps: WorkbenchCommandsDeps) {
  const pinia = getActivePinia()!;
  const registry = useWorkbenchContributions(pinia);
  const sources = new WeakMap<CommandSource, Ref<WorkbenchCommand[]>>();
  return {
    workbenchCommands: computed(() => registry.entries('commandSources').flatMap(source => {
      let commands = sources.get(source);
      if (!commands) {
        commands = source.setup(deps, pinia, registry);
        sources.set(source, commands);
      }
      return commands.value;
    })),
  };
}
