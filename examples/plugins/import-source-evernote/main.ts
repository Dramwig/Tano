// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, TanoPluginApi } from '@tano.page/workbench/plugin-sdk';
import { enmlToMarkdown, parseEnexXml } from './model';

interface BlobEntry {
  handle: string;
  path: string;
  name: string;
  size: number;
  mimeType: string;
  inlineText?: string;
}

const SOURCE_DESCRIPTOR: PluginJson = {
  id: 'evernote-enex',
  label: '印象笔记 ENEX',
  detail: 'ENEX 笔记导出',
  category: 'platform',
  inputs: {
    extensions: ['.enex'],
  },
};

function sanitizeName(name: string): string {
  return (
    name
      .normalize('NFC')
      .replace(/[\\/<>:"|?*\u0000-\u001f]/g, '_')
      .replace(/^\.+|[. ]+$/g, '')
      .trim()
      .slice(0, 64) || '未命名'
  );
}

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

async function stageBase64Attachment(
  tano: TanoPluginApi,
  sessionId: string,
  path: string,
  mimeType: string,
  base64: string,
): Promise<string> {
  const { handle } = await tano.services.call<{ handle: string }>('import', 'pipeline', {
    action: 'blob.stageStart',
    sessionId,
    path,
    mimeType,
  });
  // Base64 chunk length MUST be a multiple of 4 and well under 64 KiB bridge limit (32 KiB base64 ≈ 24 KiB binary).
  const chunkChars = 32 * 1024;
  for (let offset = 0; offset < base64.length; offset += chunkChars) {
    await tano.services.call('import', 'pipeline', {
      action: 'blob.stageAppend',
      sessionId,
      handle,
      data: base64.slice(offset, offset + chunkChars),
      encoding: 'base64',
    });
  }
  await tano.services.call('import', 'pipeline', {
    action: 'blob.stageFinish',
    sessionId,
    handle,
  });
  return handle;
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

    const input = (req.input ?? {}) as { sessionId?: string; files?: BlobEntry[] };
    const sessionId = String(input.sessionId ?? '');
    const files = Array.isArray(input.files) ? input.files : [];

    const documents: Array<{ path: string; sourcePath: string; markdown: string }> = [];
    const attachments: Array<{ path: string; sourcePath: string; mimeType: string; handle: string }> = [];
    const warnings: Array<{ name: string; message: string }> = [];

    for (const file of files) {
      try {
        const xml = await readAllUtf8(tano, sessionId, file);
        const notes = parseEnexXml(xml);
        const prefix = file.path.replace(/\.[^.]+$/, '');
        for (const [index, note] of notes.entries()) {
          const resourceMap = new Map<string, string>();
          for (const [resIdx, res] of note.resources.entries()) {
            const suffix =
              res.mime.split('/')[1]?.replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') || 'bin';
            const relAssetPath = `附件/${index + 1}-${resIdx + 1}.${suffix}`;
            const fullAssetPath = `${prefix}/${relAssetPath}`;
            // Stage even > 400 KiB embedded resources cleanly via pipeline handles!
            const handle = await stageBase64Attachment(tano, sessionId, fullAssetPath, res.mime, res.base64);
            attachments.push({
              path: fullAssetPath,
              sourcePath: fullAssetPath,
              mimeType: res.mime,
              handle,
            });
            resourceMap.set(res.md5Hex.toLowerCase(), relAssetPath);
          }
          const docPath = `${prefix}/${index + 1}-${sanitizeName(note.title)}.md`;
          const body = enmlToMarkdown(note.enml, resourceMap);
          documents.push({
            path: docPath,
            sourcePath: docPath,
            markdown: `# ${note.title.replace(/[\r\n]/g, ' ')}\n\n${body}\n`,
          });
        }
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
