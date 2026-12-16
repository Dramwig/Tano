// SPDX-License-Identifier: Apache-2.0
import type { AssistantRequest } from '@tano.page/protocol';
import type { TrustedAssistantToolsProvider } from '@tano.page/workbench/shell/contributions/assistant-tools';
import type { TemplatesModuleService } from './service';
import { parseTemplateListPayload, parseTemplateRenderPayload } from './service';

export const TEMPLATES_EXTENSION_NAMESPACE = 'tano.templates';

const TOOL_LABELS: Record<string, string> = {
  list_templates: '列出可用文档模板',
  render_template: '渲染文档模板',
};

function buildTemplatesAssistantTools(): NonNullable<AssistantRequest['tools']> {
  return [
    {
      type: 'function',
      function: {
        name: 'list_templates',
        description:
          '只读列出当前可用的内置模板与工作区模板摘要（包含 id、name、shape、source、variables，不暴露 .tano/ 路径）。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            source: {
              type: 'string',
              enum: ['all', 'builtin', 'workspace'],
              description: '按模板来源筛选（默认 all）',
            },
            shape: {
              type: 'string',
              enum: ['page', 'pages', 'folder'],
              description: '按模板结构筛选（可选）',
            },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'render_template',
        description:
          '只读渲染指定 templateId 或自定义模板正文，支持内置日期变量（date/time/weekday/week/yesterday/tomorrow/date:格式）与变量提供者，不修改工作区文件。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            templateId: { type: 'string', description: '模板 ID（来自 list_templates）' },
            content: { type: 'string', description: '直接传入的模板 Markdown 正文' },
            variables: { type: 'object', description: '模板变量键值表（字符串值）' },
            weekStart: { type: 'string', enum: ['monday', 'sunday'], description: '周起始日（默认 monday）' },
          },
        },
      },
    },
  ];
}

export function createTemplatesAssistantToolsProvider(
  service: TemplatesModuleService,
): TrustedAssistantToolsProvider {
  return {
    id: 'templates',
    namespace: TEMPLATES_EXTENSION_NAMESPACE,
    summary: '只读列出与渲染内置和工作区模板',
    listTools() {
      return buildTemplatesAssistantTools();
    },
    toolLabel(name) {
      return TOOL_LABELS[name];
    },
    async executeTool(name, args) {
      if (name === 'list_templates') {
        const req = parseTemplateListPayload(args as never);
        return { kind: 'result', data: await service.list(req) };
      }
      if (name === 'render_template') {
        const req = parseTemplateRenderPayload(args as never);
        return { kind: 'result', data: await service.render(req) };
      }
      throw new Error(`未知模板工具：${name}`);
    },
  };
}
