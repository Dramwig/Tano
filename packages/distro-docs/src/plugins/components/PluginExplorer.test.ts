// @vitest-environment jsdom
import '../../kernel-host/factory/distro-manifest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, shallowRef } from 'vue';
import { bundledObjectPlugins } from '@tano.page/protocol';
import type { App } from 'vue';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { createWorkspacePluginsState } from '../runtime/workspace-plugins-state';
import PluginInstaller from './PluginExplorer.vue';
import PluginDetailPage from './center/PluginDetailPage.vue';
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
  app = createApp(() => h('div', [h(PluginInstaller, { catalog: catalogOverride.value }, publishingAvailable.value
    ? { publishing: () => h('textarea', { 'aria-label': '投稿草稿' }) } : undefined), ...(store.tabs.find(tab => tab.id === store.activeId)?.pluginDetail ? [h(PluginDetailPage, { pluginId: store.tabs.find(tab => tab.id === store.activeId)!.pluginDetail!.id })] : [])]));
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


function rowButton(name: string) {
  return [...root.querySelectorAll<HTMLButtonElement>('.row .main, button.row.main')].find(
    (element) => element.querySelector('.name')?.textContent?.trim() === name,
  )!;
}

it('hides group counts and inline download buttons while revealing built-in previews through menu or search', async () => {
  expect(root.querySelector('.group-count')).toBeNull();
  expect(root.querySelector('.install-action')).toBeNull();
  expect(root.querySelector('section[aria-label="内置系统组件"]')).toBeNull();
  button('显示内置系统组件').click();
  await nextTick();
  expect(root.querySelectorAll('section[aria-label="内置系统组件"] .row')).toHaveLength(2);
  button('显示内置系统组件').click();

  const search = root.querySelector('input')!;
  search.value = 'word-preview'; search.dispatchEvent(new Event('input')); await nextTick();
  expect(root.querySelectorAll('.row')).toHaveLength(1);
  rowButton('Word 文档预览').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }));
  await nextTick();
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  expect(button('卸载插件')).toBeUndefined();
  search.value = 'import-source-markdown'; search.dispatchEvent(new Event('input')); await nextTick();
  expect(root.textContent).toContain('没有找到匹配的插件');
});

it('opens details on click and supports installing and uninstalling via right-click context menu', async () => {
  const before = store.installedPlugins.map(item => item.manifest.id);
  const search = root.querySelector('input')!;
  search.value = 'excalidraw'; search.dispatchEvent(new Event('input')); await nextTick();
  expect(root.querySelector('.install-action')).toBeNull();

  rowButton('Excalidraw').click();
  await vi.waitFor(() => expect(store.activeId).toBe('plugin:excalidraw'));

  rowButton('Excalidraw').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 32, clientY: 48 }));
  await nextTick();
  const menu = document.querySelector<HTMLElement>('.plugin-context-menu[role="menu"]');
  expect(menu).not.toBeNull();
  button('安装').click();
  await vi.waitFor(() => expect(root.textContent).toContain('插件已启用'));
  const installed = store.installedPlugins.find(item => item.manifest.id === 'excalidraw')!;
  expect(installed.enabled).toBe(true);
  expect(installed.authorized).toBe(true);

  rowButton('Excalidraw').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 32, clientY: 48 }));
  await nextTick();
  expect(button('停用插件')).toBeDefined();
  button('卸载插件').click();
  await vi.waitFor(() => expect(store.installedPlugins.map(item => item.manifest.id)).toEqual(before));
});

it('keeps optional factory activation available in context menu while restricting ordinary workspace installs', async () => {
  vi.spyOn(store, 'canManagePlugins', 'get').mockReturnValue(false);
  const search = root.querySelector('input')!;
  search.value = 'excalidraw'; search.dispatchEvent(new Event('input')); await nextTick();
  rowButton('Excalidraw').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
  await nextTick();
  expect(button('安装').disabled).toBe(false);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await nextTick();
  expect(document.querySelector('.plugin-context-menu')).toBeNull();

  search.value = '研究工作台'; search.dispatchEvent(new Event('input')); await nextTick();
  rowButton('研究工作台').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
  await nextTick();
  expect(button('安装').disabled).toBe(true);
});

it('filters installed plugins in the sidebar without showing group counts', async () => {
  store.installedPlugins = [
    ...store.installedPlugins,
    { manifest: bundledObjectPlugins[0]!, enabled: true },
    { manifest: bundledObjectPlugins[1]!, enabled: true },
  ];
  await nextTick();
  expect(root.querySelector('.group-count')).toBeNull();
  const search = root.querySelector('input')!;
  search.value = '研究工作台';
  search.dispatchEvent(new Event('input'));
  await nextTick();
  expect(root.querySelectorAll('.row')).toHaveLength(1);
  search.value = '';
  search.dispatchEvent(new Event('input'));
  await nextTick();
  expect(rowButton('研究工作台')).toBeDefined();
  expect(rowButton('阅读书架')).toBeDefined();
});
