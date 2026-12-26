// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, shallowRef } from 'vue';
import { bundledObjectPlugins, canonicalPluginJson } from '@tano.page/protocol';
import { parsePluginCatalogDetailTabId } from '@tano.page/workbench/plugins/catalog/catalog-sources';
import type { App } from 'vue';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { createWorkspacePluginsState } from '../../runtime/workspace-plugins-state';
import PluginInstaller from './PluginInstaller.vue';
import PluginDetailPage from './PluginDetailPage.vue';
import { bundledPluginCatalog, type PluginCatalogEntry } from '@tano.page/workbench/plugins/catalog/plugin-catalog';

let app: App;
let root: HTMLElement;
let store: ReturnType<typeof useWorkspaceStore>;
let pinia: ReturnType<typeof createPinia>;
const showModal = HTMLDialogElement.prototype.showModal;
const close = HTMLDialogElement.prototype.close;
const catalogOverride = shallowRef<readonly PluginCatalogEntry[]>();
const publishingAvailable = shallowRef(false);

beforeEach(async () => {
  // jsdom does not implement the native dialog top layer.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  localStorage.clear();
  catalogOverride.value = undefined;
  publishingAvailable.value = false;
  pinia = createPinia();
  configureWorkbench(pinia, { adapter: new DemoAdapter(), native: false, mobile: false });
  setActivePinia(pinia);
  store = useWorkspaceStore();
  store.attachPluginsRuntime(createWorkspacePluginsState);
  await store.openWorkspace();
  root = document.createElement('div');
  document.body.append(root);
  app = createApp(() => {
    const activeTab = store.tabs.find(tab => tab.id === store.activeId);
    const remote = parsePluginCatalogDetailTabId(store.activeId ?? '');
    return h('div', [
      h(PluginInstaller, { catalog: catalogOverride.value }, publishingAvailable.value
        ? { publishing: () => h('textarea', { 'aria-label': '投稿草稿' }) } : undefined),
      ...(activeTab?.pluginDetail || remote
        ? [h(PluginDetailPage, { pluginId: remote?.pluginId ?? activeTab!.pluginDetail!.id, sourceId: remote?.sourceId })]
        : []),
    ]);
  });
  app.use(pinia);
  app.mount(root);
});

afterEach(() => {
  app.unmount();
  store.dispose();
  disposePinia(pinia);
  root.remove();
  HTMLDialogElement.prototype.showModal = showModal;
  HTMLDialogElement.prototype.close = close;
  vi.restoreAllMocks();
});

function button(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) =>
      element.textContent?.trim() === label || element.getAttribute('aria-label') === label,
  )!;
}


it('shows only populated detail tabs and opens one page per plugin', async () => {
 await store.openPluginDetail('research'); await nextTick();
 const page = document.querySelector('.plugin-detail-page')!;
 expect(page).not.toBeNull();
 const labels = [...page.querySelectorAll('nav button')].map(item => item.textContent);
 expect(labels).toEqual(['详细信息']);
 await store.openPluginDetail('research');
 expect(store.tabs.filter(tab => tab.pluginDetail?.id === 'research')).toHaveLength(1);
 button('安装插件').click();
 await vi.waitFor(() => expect(store.installedPlugins.some(item => item.manifest.id === 'research')).toBe(true));
 expect(page.textContent).toContain('停用插件');
 await store.openGraphTab({ newTab:true });
 store.dockTab('plugin:research', { paneId:store.panes[0]!.id, side:'right' }); await nextTick();
 expect(store.panes).toHaveLength(2);
 expect(store.tabs.find(tab => tab.id === 'plugin:research')?.pluginDetail?.name).toBe('研究工作台');
 button('卸载插件').click();
 await vi.waitFor(() => expect(store.tabs.some(tab => tab.pluginDetail?.id === 'research')).toBe(false));
});
it('hides workspace settings and uninstall for system plugins', async () => {
 await store.openPluginDetail(store.installedPlugins.find(item => item.system)!.manifest.id); await nextTick();
 const page = document.querySelector('.plugin-detail-page')!;
 expect(page.textContent).toContain('系统插件');
 const labels = [...page.querySelectorAll('nav button')].map(item => item.textContent);
 expect(labels).toContain('功能'); expect(labels).toContain('权限'); expect(labels).not.toContain('设置');
 expect(button('卸载插件')).toBeUndefined();
});

