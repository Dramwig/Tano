import type { AssistantAttachmentInfo, AssistantMediaAttachment, AssistantMediaKind } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n/i18n';

export const maxAssistantAttachments = 10;
export const assistantAttachmentBytes = { text: 128 * 1024, media: 4 * 1024 * 1024 };
export { assistantClipboardSeparator } from '@tano.page/protocol/assistant-language';

const mediaTypes: Readonly<Record<string, string>> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  gif: 'image/gif', pdf: 'application/pdf',
};
const officeTypes: Readonly<Record<string, string>> = {
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const genericMime = 'application/octet-stream';
const validMime = /^[a-z0-9.+_-]+\/[a-z0-9.+_-]+$/;

export interface AssistantDraftAttachment {
  id: string;
  file: File;
  name: string;
  kind: AssistantMediaKind;
  mime: string;
  fingerprint?: string;
  workspacePath?: string;
}

export interface AssistantWorkspaceFileAttachment {
  name: string;
  path: string;
  mime: string;
  size: number;
}

export interface ReadAssistantAttachmentsOptions {
  /** Prefer passing workspace-relative paths for non-image workspace files instead of base64 uploads. */
  preferWorkspacePath?: boolean;
  /** Whether the model has tools able to read `workspaceFiles` paths on demand (default true). */
  allowWorkspacePathFallback?: boolean;
  /** Optional text extractor fallback when the connection cannot receive binary media directly. */
  fallbackText?: (bytes: Uint8Array, name: string) => Promise<string | undefined>;
}

/**
 * Workspace files that should be mounted as assistant attachments when dragged or `@`-mentioned:
 * multimodal images (png/jpg/jpeg/webp/gif) plus PDF and Office documents.
 * Markdown/data tables use `assistant.files`; code/text/media/other binaries stay path-only `@path` references.
 */
export function isWorkspaceAttachableFile(path: string): boolean {
  const extension = /\.([^.]+)$/.exec(path.trim())?.[1]?.toLowerCase() ?? '';
  return Object.hasOwn(mediaTypes, extension) || Object.hasOwn(officeTypes, extension);
}

export function clipboardAssistantFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  let sawDirectory = false;
  if (data.items?.length) {
    const fromItems = Array.from(data.items).flatMap(item => {
      if (item.kind !== 'file') return [];
      const entry = (item as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null }).webkitGetAsEntry?.();
      if (entry?.isDirectory) {
        sawDirectory = true;
        return [];
      }
      const file = item.getAsFile();
      return file ? [file] : [];
    });
    if (fromItems.length || sawDirectory) return fromItems;
  }
  return Array.from(data.files ?? []);
}

