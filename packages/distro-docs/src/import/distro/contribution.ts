// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import type { PluginJson } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { useTrustedAssistantTools } from '@tano.page/workbench/shell/contributions/assistant-tools';
import { resolveWorkbenchCapabilityBridge } from '@tano.page/workbench/kernel-host/factory/capability-bridge';
import { isNativeRuntime } from '@tano.page/workbench/platform/native-bridge';
import { activateImportHost } from '../account/native';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { createImportPipelineService } from '../pipeline';
import { IMPORT_SOURCE_SERVICE_NAME } from '../source-registry';
import { writeWorkspaceImport } from '../workspace-import';
import {
  createImportAssistantToolsProvider,
  registerWorkbenchImportService,
} from './assistant-tools';
import type { TypesetFormatResult, TypesetFormatterProvider } from '../types';

const ImportPanelHost = defineAsyncComponent(() => import('../components/ImportPanelHost.vue'));

export const IMPORT_PIPELINE_CAPABILITY = 'import.pipeline';
export const IMPORT_SOURCE_CAPABILITY = 'import.source';
export const TYPESET_FORMAT_CAPABILITY = 'tano.service.typeset.format';

export const importContribution: FactoryContributionDefinition = {
  id: 'import',
  provides: [IMPORT_PIPELINE_CAPABILITY],
  requires: [
    { name: TYPESET_FORMAT_CAPABILITY, optional: true },
    { name: IMPORT_SOURCE_CAPABILITY, optional: true },
  ],
  create: () => ({
    regions: [
      {
        id: 'import-panel',
        component: ImportPanelHost,
      },
    ],
    commands: [
      {
        id: 'workbench.import',
        placement: 'file',
        resolve: ({ store, openImport }) => ({
          id: 'workbench.import',
          category: t('文档'),
          get label() {
            return t('导入文档');
          },
          keywords: 'import markdown zip notion obsidian evernote siyuan',
          available: Boolean(store.workspace && !store.workspace.readOnly && !store.busy),
          run: openImport,
        }),
      },
    ],
    services: [
      {
        id: 'import',
        capability: IMPORT_PIPELINE_CAPABILITY,
      },
    ],
  }),
  activate: ({ pinia, store }, moduleCtx) => {
    const runtime = useWorkbenchRuntime(pinia);
    if (runtime.native && !runtime.mobile && !runtime.accountImports && isNativeRuntime() && moduleCtx) {
      const lease = activateImportHost(runtime, () => moduleCtx.reportFailure(new Error('导入原生授权失效')));
      moduleCtx.onDispose(lease.release);
      moduleCtx.waitUntilReady?.(lease.ready);
    }
    const bridge = resolveWorkbenchCapabilityBridge(pinia);
    const detachWriter = store.attachImportWriter?.(writeWorkspaceImport);

    const typesetProvider: TypesetFormatterProvider = {
      isAvailable() {
        if (moduleCtx?.isSandboxServiceAvailable('typeset', 'format')) return true;
        return Boolean(bridge?.isSandboxServiceAvailable('typeset', 'format'));
      },
      async format(text: string): Promise<TypesetFormatResult> {
        if (moduleCtx) {
          return await moduleCtx.callSandboxService<TypesetFormatResult>(
            'typeset',
            'format',
            { text },
            { timeoutMs: 15_000 },
          );
        }
        if (bridge) {
          return await bridge.callSandboxService<TypesetFormatResult>(
            'tano.import',
            [TYPESET_FORMAT_CAPABILITY],
            'typeset',
            'format',
            { text },
            { timeoutMs: 15_000 },
          );
        }
        return { text };
      },
    };

    const pipeline = createImportPipelineService({
      getAdapter: () => runtime.adapter,
      commitImport: (prepared, folderName, expectedWorkspaceId, writeOptions) =>
        store.importDocuments(prepared, folderName, expectedWorkspaceId, writeOptions),
      typesetProvider,
      sandboxSourceBridge:
        moduleCtx || bridge
          ? {
              listProviders: () =>
                moduleCtx?.listSandboxServiceProviders?.(IMPORT_SOURCE_SERVICE_NAME) ??
                bridge?.listSandboxServiceProviders(IMPORT_SOURCE_SERVICE_NAME) ??
                [],
              onProvidersChanged: (listener) =>
                moduleCtx?.onSandboxServiceProvidersChanged?.(listener) ??
                bridge?.onSandboxServiceProvidersChanged(listener) ??
                (() => {}),
              callSource: async (moduleId: string, payload: PluginJson) => {
                if (moduleCtx) {
                  return await moduleCtx.callSandboxService<PluginJson>(
                    moduleId,
                    IMPORT_SOURCE_SERVICE_NAME,
                    payload,
                    { timeoutMs: 25_000 },
                  );
                }
                return await bridge!.callSandboxService<PluginJson>(
                  'tano.import',
                  [IMPORT_SOURCE_CAPABILITY],
                  moduleId,
                  IMPORT_SOURCE_SERVICE_NAME,
                  payload,
                  { timeoutMs: 25_000 },
                );
              },
            }
          : undefined,
    });

    const unregisterService = registerWorkbenchImportService(pinia, pipeline);
    const unregisterAssistantTools = useTrustedAssistantTools(pinia).register(
      createImportAssistantToolsProvider(pipeline, {
        getImportAsset: () => {
          const workspaceId = store.workspace?.id;
          const attachments = runtime.attachments;
          if (!workspaceId || !attachments) return undefined;
          return async (file: File, documentPath: string) =>
            (await attachments.importAttachment(workspaceId, documentPath, file, false)).path;
        },
      }),
    );

    moduleCtx?.provide(IMPORT_PIPELINE_CAPABILITY, pipeline, {
      reads: ['listSources', 'listSourcesSync', 'isTypesetAvailable', 'getPreview', 'preview', 'handleSandboxCall'],
      writes: ['confirm', 'cancel'],
      sandbox: {
        enabled: true,
        approvalSummary:
          '调用导入管线查询可用导入来源、在当前会话内分块读写临时文件并生成导入预览（落盘仍需用户确认）',
        invoke: (payload, caller) => pipeline.handleSandboxCall(payload, caller),
      },
    });

    return () => {
      unregisterAssistantTools();
      unregisterService();
      detachWriter?.();
      pipeline.dispose();
    };
  },
};
