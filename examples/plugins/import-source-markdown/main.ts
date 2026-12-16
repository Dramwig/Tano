// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import {
  isIgnoredVaultEntry,
  isMarkdownOrTextPath,
  normalizeLineEndings,
  stripNotionPathIds,
} from './model';

interface BlobEntry {
  handle: string;
  path: string;
  name: string;
  size: number;
  mimeType: string;
  inlineText?: string;
}

const SOURCES: PluginJson[] = [
  {
    id: 'markdown-files',
    label: '文本与 Markdown',
    detail: 'MD · Markdown · TXT · LOG',
    category: 'file',
    inputs: { extensions: ['.md', '.markdown', '.txt', '.log'], directory: true },
  },
  {
    id: 'obsidian-vault',
    label: 'Obsidian 仓库',
    detail: 'Markdown · Vault ZIP',
    category: 'platform',
    inputs: { extensions: ['.md', '.markdown', '.zip'], directory: true },
  },
  {
    id: 'notion-export',
    label: 'Notion 导出包',
    detail: 'Markdown / CSV · ZIP',
    category: 'platform',
    inputs: { extensions: ['.zip', '.md', '.markdown'] },
  },
];

async function readAllUtf8(tano: TanoPluginApi, sessionId: string, entry: BlobEntry): Promise<string> {
  if (typeof entry.inlineText === 'string') return entry.inlineText;
  const parts: string[] = [];
  let offset = 0;
  for (;;) {
    const chunk = await tano.services.call<{ data: string; length: number; eof: boolean }>('import', 'pipeline', {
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

async function listAllZipEntries(tano: TanoPluginApi, sessionId: string, handle: string): Promise<BlobEntry[]> {
  const all: BlobEntry[] = [];
  let offset = 0;
  for (;;) {
    const page = await tano.services.call<{ entries: BlobEntry[]; hasMore: boolean }>('import', 'pipeline', {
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

async function stageLargeMarkdown(
  tano: TanoPluginApi,
  sessionId: string,
  path: string,
  markdown: string,
): Promise<{ markdown?: string; markdownHandle?: string }> {
  if (markdown.length <= 24 * 1024) return { markdown };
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
      return { sources: SOURCES };
    }
    if (req.action !== 'convert') {
      throw new Error(`不支持的 import.source 操作：${String(req.action)}`);
    }

    const sourceId = String(req.sourceId ?? 'markdown-files');
    const isNotion = sourceId === 'notion-export';
    const input = (req.input ?? {}) as { sessionId?: string; files?: BlobEntry[] };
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

    async function handleEntry(entry: BlobEntry, fullSourcePath: string, depth = 0): Promise<void> {
      if (isIgnoredVaultEntry(fullSourcePath)) return;
      if (entry.path.toLowerCase().endsWith('.zip')) {
        if (depth >= 3) {
          warnings.push({ name: fullSourcePath, message: 'ZIP 嵌套不能超过 3 层' });
          return;
        }
        const prefix = fullSourcePath.replace(/\.zip$/i, '');
        const nested = await listAllZipEntries(tano, sessionId, entry.handle);
        for (const child of nested) {
          await handleEntry(child, `${prefix}/${child.path}`, depth + 1);
        }
        return;
      }
      if (isMarkdownOrTextPath(entry.path)) {
        const raw = await readAllUtf8(tano, sessionId, entry);
        const markdown = normalizeLineEndings(raw);
        const outPath = isNotion ? stripNotionPathIds(fullSourcePath) : fullSourcePath;
        const payloadContent = await stageLargeMarkdown(tano, sessionId, outPath, markdown);
        documents.push({
          path: outPath,
          sourcePath: fullSourcePath,
          ...payloadContent,
        });
        return;
      }
      // Binary attachments (including > 400 KiB files) pass through via zero-copy pipeline handle.
      attachments.push({
        path: isNotion ? stripNotionPathIds(fullSourcePath) : fullSourcePath,
        sourcePath: fullSourcePath,
        mimeType: entry.mimeType,
        handle: entry.handle,
      });
    }

    for (const file of files) {
      try {
        await handleEntry(file, file.path, 0);
      } catch (error) {
        warnings.push({
          name: file.path,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { documents, attachments, warnings };
  });
}
