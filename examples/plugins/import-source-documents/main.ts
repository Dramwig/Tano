// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { convertTrelloOrRoamJson, parseCsvToMarkdownTable, sanitizeHtmlToMarkdown } from './model';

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
    id: 'html-documents',
    label: 'HTML 文档',
    detail: 'HTML · HTM',
    category: 'file',
    inputs: { extensions: ['.html', '.htm'] },
  },
  {
    id: 'word-documents',
    label: 'Word 文档',
    detail: 'DOCX',
    category: 'file',
    inputs: { extensions: ['.docx'] },
  },
  {
    id: 'tables-spreadsheets',
    label: 'CSV 与 TSV',
    detail: 'CSV · TSV',
    category: 'file',
    inputs: { extensions: ['.csv', '.tsv'] },
  },
  {
    id: 'json-boards',
    label: 'JSON 导出',
    detail: 'Trello · Roam Research 导出',
    category: 'file',
    inputs: { extensions: ['.json'] },
  },
];

async function readHandleUtf8(tano: TanoPluginApi, sessionId: string, handle: string, inlineText?: string): Promise<string> {
  if (typeof inlineText === 'string') return inlineText;
  const parts: string[] = [];
  let offset = 0;
  for (;;) {
    const chunk = await tano.services.call<{ data: string; length: number; eof: boolean }>('import', 'pipeline', {
      action: 'blob.read',
      sessionId,
      handle,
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

export default async function activate(tano: TanoPluginApi) {
  await tano.services.register('import.source', async (payload: PluginJson): Promise<PluginJson> => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('无效的 import.source 请求');
    }
    const req = payload as Record<string, unknown>;
    if (req.action === 'describe') return { sources: SOURCES };
    if (req.action !== 'convert') throw new Error(`不支持的 import.source 操作：${String(req.action)}`);

    const input = (req.input ?? {}) as { sessionId?: string; files?: BlobEntry[] };
    const sessionId = String(input.sessionId ?? '');
    const files = Array.isArray(input.files) ? input.files : [];

    const documents: Array<{ path: string; sourcePath: string; markdown: string }> = [];
    const warnings: Array<{ name: string; message: string }> = [];

    for (const file of files) {
      const ext = file.path.split('.').at(-1)?.toLowerCase() ?? '';
      try {
        if (ext === 'html' || ext === 'htm') {
          const raw = await readHandleUtf8(tano, sessionId, file.handle, file.inlineText);
          documents.push({
            path: `${file.path.replace(/\.[^.]+$/, '')}.md`,
            sourcePath: file.path,
            markdown: sanitizeHtmlToMarkdown(raw),
          });
        } else if (ext === 'docx') {
          const extracted = await tano.services.call<{ htmlHandle: string; warnings: string[] }>('import', 'pipeline', {
            action: 'extract.docxHtml',
            sessionId,
            handle: file.handle,
          });
          const html = await readHandleUtf8(tano, sessionId, extracted.htmlHandle);
          documents.push({
            path: `${file.path.replace(/\.[^.]+$/, '')}.md`,
            sourcePath: file.path,
            markdown: sanitizeHtmlToMarkdown(html),
          });
          for (const msg of extracted.warnings) warnings.push({ name: file.path, message: msg });
        } else if (ext === 'csv' || ext === 'tsv') {
          const raw = await readHandleUtf8(tano, sessionId, file.handle, file.inlineText);
          documents.push({
            path: `${file.path.replace(/\.[^.]+$/, '')}.md`,
            sourcePath: file.path,
            markdown: parseCsvToMarkdownTable(raw, ext === 'tsv' ? '\t' : ','),
          });
        } else if (ext === 'json') {
          const raw = await readHandleUtf8(tano, sessionId, file.handle, file.inlineText);
          documents.push(...convertTrelloOrRoamJson(raw, file.path));
        } else {
          warnings.push({ name: file.path, message: `不支持的文件扩展名：.${ext}` });
        }
      } catch (error) {
        warnings.push({
          name: file.path,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { documents, attachments: [], warnings };
  });
}
