// SPDX-License-Identifier: Apache-2.0
import type { WorkspaceAdapter } from '@tano.page/protocol';

export interface WorkspaceImportPage {
  sourcePath: string;
  path: string;
  content: string;
}

export interface WorkspaceImportAsset {
  sourcePath: string;
  file: File;
}

export interface WorkspaceImportIssue {
  name: string;
  message: string;
}

export interface WorkspaceImportPrepared {
  pages: WorkspaceImportPage[];
  assets: WorkspaceImportAsset[];
  issues: WorkspaceImportIssue[];
}

export type WorkspaceImportDestination = 'new' | 'existing' | 'root';

export interface WorkspaceImportReceipt {
  folder: string;
  paths: string[];
  issues: WorkspaceImportIssue[];
}

export interface WorkspaceImportRecord extends WorkspaceImportReceipt {
  id: string;
  time: number;
  workspaceId: string;
  sourceCount: number;
}

export interface WorkspaceImportWriteOptions {
  destination?: WorkspaceImportDestination;
  importAsset?: (file: File, documentPath: string) => Promise<string>;
  progress?: (done: number, total: number) => void;
}

export type WorkspaceImportWriter = (
  adapter: WorkspaceAdapter,
  prepared: WorkspaceImportPrepared,
  folderName: string,
  expectedWorkspaceId: string,
  options?: WorkspaceImportWriteOptions,
) => Promise<WorkspaceImportReceipt>;
