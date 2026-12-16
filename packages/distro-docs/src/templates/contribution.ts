// SPDX-License-Identifier: Apache-2.0
import type { Pinia } from 'pinia';
import type { PluginJson } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n/i18n';
import { loadingComponent } from '@tano.page/workbench/shell/loading-component';
import { useTrustedAssistantTools } from '@tano.page/workbench/shell/contributions/assistant-tools';
import type {
  FactoryContributionDefinition,
  WorkbenchTemplatesService,
} from '@tano.page/workbench/shell/contributions/types';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import type { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { documentStarter, templateStarterBody } from '../documents/document-starters';
import TemplateThumbnail from './components/TemplateThumbnail.vue';
import {
  filterTemplates,
  orderedBuiltinTemplates,
  templateInfo,
  templateStructureLabel,
} from './template-catalog';
import { loadTemplates, saveTemplate, writeTemplateFiles } from './workspace-templates';
import {
  createTemplatesModuleService,
  parseTemplateListPayload,
  parseTemplateRenderPayload,
  type TemplatesModuleService,
} from './service';
import { createTemplatesAssistantToolsProvider } from './assistant-tools';
import {
  TEMPLATES_LIST_APPROVAL_SUMMARY,
  TEMPLATES_LIST_CAPABILITY,
  TEMPLATES_LIST_PARAMETERS_SCHEMA,
  TEMPLATES_LIST_RETURNS_SCHEMA,
  TEMPLATES_MANAGE_CAPABILITY,
  TEMPLATES_RENDER_APPROVAL_SUMMARY,
  TEMPLATES_RENDER_CAPABILITY,
  TEMPLATES_RENDER_PARAMETERS_SCHEMA,
  TEMPLATES_RENDER_RETURNS_SCHEMA,
  type TemplatesListCapability,
  type TemplatesManageCapability,
  type TemplatesRenderCapability,
} from './types';

const TemplateLibraryAsync = loadingComponent(
  () => import('./components/TemplateLibrary.vue'),
  'document',
);

const templatesServices = new WeakMap<Pinia, TemplatesModuleService>();

function resolveTemplatesService(
  pinia: Pinia,
  store: ReturnType<typeof useWorkspaceStore>,
): TemplatesModuleService {
  let instance = templatesServices.get(pinia);
  if (!instance) {
    const runtime = useWorkbenchRuntime(pinia);
    instance = createTemplatesModuleService({
      getAdapter: () => runtime.adapter,
      getWorkspace: () => store.workspace,
      writeWorkspaceTemplate: (content, workspaceId, base) =>
        store.writeTemplate(content, workspaceId, base),
    });
    templatesServices.set(pinia, instance);
  }
  return instance;
}

export const templatesContribution: FactoryContributionDefinition = {
  id: 'templates',
  provides: [
    TEMPLATES_LIST_CAPABILITY,
    TEMPLATES_RENDER_CAPABILITY,
    TEMPLATES_MANAGE_CAPABILITY,
  ],
  create: ({ pinia, store }) => {
    const serviceInstance = resolveTemplatesService(pinia, store);

    const workbenchService: WorkbenchTemplatesService = {
      id: 'templates',
      libraryComponent: TemplateLibraryAsync,
      thumbnailComponent: TemplateThumbnail,
      orderedBuiltinTemplates,
      filterTemplates: (templates, category, query) =>
        filterTemplates(templates as never, category as never, query),
      templateInfo: (template) => templateInfo(template as never),
      templateStructureLabel: (template) => templateStructureLabel(template as never),
      documentStarter,
      templateStarterBody,
      list: (request) => serviceInstance.list(request),
      render: (request) => serviceInstance.render(request),
      registerVariableProvider: (provider) => serviceInstance.registerVariableProvider(provider),
      listVariableProviders: () => serviceInstance.listVariableProviders(),
    };

    return {
      services: [workbenchService],
      commands: [
        {
          id: 'workbench.templates',
          placement: 'file',
          resolve: ({ store: cmdStore, updateLock, openTemplateLibrary }) => ({
            id: 'workbench.templates',
            category: t('文档'),
            get label() {
              return t('文档模板');
            },
            keywords: 'template library 模板 模板库',
            available: Boolean(
              cmdStore.workspace && !cmdStore.workspace.readOnly && !cmdStore.busy && !updateLock.value,
            ),
            run: () => openTemplateLibrary(),
          }),
        },
        {
          id: 'workbench.new-from-template',
          placement: 'file',
          resolve: ({ store: cmdStore, updateLock, openTemplateLibrary }) => ({
            id: 'workbench.new-from-template',
            category: t('文档'),
            get label() {
              return t('从模板新建');
            },
            keywords: 'new from template 从模板新建 创建文档',
            available: Boolean(
              cmdStore.workspace && !cmdStore.workspace.readOnly && !cmdStore.busy && !updateLock.value,
            ),
            run: () => openTemplateLibrary(),
          }),
        },
      ],
    };
  },
  activate: ({ pinia, store }, moduleCtx) => {
    const serviceInstance = resolveTemplatesService(pinia, store);

    const detachRuntime = store.attachTemplatesRuntime({
      loadTemplates,
      saveTemplate,
      writeTemplateFiles,
    });

    const listCapability: TemplatesListCapability = {
      list: (request) => serviceInstance.list(request),
    };
    const renderCapability: TemplatesRenderCapability = {
      render: (request) => serviceInstance.render(request),
      registerVariableProvider: (provider) => serviceInstance.registerVariableProvider(provider),
      listVariableProviders: () => serviceInstance.listVariableProviders(),
    };
    const manageCapability: TemplatesManageCapability = {
      loadWorkspaceTemplates: () => serviceInstance.loadWorkspaceTemplates(),
      saveWorkspaceTemplate: (content, base) => serviceInstance.saveWorkspaceTemplate(content, base),
      registerVariableProvider: (provider) => serviceInstance.registerVariableProvider(provider),
    };

    // Sandbox-exposed read-only capability: templates.list
    moduleCtx?.provide(TEMPLATES_LIST_CAPABILITY, listCapability, {
      reads: ['list'],
      sandbox: {
        enabled: true,
        approvalSummary: TEMPLATES_LIST_APPROVAL_SUMMARY,
        parameters: TEMPLATES_LIST_PARAMETERS_SCHEMA,
        returns: TEMPLATES_LIST_RETURNS_SCHEMA,
        invoke: async (payload: PluginJson) => {
          const request = parseTemplateListPayload(payload);
          const result = await serviceInstance.list(request);
          return result as unknown as PluginJson;
        },
      },
    });

    // Sandbox-exposed read-only capability: templates.render
    moduleCtx?.provide(TEMPLATES_RENDER_CAPABILITY, renderCapability, {
      reads: ['render', 'listVariableProviders'],
      sandbox: {
        enabled: true,
        approvalSummary: TEMPLATES_RENDER_APPROVAL_SUMMARY,
        parameters: TEMPLATES_RENDER_PARAMETERS_SCHEMA,
        returns: TEMPLATES_RENDER_RETURNS_SCHEMA,
        invoke: async (payload: PluginJson) => {
          const request = parseTemplateRenderPayload(payload);
          const result = await serviceInstance.render(request);
          return result as unknown as PluginJson;
        },
      },
    });

    // Trusted-only capability: templates.manage (NEVER exposed to sandboxed modules)
    moduleCtx?.provide(TEMPLATES_MANAGE_CAPABILITY, manageCapability, {
      reads: ['loadWorkspaceTemplates'],
      writes: ['saveWorkspaceTemplate'],
    });

    const unregisterAssistantTools = useTrustedAssistantTools(pinia).register(
      createTemplatesAssistantToolsProvider(serviceInstance),
    );

    return () => {
      unregisterAssistantTools();
      detachRuntime();
      serviceInstance.dispose();
      if (templatesServices.get(pinia) === serviceInstance) {
        templatesServices.delete(pinia);
      }
    };
  },
};
