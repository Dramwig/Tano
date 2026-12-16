// SPDX-License-Identifier: Apache-2.0
import { unzip } from 'fflate';
import { basename, parentPath } from '@tano.page/protocol';
import { importLimits } from './document-import';
import type { ImportBlobDescriptor } from './types';

export const IMPORT_BLOB_CHUNK_MAX_BYTES = 32 * 1024;
export const IMPORT_INLINE_TEXT_MAX_BYTES = 16 * 1024;

interface StoredBlob {
  readonly handle: string;
  readonly sessionId: string;
  readonly path: string;
  readonly name: string;
  readonly mimeType: string;
  bytes: Uint8Array;
  finalized: boolean;
  zipEntries?: Record<string, Uint8Array>;
}

interface StagingBlob {
  readonly handle: string;
  readonly sessionId: string;
  readonly path: string;
  readonly name: string;
  readonly mimeType: string;
  readonly chunks: Uint8Array[];
  totalBytes: number;
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  ogg: 'audio/ogg',
  zip: 'application/zip',
  json: 'application/json',
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
  enex: 'application/xml',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  opml: 'application/xml',
  sy: 'application/json',
};

export function guessImportMimeType(path: string, fallback = ''): string {
  if (fallback) return fallback;
  const ext = path.split('.').at(-1)?.toLowerCase() ?? '';
  return MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

export function encodeBase64Bytes(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export function decodeBase64Bytes(encoded: string): Uint8Array {
  const cleaned = encoded.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function validArchiveEntryPath(path: string): boolean {
  return (
    !!path &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    !/^[a-z]:/i.test(path) &&
    path.split('/').every((part) => !!part && part !== '..' && part !== '.')
  );
}

function decodeUtf8Text(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gb18030').decode(bytes);
  }
}

function isLikelyText(path: string, mimeType: string): boolean {
  if (mimeType.startsWith('text/') || mimeType === 'application/json' || mimeType === 'application/xml') {
    return true;
  }
  return /\.(md|markdown|txt|log|csv|tsv|opml|html|htm|enex|json|sy|xml)$/i.test(path);
}

async function unpackZipBounded(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  let total = 0;
  let count = 0;
  let error = '';
  const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) =>
    unzip(
      bytes,
      {
        filter: (entry) => {
          if (entry.name.endsWith('/') || entry.name.startsWith('__MACOSX/')) return false;
          if (!validArchiveEntryPath(entry.name)) {
            if (entry.name.split('/').some((part) => part === '..' || part === '.')) {
              error = '压缩包包含不安全的路径';
            }
            return false;
          }
          total += entry.originalSize;
          if (
            ++count > importLimits.entries ||
            total > importLimits.totalBytes ||
            entry.originalSize > importLimits.fileBytes
          ) {
            error = '压缩包最多包含 2,000 个文件，解压后总大小不能超过 100 MiB，单文件不能超过 50 MiB';
            return false;
          }
          return true;
        },
      },
      (failure, result) =>
        failure ? reject(new Error('无法解压文件，请检查 ZIP 是否损坏或加密')) : resolve(result),
    ),
  );
  if (error) throw new Error(error);
  return files;
}

/**
 * Ephemeral, strictly in-memory blob store owned by the trusted `tano.import` pipeline.
 * Allows sandboxed `import.source` modules to inspect ZIP entries, read chunks, and stage
 * attachments larger than the 400 KiB sandbox limit (up to 50 MiB) without ever writing to
 * the workspace until the user confirms the import preview.
 */
export class ImportBlobStore {
  private counter = 0;
  private readonly blobs = new Map<string, StoredBlob>();
  private readonly staging = new Map<string, StagingBlob>();
  private readonly sessionTotals = new Map<string, number>();

  private nextHandle(prefix: string): string {
    return `${prefix}_${++this.counter}`;
  }

  private addSessionBytes(sessionId: string, delta: number) {
    const next = (this.sessionTotals.get(sessionId) ?? 0) + delta;
    if (next > importLimits.totalBytes * 2) {
      throw new Error('导入会话缓存超过大小上限，请分批导入');
    }
    this.sessionTotals.set(sessionId, next);
  }

  registerBytes(
    sessionId: string,
    path: string,
    bytes: Uint8Array,
    mimeType = '',
  ): ImportBlobDescriptor {
    if (bytes.byteLength > importLimits.fileBytes) {
      throw new Error('单文件不能超过 50 MiB');
    }
    this.addSessionBytes(sessionId, bytes.byteLength);
    const handle = this.nextHandle('blob');
    const resolvedMime = guessImportMimeType(path, mimeType);
    const name = basename(path) || '未命名';
    this.blobs.set(handle, {
      handle,
      sessionId,
      path,
      name,
      mimeType: resolvedMime,
      bytes,
      finalized: true,
    });
    const inlineText =
      bytes.byteLength <= IMPORT_INLINE_TEXT_MAX_BYTES && isLikelyText(path, resolvedMime)
        ? decodeUtf8Text(bytes)
        : undefined;
    return {
      handle,
      path,
      name,
      size: bytes.byteLength,
      mimeType: resolvedMime,
      ...(inlineText !== undefined ? { inlineText } : {}),
    };
  }

