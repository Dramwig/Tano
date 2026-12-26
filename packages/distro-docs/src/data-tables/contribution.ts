// SPDX-License-Identifier: Apache-2.0
import { isDataTableFilePath, type PluginJson } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { useTrustedAssistantTools } from '@tano.page/workbench/protocol-registry';
import { createDataTableUiProvider } from './table-provider';
import type { FactoryContributionDefinition } from '@tano.page/workbench/protocol-registry';
import { createDataTablesAssistantToolsProvider } from './assistant-tools';
import { defineAsyncComponent } from 'vue';
import DataTablePane from './components/DataTablePane.vue';
import DataTableToolbarHost from './components/DataTableToolbarHost.vue';
import { createDataTableController } from './data-table-controller';
import { getActiveTableViewId, isTableTab, setActiveTableViewId, tableFileId } from './data-tables';
import {
  createDataTablesCapabilities,
  createStoreDataTableCapabilitiesHost,
  DATA_TABLE_LIST_SANDBOX_SCHEMA,
  DATA_TABLE_QUERY_SANDBOX_MAX_BYTES,
  DATA_TABLE_QUERY_SANDBOX_SCHEMA,
  DATA_TABLES_LIST_APPROVAL_SUMMARY,
  DATA_TABLES_LIST_CAPABILITY,
  DATA_TABLES_QUERY_APPROVAL_SUMMARY,
  DATA_TABLES_QUERY_CAPABILITY,
  parseDataTableListPayload,
  parseDataTableQueryPayload,
} from './query-service';

export const dataTablesContribution: FactoryContributionDefinition = {
  id: 'data-tables',
  provides: [DATA_TABLES_QUERY_CAPABILITY, DATA_TABLES_LIST_CAPABILITY],
  create: ({ store }) => ({
    regions: [
      { id: 'data-table-block', component: defineAsyncComponent(() => import('./components/DataTableBlock.vue')) },
      { id: 'data-table-chart', component: defineAsyncComponent(() => import('./components/DataTableChartView.vue')) },
    ],
    fileHandlers: [{
      id: 'data-tables',
      component: DataTablePane,
      renderWhileLoading: true,
      matches: ({ tabId, file }) => isTableTab(tabId) && (!file || isDataTableFilePath(file.path)),
      async refresh() {
        await store.refreshWorkspaceIndex?.({ dataTables: true });
      },
    }],
    viewActionItems: [{
      id: 'data-table-controls',
      component: DataTableToolbarHost,
      matches: ({ tabId }) => isTableTab(tabId),
    }],
    commands: [{
      id: 'workbench.table',
      placement: 'file',
      resolve: ({ store, updateLock, createNewEntry }) => ({
        id: 'workbench.table',
        category: t('文档'),
        label: t('新建数据表'),
        available: !!store.workspace && !store.workspace.readOnly && !store.busy && !updateLock.value,
        run: () => createNewEntry('table'),
      }),
    }],
    uiTreeProviders: [{
      id: 'data-tables',
      create: deps => createDataTableUiProvider({
        getTableByTabId: (tabId) => {
          if (!isTableTab(tabId)) return undefined;
          const fileId = tableFileId(tabId);
          return deps.store.dataTableRecords?.find(
            rec => rec.fileId === fileId || rec.draft.id === fileId,
          )?.draft;
        },
        getActiveViewId: (tabId) => {
          if (!isTableTab(tabId)) return undefined;
          return getActiveTableViewId(tableFileId(tabId));
        },
        switchView: (tabId, viewId) => {
          if (!isTableTab(tabId)) return;
          deps.store.activeId = tabId;
          setActiveTableViewId(tableFileId(tabId), viewId);
        },
      }),
    }],
  }),
  activate: ({ pinia, store }, moduleCtx) => {
    const detachController = store.attachDataTables(createDataTableController);
    const runtime = useWorkbenchRuntime(pinia);
    const { queryCapability, listCapability } = createDataTablesCapabilities(
      createStoreDataTableCapabilitiesHost(
        () => store.workspace,
        () => store.dataTableRecords,
        runtime.adapter,
      ),
    );

    moduleCtx?.provide(DATA_TABLES_QUERY_CAPABILITY, queryCapability, {
      sandbox: {
        enabled: true,
        approvalSummary: DATA_TABLES_QUERY_APPROVAL_SUMMARY,
        parameters: DATA_TABLE_QUERY_SANDBOX_SCHEMA,
        invoke: async (payload, caller) => {
          const request = parseDataTableQueryPayload(payload);
          const response = await queryCapability.query(request, {
            pathScopes: caller.pathScopes,
            maxBytes: DATA_TABLE_QUERY_SANDBOX_MAX_BYTES,
          });
          return response as unknown as PluginJson;
        },
      },
    });

    moduleCtx?.provide(DATA_TABLES_LIST_CAPABILITY, listCapability, {
      sandbox: {
        enabled: true,
        approvalSummary: DATA_TABLES_LIST_APPROVAL_SUMMARY,
        parameters: DATA_TABLE_LIST_SANDBOX_SCHEMA,
        invoke: async (payload, caller) => {
          const request = parseDataTableListPayload(payload);
          const response = await listCapability.list(request, {
            pathScopes: caller.pathScopes,
            maxBytes: DATA_TABLE_QUERY_SANDBOX_MAX_BYTES,
          });
          return response as unknown as PluginJson;
        },
      },
    });

    const assistantTools = useTrustedAssistantTools(pinia);
    const unregisterAssistantTools = assistantTools.register(
      createDataTablesAssistantToolsProvider({
        hasWorkspace: () => Boolean(store.workspace),
        queryCapability,
        listCapability,
      }),
    );

    return async () => {
      unregisterAssistantTools();
      await detachController();
    };
  },
};
