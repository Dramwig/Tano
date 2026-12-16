// SPDX-License-Identifier: Apache-2.0
import { basename, pathKey, pluginRecord, type PluginJson, type WorkspaceAdapter } from '@tano.page/protocol';
import {
  importLimits,
  importPagePath,
  prepareImport,
  type ImportAsset,
  type ImportIssue,
  type ImportPage,
  type PreparedImport,
} from './document-import';
import { writeWorkspaceImport, type ImportReceipt } from './workspace-import';
import {
  decodeBase64Bytes,
  guessImportMimeType,
  ImportBlobStore,
} from './blob-store';
import { ImportSourceRegistry, type SandboxImportSourceBridge } from './source-registry';
import type {
  ImportBlobDescriptor,
  ImportPipelineConfirmOptions,
  ImportPipelinePreviewInput,
  ImportPipelineService,
  ImportPreviewAttachmentSummary,
  ImportPreviewDocumentSummary,
  ImportPreviewResult,
  ImportSourceConvertResult,
  ImportSourceDescriptor,
  ImportSourceRegistration,
  TypesetFormatterProvider,
} from './types';

interface PreviewSessionState {
  readonly previewId: string;
  readonly sessionId: string;
  readonly sourceId: string;
  readonly sourceLabel: string;
  prepared: PreparedImport;
  typesetApplied: boolean;
}

export interface CreateImportPipelineOptions {
  readonly getAdapter: () => WorkspaceAdapter | undefined;
  readonly commitImport?: (
    prepared: PreparedImport,
    folderName: string,
    expectedWorkspaceId: string,
    options: Parameters<typeof writeWorkspaceImport>[4],
  ) => Promise<ImportReceipt>;
  readonly sandboxSourceBridge?: SandboxImportSourceBridge;
  readonly typesetProvider?: TypesetFormatterProvider;
}

const textEncoder = new TextEncoder();

function buildExcerpt(markdown: string): string {
  const singleLine = markdown.replace(/\s+/g, ' ').trim();
  return singleLine.length > 140 ? `${singleLine.slice(0, 140)}…` : singleLine;
}

function summarizePrepared(prepared: PreparedImport): {
  documents: ImportPreviewDocumentSummary[];
  attachments: ImportPreviewAttachmentSummary[];
} {
  return {
    documents: prepared.pages.map((page) => ({
      path: page.path,
      sourcePath: page.sourcePath,
      bytes: textEncoder.encode(page.content).byteLength,
      excerpt: buildExcerpt(page.content),
    })),
    attachments: prepared.assets.map((asset) => ({
      path: asset.sourcePath,
      sourcePath: asset.sourcePath,
      bytes: asset.file.size,
      mimeType: asset.file.type || guessImportMimeType(asset.sourcePath),
    })),
  };
}

function deduplicatePages(pages: ImportPage[]): void {
  const occupied = new Set<string>();
  for (const page of pages) {
    const initial = page.path.replace(/\.md$/i, '');
    for (let index = 2; occupied.has(pathKey(page.path)); index++) {
      page.path = `${initial} ${index}.md`;
    }
    occupied.add(pathKey(page.path));
  }
}

function normalizeSourceConvertResult(
  sessionId: string,
  result: ImportSourceConvertResult,
  blobStore: ImportBlobStore,
): PreparedImport {
  const pages: ImportPage[] = [];
  const assets: ImportAsset[] = [];
  const issues: ImportIssue[] = [...(result.warnings ?? [])];

  for (const doc of result.documents) {
    const markdown =
      doc.markdown !== undefined
        ? doc.markdown
        : doc.markdownHandle
          ? blobStore.readText(sessionId, doc.markdownHandle)
          : '';
    const sourcePath = doc.sourcePath ?? doc.path;
    const normalizedPath = importPagePath(doc.path);
    pages.push({
      sourcePath,
      path: normalizedPath,
      content: markdown.replace(/\r\n/g, '\n'),
    });
  }

  for (const att of result.attachments ?? []) {
    const sourcePath = att.sourcePath ?? att.path;
    let file: File;
    if (att.handle) {
      file = blobStore.toFile(sessionId, att.handle, basename(att.path), att.mimeType);
    } else if (att.bytes) {
      const copy = new Uint8Array(att.bytes.byteLength);
      copy.set(att.bytes);
      file = new File([copy], basename(att.path), {
        type: att.mimeType || guessImportMimeType(att.path),
      });
    } else if (att.bytesBase64 !== undefined) {
      const decoded = decodeBase64Bytes(att.bytesBase64);
      const copy = new Uint8Array(decoded.byteLength);
      copy.set(decoded);
      file = new File([copy], basename(att.path), {
        type: att.mimeType || guessImportMimeType(att.path),
      });
    } else {
      issues.push({ name: sourcePath, message: '附件缺少内容或管线句柄，已跳过' });
      continue;
    }
    if (file.size > importLimits.fileBytes) {
      issues.push({ name: sourcePath, message: '附件超过 50 MiB，已跳过' });
      continue;
    }
    assets.push({ sourcePath, file });
  }

  deduplicatePages(pages);
  if (pages.length > importLimits.entries) {
    throw new Error('生成的页面超过 2,000 个，请分批导入');
  }
  const totalBytes =
    assets.reduce((sum, asset) => sum + asset.file.size, 0) +
    pages.reduce((sum, page) => sum + textEncoder.encode(page.content).byteLength, 0);
  if (totalBytes > importLimits.totalBytes) {
    throw new Error('转换后的内容超过 100 MiB，请分批导入');
  }
  return { pages, assets, issues };
}

