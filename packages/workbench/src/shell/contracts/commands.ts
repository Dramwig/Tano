// SPDX-License-Identifier: Apache-2.0
/**
 * Neutral command and shortcut contract types shared between the protocol
 * contribution registry and pluggable shells (ADR 0007 S1).
 */
import type { Ref } from 'vue';
import type { EditorSelectionContext } from '@tano.page/protocol/selection-context';
import type { FileEntry } from '@tano.page/protocol';
import type { DocumentExportFormat } from './attachments';
import type { WorkbenchCommandsStorePort } from './workbench-store';
import type { WorkbenchExtensions } from '../../runtime';
import type { SettingsPageId } from '../../settings/settings-window';
import type { MarkdownEditor } from '../workbench-async-components';
import type { WorkbenchAssistantHandle } from '../contributions/types';

export interface WorkbenchCommand {
  id: string;
  label: string;
  category?: string;
  keywords?: string;
  shortcut?: string | readonly string[] | null;
  available?: boolean;
  run: () => unknown;
}

export type ShortcutBinding = string | readonly string[] | null;
export type ShortcutBindings = Record<string, ShortcutBinding>;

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