  async registerFile(sessionId: string, file: File): Promise<ImportBlobDescriptor> {
    const path = file.webkitRelativePath || file.name;
    if (file.size > importLimits.fileBytes) {
      throw new Error('单文件不能超过 50 MiB');
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    return this.registerBytes(sessionId, path, bytes, file.type);
  }

  getBlob(sessionId: string, handle: string): StoredBlob {
    const record = this.blobs.get(handle);
    if (!record || record.sessionId !== sessionId) {
      throw new Error(`无效或已过期的导入文件句柄：${handle}`);
    }
    return record;
  }

  toFile(sessionId: string, handle: string, overrideName?: string, overrideMime?: string): File {
    const record = this.getBlob(sessionId, handle);
    const bytesCopy = new Uint8Array(record.bytes.byteLength);
    bytesCopy.set(record.bytes);
    return new File([bytesCopy], overrideName || record.name, {
      type: overrideMime || record.mimeType,
    });
  }

  readText(sessionId: string, handle: string): string {
    return decodeUtf8Text(this.getBlob(sessionId, handle).bytes);
  }

  readChunk(
    sessionId: string,
    handle: string,
    offset = 0,
    length = IMPORT_BLOB_CHUNK_MAX_BYTES,
    encoding: 'base64' | 'utf8' = 'base64',
  ): {
    handle: string;
    offset: number;
    length: number;
    totalBytes: number;
    eof: boolean;
    data: string;
  } {
    const record = this.getBlob(sessionId, handle);
    const safeOffset = Math.max(0, Math.min(Math.floor(offset), record.bytes.byteLength));
    const safeLength = Math.max(1, Math.min(Math.floor(length), IMPORT_BLOB_CHUNK_MAX_BYTES));
    const slice = record.bytes.subarray(safeOffset, safeOffset + safeLength);
    const data = encoding === 'utf8' ? new TextDecoder('utf-8').decode(slice) : encodeBase64Bytes(slice);
    return {
      handle,
      offset: safeOffset,
      length: slice.byteLength,
      totalBytes: record.bytes.byteLength,
      eof: safeOffset + slice.byteLength >= record.bytes.byteLength,
      data,
    };
  }

  async listZipEntries(sessionId: string, handle: string): Promise<ImportBlobDescriptor[]> {
    const record = this.getBlob(sessionId, handle);
    if (!record.zipEntries) {
      record.zipEntries = await unpackZipBounded(record.bytes);
    }
    const descriptors: ImportBlobDescriptor[] = [];
    for (const [entryPath, data] of Object.entries(record.zipEntries)) {
      descriptors.push(this.registerBytes(sessionId, entryPath, data));
    }
    return descriptors;
  }

  startStaging(sessionId: string, path: string, mimeType = ''): { handle: string } {
    const handle = this.nextHandle('staged');
    const resolvedMime = guessImportMimeType(path, mimeType);
    this.staging.set(handle, {
      handle,
      sessionId,
      path,
      name: basename(path) || '未命名',
      mimeType: resolvedMime,
      chunks: [],
      totalBytes: 0,
    });
    return { handle };
  }

  appendStagingChunk(
    sessionId: string,
    handle: string,
    chunkData: string,
    encoding: 'base64' | 'utf8' = 'base64',
  ): { totalBytes: number } {
    const staged = this.staging.get(handle);
    if (!staged || staged.sessionId !== sessionId) {
      throw new Error(`无效的暂存句柄：${handle}`);
    }
    const bytes =
      encoding === 'utf8' ? new TextEncoder().encode(chunkData) : decodeBase64Bytes(chunkData);
    if (staged.totalBytes + bytes.byteLength > importLimits.fileBytes) {
      throw new Error('暂存附件超过 50 MiB 上限');
    }
    this.addSessionBytes(sessionId, bytes.byteLength);
    staged.chunks.push(bytes);
    staged.totalBytes += bytes.byteLength;
    return { totalBytes: staged.totalBytes };
  }

  finishStaging(sessionId: string, handle: string): ImportBlobDescriptor {
    const staged = this.staging.get(handle);
    if (!staged || staged.sessionId !== sessionId) {
      throw new Error(`无效的暂存句柄：${handle}`);
    }
    const merged = new Uint8Array(staged.totalBytes);
    let offset = 0;
    for (const chunk of staged.chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.staging.delete(handle);
    this.blobs.set(handle, {
      handle,
      sessionId,
      path: staged.path,
      name: staged.name,
      mimeType: staged.mimeType,
      bytes: merged,
      finalized: true,
    });
    return {
      handle,
      path: staged.path,
      name: staged.name,
      size: merged.byteLength,
      mimeType: staged.mimeType,
    };
  }

  /** Read-only DOCX -> HTML extraction helper for sandbox sources (never writes to workspace). */
  async extractDocxHtml(
    sessionId: string,
    handle: string,
  ): Promise<{ htmlHandle: string; warnings: string[] }> {
    const record = this.getBlob(sessionId, handle);
    const mammoth = await import('mammoth/mammoth.browser');
    const converted = await mammoth.convertToHtml({
      arrayBuffer: record.bytes.slice().buffer as ArrayBuffer,
    });
    const htmlBytes = new TextEncoder().encode(converted.value);
    const descriptor = this.registerBytes(
      sessionId,
      `${record.path.replace(/\.docx$/i, '')}.html`,
      htmlBytes,
      'text/html',
    );
    return {
      htmlHandle: descriptor.handle,
      warnings: converted.messages.map((msg) => msg.message),
    };
  }

  /** Read-only PDF -> text extraction helper for sandbox sources (never writes to workspace). */
  async extractPdfText(sessionId: string, handle: string): Promise<{ textHandle: string }> {
    const record = this.getBlob(sessionId, handle);
    const pdfjs = await import('pdfjs-dist');
    const { default: worker } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = worker;
    const task = pdfjs.getDocument({ data: record.bytes, useSystemFonts: true });
    try {
      const pdf = await task.promise;
      if (pdf.numPages > 500) throw new Error('PDF 不能超过 500 页');
      const pages: string[] = [];
      for (let index = 1; index <= pdf.numPages; index++) {
        const page = await pdf.getPage(index);
        const content = await page.getTextContent();
        pages.push(
          content.items
            .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : ''))
            .join('')
            .trim(),
        );
        page.cleanup();
      }
      if (!pages.some((page) => page.trim())) {
        throw new Error('PDF 没有可提取的文字；扫描件需要先进行 OCR');
      }
      const markdown = pages.join('\n\n---\n\n') + '\n';
      const descriptor = this.registerBytes(
        sessionId,
        `${record.path.replace(/\.pdf$/i, '')}.md`,
        new TextEncoder().encode(markdown),
        'text/markdown',
      );
      return { textHandle: descriptor.handle };
    } finally {
      await task.destroy();
    }
  }