export function createImportPipelineService(
  options: CreateImportPipelineOptions,
): ImportPipelineService {
  const registry = new ImportSourceRegistry();
  const blobStore = new ImportBlobStore();
  const sessions = new Map<string, PreviewSessionState>();
  const activeConvertSessions = new Set<string>();
  let disposed = false;

  if (options.sandboxSourceBridge) {
    registry.attachSandboxBridge(options.sandboxSourceBridge);
  }

  function assertNotDisposed() {
    if (disposed) throw new Error('导入管线已卸载');
  }

  async function applyTypeset(prepared: PreparedImport): Promise<boolean> {
    if (!options.typesetProvider?.isAvailable()) return false;
    for (const page of prepared.pages) {
      try {
        const formatted = await options.typesetProvider.format(page.content);
        if (typeof formatted?.text === 'string') {
          page.content = formatted.text;
        }
      } catch (error) {
        prepared.issues.push({
          name: page.path,
          message: `排版整理未完成，已保留原始内容：${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    return true;
  }

  function toPreviewResult(state: PreviewSessionState): ImportPreviewResult {
    const summary = summarizePrepared(state.prepared);
    return {
      previewId: state.previewId,
      sourceId: state.sourceId,
      sourceLabel: state.sourceLabel,
      prepared: state.prepared,
      documents: summary.documents,
      attachments: summary.attachments,
      warnings: [...state.prepared.issues],
      typesetApplied: state.typesetApplied,
    };
  }

  async function preview(input: ImportPipelinePreviewInput): Promise<ImportPreviewResult> {
    assertNotDisposed();
    await registry.refreshSandboxSources();

    const previewId = crypto.randomUUID();
    const sessionId = previewId;
    activeConvertSessions.add(sessionId);

    try {
      const files: File[] = [...(input.files ?? [])];
      if (input.textFiles?.length) {
        for (const item of input.textFiles) {
          const bytes =
            item.contentBase64 !== undefined
              ? decodeBase64Bytes(item.contentBase64)
              : textEncoder.encode(item.content ?? '');
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          files.push(
            new File([copy], item.path, {
              type: item.mimeType || guessImportMimeType(item.path),
            }),
          );
        }
      }

      const blobDescriptors: ImportBlobDescriptor[] = [];
      for (const file of files) {
        input.signal?.throwIfAborted();
        input.onProgress?.(file.webkitRelativePath || file.name);
        blobDescriptors.push(await blobStore.registerFile(sessionId, file));
      }

      let prepared: PreparedImport;
      let resolvedSourceId = input.sourceId ?? 'auto';
      let resolvedSourceLabel = '文件';

      if (input.sourceId) {
        const registration = registry.get(input.sourceId);
        if (!registration) {
          throw new Error(`未找到导入来源：${input.sourceId}`);
        }
        resolvedSourceId = registration.descriptor.id;
        resolvedSourceLabel = registration.descriptor.label;
        const converted = await registration.convert(
          {
            sessionId,
            sourceId: registration.descriptor.id,
            ...(blobDescriptors.length ? { files: blobDescriptors } : {}),
            ...(input.accountPayload !== undefined ? { accountPayload: input.accountPayload } : {}),
            ...(input.options ? { options: input.options } : {}),
          },
          input.signal,
        );
        prepared = normalizeSourceConvertResult(sessionId, converted, blobStore);
      } else {
        // Auto-route files to matching registered sandbox/custom sources (e.g. `.sy.zip`),
        // falling back to the built-in `prepareImport` pipeline for general files.
        const bySource = new Map<ImportSourceRegistration, ImportBlobDescriptor[]>();
        const fallbackFiles: File[] = [];

        for (let i = 0; i < files.length; i++) {
          const file = files[i]!;
          const desc = blobDescriptors[i]!;
          const matched = registry.matchByFileName(desc.path);
          if (matched) {
            const list = bySource.get(matched) ?? [];
            list.push(desc);
            bySource.set(matched, list);
          } else {
            fallbackFiles.push(file);
          }
        }

        const mergedPages: ImportPage[] = [];
        const mergedAssets: ImportAsset[] = [];
        const mergedIssues: ImportIssue[] = [];

        for (const [registration, matchedBlobs] of bySource.entries()) {
          if (bySource.size === 1 && fallbackFiles.length === 0) {
            resolvedSourceId = registration.descriptor.id;
            resolvedSourceLabel = registration.descriptor.label;
          }
          try {
            const converted = await registration.convert(
              {
                sessionId,
                sourceId: registration.descriptor.id,
                files: matchedBlobs,
                ...(input.options ? { options: input.options } : {}),
              },
              input.signal,
            );
            const normalized = normalizeSourceConvertResult(sessionId, converted, blobStore);
            mergedPages.push(...normalized.pages);
            mergedAssets.push(...normalized.assets);
            mergedIssues.push(...normalized.issues);
          } catch (error) {
            // If a specific source fails, report issue rather than corrupting other files.
            mergedIssues.push({
              name: matchedBlobs.map((b) => b.name).join(', '),
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }

        if (fallbackFiles.length) {
          const fallbackPrepared = await prepareImport(fallbackFiles, input.onProgress);
          mergedPages.push(...fallbackPrepared.pages);
          mergedAssets.push(...fallbackPrepared.assets);
          mergedIssues.push(...fallbackPrepared.issues);
        }

        deduplicatePages(mergedPages);
        prepared = { pages: mergedPages, assets: mergedAssets, issues: mergedIssues };
      }

      let typesetApplied = false;
      if (input.typeset && options.typesetProvider?.isAvailable()) {
        typesetApplied = await applyTypeset(prepared);
      }

      const state: PreviewSessionState = {
        previewId,
        sessionId,
        sourceId: resolvedSourceId,
        sourceLabel: resolvedSourceLabel,
        prepared,
        typesetApplied,
      };
      sessions.set(previewId, state);
      // Keep at most 16 concurrent preview sessions in memory.
      if (sessions.size > 16) {
        const oldestKey = sessions.keys().next().value;
        if (oldestKey && oldestKey !== previewId) {
          const oldest = sessions.get(oldestKey);
          sessions.delete(oldestKey);
          if (oldest) blobStore.releaseSession(oldest.sessionId);
        }
      }
      return toPreviewResult(state);
    } catch (error) {
      blobStore.releaseSession(sessionId);
      throw error;
    } finally {
      activeConvertSessions.delete(sessionId);
    }
  }

  async function confirm(
    previewId: string,
    confirmOptions: ImportPipelineConfirmOptions,
  ): Promise<ImportReceipt> {
    assertNotDisposed();
    const state = sessions.get(previewId);
    if (!state) {
      throw new Error('导入预览已过期或不存在，请重新生成预览');
    }
    if (confirmOptions.typeset && !state.typesetApplied && options.typesetProvider?.isAvailable()) {
      state.typesetApplied = await applyTypeset(state.prepared);
    }

    const folderName = confirmOptions.folderName ?? '';
    const destination = confirmOptions.destination ?? (folderName ? 'existing' : 'root');
    const writeOptions: Parameters<typeof writeWorkspaceImport>[4] = {
      destination,
      importAsset: confirmOptions.importAsset,
      progress: confirmOptions.onProgress,
    };

    let receipt: ImportReceipt;
    if (options.commitImport) {
      receipt = await options.commitImport(
        state.prepared,
        folderName,
        confirmOptions.expectedWorkspaceId,
        writeOptions,
      );
    } else {
      const adapter = options.getAdapter();
      if (!adapter) throw new Error('当前没有打开的工作区');
      receipt = await writeWorkspaceImport(
        adapter,
        state.prepared,
        folderName,
        confirmOptions.expectedWorkspaceId,
        writeOptions,
      );
    }
    sessions.delete(previewId);
    blobStore.releaseSession(state.sessionId);
    return receipt;
  }

  function cancel(previewId: string): boolean {
    const state = sessions.get(previewId);
    if (!state) return false;
    sessions.delete(previewId);
    blobStore.releaseSession(state.sessionId);
    return true;
  }

  function assertActiveSession(sessionId: unknown): string {
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new Error('缺少有效的导入会话标识 sessionId');
    }
    if (!activeConvertSessions.has(sessionId) && !sessions.has(sessionId)) {
      throw new Error(`导入会话不存在或已结束：${sessionId}`);
    }
    return sessionId;
  }

  async function handleSandboxCall(
    payload: PluginJson,
    _caller: { readonly moduleId: string; readonly origin: string },
  ): Promise<PluginJson> {
    assertNotDisposed();
    if (!pluginRecord(payload) || typeof payload.action !== 'string') {
      throw new Error('import.pipeline 请求必须提供字符串字段 action');
    }

    switch (payload.action) {
      case 'listSources': {
        await registry.refreshSandboxSources();
        return {
          sources: registry.listDescriptors().map((desc) => ({
            id: desc.id,
            label: desc.label,
            ...(desc.detail ? { detail: desc.detail } : {}),
            ...(desc.category ? { category: desc.category } : {}),
            inputs: {
              ...(desc.inputs.extensions ? { extensions: [...desc.inputs.extensions] } : {}),
              ...(desc.inputs.directory !== undefined ? { directory: desc.inputs.directory } : {}),
              ...(desc.inputs.connection ? { connection: desc.inputs.connection } : {}),
            },
            ...(desc.connection ? { connection: desc.connection } : {}),
            ...(desc.providerModuleId ? { providerModuleId: desc.providerModuleId } : {}),
            ...(desc.domain ? { domain: desc.domain } : {}),
          })),
        };
      }

      case 'preview': {
        // Sandboxed callers may preview imports, NEVER write to workspace without user confirmation.
        const sourceId = typeof payload.sourceId === 'string' ? payload.sourceId : undefined;
        const rawFiles = Array.isArray(payload.files) ? payload.files : [];
        const textFiles = rawFiles
          .filter(
            (item): item is { [key: string]: PluginJson } =>
              pluginRecord(item) && typeof item.path === 'string',
          )
          .map((item) => ({
            path: item.path as string,
            ...(typeof item.content === 'string' ? { content: item.content } : {}),
            ...(typeof item.contentBase64 === 'string' ? { contentBase64: item.contentBase64 } : {}),
            ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
          }));
        const result = await preview({
          sourceId,
          textFiles,
          accountPayload: payload.accountPayload as PluginJson | undefined,
          typeset: payload.typeset === true,
        });
        return {
          previewId: result.previewId,
          sourceId: result.sourceId,
          sourceLabel: result.sourceLabel,
          requiresUserConfirmation: true,
          typesetApplied: result.typesetApplied,
          documents: result.documents.map((doc) => ({
            path: doc.path,
            sourcePath: doc.sourcePath,
            bytes: doc.bytes,
            excerpt: doc.excerpt,
          })),
          attachments: result.attachments.map((att) => ({
            path: att.path,
            sourcePath: att.sourcePath,
            bytes: att.bytes,
            mimeType: att.mimeType,
          })),
          warnings: result.warnings.map((w) => ({ name: w.name, message: w.message })),
        };
      }

      case 'blob.read': {
        const sessionId = assertActiveSession(payload.sessionId);
        const handle = typeof payload.handle === 'string' ? payload.handle : '';
        const offset = typeof payload.offset === 'number' ? payload.offset : 0;
        const length = typeof payload.length === 'number' ? payload.length : undefined;
        const encoding = payload.encoding === 'utf8' ? 'utf8' : 'base64';
        return blobStore.readChunk(sessionId, handle, offset, length, encoding);
      }

      case 'blob.zipList': {
        const sessionId = assertActiveSession(payload.sessionId);
        const handle = typeof payload.handle === 'string' ? payload.handle : '';
        const entries = await blobStore.listZipEntries(sessionId, handle);
        const limit = typeof payload.limit === 'number' ? Math.min(Math.max(1, payload.limit), 200) : 200;
        const offset = typeof payload.offset === 'number' ? Math.max(0, payload.offset) : 0;
        const page = entries.slice(offset, offset + limit).map((entry) => ({
          handle: entry.handle,
          path: entry.path,
          name: entry.name,
          size: entry.size,
          mimeType: entry.mimeType,
          // Keep zipList responses compact under 64 KiB bridge limit.
          ...(entry.inlineText !== undefined && entry.size <= 2048 ? { inlineText: entry.inlineText } : {}),
        }));
        return {
          total: entries.length,
          offset,
          hasMore: offset + page.length < entries.length,
          entries: page,
        };
      }

      case 'blob.stageStart': {
        const sessionId = assertActiveSession(payload.sessionId);
        const path = typeof payload.path === 'string' ? payload.path : '';
        if (!path) throw new Error('blob.stageStart 缺少 path');
        const mimeType = typeof payload.mimeType === 'string' ? payload.mimeType : '';
        return blobStore.startStaging(sessionId, path, mimeType);
      }

      case 'blob.stageAppend': {
        const sessionId = assertActiveSession(payload.sessionId);
        const handle = typeof payload.handle === 'string' ? payload.handle : '';
        const data = typeof payload.data === 'string' ? payload.data : '';
        const encoding = payload.encoding === 'utf8' ? 'utf8' : 'base64';
        return blobStore.appendStagingChunk(sessionId, handle, data, encoding);
      }

      case 'blob.stageFinish': {
        const sessionId = assertActiveSession(payload.sessionId);
        const handle = typeof payload.handle === 'string' ? payload.handle : '';
        const finished = blobStore.finishStaging(sessionId, handle);
        return {
          handle: finished.handle,
          path: finished.path,
          name: finished.name,
          size: finished.size,
          mimeType: finished.mimeType,
        };
      }

      case 'extract.docxHtml': {
        const sessionId = assertActiveSession(payload.sessionId);
        const handle = typeof payload.handle === 'string' ? payload.handle : '';
        return await blobStore.extractDocxHtml(sessionId, handle);
      }

      case 'extract.pdfText': {
        const sessionId = assertActiveSession(payload.sessionId);
        const handle = typeof payload.handle === 'string' ? payload.handle : '';
        return await blobStore.extractPdfText(sessionId, handle);
      }

      case 'extract.epubChapters': {
        const sessionId = assertActiveSession(payload.sessionId);
        const handle = typeof payload.handle === 'string' ? payload.handle : '';
        const epub = await blobStore.extractEpubChapters(sessionId, handle);
        return {
          chapters: epub.chapters,
          assets: epub.assets.map((entry) => ({
            handle: entry.handle,
            path: entry.path,
            name: entry.name,
            size: entry.size,
            mimeType: entry.mimeType,
          })),
        };
      }

      case 'confirm':
        throw new Error('沙箱模块不能绕过用户确认直接写入工作区，请使用预览结果交由用户确认');

      default:
        throw new Error(`不支持的 import.pipeline 操作：${payload.action}`);
    }
  }

  return {
    async listSources(): Promise<readonly ImportSourceDescriptor[]> {
      assertNotDisposed();
      await registry.refreshSandboxSources();
      return registry.listDescriptors();
    },
    listSourcesSync(): readonly ImportSourceDescriptor[] {
      return registry.listDescriptors();
    },
    registerSource(registration: ImportSourceRegistration) {
      assertNotDisposed();
      return registry.registerSource(registration);
    },
    unregisterSource(sourceId: string) {
      return registry.unregisterSource(sourceId);
    },
    subscribeSources(listener: () => void) {
      return registry.subscribe(listener);
    },
    refreshSandboxSources() {
      return registry.refreshSandboxSources();
    },
    isTypesetAvailable() {
      return Boolean(options.typesetProvider?.isAvailable());
    },
    preview,
    getPreview(previewId: string) {
      const state = sessions.get(previewId);
      return state ? toPreviewResult(state) : undefined;
    },
    confirm,
    cancel,
    handleSandboxCall,
    dispose() {
      disposed = true;
      for (const state of sessions.values()) {
        blobStore.releaseSession(state.sessionId);
      }
      sessions.clear();
      activeConvertSessions.clear();
      blobStore.clear();
      registry.clear();
    },
  };
}
