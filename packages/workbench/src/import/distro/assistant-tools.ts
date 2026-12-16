// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import type { AssistantProposal, AssistantRequest, PluginJson } from '@tano.page/protocol';
import type { ImportPipelineService } from '../types';

export const IMPORT_EXTENSION_NAMESPACE = 'tano.import';
export const IMPORT_RUN_ACTION = 'run_import';
export const IMPORT_TOOL_NAMES = new Set(['preview_import', 'run_import']);

const activeImportServices = new WeakMap<Pinia, ImportPipelineService>();
let latestImportService: ImportPipelineService | undefined;

export function registerWorkbenchImportService(
  pinia: Pinia,
  service: ImportPipelineService,
): () => void {
  activeImportServices.set(pinia, service);
  latestImportService = service;
  return () => {
    if (activeImportServices.get(pinia) === service) {
      activeImportServices.delete(pinia);
    }
    if (latestImportService === service) {
      latestImportService = undefined;
    }
  };
}

export function resolveWorkbenchImportService(
  pinia = getActivePinia(),
): ImportPipelineService | undefined {
  if (pinia) return activeImportServices.get(pinia);
  return latestImportService;
}

export function buildImportAssistantTools(options?: {
  readOnly?: boolean;
}): NonNullable<AssistantRequest['tools']> {
  const tools: NonNullable<AssistantRequest['tools']> = [
    {
      type: 'function',
      function: {
        name: 'preview_import',
        description:
          '通过 tano.import 导入管线预览指定来源的导入结果（返回文档列表、附件大小与提示），不写入工作区任何文件；若未提供 files 则列出当前可用导入来源。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            sourceId: {
              type: 'string',
              description: '可选：导入来源 ID（如 siyuan、markdown-files、evernote-enex 等）；省略时按扩展名自动匹配',
            },
            files: {
              type: 'array',
              description: '待预览的输入文件列表（文本或 Base64 内容）',
              items: {
                type: 'object',
                required: ['path'],
                properties: {
                  path: { type: 'string', description: '相对文件名或路径，例如 notes.sy.zip 或 note.md' },
                  content: { type: 'string', description: 'UTF-8 文本内容（与 contentBase64 二选一）' },
                  contentBase64: { type: 'string', description: 'Base64 编码内容（适用于二进制或 ZIP 文件）' },
                  mimeType: { type: 'string', description: '可选 MIME 类型' },
                },
              },
            },
            typeset: {
              type: 'boolean',
              description: '可选：若已启用 typeset.format 排版整理模块，预览时一并整理 Markdown 排版',
            },
          },
        },
      },
    },
  ];

  if (!options?.readOnly) {
    tools.push({
      type: 'function',
      function: {
        name: 'run_import',
        description:
          '发起导入落盘提案（写操作），须经用户确认后才会由导入管线写入工作区文件并处理同名冲突与附件。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['previewId'],
          properties: {
            previewId: {
              type: 'string',
              description: '由 preview_import 返回的预览 ID',
            },
            destinationFolder: {
              type: 'string',
              description: '可选：目标文件夹路径；留空则导入到工作区根目录',
            },
            destination: {
              type: 'string',
              enum: ['root', 'existing', 'new'],
              description: '可选：目标位置模式（root 根目录、existing 已有文件夹、new 新建文件夹）',
            },
            typeset: {
              type: 'boolean',
              description: '可选：落盘前是否调用 typeset.format 整理排版（提供者缺席时自动忽略）',
            },
          },
        },
      },
    });
  }

  return tools;
}

export type ImportAssistantToolOutcome =
  | { kind: 'result'; data: unknown; attachments?: undefined }
  | { kind: 'proposal'; proposal: AssistantProposal };

