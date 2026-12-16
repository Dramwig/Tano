// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';

/** Region the auxiliary `devtools` window renders; absent when the module is unloaded. */
export const UI_TREE_INSPECTOR_REGION = 'ui-tree-inspector-window';
export const UI_TREE_INSPECTOR_COMMAND = 'workbench.ui-tree-inspector';

const UiTreeInspectorWindow = defineAsyncComponent(
  () => import('@tano.page/workbench/ui-tree/components/UiTreeInspectorWindow.vue'),
);

/**
 * `tano.ui-tree-inspector`: the AUTP developer inspector window.
 * The semantic tree itself stays in the Workspace Core; unloading this module only
 * withdraws the inspector command, the tab devtools entry and the window content.
 */
export const uiTreeInspectorContribution: FactoryContributionDefinition = {
  id: 'ui-tree-inspector',
  create: ({ native, mobile }) => {
    if (!native || mobile || !isFeatureEnabled('workbenchUiTree')) return;
    return {
      regions: [{ id: UI_TREE_INSPECTOR_REGION, component: UiTreeInspectorWindow }],
      commands: [
        {
          id: UI_TREE_INSPECTOR_COMMAND,
          resolve: ({ openUiTreeInspector }) => ({
            id: UI_TREE_INSPECTOR_COMMAND,
            category: t('开发者'),
            get label() {
              return t('打开语义化 UI 树检查器 (AUTP DevTools)');
            },
            keywords: 'autp ui tree devtools inspector 语义树 工作台树',
            available: Boolean(openUiTreeInspector),
            run: () => openUiTreeInspector?.(),
          }),
        },
      ],
    };
  },
};
