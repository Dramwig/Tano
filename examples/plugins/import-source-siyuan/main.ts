// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { convertSiyuanJsonToMarkdown, resolveSiyuanOutputPath, type SiyuanNode } from './model';

interface BlobEntry {
  handle: string;
  path: string;
  name: string;
  size: number;
  mimeType: string;
  inlineText?: string;
}

const SIYUAN_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 18V7l5 4 3-5 3 5 5-4v11"/><path d="M4 18h16"/></svg>';

const SOURCE_DESCRIPTOR: PluginJson = {
  id: 'siyuan',
  label: '思源笔记',
  detail: '.sy.zip · .sy 思源导出包',
  icon: SIYUAN_ICON_SVG,
  color: '#d23f31',
  category: 'extension',
  inputs: {
    extensions: ['.sy.zip', '.sy'],
  },
};

async function readAllUtf8(tano: TanoPluginApi, sessionId: string, entry: BlobEntry): Promise<string> {
  if (typeof entry.inlineText === 'string') return entry.inlineText;
  const parts: string[] = [];
  let offset = 0;
  for (;;) {
    const chunk = await tano.services.call<{
      data: string;
      length: number;
      eof: boolean;
    }>('import', 'pipeline', {
      action: 'blob.read',
      sessionId,
      handle: entry.handle,
      offset,
      length: 32 * 1024,
      encoding: 'utf8',
    });
    parts.push(chunk.data);
    offset += chunk.length;
    if (chunk.eof || chunk.length === 0) break;
  }
  return parts.join('');
}

async function listAllZipEntries(
  tano: TanoPluginApi,
  sessionId: string,
  handle: string,
): Promise<BlobEntry[]> {
  const all: BlobEntry[] = [];
  let offset = 0;
  for (;;) {
    const page = await tano.services.call<{
      entries: BlobEntry[];
      hasMore: boolean;
    }>('import', 'pipeline', {
      action: 'blob.zipList',
      sessionId,
      handle,
      offset,
      limit: 100,
    });
    all.push(...page.entries);
    if (!page.hasMore || page.entries.length === 0) break;
    offset += page.entries.length;
  }
  return all;
}

async function stageLargeMarkdownIfNeeded(
  tano: TanoPluginApi,
  sessionId: string,
  path: string,
  markdown: string,
): Promise<{ markdown?: string; markdownHandle?: string }> {
  // Keep capability-bridge responses well below the 64 KiB JSON limit.
  if (markdown.length <= 24 * 1024) {
    return { markdown };
  }
  const { handle } = await tano.services.call<{ handle: string }>('import', 'pipeline', {
    action: 'blob.stageStart',
    sessionId,
    path,
    mimeType: 'text/markdown',
  });
  for (let i = 0; i < markdown.length; i += 16 * 1024) {
    await tano.services.call('import', 'pipeline', {
      action: 'blob.stageAppend',
      sessionId,
      handle,
      data: markdown.slice(i, i + 16 * 1024),
      encoding: 'utf8',
    });
  }
  await tano.services.call('import', 'pipeline', {
    action: 'blob.stageFinish',
    sessionId,
    handle,
  });
  return { markdownHandle: handle };
}

export default async function activate(tano: TanoPluginApi) {
  await tano.services.register('import.source', async (payload: PluginJson): Promise<PluginJson> => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('无效的 import.source 请求');
    }
    const req = payload as Record<string, unknown>;
    if (req.action === 'describe') {
      return { sources: [SOURCE_DESCRIPTOR] };
    }
    if (req.action !== 'convert') {
      throw new Error(`不支持的 import.source 操作：${String(req.action)}`);
    }

    const input = (req.input ?? {}) as {
      sessionId?: string;
      files?: BlobEntry[];
    };
    const sessionId = String(input.sessionId ?? '');
    const files = Array.isArray(input.files) ? input.files : [];
    const documents: Array<{
      path: string;
      sourcePath: string;
      markdown?: string;
      markdownHandle?: string;
    }> = [];
    const attachments: Array<{
      path: string;
      sourcePath: string;
      mimeType: string;
      handle: string;
    }> = [];
    const warnings: Array<{ name: string; message: string }> = [];

    for (const file of files) {
      const lower = file.path.toLowerCase();
      if (lower.endsWith('.sy.zip') || lower.endsWith('.zip')) {
        const archivePrefix = file.path.replace(/(?:\.sy)?\.zip$/i, '');
        const entries = await listAllZipEntries(tano, sessionId, file.handle);
        const syEntries = entries.filter((entry) => entry.path.toLowerCase().endsWith('.sy'));
        const parsedDocs: Array<{ entry: BlobEntry; title: string; markdown: string }> = [];
        const titleByDirId = new Map<string, string>();

        for (const entry of syEntries) {
          try {
            const raw = await readAllUtf8(tano, sessionId, entry);
            const node = JSON.parse(raw) as SiyuanNode;
            const converted = convertSiyuanJsonToMarkdown(raw);
            parsedDocs.push({ entry, ...converted });
            const stem = entry.name.replace(/\.sy$/i, '');
            const id = node.ID ?? node.Properties?.id ?? stem;
            if (id) titleByDirId.set(id, converted.title);
            if (stem) titleByDirId.set(stem, converted.title);
          } catch (error) {
            warnings.push({
              name: `${archivePrefix}/${entry.path}`,
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }

        for (const doc of parsedDocs) {
          const outPath = `${archivePrefix}/${resolveSiyuanOutputPath(doc.entry.path, doc.title, titleByDirId)}`;
          const contentPayload = await stageLargeMarkdownIfNeeded(tano, sessionId, outPath, doc.markdown);
          documents.push({
            path: outPath,
            sourcePath: `${archivePrefix}/${doc.entry.path}`,
            ...contentPayload,
          });
        }

        // Pass through binary assets (including > 400 KiB images/PDFs) by zero-copy pipeline handle!
        for (const entry of entries) {
          if (entry.path.toLowerCase().endsWith('.sy')) continue;
          if (entry.path.split('/').some((part) => part.startsWith('.'))) continue;
          attachments.push({
            path: `${archivePrefix}/${entry.path}`,
            sourcePath: `${archivePrefix}/${entry.path}`,
            mimeType: entry.mimeType,
            handle: entry.handle,
          });
        }
      } else if (lower.endsWith('.sy')) {
        try {
          const raw = await readAllUtf8(tano, sessionId, file);
          const { title, markdown } = convertSiyuanJsonToMarkdown(raw);
          const outPath = resolveSiyuanOutputPath(file.path, title, new Map());
          const contentPayload = await stageLargeMarkdownIfNeeded(tano, sessionId, outPath, markdown);
          documents.push({
            path: outPath,
            sourcePath: file.path,
            ...contentPayload,
          });
        } catch (error) {
          warnings.push({
            name: file.path,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      } else {
        warnings.push({ name: file.path, message: '仅支持思源笔记 .sy.zip 压缩包或 .sy 文档' });
      }
    }

    return { documents, attachments, warnings };
  });
}