export async function executeImportAssistantTool(
  service: ImportPipelineService,
  name: string,
  args: Record<string, unknown>,
  context: { workspaceId: string; runId: string; readOnly?: boolean },
): Promise<ImportAssistantToolOutcome> {
  if (name === 'preview_import') {
    const sourceId = typeof args.sourceId === 'string' && args.sourceId.trim() ? args.sourceId.trim() : undefined;
    const rawFiles = Array.isArray(args.files) ? args.files : [];
    const textFiles = rawFiles
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && typeof (item as Record<string, unknown>).path === 'string')
      .map((item) => ({
        path: String(item.path),
        ...(typeof item.content === 'string' ? { content: item.content } : {}),
        ...(typeof item.contentBase64 === 'string' ? { contentBase64: item.contentBase64 } : {}),
        ...(typeof item.mimeType === 'string' ? { mimeType: item.mimeType } : {}),
      }));

    const sources = await service.listSources();
    if (!textFiles.length) {
      return {
        kind: 'result',
        data: {
          typesetAvailable: service.isTypesetAvailable(),
          sources: sources.map((src) => ({
            id: src.id,
            label: src.label,
            detail: src.detail,
            category: src.category,
            inputs: src.inputs,
            connection: src.connection,
            domain: src.domain,
          })),
        },
      };
    }

    const preview = await service.preview({
      sourceId,
      textFiles,
      typeset: args.typeset === true,
    });
    return {
      kind: 'result',
      data: {
        previewId: preview.previewId,
        sourceId: preview.sourceId,
        sourceLabel: preview.sourceLabel,
        typesetAvailable: service.isTypesetAvailable(),
        typesetApplied: preview.typesetApplied,
        documents: preview.documents,
        attachments: preview.attachments,
        warnings: preview.warnings,
      },
    };
  }

  if (name === 'run_import') {
    if (context.readOnly) {
      throw new Error('当前工作区为只读模式，不能执行导入写入');
    }
    const previewId = typeof args.previewId === 'string' ? args.previewId.trim() : '';
    if (!previewId) throw new Error('run_import 缺少有效的 previewId，请先调用 preview_import');
    const preview = service.getPreview(previewId);
    if (!preview) throw new Error('导入预览已过期或不存在，请重新调用 preview_import');

    const destinationFolder =
      typeof args.destinationFolder === 'string' ? args.destinationFolder.trim() : '';
    const destination =
      args.destination === 'root' || args.destination === 'existing' || args.destination === 'new'
        ? args.destination
        : destinationFolder
          ? 'existing'
          : 'root';
    const typeset = args.typeset === true;

    const payload: Record<string, PluginJson> = {
      previewId,
      destinationFolder,
      destination,
      typeset,
      workspaceId: context.workspaceId,
    };

    const summaryLines = [
      `导入来源：${preview.sourceLabel}（${preview.sourceId}）`,
      `目标位置：${destination === 'root' ? '工作区根目录' : destinationFolder || '新建文件夹'}`,
      `文档数量：${preview.documents.length} 篇`,
      `附件数量：${preview.attachments.length} 个`,
      ...(typeset && service.isTypesetAvailable() ? ['排版整理：已开启（typeset.format）'] : []),
      '',
      ...preview.documents.slice(0, 20).map((doc) => `- ${doc.path}`),
      ...(preview.documents.length > 20 ? [`- … 其余 ${preview.documents.length - 20} 篇文档`] : []),
    ];

    const proposal: AssistantProposal = {
      id: crypto.randomUUID(),
      runId: context.runId,
      workspaceId: context.workspaceId,
      kind: 'extension',
      path: destinationFolder || '导入文档',
      base: '',
      reason: `确认导入 ${preview.documents.length} 篇文档${preview.attachments.length ? `与 ${preview.attachments.length} 个附件` : ''}（${preview.sourceLabel}）`,
      content: summaryLines.join('\n'),
      status: 'ready',
      extensionAction: {
        namespace: IMPORT_EXTENSION_NAMESPACE,
        action: IMPORT_RUN_ACTION,
        label: '确认导入到工作区',
        effect: 'write',
        payload,
      },
    };
    return { kind: 'proposal', proposal };
  }

  throw new Error(`未知导入助手工具：${name}`);
}

export async function applyImportProposal(
  service: ImportPipelineService,
  payload: unknown,
  options?: {
    importAsset?: (file: File, documentPath: string) => Promise<string>;
  },
): Promise<{ before: string; after: string; hash: string; fileId: string }> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('导入提案参数无效');
  }
  const data = payload as Record<string, unknown>;
  const previewId = typeof data.previewId === 'string' ? data.previewId : '';
  const workspaceId = typeof data.workspaceId === 'string' ? data.workspaceId : '';
  const destinationFolder = typeof data.destinationFolder === 'string' ? data.destinationFolder : '';
  const destination =
    data.destination === 'root' || data.destination === 'existing' || data.destination === 'new'
      ? data.destination
      : destinationFolder
        ? 'existing'
        : 'root';
  const typeset = data.typeset === true;

  const receipt = await service.confirm(previewId, {
    destination,
    folderName: destinationFolder,
    expectedWorkspaceId: workspaceId,
    typeset,
    importAsset: options?.importAsset,
  });

  return {
    before: '',
    after: JSON.stringify(
      {
        folder: receipt.folder,
        paths: receipt.paths,
        issues: receipt.issues,
      },
      null,
      2,
    ),
    hash: previewId,
    fileId: receipt.paths[0] ?? 'import',
  };
}

export function createImportAssistantToolsProvider(
  service: ImportPipelineService,
  options?: {
    getImportAsset?: () => ((file: File, documentPath: string) => Promise<string>) | undefined;
  },
) {
  return {
    id: 'import',
    namespace: IMPORT_EXTENSION_NAMESPACE,
    summary: '导入管线：预览文件或第三方来源的导入结果（preview_import），并在用户确认提案后落盘（run_import）',
    listTools: ({ workspaceReadOnly }: { workspaceReadOnly: boolean; inline: boolean; background: boolean }) =>
      buildImportAssistantTools({ readOnly: workspaceReadOnly }),
    toolLabel: (name: string) => {
      if (name === 'preview_import') return '预览导入内容';
      if (name === 'run_import') return '确认导入到工作区';
      return undefined;
    },
    executeTool: (
      name: string,
      args: Record<string, unknown>,
      context: { workspaceId: string; runId: string; readOnly: boolean },
    ) => executeImportAssistantTool(service, name, args, context),
    applyProposal: (action: string, payload: unknown) => {
      if (action !== IMPORT_RUN_ACTION) {
        throw new Error(`不支持的导入提案操作：${action}`);
      }
      return applyImportProposal(service, payload, {
        importAsset: options?.getImportAsset?.(),
      });
    },
  };
}
