// SPDX-License-Identifier: Apache-2.0
import type { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { resolveActivationHints } from '@tano.page/workbench/distro/composition';
import { distroEntryExposure, resolveDistroPlatform } from '@tano.page/workbench/kernel-host';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { claimNativeActivation, isNativeRuntime } from '@tano.page/workbench/platform/native-bridge';
import { createNativePluginConnections } from '@tano.page/workbench/distro/plugin-host';
import { Puzzle, Store } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n';
import type { ShortcutBindings } from '@tano.page/workbench/shortcuts';
import { parsePluginCatalogDetailTabId } from '@tano.page/workbench/plugins/catalog/catalog-sources';
import { useTrustedAssistantTools, type FactoryContributionDefinition, type PaneContentContext } from '@tano.page/workbench/protocol-registry';
import {
  createPluginViewUiProvider,
  extractMarkdownCodeBlocks,
} from '@tano.page/workbench/ui-tree/providers/plugin-provider';
import PluginExplorer from '../components/PluginExplorer.vue';
import PluginIcon from '../components/PluginIcon.vue';
import PluginMenu from '../components/PluginMenu.vue';
import PluginUiDialog from '../components/PluginUiDialog.vue';
import PluginStatusBar from '../components/views/PluginStatusBar.vue';
import PluginDocumentSlot from '../components/views/PluginDocumentSlot.vue';
import PluginSurface from '../components/views/PluginSurface.vue';
import PluginView from '../components/views/PluginView.vue';
import PluginViewHeader from '../components/views/PluginViewHeader.vue';
import type { PluginRuntimeState } from '@tano.page/workbench/plugins/host';
import { pluginPreviewStatus, pluginViewHeader } from '@tano.page/workbench/plugins/runtime/view-header';
import { createWorkspacePluginsState } from '../runtime/workspace-plugins-state';
import { pluginShortcutCommand, type PluginWorkbenchCommand } from '@tano.page/workbench/plugins/workbench';
import { PLUGINS_TAB_ID, type InstalledObjectPlugin } from '@tano.page/workbench/plugins/workspace-plugins';
import { resolvePluginDistro, useDistroPluginCatalog } from '../catalog/distro-catalog';
import { createMarketplaceAssistantTools } from './assistant-tools';
import MarketplacePane from './MarketplacePane.vue';
import PluginPane from './PluginPane.vue';

const isPluginDetailTab = ({ tabId, tab }: PaneContentContext) =>
  Boolean(
    tab?.pluginDetail ||
      parsePluginCatalogDetailTabId(tabId) ||
      (tabId.startsWith('plugin:') &&
        !tab?.pluginView &&
        !tabId.slice('plugin:'.length).includes(':')),
  );

export const pluginsContribution: FactoryContributionDefinition = {
  id: 'plugins',
  requires: [{ name: 'objects.store', optional: true }],
  create: ({ store, native, mobile, pinia }) => ({
    views: [
      {
        id: PLUGINS_TAB_ID,
        component: MarketplacePane,
        lifetime: 'open',
        topbar: {
          breadcrumbPages() {
            const pages = store.marketplaceBreadcrumb;
            if (!pages.length) return [{ id: 'market', label: t('市场'), icon: Store, current: true }];
            return pages.map((page: Record<string, unknown>, index: number) => index === 0 ? { ...page, icon: Store } : page);
          },
        },
      },
      {
        id: 'plugin-detail',
        component: PluginPane,
        matches: isPluginDetailTab,
      },
      {
        id: 'plugin-view',
        component: PluginPane,
        matches: (context) =>
          !isPluginDetailTab(context) &&
          (!!context.tab?.pluginView || context.tabId.startsWith('plugin:')),
        topbar: {},
        auxiliaryTopbar: true,
        auxiliaryTopbarMatches: ({ tab }) => !!tab?.pluginView,
      },
    ],
    navigation: [{
      id: 'plugin-views',
      sidebar: PluginExplorer,
      workspaceIcon: Puzzle,
      get label() { return t('插件'); },
      get available() { return store.workspaceSettings.showPlugins; },
    }],
    regions: [
      { id: 'plugin-status-bar', component: PluginStatusBar },
      { id: 'plugin-ui-dialog', component: PluginUiDialog, isModalOpen: () => Boolean(store.activePluginDialog) },
      { id: 'plugin-menu', component: PluginMenu },
      { id: 'plugin-document-slot', component: PluginDocumentSlot },
      { id: 'plugin-surface', component: PluginSurface },
      { id: 'plugin-sidebar-view', component: PluginView },
      { id: 'plugin-view-header', component: PluginViewHeader },
    ],
    services: [{
      id: 'plugins',
      discoverFactoryPlugins(query) {
        if (!store.workspace || !store.workspaceSettings.showPlugins) return [];
        const manifest = resolvePluginDistro(pinia);
        const enabled = (store.installedPlugins as InstalledObjectPlugin[]).filter(item => item.enabled).map(item => item.manifest.id);
        const ids = resolveActivationHints(manifest, {
          platform: resolveDistroPlatform(native, mobile),
          onlineWorkspace: Boolean(store.isWeb),
          isFeatureEnabled: (feature) => isFeatureEnabled(feature as never),
        }, enabled, query);
        return manifest.modules.filter(item => ids.includes(item.id) && distroEntryExposure(item) === 'marketplace' &&
          item.sandboxLoader?.format === 'plugin-v2' && item.sandboxLoader.pluginManifest)
          .map(item => ({ id: item.id, name: t(item.name ?? item.id), open: () => store.openPluginDetail(item.id) }));
      },
      factoryPluginState(id) {
        const item = store.installedPlugins.find((item: InstalledObjectPlugin) => item.manifest.id === id && (item.factory || item.system));
        if (!store.workspace) return undefined;
        return { enabled: Boolean(item?.enabled), canToggle: !['required', 'disabled'].includes(item?.rule?.mode ?? '') };
      },
      async setFactoryPluginEnabled(id, enabled) {
        if (store.workspace) await store.changePlugin({ id, enabled }, store.workspace.id);
      },
      iconComponent: PluginIcon,
      getViewHeaderTitle: (runtime, view) => pluginViewHeader(runtime as PluginRuntimeState[], view)?.title,
      getPreviewStatus: (runtime, view) => pluginPreviewStatus(runtime as PluginRuntimeState[], view),
      matchShortcutCommand: (event, commands, shortcuts) =>
        pluginShortcutCommand(event, commands as PluginWorkbenchCommand[], shortcuts as ShortcutBindings),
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
      create: deps => {
        const isCustomViewVisible = (custom: { state: unknown } | undefined): boolean => {
          if (!custom || custom.state === null) return false;
          if (typeof custom.state === 'object' && !Array.isArray(custom.state)) {
            return (custom.state as Record<string, unknown>).visible !== false;
          }
          return true;
        };

        const parsePluginViewKey = (viewKey: string): { pluginId: string; viewId: string } | undefined => {
          if (!viewKey.startsWith('plugin:')) return undefined;
          const rest = viewKey.slice('plugin:'.length);
          const sep = rest.indexOf(':');
          if (sep <= 0 || sep >= rest.length - 1) return undefined;
          return { pluginId: rest.slice(0, sep), viewId: rest.slice(sep + 1) };
        };

        const resolveViewSnapshot = (
          pluginId: string,
          viewId: string,
          label?: string,
          location?: 'tab' | 'sidebar' | 'documentSidebar' | 'documentHeader' | 'documentFooter',
        ) => {
          const runtime = deps.store.pluginRuntime?.find(r => r.id === pluginId);
          if (!runtime) return undefined;
          const viewState = runtime.views.find(v => v.id === viewId);
          const visible =
            location === 'documentHeader' || location === 'documentFooter'
              ? viewState?.custom !== undefined
                ? isCustomViewVisible(viewState.custom)
                : Boolean(viewState?.tree || viewState?.hasUiTreeProvider)
              : undefined;
          return {
            pluginId,
            viewId,
            instanceId: runtime.instanceId,
            status: runtime.status,
            ...(label ? { label } : {}),
            ...(location ? { location } : {}),
            tree: viewState?.tree,
            hasUiTreeProvider: viewState?.hasUiTreeProvider,
            ...(visible !== undefined ? { visible } : {}),
          };
        };

        return createPluginViewUiProvider({
          getPluginView: (tabId) => {
            const tab = deps.store.tabs.find(t => t.id === tabId);
            const pv = tab?.pluginView;
            if (!pv) return undefined;
            return resolveViewSnapshot(pv.pluginId, pv.id, pv.label, 'tab');
          },
          getSidebarPluginView: (viewKey) => {
            const declared = deps.store.pluginViews?.find(
              v => v.location === 'sidebar' && v.key === viewKey,
            );
            if (!declared) return undefined;
            const parsed =
              declared.pluginId && declared.id
                ? { pluginId: declared.pluginId, viewId: declared.id }
                : parsePluginViewKey(declared.key);
            if (!parsed) return undefined;
            return resolveViewSnapshot(parsed.pluginId, parsed.viewId, declared.label, 'sidebar');
          },
          getDocumentSlotViews: (tabId, location, options) => {
            const isActiveDoc = deps.store.activeId === tabId && options?.active !== false;
            if (!isActiveDoc) return [];
            const views = (deps.store.pluginViews ?? []).filter(v => v.location === location);
            const out = [];
            for (const view of views) {
              if (location === 'documentSidebar' && deps.store.activeDocumentPluginSidebar !== view.key) {
                continue;
              }
              const parsed =
                view.pluginId && view.id
                  ? { pluginId: view.pluginId, viewId: view.id }
                  : parsePluginViewKey(view.key);
              if (!parsed) continue;
              const snap = resolveViewSnapshot(parsed.pluginId, parsed.viewId, view.label, location);
              if (snap && snap.status === 'running' && snap.visible !== false) {
                out.push(snap);
              }
            }
            return out;
          },
          getDocumentCodeBlocks: (tabId, options) => {
            if (options?.sourceMode || deps.paneSource(tabId)) return [];
            const renderers = deps.store.pluginCodeBlockRenderers ?? [];
            if (!renderers.length) return [];
            const tab = deps.store.tabs.find(t => t.id === tabId);
            const content = tab?.document?.content;
            if (!content) return [];
            const readonly = deps.paneReadonly
              ? deps.paneReadonly(tabId)
              : Boolean(deps.store.workspace?.readOnly);
            const blocks = extractMarkdownCodeBlocks(content);
            const out = [];
            for (const block of blocks) {
              if (!block.language || block.language === 'mermaid') continue;
              const renderer = renderers.find(item => item.languages.includes(block.language));
              if (!renderer) continue;
              const runtime = deps.store.pluginRuntime?.find(
                r => r.id === renderer.pluginId && r.instanceId === renderer.instanceId,
              );
              if (!runtime || runtime.status !== 'running') continue;
              const viewState = runtime.views.find(v => v.id === renderer.view);
              out.push({
                pluginId: renderer.pluginId,
                viewId: renderer.view,
                instanceId: runtime.instanceId,
                status: runtime.status,
                label: renderer.label || renderer.pluginName,
                fileId: tabId,
                blockIndex: block.blockIndex,
                from: block.from,
                to: block.to,
                contentFrom: block.contentFrom,
                contentTo: block.contentTo,
                line: block.line,
                language: block.language,
                source: block.source,
                readonly,
                hasUiTreeProvider: viewState?.hasUiTreeProvider,
                tree: viewState?.tree,
              });
            }
            return out;
          },
          queryCustomUiTree: (pluginId, viewId, context) =>
            deps.store.queryPluginUiTree
              ? deps.store.queryPluginUiTree(pluginId, viewId, context)
              : Promise.resolve([]),
          executeCustomUiTreeAction: (pluginId, viewId, nodeId, action, args, context) =>
            deps.store.executePluginUiTreeAction
              ? deps.store.executePluginUiTreeAction(pluginId, viewId, nodeId, action, args, context)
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
        });
      },
    }],
  }),
  activate({ store, native, mobile, pinia }, ctx) {
    const lifetime = new AbortController();
    const create = (deps: Parameters<typeof createWorkspacePluginsState>[0]) => createWorkspacePluginsState(deps, ctx);
    const attach = (factory: typeof create) => {
      const detach = store.attachPluginsRuntime(factory);
      const unregister = useTrustedAssistantTools(pinia).register(createMarketplaceAssistantTools(
        store as ReturnType<typeof useWorkspaceStore>, lifetime.signal, () => useDistroPluginCatalog(pinia).bundled.value,
      ));
      const unregisterTools = () => {
        lifetime.abort();
        unregister();
      };
      ctx?.onDispose(unregisterTools);
      return () => {
        unregisterTools();
        detach?.();
      };
    };
    if (!native || mobile || !ctx || !isNativeRuntime()) return attach(create);
    const runtime = useWorkbenchRuntime(pinia);
    const prior = runtime.plugins;
    if (prior?.connections) return attach(create);
    const lease = claimNativeActivation('tano.plugins', () => ctx.reportFailure(new Error('插件原生授权失效')));
    const plugins = { ...prior, connections: createNativePluginConnections(lease.invoke) };
    runtime.plugins = plugins;
    ctx.onDispose(() => {
      if (runtime.plugins === plugins) runtime.plugins = prior;
      return lease.release();
    });
    ctx.waitUntilReady?.(lease.ready);
    return attach((deps: Parameters<typeof createWorkspacePluginsState>[0]) => create({
      ...deps, runtime: { ...deps.runtime, plugins },
    }));
  },
};
