// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, Workspace, WorkspaceAdapter } from '@tano.page/protocol';
import { orderedBuiltinTemplates } from './template-catalog';
import {
  builtinTemplates,
  isTemplatePage,
  loadTemplates,
  saveTemplate,
  templateFiles,
  templateShape,
  type DocumentTemplate,
} from './workspace-templates';
import {
  createTemplateVariableRegistry,
  extractExtendedTemplateVariables,
  renderTemplateWithVariables,
} from './variables';
import type {
  TemplateListItem,
  TemplateListRequest,
  TemplateListResult,
  TemplateRenderRequest,
  TemplateRenderResult,
  TemplatesListCapability,
  TemplatesManageCapability,
  TemplatesRenderCapability,
  TemplateVariableProvider,
} from './types';

export interface TemplatesModuleServiceDeps {
  getAdapter(): WorkspaceAdapter;
  getWorkspace(): Workspace | null;
  writeWorkspaceTemplate(content: string, workspaceId: string, base?: DocumentTemplate): Promise<string>;
}

export interface TemplatesModuleService
  extends TemplatesListCapability,
    TemplatesRenderCapability,
    TemplatesManageCapability {
  dispose(): void;
}

function templateVariableList(template: DocumentTemplate): string[] {
  const vars = new Set<string>();
  for (const file of templateFiles(template).filter(isTemplatePage)) {
    for (const name of extractExtendedTemplateVariables(file.content)) {
      vars.add(name);
    }
  }
  return [...vars];
}

function toListItem(template: DocumentTemplate, source: 'builtin' | 'workspace'): TemplateListItem {
  // Explicitly construct only public metadata fields: never leak `.tano/` path, snapshot, or raw files.
  return {
    id: template.id,
    name: template.name,
    shape: templateShape(template),
    source,
    variables: templateVariableList(template),
  };
}

export function parseTemplateListPayload(payload: PluginJson): TemplateListRequest {
  if (payload === null || payload === undefined) return {};
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('templates.list 参数必须为对象或空');
  }
  const record = payload as Record<string, unknown>;
  const req: TemplateListRequest = {};
  if (record.source !== undefined) {
    if (record.source !== 'all' && record.source !== 'builtin' && record.source !== 'workspace') {
      throw new Error('templates.list 的 source 参数无效');
    }
    req.source = record.source;
  }
  if (record.shape !== undefined) {
    if (record.shape !== 'page' && record.shape !== 'pages' && record.shape !== 'folder') {
      throw new Error('templates.list 的 shape 参数无效');
    }
    req.shape = record.shape;
  }
  return req;
}

export function parseTemplateRenderPayload(payload: PluginJson): TemplateRenderRequest {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('templates.render 参数必须为对象');
  }
  const record = payload as Record<string, unknown>;
  const req: TemplateRenderRequest = {};
  if (record.templateId !== undefined) {
    if (typeof record.templateId !== 'string' || !record.templateId.trim()) {
      throw new Error('templateId 必须为非空字符串');
    }
    req.templateId = record.templateId.trim();
  }
  if (record.content !== undefined) {
    if (typeof record.content !== 'string') {
      throw new Error('content 必须为字符串');
    }
    req.content = record.content;
  }
  if (req.templateId === undefined && req.content === undefined) {
    throw new Error('templates.render 需要提供 templateId 或 content');
  }
  if (record.variables !== undefined) {
    if (!record.variables || typeof record.variables !== 'object' || Array.isArray(record.variables)) {
      throw new Error('variables 必须为键值对象');
    }
    const vars: Record<string, string> = {};
    for (const [key, value] of Object.entries(record.variables as Record<string, unknown>)) {
      if (typeof value === 'string') {
        vars[key] = value;
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        vars[key] = String(value);
      } else if (value !== null && value !== undefined) {
        throw new Error(`模板变量 ${key} 必须为字符串`);
      }
    }
    req.variables = vars;
  }
  if (record.weekStart !== undefined) {
    if (record.weekStart !== 'monday' && record.weekStart !== 'sunday') {
      throw new Error('weekStart 必须为 monday 或 sunday');
    }
    req.weekStart = record.weekStart;
  }
  if (record.now !== undefined) {
    if (typeof record.now !== 'string') {
      throw new Error('now 必须为日期时间字符串');
    }
    req.now = record.now;
  }
  return req;
}

