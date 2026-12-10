// SPDX-License-Identifier: Apache-2.0
import { isDataTableFilePath } from '@tano/protocol';
import { t } from '../i18n/i18n';
import { createDataTableUiProvider } from '../ui-tree/providers/table-provider';
import type { FactoryContributionDefinition } from '../shell/contributions/types';
import DataTablePane from './components/DataTablePane.vue';
import DataTableToolbarHost from './components/DataTableToolbarHost.vue';
import { createDataTableController } from './data-table-controller';
import { getActiveTableViewId, isTableTab, setActiveTableViewId, tableFileId } from './data-tables';

export const dataTablesContribution: FactoryContributionDefinition = {
  id: 'data-tables',
  create: () => ({
    fileHandlers: [{
      id: 'data-tables',
      component: DataTablePane,
      renderWhileLoading: true,
      matches: ({ tabId, file }) => isTableTab(tabId) && (!file || isDataTableFilePath(file.path)),
    }],
    topbarItems: [{
      id: 'data-table-controls',
      section: 'trailing',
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
  activate: ({ store }) => store.attachDataTables((ctx) => createDataTableController(ctx)),
};
