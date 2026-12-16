// SPDX-License-Identifier: Apache-2.0
import type { PluginJson } from '@tano.page/protocol';
import type { ImportIssue, PreparedImport } from './document-import';
import type { ImportDestination, ImportReceipt } from './workspace-import';
import type { ImportProviderId } from './account/types';

export interface ImportRecord extends ImportReceipt {
  id: string;
  time: number;
  workspaceId: string;
  sourceCount: number;
}

export type ImportSourceCategory = 'file' | 'platform' | 'extension';

export interface ImportSourceInputs {
  /** Accepted file extensions with leading dot, e.g. ['.sy.zip', '.sy', '.md']. */
  readonly extensions?: readonly string[];
  /** True when the source accepts a directory of files. */
  readonly directory?: boolean;
  /** Built-in trusted pipeline connection ID for account-based sources. */
  readonly connection?: ImportProviderId;
}

export interface ImportSourceDescriptor {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly icon?: string;
  readonly color?: string;
  readonly category?: ImportSourceCategory;
  readonly inputs: ImportSourceInputs;
  /** Optional built-in trusted connection ID (alias for `inputs.connection`). */
  readonly connection?: ImportProviderId;
  /** Origin module ID providing this source (`tano.import` or sandbox module ID). */
  readonly providerModuleId?: string;
  /** Execution domain of the source converter. */
  readonly domain?: 'trusted' | 'sandboxed';
}

export interface ImportBlobDescriptor {
  readonly handle: string;
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly mimeType: string;
  /** Present when small UTF-8 text is inlined to avoid an extra read round-trip. */
  readonly inlineText?: string;
}

export interface ImportSourceConvertInput {
  readonly sessionId: string;
  readonly sourceId: string;
  readonly files?: readonly ImportBlobDescriptor[];
  /** Optional structured JSON payload for account/API sources. */
  readonly accountPayload?: PluginJson;
  readonly options?: Readonly<Record<string, PluginJson>>;
}

export interface ImportSourceDocumentOutput {
  readonly path: string;
  readonly sourcePath?: string;
  readonly markdown?: string;
  /** Pipeline blob handle for large Markdown output (> 48 KiB). */
  readonly markdownHandle?: string;
}

export interface ImportSourceAttachmentOutput {
  readonly path: string;
  readonly sourcePath?: string;
  readonly mimeType?: string;
  /** Direct bytes (trusted callers) or base64 (small sandbox attachments). */
  readonly bytes?: Uint8Array;
  readonly bytesBase64?: string;
  /** Pipeline blob handle (zero-copy pass-through or chunk-staged large attachments > 400 KiB). */
  readonly handle?: string;
}

export interface ImportSourceConvertResult {
  readonly documents: readonly ImportSourceDocumentOutput[];
  readonly attachments?: readonly ImportSourceAttachmentOutput[];
  readonly warnings?: readonly ImportIssue[];
}

export interface ImportSourceRegistration {
  readonly descriptor: ImportSourceDescriptor;
  convert(input: ImportSourceConvertInput, signal?: AbortSignal): Promise<ImportSourceConvertResult>;
}

export interface ImportPreviewDocumentSummary {
  readonly path: string;
  readonly sourcePath: string;
  readonly bytes: number;
  readonly excerpt: string;
}

export interface ImportPreviewAttachmentSummary {
  readonly path: string;
  readonly sourcePath: string;
  readonly bytes: number;
  readonly mimeType: string;
}

export interface ImportPreviewResult {
  readonly previewId: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly prepared: PreparedImport;
  readonly documents: readonly ImportPreviewDocumentSummary[];
  readonly attachments: readonly ImportPreviewAttachmentSummary[];
  readonly warnings: readonly ImportIssue[];
  readonly typesetApplied: boolean;
}

export interface ImportPipelinePreviewInput {
  readonly sourceId?: string;
  readonly files?: readonly File[];
  readonly textFiles?: ReadonlyArray<{
    readonly path: string;
    readonly content?: string;
    readonly contentBase64?: string;
    readonly mimeType?: string;
  }>;
  readonly accountPayload?: PluginJson;
  readonly options?: Readonly<Record<string, PluginJson>>;
  readonly typeset?: boolean;
  readonly onProgress?: (name: string) => void;
  readonly signal?: AbortSignal;
}

export interface ImportPipelineConfirmOptions {
  readonly destination?: ImportDestination;
  readonly folderName?: string;
  readonly expectedWorkspaceId: string;
  readonly typeset?: boolean;
  readonly importAsset?: (file: File, documentPath: string) => Promise<string>;
  readonly onProgress?: (done: number, total: number) => void;
}

export interface TypesetFormatResult {
  readonly text: string;
  readonly changes?: readonly { readonly from: number; readonly to: number; readonly rule: string }[];
}

export interface TypesetFormatterProvider {
  isAvailable(): boolean;
  format(text: string): Promise<TypesetFormatResult>;
}

export interface ImportPipelineService {
  listSources(): Promise<readonly ImportSourceDescriptor[]>;
  listSourcesSync(): readonly ImportSourceDescriptor[];
  registerSource(registration: ImportSourceRegistration): () => void;
  unregisterSource(sourceId: string): boolean;
  subscribeSources(listener: () => void): () => void;
  refreshSandboxSources(): Promise<void>;
  isTypesetAvailable(): boolean;
  preview(input: ImportPipelinePreviewInput): Promise<ImportPreviewResult>;
  getPreview(previewId: string): ImportPreviewResult | undefined;
  confirm(previewId: string, options: ImportPipelineConfirmOptions): Promise<ImportReceipt>;
  cancel(previewId: string): boolean;
  /** Handles sandbox `tano.services.call('import', 'pipeline', payload)` requests safely (preview & blob ops only). */
  handleSandboxCall(
    payload: PluginJson,
    caller: { readonly moduleId: string; readonly origin: string },
  ): Promise<PluginJson>;
  dispose(): void;
}
