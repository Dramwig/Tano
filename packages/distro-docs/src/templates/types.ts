// SPDX-License-Identifier: Apache-2.0
import type { DocumentTemplate, TemplateShape } from './workspace-templates';

export const TEMPLATES_LIST_CAPABILITY = 'templates.list';
export const TEMPLATES_RENDER_CAPABILITY = 'templates.render';
export const TEMPLATES_MANAGE_CAPABILITY = 'templates.manage';

export const TEMPLATES_LIST_APPROVAL_SUMMARY =
  '只读列出与渲染工作区模板（列出可用内置与工作区模板摘要，不暴露 .tano/ 路径或原始文件）';
export const TEMPLATES_RENDER_APPROVAL_SUMMARY =
  '只读列出与渲染工作区模板（按模板 ID 或正文与变量渲染 Markdown，不修改工作区文件）';

export type TemplateSource = 'builtin' | 'workspace';
export type TemplateWeekStart = 'monday' | 'sunday';

export interface TemplateListItem {
  id: string;
  name: string;
  shape: TemplateShape;
  source: TemplateSource;
  variables: string[];
}

export interface TemplateListRequest {
  source?: 'all' | TemplateSource;
  shape?: TemplateShape;
}

export interface TemplateListResult {
  templates: TemplateListItem[];
}

export interface TemplateRenderRequest {
  templateId?: string;
  content?: string;
  variables?: Record<string, string>;
  weekStart?: TemplateWeekStart;
  now?: string;
}

export interface TemplateRenderResult {
  content: string;
  templateId?: string;
  variables: string[];
  unresolved: string[];
}

export interface TemplateVariableContext {
  readonly date: Date;
  readonly now: Date;
  readonly weekStart: TemplateWeekStart;
  readonly variables: Readonly<Record<string, string>>;
  readonly templateId?: string;
}

export interface TemplateVariableProvider {
  readonly id: string;
  /** Optional variable names advertised by this provider. */
  readonly names?: readonly string[];
  resolve(
    name: string,
    arg: string | undefined,
    context: TemplateVariableContext,
  ): string | undefined | Promise<string | undefined>;
}

export interface TemplatesListCapability {
  list(request?: TemplateListRequest): Promise<TemplateListResult>;
}

export interface TemplatesRenderCapability {
  render(request: TemplateRenderRequest): Promise<TemplateRenderResult>;
  registerVariableProvider(provider: TemplateVariableProvider): () => void;
  listVariableProviders(): readonly string[];
}

/** Trusted-only capability; NEVER exposed to sandboxed modules. */
export interface TemplatesManageCapability {
  loadWorkspaceTemplates(): Promise<{ templates: DocumentTemplate[]; errors: string[] }>;
  saveWorkspaceTemplate(content: string, base?: DocumentTemplate): Promise<string>;
  registerVariableProvider(provider: TemplateVariableProvider): () => void;
}

export const TEMPLATES_LIST_PARAMETERS_SCHEMA: Record<string, unknown> = {
  type: ['object', 'null'],
  additionalProperties: false,
  properties: {
    source: {
      type: 'string',
      enum: ['all', 'builtin', 'workspace'],
    },
    shape: {
      type: 'string',
      enum: ['page', 'pages', 'folder'],
    },
  },
};

export const TEMPLATES_LIST_RETURNS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['templates'],
  properties: {
    templates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'shape', 'source', 'variables'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          shape: { type: 'string', enum: ['page', 'pages', 'folder'] },
          source: { type: 'string', enum: ['builtin', 'workspace'] },
          variables: {
            type: 'array',
            items: { type: 'string' },
          },
        },
      },
    },
  },
};

export const TEMPLATES_RENDER_PARAMETERS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    templateId: { type: 'string' },
    content: { type: 'string' },
    variables: { type: 'object' },
    weekStart: { type: 'string', enum: ['monday', 'sunday'] },
    now: { type: 'string' },
  },
};

export const TEMPLATES_RENDER_RETURNS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['content', 'variables', 'unresolved'],
  properties: {
    content: { type: 'string' },
    templateId: { type: 'string' },
    variables: {
      type: 'array',
      items: { type: 'string' },
    },
    unresolved: {
      type: 'array',
      items: { type: 'string' },
    },
  },
};