it('auto-authorizes low-risk bundled code plugins and prompts trust dialog for high-risk ones', async () => {
 const lowRiskPkg = {
  packageVersion: 1 as const,
  manifest: {
   manifestVersion: 2 as const, apiVersion: 1 as const, id: 'safe-board', name: '安全白板', version: '1.0.0',
   description: '本地白板', objectTypes: [], relationTypes: [],
   permissions: ['documents.read' as const, 'documents.write' as const, 'ui' as const],
   networkOrigins: [], nativeCommands: [], commands: [], views: [{ id: 'board', label: '白板', location: 'tab' as const }],
  },
  source: 'await tano.views.render("board", { type: "text", text: "ok" });',
 };
 const highRiskPkg = {
  packageVersion: 1 as const,
  manifest: {
   manifestVersion: 2 as const, apiVersion: 1 as const, id: 'net-sync', name: '网络同步', version: '1.0.0',
   description: '外部同步', objectTypes: [], relationTypes: [],
   permissions: ['network' as const, 'ui' as const],
   networkOrigins: ['https://api.example.com'], nativeCommands: [], commands: [], views: [{ id: 'main', label: '同步', location: 'tab' as const }],
  },
  source: 'await tano.views.render("main", { type: "text", text: "net" });',
 };
 catalogOverride.value = [
  { manifest: lowRiskPkg.manifest, category: { id: 'tools', label: '其他工具' }, package: lowRiskPkg },
  { manifest: highRiskPkg.manifest, category: { id: 'tools', label: '其他工具' }, package: highRiskPkg },
 ];
 await nextTick();
 button('安装安全白板').click();
 await vi.waitFor(() => expect(store.installedPlugins.find(item => item.manifest.id === 'safe-board')?.authorized).toBe(true));
 expect(document.body.textContent).not.toContain('确认信任并授权插件');

 button('安装网络同步').click();
 await vi.waitFor(() => expect(store.installedPlugins.some(item => item.manifest.id === 'net-sync')).toBe(true));
 expect(store.installedPlugins.find(item => item.manifest.id === 'net-sync')?.authorized).toBe(false);
 await vi.waitFor(() => expect(document.body.textContent).toContain('确认信任并授权插件'));
 expect(document.body.textContent).toContain('高风险');
 expect(document.body.textContent).toContain('https://api.example.com');
 button('信任并授权运行').click();
 await vi.waitFor(() => expect(store.installedPlugins.find(item => item.manifest.id === 'net-sync')?.authorized).toBe(true));
});

it('loads an unloaded remote catalog source on cold openPluginDetail and renders global version copy accurately', async () => {
 const date = '2026-12-25T00:00:00.000Z';
 const manifest = {
  manifestVersion: 1 as const, id: 'cold-remote', name: '冷启动远端插件', description: 'Cold fetch test',
  version: '1.2.0', objectTypes: [], relationTypes: [],
 };
 const content = canonicalPluginJson({ packageVersion: 1, manifest });
 const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content)));
 const integrity = [...hash].map(v => v.toString(16).padStart(2, '0')).join('');
 const fetchMock = vi.fn(async () => Response.json({
  catalogVersion: 1, name: 'Cold Catalog', updatedAt: date,
  publishers: [{ id: 'team', name: 'Team', homepage: 'https://cold.test/', pluginIds: ['cold-remote'] }],
  releases: [{
   publisher: 'team', manifest, bytes: new TextEncoder().encode(content).length, integrity,
   publishedAt: date, source: 'https://cold.test/commit', license: 'MIT', notes: 'Initial', status: 'published',
  }],
 }));
 vi.stubGlobal('fetch', fetchMock);
 try {
  const source = store.addCatalogSource('https://cold.test/index.json', 'Cold Catalog');
  expect(store.loadedPluginCatalogs).toHaveLength(0);
  // Cold openPluginDetail (e.g. from historical assistant message) fetches source before opening tab.
  await store.openPluginDetail('cold-remote', { sourceId: source.id });
  await vi.waitFor(() => expect(document.querySelector('.plugin-detail-page h1')?.textContent).toBe('冷启动远端插件'));
  expect(fetchMock).toHaveBeenCalledTimes(1);

  // When installed in user scope, CatalogReleaseDetails shows global version copy rather than workspace copy.
  store.installedPlugins = [{ manifest: { ...manifest, version: '1.0.0' }, scope: 'user', enabled: true }];
  await nextTick();
  expect(document.querySelector('.catalog-release')?.textContent).toContain('当前版本 1.0.0');
  expect(document.querySelector('.catalog-release')?.textContent).not.toContain('工作区当前版本');
 } finally {
  vi.unstubAllGlobals();
 }
});

it('auto-fetches a remote catalog when PluginDetailPage mounts before the catalog is loaded', async () => {
 const date = '2026-12-25T00:00:00.000Z';
 const manifest = {
  manifestVersion: 1 as const, id: 'restored-remote', name: '恢复标签远端插件', description: 'Restored tab test',
  version: '2.0.0', objectTypes: [], relationTypes: [],
 };
 const content = canonicalPluginJson({ packageVersion: 1, manifest });
 const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content)));
 const integrity = [...hash].map(v => v.toString(16).padStart(2, '0')).join('');
 vi.stubGlobal('fetch', vi.fn(async () => Response.json({
  catalogVersion: 1, name: 'Restored Catalog', updatedAt: date,
  publishers: [{ id: 'team', name: 'Team', homepage: 'https://restored.test/', pluginIds: ['restored-remote'] }],
  releases: [{
   publisher: 'team', manifest, bytes: new TextEncoder().encode(content).length, integrity,
   publishedAt: date, source: 'https://restored.test/commit', license: 'MIT', notes: 'Restored', status: 'published',
  }],
 })));
 const standaloneHost = document.createElement('div');
 document.body.append(standaloneHost);
 const source = store.addCatalogSource('https://restored.test/index.json', 'Restored Catalog');
 const restoredApp = createApp(() => h(PluginDetailPage, { pluginId: 'restored-remote', sourceId: source.id }));
 restoredApp.use(pinia);
 restoredApp.mount(standaloneHost);
 try {
  await vi.waitFor(() => expect(standaloneHost.querySelector('.plugin-detail-page h1')?.textContent).toBe('恢复标签远端插件'));
 } finally {
  restoredApp.unmount();
  standaloneHost.remove();
  vi.unstubAllGlobals();
 }
});
