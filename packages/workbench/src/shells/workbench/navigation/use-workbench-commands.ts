import { computed, type Ref } from 'vue';
import { getActivePinia } from 'pinia';
import type { EditorSelectionContext } from '@tano.page/editor/selection-context';
import type { FileEntry } from '@tano.page/protocol';
import type { DocumentExportFormat } from '../../../shell/contracts/attachments';
import { useWorkbenchContributions } from '../../../shell/contributions/registry';
import type { CommandSource, WorkbenchAssistantHandle } from '../../../shell/contributions/types';
import type { WorkbenchExtensions } from '../../../runtime';
import type { SettingsPageId } from '../../../settings/settings-window';
import type { WorkbenchCommandsStorePort } from '../../../shell/contracts/workbench-store';
import type { WorkbenchCommand } from './command-palette';
import type { ShortcutBindings } from './shortcuts';
import type { MarkdownEditor } from '../../../shell/workbench-async-components';

export interface WorkbenchCommandsDeps {
  store: WorkbenchCommandsStorePort;
  assistant: WorkbenchAssistantHandle;
  extensions: WorkbenchExtensions;
  editing: WorkbenchExtensions['editing'];
  isAuxiliaryWindow: boolean;
  sidebar: Ref<boolean>;
  sidebarView: Ref<string>;
  navigationContext: Ref<'home' | 'workspace'>;
  shortcuts: Ref<ShortcutBindings>;
  updateLock: Ref<boolean>;
  editorReadonly: Ref<boolean>;
  source: Ref<boolean>;
  revealMarkdown: Ref<boolean>;
  pageLocked: Ref<boolean>;
  workspaceLocked: Ref<boolean>;
  limitPageWidth: Ref<boolean>;
  pageWidthWritable: Ref<boolean>;
  showOutline: Ref<boolean>;
  showDocumentProperties: Ref<boolean>;
  editor: Ref<InstanceType<typeof MarkdownEditor> | undefined>;
  paneSelections: Record<string, EditorSelectionContext>;
  documentUndoAvailable: Ref<boolean>;
  documentRedoAvailable: Ref<boolean>;
  exportBusy: Ref<boolean>;
  printBusy: Ref<boolean>;
  historyPanel: Ref<boolean>;
  historyPage: Ref<'versions' | 'updates'>;
  showModal: (kind: 'newTab' | 'search' | 'delete' | 'saveAs', target?: FileEntry) => void;
  createNewDocument: () => Promise<void>;
  createNewEntry: (kind: 'document' | 'folder' | 'table', parent?: string) => Promise<void>;
  detachTab: (id: string) => Promise<void>;
  openImport: () => void;
  openTemplateLibrary: () => void;
  exportDocument: (format: DocumentExportFormat) => Promise<void>;
  printActiveDocument: () => Promise<void>;
  openPaneSearch: (id?: string, replace?: boolean) => void;
  undoDocument: () => void;
  redoDocument: () => void;
  toggleAssistant: () => void;
  togglePageLock: () => void;
  setLimitPageWidth: (value: boolean) => void;
  openDocumentDiscussion: () => unknown;
  toggleSidebar: () => void;
  selectContext: (context: 'home' | 'workspace') => void;
  toggleWorkspaceMenu: () => void;
  selectModule: (id: string) => void;
  openCalendar: (date?: Date) => void;
  openSettings: (page?: SettingsPageId) => void;
  openUiTreeInspector?: () => void;
}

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
