// SPDX-License-Identifier: Apache-2.0
import { GRAPH_TAB_ID } from '@tano.page/workspace/documents/document-graph';
import { t } from '@tano.page/workbench/i18n';
import type { FactoryContributionDefinition } from '@tano.page/workbench/protocol-registry';
import GraphHeaderItem from './GraphHeaderItem.vue';
import GraphPane from './GraphPane.vue';
import GraphToolbarHost from './GraphToolbarHost.vue';

export const graphContribution: FactoryContributionDefinition = {
  id: 'graph',
  create({ store }) {
    return {
      views: [{
        id: GRAPH_TAB_ID,
        component: GraphPane,
        lifetime: 'cached',
        async refresh() {
          await store.refreshWorkspaceIndex?.({ objects: true });
        },
        topbar: {
          hideBreadcrumb: true,
          className: 'graph-topbar',
          get label() { return t('图谱顶部栏'); },
          get navigationLabel() { return t('图谱导航'); },
          surfaceRole: 'card',
        },
      }],
      viewActionItems: [{ id: 'graph-controls', component: GraphToolbarHost }],
      navigation: [{
        id: 'graph',
        get label() { return t('关系图谱'); },
        get available() { return store.workspaceSettings.showGraph; },
        component: GraphHeaderItem,
        hints: { priority: 'secondary' },
      }],
      commands: [{
        id: 'workbench.graph',
        get category() { return t('工作区'); },
        get label() { return t('打开关系图谱'); },
        get available() { return store.workspaceSettings.showGraph; },
        run: () => store.openGraphTab(),
      }],
    };
  },
};