  /** Read-only EPUB -> spine HTML handles + media handles helper for sandbox sources. */
  async extractEpubChapters(
    sessionId: string,
    handle: string,
  ): Promise<{
    chapters: { path: string; htmlHandle: string }[];
    assets: ImportBlobDescriptor[];
  }> {
    const record = this.getBlob(sessionId, handle);
    const entries = await unpackZipBounded(record.bytes);
    const container = entries['META-INF/container.xml'];
    if (!container) throw new Error('EPUB 缺少目录信息');
    const containerXml = decodeUtf8Text(container);
    const rootfileMatch = containerXml.match(/full-path=["']([^"']+)["']/i);
    const packagePath = rootfileMatch?.[1];
    if (!packagePath || !entries[packagePath]) throw new Error('EPUB 缺少书籍信息');
    const opfXml = decodeUtf8Text(entries[packagePath]);
    const itemMap = new Map<string, string>();
    for (const match of opfXml.matchAll(/<item\b([^>]+)\/?>/gi)) {
      const attrs = match[1]!;
      const id = attrs.match(/\bid=["']([^"']+)["']/i)?.[1];
      const href = attrs.match(/\bhref=["']([^"']+)["']/i)?.[1];
      if (id && href) itemMap.set(id, href);
    }
    const spineIds = [...opfXml.matchAll(/<itemref\b[^>]*\bidref=["']([^"']+)["'][^>]*\/?>/gi)].map(
      (m) => m[1]!,
    );
    if (spineIds.length > importLimits.entries) {
      throw new Error('EPUB 章节超过 2,000 个，请分批导入');
    }
    const prefix = record.path.replace(/\.[^.]+$/, '');
    const base = parentPath(packagePath);
    const chapters: { path: string; htmlHandle: string }[] = [];
    for (const idref of spineIds) {
      const href = itemMap.get(idref);
      if (!href) continue;
      const chapterPath = `${base ? `${base}/` : ''}${decodeURIComponent(href.split('#')[0]!)}`;
      if (!entries[chapterPath]) throw new Error(`EPUB 缺少章节：${href}`);
      const fullPath = `${prefix}/${chapterPath}`;
      const desc = this.registerBytes(sessionId, fullPath, entries[chapterPath]!, 'text/html');
      chapters.push({ path: fullPath, htmlHandle: desc.handle });
    }
    const assets: ImportBlobDescriptor[] = [];
    for (const [entryPath, data] of Object.entries(entries)) {
      if (!/\.(png|jpe?g|gif|webp|svg|avif|mp3|mp4|ogg)$/i.test(entryPath)) continue;
      assets.push(this.registerBytes(sessionId, `${prefix}/${entryPath}`, data));
    }
    if (!chapters.length) throw new Error('EPUB 没有可导入的章节');
    return { chapters, assets };
  }

  releaseSession(sessionId: string): void {
    for (const [handle, record] of this.blobs.entries()) {
      if (record.sessionId === sessionId) this.blobs.delete(handle);
    }
    for (const [handle, staged] of this.staging.entries()) {
      if (staged.sessionId === sessionId) this.staging.delete(handle);
    }
    this.sessionTotals.delete(sessionId);
  }

  clear(): void {
    this.blobs.clear();
    this.staging.clear();
    this.sessionTotals.clear();
  }
}
