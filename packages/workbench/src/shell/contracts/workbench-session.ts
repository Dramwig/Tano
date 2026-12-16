// SPDX-License-Identifier: Apache-2.0
import type { ComputedRef } from 'vue';
import type {
  DocumentLayoutFile,
  FileEntry,
  FileSnapshot,
  PluginManifest,
  SuggestionFile,
  WorkspaceAdapter,
  WorkspaceObject,
} from '@tano.page/protocol';
import type { WorkbenchViewTab } from '../../runtime';
import type { PluginWorkbenchView } from '../../stores/ports/workspace-plugins-port';

export interface DocumentLayoutState {
  file: DocumentLayoutFile;
  base: FileSnapshot | null;
  error?: string;
  conflict?: { path: string; draft: string };
}

export interface OpenDocument {
  id: string;
  path: string;
  format?: 'markdown' | 'code';
  content: string;
  base: FileSnapshot;
  saving: boolean;
  creating?: boolean;
  missing: boolean;
  conflict?: { copyPath: string; disk: FileSnapshot };
  error?: string;
  tableLayout?: DocumentLayoutState;
}

export interface ObjectRecord {
  object: WorkspaceObject;
  path: string;
  snapshot: FileSnapshot;
  /** View metadata only; never serialized into a workspace object. */
  source?: { scope: 'personal' | 'workspace'; id: string; name: string };
}

export interface DocumentTab {
  id: string;
  path: string;
  blank: boolean;
  graph: boolean;
  plugins: boolean;
  calendar: boolean;
  view?: WorkbenchViewTab;
  directory?: { path: string; name: string; missing: boolean };
  pluginView?: PluginWorkbenchView;
  pluginDetail?: PluginManifest;
  document?: OpenDocument;
  file?: FileEntry;
  attachmentPreview: boolean;
  attachment?: FileEntry;
  dataTable?: { name: string; dirty: boolean; icon?: string };
}

export interface Activity {
  id: string;
  label: string;
  detail: string;
  time: number;
  kind: 'external' | 'save' | 'conflict' | 'file';
  change?: { before: string; after: string };
}

export interface WorkspaceLoadingState {
  files: boolean;
  session: boolean;
  settings: boolean;
  tables: boolean;
  plugins: boolean;
  objects: boolean;
  relations: boolean;
  capabilities: boolean;
}

export interface WorkspaceLifecycleHooks {
  beforeSwitch?: () => Promise<void>;
  beforeWorkspaceChange?: () => Promise<void>;
  afterSwitch?: () => Promise<void>;
  beforeCloseDocument?: (id: string) => Promise<void>;
}

export interface DocumentIndexPort {
  byId: ComputedRef<Map<string, OpenDocument>>;
  byPath: ComputedRef<Map<string, OpenDocument>>;
  revision(doc: OpenDocument): number;
  draftRevision(doc: OpenDocument): number;
}

export interface SuggestionState {
  file: SuggestionFile;
  base: FileSnapshot | null;
}

export type ObjectStorage = Pick<
  WorkspaceAdapter,
  'read' | 'readBatch' | 'write' | 'create' | 'refresh' | 'reserveObjectId'
>;

export type ImportProviderId =
  | 'notion'
  | 'obsidian'
  | 'confluence'
  | 'evernote'
  | 'trello'
  | 'roam'
  | 'asana'
  | 'workflowy'
  | 'jira'
  | 'monday'
  | 'quip'
  | 'google-docs';

export interface ImportAccount {
  id: string;
  provider: ImportProviderId;
  label: string;
  context: string;
}

export interface ImportCapability {
  provider: ImportProviderId;
  oauth: boolean;
  token: boolean;
}

export interface ImportResource {
  id: string;
  name: string;
}

export interface ImportConnectionInput {
  provider: ImportProviderId;
  label: string;
  context: string;
  token: string;
  apiKey: string;
  flowId: string;
  oauth: boolean;
}

export interface ImportResponse {
  status: number;
  body: string;
  binary?: string;
}

export interface ImportRequest {
  path: string;
  method?: 'GET' | 'POST';
  body?: unknown;
  rpc?: 'listNotebooks' | 'findNotesMetadata' | 'getNote';
}

/** Credentials and HTTP belong to the host, never to Markdown or workspace state. */
export interface ImportAccountHost {
  capabilities(): Promise<ImportCapability[]>;
  accounts(): Promise<ImportAccount[]>;
  connect(input: ImportConnectionInput): Promise<ImportAccount>;
  cancel(flowId: string): Promise<void>;
  disconnect(accountId: string): Promise<void>;
  request(account: ImportAccount, request: ImportRequest, signal: AbortSignal): Promise<ImportResponse>;
}
