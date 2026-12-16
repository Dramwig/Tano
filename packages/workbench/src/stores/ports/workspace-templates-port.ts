// SPDX-License-Identifier: Apache-2.0
import type { FileSnapshot, Workspace, WorkspaceAdapter } from '@tano.page/protocol';

export type WorkspaceTemplateShape = 'page' | 'pages' | 'folder';

export interface WorkspaceTemplateFile {
  path: string;
  content: string;
}

export interface WorkspaceDocumentTemplate {
  id: string;
  name: string;
  content: string;
  path?: string;
  snapshot?: FileSnapshot;
  shape?: WorkspaceTemplateShape;
  files?: WorkspaceTemplateFile[];
  entry?: string;
}

export interface WorkspaceTemplateReceipt {
  folder: string;
  paths: string[];
  entry: string;
}

export interface WorkspaceTemplatesRuntime {
  loadTemplates(
    adapter: WorkspaceAdapter,
    workspace: Workspace,
  ): Promise<{ templates: WorkspaceDocumentTemplate[]; errors: string[] }>;
  saveTemplate(
    adapter: WorkspaceAdapter,
    content: string,
    base?: WorkspaceDocumentTemplate,
    occupied?: Set<string>,
  ): Promise<string>;
  writeTemplateFiles(
    adapter: WorkspaceAdapter,
    folderPath: string,
    files: WorkspaceTemplateFile[],
    entry: string,
    expectedWorkspaceId: string,
  ): Promise<WorkspaceTemplateReceipt>;
}