export async function fingerprintAttachmentFile(file: File): Promise<string> {
  const data = typeof file.arrayBuffer === 'function'
    ? await file.arrayBuffer()
    : await readClipboardFile(file, true) as ArrayBuffer;
  const bytes = new Uint8Array(data);
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    } catch { /* Fall back to deterministic local hash when WebCrypto is unavailable. */ }
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    h1 = Math.imul(h1 ^ byte, 0x01000193);
    h2 = Math.imul(h2 ^ ((byte + i) & 0xff), 0x01000193);
  }
  return `${bytes.length.toString(16)}-${(h1 >>> 0).toString(16).padStart(8, '0')}-${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function describeAssistantAttachment(file: File, fingerprint?: string, workspacePath?: string): AssistantDraftAttachment | undefined {
  const extension = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? '';
  const media = Object.values(mediaTypes).find(type => type === file.type)
    ?? (Object.hasOwn(mediaTypes, extension) ? mediaTypes[extension] : undefined);
  const name = file.name.trim().slice(0, 255);
  if (!name) return;
  const kind = media === 'application/pdf' ? 'pdf' : media ? 'image' : 'file';
  const reportedMime = file.type.length <= 127 && validMime.test(file.type) && file.type !== genericMime ? file.type : undefined;
  const officeMime = Object.hasOwn(officeTypes, extension) ? officeTypes[extension] : undefined;
  return {
    id: crypto.randomUUID(),
    file,
    name,
    kind,
    mime: media ?? officeMime ?? reportedMime ?? genericMime,
    ...(fingerprint ? { fingerprint } : {}),
    ...(workspacePath ? { workspacePath } : {}),
  };
}

function readClipboardFile(file: Blob, asText: boolean): Promise<string | ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result!);
    reader.onerror = reader.onabort = () => reject(reader.error);
    if (asText) reader.readAsArrayBuffer(file);
    else reader.readAsDataURL(file);
  });
}

function decodeAttachmentText(data: ArrayBuffer): string | undefined {
  const bytes = new Uint8Array(data);
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
    : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    const content = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    if (!/[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(content)) return content;
  } catch { /* Binary attachments are sent in the provider's file format. */ }
}

export async function readAssistantAttachments(
  attachments: readonly AssistantDraftAttachment[],
  accepts: (kind: AssistantMediaKind) => boolean,
  signal: AbortSignal,
  options?: ReadAssistantAttachmentsOptions,
) {
  const texts: { name: string; content: string }[] = [];
  const media: AssistantMediaAttachment[] = [];
  const workspaceFiles: AssistantWorkspaceFileAttachment[] = [];
  const info: AssistantAttachmentInfo[] = [];
  let textBytes = 0, mediaBytes = 0;
  for (const { file, kind, name, mime, workspacePath } of attachments) {
    signal.throwIfAborted();
    const displayName = workspacePath ?? name;
    let bytes: ArrayBuffer | undefined;
    let content: string | undefined;
    if (kind === 'file') {
      try {
        bytes = await readClipboardFile(file, true) as ArrayBuffer;
        content = decodeAttachmentText(bytes);
      }
      catch { throw new Error(t('无法读取附件：{0}', [displayName])); }
    }
    signal.throwIfAborted();
    if (content !== undefined) {
      textBytes += new TextEncoder().encode(content).length;
      if (textBytes > assistantAttachmentBytes.text) throw new Error(t('附件超过大小限制：{0}', [displayName]));
      texts.push({ name: displayName, content });
      info.push({ name: displayName, kind: 'text' });
      continue;
    }
    const accepted = accepts(kind);
    const allowPathFallback = options?.allowWorkspacePathFallback ?? true;
    if (workspacePath && ((kind !== 'image' && options?.preferWorkspacePath) || (!accepted && allowPathFallback))) {
      workspaceFiles.push({ name, path: workspacePath, mime, size: bytes?.byteLength ?? file.size });
      info.push({ name: displayName, kind });
      continue;
    }
    if (!accepted) {
      if (options?.fallbackText && kind !== 'image') {
        try {
          bytes ??= await readClipboardFile(file, true) as ArrayBuffer;
        } catch {
          throw new Error(t('无法读取附件：{0}', [displayName]));
        }
        signal.throwIfAborted();
        const extracted = await options.fallbackText(new Uint8Array(bytes), name).catch(() => undefined);
        signal.throwIfAborted();
        if (extracted !== undefined) {
          const encoded = new TextEncoder().encode(extracted);
          let finalText = extracted;
          if (textBytes + encoded.length > assistantAttachmentBytes.text) {
            const budget = Math.max(0, assistantAttachmentBytes.text - textBytes);
            if (budget < 128) throw new Error(t('附件超过大小限制：{0}', [displayName]));
            const decoder = new TextDecoder('utf-8');
            finalText = `${decoder.decode(encoded.slice(0, budget - 64))}\n\n[附件内容已按文本上限截断]`;
          }
          textBytes += new TextEncoder().encode(finalText).length;
          texts.push({ name: displayName, content: finalText });
          info.push({ name: displayName, kind: 'text' });
          continue;
        }
      }
      throw new Error(t('当前模型连接无法接收此附件：{0}。请切换连接或移除附件。', [displayName]));
    }
    const mediaFile = bytes ? new Blob([bytes], { type: mime }) : file;
    mediaBytes += mediaFile.size;
    if (mediaBytes > assistantAttachmentBytes.media) throw new Error(t('附件超过大小限制：{0}', [displayName]));
    try {
      const url = await readClipboardFile(mediaFile, false) as string;
      media.push({ name, mime, data: url.slice(url.indexOf(',') + 1) });
      info.push({ name: displayName, kind });
    } catch {
      throw new Error(t('无法读取附件：{0}', [displayName]));
    }
  }
  return { texts, media, ...(workspaceFiles.length ? { workspaceFiles } : {}), info };
}
