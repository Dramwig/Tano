// SPDX-License-Identifier: Apache-2.0
import type { WorkspaceCapabilities } from '@tano.page/protocol/editor-runtime';
import type { ReferenceTarget, TableLayout, Workspace } from '@tano.page/protocol';

export interface AttachmentService {
  readonly revision?: number;
  imageUrl(workspace: Workspace | null, documentPath: string, reference: string): string | null;
  importAttachment(workspaceId: string, documentPath: string, file: File, requireImage: boolean): Promise<{
    path: string; name: string; image: boolean; url: string;
  }>;
  exportAttachment(workspaceId: string, path: string): Promise<void>;
  readAttachment?(workspaceId: string, path: string): Promise<Uint8Array>;
  writeSpreadsheet?(workspaceId: string, path: string, bytes: Uint8Array, expected: string): Promise<string>;
}

export type DocumentStatusKind =
  | 'error'
  | 'offline'
  | 'syncing'
  | 'pushing'
  | 'saving'
  | 'locked'
  | 'preview'
  | 'updated'
  | 'saved';

export interface DocumentSyncStatus {
  kind: 'error' | 'offline' | 'syncing' | 'pushing' | 'updated' | 'saved';
  detail: string;
  readOnly?: boolean;
}

export interface DocumentStatusItem {
  kind: DocumentStatusKind;
  label: string;
  detail: string;
}

export interface AttachmentStatusUpdate {
  source: string;
  documentKey: string;
  state: { items: DocumentStatusItem[]; retry?: () => Promise<void>; retryDisabled: boolean } | null;
}

export type DocumentExportFormat = 'markdown' | 'docx' | 'pdf' | 'html' | 'png';

export interface DocumentExportOptions {
  id: string;
  path: string;
  content: string;
  title?: string;
  capabilities: WorkspaceCapabilities;
  referenceTargets: readonly ReferenceTarget[];
  tableLayouts?: readonly TableLayout[];
  resolveImage: (reference: string) => string | null;
  fontFamily: string;
  fontSize: number;
}
