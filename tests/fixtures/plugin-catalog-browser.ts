import { createApp, h } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { configureWorkbench } from '../../packages/workbench/src/runtime';
import { DemoAdapter } from '../../packages/workspace/src/workspace/adapter';
import { useWorkspaceStore } from '../../packages/workspace/src/stores/workspace';
import { createWorkspacePluginsState } from '../../packages/distro-docs/src/plugins/runtime/workspace-plugins-state';
import { parsePluginCatalogDetailTabId } from '@tano.page/workbench/plugins/catalog/catalog-sources';
import { HttpPluginCatalog } from '@tano.page/workbench/plugins/catalog';
import PluginDetailPage from '../../packages/distro-docs/src/plugins/components/center/PluginDetailPage.vue';
import PluginInstaller from '../../packages/distro-docs/src/plugins/components/center/PluginInstaller.vue';
import PluginView from '../../packages/distro-docs/src/plugins/components/views/PluginView.vue';

export async function mountCatalog(source: string) {
  const pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter({ files: {} }), native: false, mobile: false,
    plugins: { catalog: new HttpPluginCatalog(source) } });
  setActivePinia(pinia); const store = useWorkspaceStore(); store.attachPluginsRuntime(createWorkspacePluginsState); await store.initialize();
  const element = document.createElement('div'); element.id = 'catalog-fixture';
  element.style.cssText = 'position:fixed;inset:0;z-index:999999;background:var(--paper);overflow:auto;padding:24px'; document.body.append(element);
  const app = createApp(() => {
    const tab = store.tabs.find(item => item.id === store.activeId);
    return h('div', [
      h(PluginInstaller),
      tab?.pluginDetail ? h(PluginDetailPage, {
        pluginId: tab.pluginDetail.id, sourceId: parsePluginCatalogDetailTabId(tab.id)?.sourceId,
      }) : null,
      tab?.pluginView ? h(PluginView, { viewKey: tab.id }) : null,
    ]);
  });
  app.use(pinia); app.mount(element);
  return { store, dispose: () => { app.unmount(); store.dispose(); store.$dispose(); element.remove(); } };
}
