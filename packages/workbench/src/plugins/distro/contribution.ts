// SPDX-License-Identifier: Apache-2.0
import { Puzzle, Store } from 'lucide-vue-next';
import { t } from '../../i18n/i18n';
import type { FactoryContributionDefinition } from '../../shell/contributions/types';
import { createPluginViewUiProvider } from '../../ui-tree/providers/plugin-provider';
import PluginExplorer from '../components/PluginExplorer.vue';
import { PLUGINS_TAB_ID } from '../workspace-plugins';
import MarketplacePane from './MarketplacePane.vue';
import PluginPane from './PluginPane.vue';

export const pluginsContribution: FactoryContributionDefinition = {
  id: 'plugins',
  create: ({ store }) => ({
    tabViews: [
      {
        id: PLUGINS_TAB_ID,
        component: MarketplacePane,
        lifetime: 'open',
        topbar: {
          breadcrumbPages() {
            const pages = store.marketplaceBreadcrumb;
            if (!pages.length) return [{ id: 'market', label: t('市场'), icon: Store, current: true }];
            return pages.map((page, index) => index === 0 ? { ...page, icon: Store } : page);
          },
        },
      },
      {
        id: 'plugin-view',
        component: PluginPane,
        matches: ({ tabId, tab }) => !!tab?.pluginDetail || tabId.startsWith('plugin:'),
        auxiliaryTopbar: true,
        auxiliaryTopbarMatches: ({ tab }) => !!tab?.pluginView,
      },
    ],
    sidebarItems: [{
      id: 'plugin-views',
      sidebar: PluginExplorer,
      workspaceIcon: Puzzle,
      get label() { return t('插件'); },
      get available() { return store.workspaceSettings.showPlugins; },
    }],
    commands: [{
      id: 'workbench.plugins',
      get category() { return t('工作区'); },
      get label() { return t('打开市场'); },
      keywords: '市场 插件 模板 marketplace plugins templates',
      get available() { return store.workspaceSettings.showPlugins; },
      run: () => store.openPluginsTab({ section: 'featured' }),
    }],
    uiTreeProviders: [{
      id: 'plugin-view',
      create: deps => createPluginViewUiProvider({
        getPluginView: (tabId) => {
          const tab = deps.store.tabs.find(t => t.id === tabId);
          const pv = tab?.pluginView;
          if (!pv) return undefined;
          const runtime = deps.store.pluginRuntime?.find(r => r.id === pv.pluginId);
          const viewState = runtime?.views.find(v => v.id === pv.id);
          return {
            pluginId: pv.pluginId,
            viewId: pv.id,
            instanceId: runtime?.instanceId ?? '',
            status: runtime?.status ?? 'idle',
            tree: viewState?.tree,
            hasUiTreeProvider: viewState?.hasUiTreeProvider,
          };
        },
        queryCustomUiTree: (pluginId, viewId) =>
          deps.store.queryPluginUiTree ? deps.store.queryPluginUiTree(pluginId, viewId) : Promise.resolve([]),
        executeCustomUiTreeAction: (pluginId, viewId, nodeId, action, args) =>
          deps.store.executePluginUiTreeAction
            ? deps.store.executePluginUiTreeAction(pluginId, viewId, nodeId, action, args)
            : Promise.reject(new Error('当前工作台未启用插件自定义 UI 树执行器')),
        triggerPluginAction: async (pluginId, instanceId, viewId, action, values) => {
          const workspaceId = deps.store.workspace?.id;
          if (!workspaceId) return;
          await deps.store.interactWithPlugin?.({
            workspaceId,
            pluginId,
            instanceId,
            kind: 'action',
            name: viewId,
            payload: { action, values: values ?? {} },
          });
        },
      }),
    }],
  }),
};