export function createTemplatesModuleService(
  deps: TemplatesModuleServiceDeps,
): TemplatesModuleService {
  const variableRegistry = createTemplateVariableRegistry();

  async function readWorkspaceTemplates(): Promise<{
    templates: DocumentTemplate[];
    errors: string[];
  }> {
    const current = deps.getWorkspace();
    if (!current) return { templates: [], errors: [] };
    const adapter = deps.getAdapter();
    try {
      const refreshed = await adapter.refresh();
      return await loadTemplates(adapter, refreshed);
    } catch {
      return await loadTemplates(adapter, current);
    }
  }

  async function list(request?: TemplateListRequest): Promise<TemplateListResult> {
    const sourceFilter = request?.source ?? 'all';
    const shapeFilter = request?.shape;
    const items: TemplateListItem[] = [];

    if (sourceFilter === 'all' || sourceFilter === 'workspace') {
      const { templates } = await readWorkspaceTemplates();
      for (const tpl of templates) {
        const item = toListItem(tpl, 'workspace');
        if (!shapeFilter || item.shape === shapeFilter) {
          items.push(item);
        }
      }
    }

    if (sourceFilter === 'all' || sourceFilter === 'builtin') {
      for (const tpl of orderedBuiltinTemplates()) {
        const item = toListItem(tpl, 'builtin');
        if (!shapeFilter || item.shape === shapeFilter) {
          items.push(item);
        }
      }
    }

    return { templates: items };
  }

  async function render(request: TemplateRenderRequest): Promise<TemplateRenderResult> {
    if (request.templateId === undefined && request.content === undefined) {
      throw new Error('templates.render 需要提供 templateId 或 content');
    }

    let sourceContent = request.content;
    let resolvedTemplateId = request.templateId;

    if (resolvedTemplateId !== undefined) {
      const { templates: workspaceTemplates } = await readWorkspaceTemplates();
      const matched =
        workspaceTemplates.find((item) => item.id === resolvedTemplateId) ??
        builtinTemplates.find((item) => item.id === resolvedTemplateId);
      if (!matched) {
        throw new Error(`未找到模板：${resolvedTemplateId}`);
      }
      sourceContent = matched.content;
    }

    return await renderTemplateWithVariables(sourceContent ?? '', {
      variables: request.variables,
      weekStart: request.weekStart,
      now: request.now,
      templateId: resolvedTemplateId,
      registry: variableRegistry,
    });
  }

  async function saveWorkspaceTemplate(content: string, base?: DocumentTemplate): Promise<string> {
    const current = deps.getWorkspace();
    if (!current) throw new Error('当前没有打开的工作区');
    if (deps.writeWorkspaceTemplate) {
      return await deps.writeWorkspaceTemplate(content, current.id, base);
    }
    const adapter = deps.getAdapter();
    const refreshed = await adapter.refresh();
    return await saveTemplate(
      adapter,
      content,
      base,
      new Set(refreshed.files.map((file) => file.path.split('/').at(-1)!.slice(0, 6))),
    );
  }

  return {
    list,
    render,
    registerVariableProvider(provider: TemplateVariableProvider) {
      return variableRegistry.register(provider);
    },
    listVariableProviders() {
      return variableRegistry.list();
    },
    loadWorkspaceTemplates: readWorkspaceTemplates,
    saveWorkspaceTemplate,
    dispose() {
      variableRegistry.clear();
    },
  };
}
