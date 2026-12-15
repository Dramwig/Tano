// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, shallowRef } from 'vue';
import { bundledObjectPlugins } from '@tano/protocol';
import type { App } from 'vue';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { DemoAdapter } from '../../../workspace/adapter';
import { configureWorkbench } from '../../../runtime';
import { createWorkspaceObjectsRuntime } from '../../../objects/runtime';
import { createWorkspacePluginsState } from '../../runtime/workspace-plugins-state';
import { templatesContribution } from '../../../templates/contribution';
import { useWorkbenchContributions } from '../../../shell/contributions/registry';
import { useWorkspaceStore } from '../../../stores/workspace';
import PluginInstaller from './PluginInstaller.vue';
import PluginDetailPage from './PluginDetailPage.vue';
import {
  bundledObjectPluginCatalog,
  bundledPluginCatalog,
  type PluginCatalogEntry,
} from '../../catalog/plugin-catalog';
import { listDistroSandboxModules, tanoWorkbenchDistroManifest } from '../../../kernel-host/factory/distro-manifest';

let app: App;
let root: HTMLElement;
let store: ReturnType<typeof useWorkspaceStore>;
let pinia: ReturnType<typeof createPinia>;
let detachTemplates: (() => void | Promise<void>) | void;
const showModal = HTMLDialogElement.prototype.showModal;
const close = HTMLDialogElement.prototype.close;
const catalogOverride = shallowRef<readonly PluginCatalogEntry[]>();
const publishingAvailable = shallowRef(false);
const customizeAvailable = shallowRef(false);
const developerModeOverride = shallowRef<boolean | undefined>(undefined);
const enabledDeveloperModeEvents: number[] = [];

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
  customizeAvailable.value = false;
  developerModeOverride.value = undefined;
  enabledDeveloperModeEvents.length = 0;
  pinia = createPinia();
  configureWorkbench(pinia, { adapter: new DemoAdapter(), native: false, mobile: false });
  setActivePinia(pinia);
  store = useWorkspaceStore();
  store.attachObjectsRuntime(createWorkspaceObjectsRuntime());
  store.attachPluginsRuntime(createWorkspacePluginsState);
  const contributions = useWorkbenchContributions(pinia);
  const templateContributions = templatesContribution.create({ pinia, store, native: false, mobile: false });
  if (templateContributions) {
    contributions.register({ id: templatesContribution.id, contributions: templateContributions });
  }
  detachTemplates = templatesContribution.activate?.({ pinia, store, native: false, mobile: false });
  await store.openWorkspace();
  root = document.createElement('div');
  document.body.append(root);
  app = createApp(() =>
    h('div', [
      h(
        PluginInstaller,
        {
          catalog: catalogOverride.value,
          developerMode: developerModeOverride.value,
          onEnableDeveloperMode: () => enabledDeveloperModeEvents.push(Date.now()),
        },
        {
          ...(customizeAvailable.value
            ? { customize: () => h('div', { 'aria-label': '微调面板' }, '工作台外观微调') }
            : {}),
          ...(publishingAvailable.value
            ? { publishing: () => h('textarea', { 'aria-label': '投稿草稿' }) }
            : {}),
        },
      ),
      ...(store.tabs.find((tab) => tab.id === store.activeId)?.pluginDetail
        ? [h(PluginDetailPage, { pluginId: store.tabs.find((tab) => tab.id === store.activeId)!.pluginDetail!.id })]
        : []),
    ]),
  );
  app.use(pinia);
  app.mount(root);
});

afterEach(() => {
  app.unmount();
  void detachTemplates?.();
  detachTemplates = undefined;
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

it('loads a bundled code package on installation and keeps failed downloads retryable', async () => {
  const manifest = { ...bundledObjectPlugins[0]!, id: 'lazy-drawing', name: '按需白板', objectTypes: [], relationTypes: [] };
  const loadPackage = vi.fn().mockRejectedValueOnce(new Error('package unavailable')).mockResolvedValue({ packageVersion: 1, manifest });
  catalogOverride.value = [{ manifest, category: { id: 'tools', label: '工具' }, loadPackage }];
  await nextTick();
  button('插件').click();
  await nextTick();
  const baselineNonSystem = store.installedPlugins.filter((plugin) => !plugin.system).length;
  expect(loadPackage).not.toHaveBeenCalled();
  button('安装按需白板').click();
  await vi.waitFor(() => expect(document.body.textContent).toContain('package unavailable'));
  expect(store.installedPlugins.filter(plugin => !plugin.system)).toHaveLength(baselineNonSystem);
  expect(button('安装按需白板').disabled).toBe(false);
  button('安装按需白板').click();
  await vi.waitFor(() => expect(store.installedPlugins[0]?.manifest.id).toBe('lazy-drawing'));
  expect(loadPackage).toHaveBeenCalledTimes(2);
});

it('gates developer tools behind developerMode, keeps customize user-facing, and preserves publishing drafts across tabs', async () => {
  expect(button('社区目录')).toBeUndefined();
  expect(button('开发者')).toBeUndefined();
  expect(button('导入插件')).toBeUndefined();
  expect(button('工作台微调')).toBeUndefined();

  customizeAvailable.value = true;
  await nextTick();
  expect(button('工作台微调')).toBeDefined();
  button('工作台微调').click();
  await nextTick();
  expect(document.querySelector('[aria-label="微调面板"]')).not.toBeNull();
  expect(document.querySelector('.center-footer')).toBeNull();

  button('推荐').click();
  await nextTick();
  button('开启开发者模式以导入或开发插件').click();
  await nextTick();
  await nextTick();
  expect(enabledDeveloperModeEvents).toHaveLength(1);
  expect(button('开发者').getAttribute('aria-pressed')).toBe('true');
  expect(button('导入插件')).toBeDefined();
  expect(button('我的投稿')).toBeUndefined();

  publishingAvailable.value = true;
  await nextTick();
  expect(document.querySelector('[aria-label="投稿草稿"]')).toBeNull();
  button('我的投稿').click();
  await nextTick();
  expect(button('我的投稿').getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelector('.catalog-filter')).toBeNull();
  expect(document.querySelector('.center-footer')).toBeNull();
  const draft = document.querySelector<HTMLTextAreaElement>('[aria-label="投稿草稿"]')!;
  draft.value = '未提交的新版本说明';
  button('插件').click();
  await nextTick();
  expect(document.querySelector<HTMLElement>('.plugin-developer-area')?.style.display).toBe('none');
  button('开发者').click();
  await nextTick();
  expect(document.querySelector('[aria-label="投稿草稿"]')).toBe(draft);
  expect(draft.value).toBe('未提交的新版本说明');
  expect(document.querySelector<HTMLElement>('.plugin-developer-area')?.style.display).not.toBe('none');
});

it('installs a plugin and preserves its objects when disabled and re-enabled', async () => {
  button('插件').click();
  await nextTick();
  const baselineNonSystem = store.installedPlugins.filter((plugin) => !plugin.system).length;
  button('安装研究工作台').click();
  await vi.waitFor(() => expect(store.installedPlugins.filter(plugin => !plugin.system)).toHaveLength(1));
  const paper = await store.createObject({
    type: 'research.paper',
    name: '论文',
    properties: {},
    description: '',
    archived: false,
  });
  expect(store.referenceTargets.some((item) => item.id === paper.object.id)).toBe(true);

  button(`已安装 ${store.installedPlugins.length}`).click();
  await nextTick();
  button('管理研究工作台').click();
  await vi.waitFor(() => expect(document.querySelector('.plugin-detail-page')).not.toBeNull());
  button('停用插件').click();
  await vi.waitFor(() => expect(store.installedPlugins[0]?.enabled).toBe(false));
  expect(store.objects).toHaveLength(1);
  expect(store.referenceTargets.some((item) => item.id === paper.object.id)).toBe(false);

  button('启用插件').click();
  await vi.waitFor(() => expect(store.installedPlugins[0]?.enabled).toBe(true));
  expect(store.referenceTargets.some((item) => item.id === paper.object.id)).toBe(true);

  button('卸载插件').click();
  await vi.waitFor(() => expect(store.installedPlugins.filter(plugin => !plugin.system)).toHaveLength(baselineNonSystem));
  expect(store.objects).toHaveLength(1);
  expect(document.body.textContent).toContain('演示文稿预览');
});

it('combines category and object-type search and resets an empty result', async () => {
  button('插件').click();
  await nextTick();
  const category = document.querySelector<HTMLSelectElement>('select[aria-label="插件分类"]')!;
  category.value = 'reading';
  category.dispatchEvent(new Event('change'));
  await nextTick();
  const readingBuiltins = listDistroSandboxModules(tanoWorkbenchDistroManifest, { platform: 'web' })
    .filter((entry) => entry.sandboxLoader?.category?.id === 'reading').length;
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(readingBuiltins + 1);
  expect([...document.querySelectorAll('.plugin-entry')].some((entry) => entry.textContent?.includes('阅读书架'))).toBe(true);
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  search.value = '  RESEARCH.PAPER  ';
  search.dispatchEvent(new Event('input'));
  await nextTick();
  expect(document.body.textContent).toContain('没有找到匹配的插件');
  category.value = 'all';
  category.dispatchEvent(new Event('change'));
  await nextTick();
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(1);
  expect(document.querySelector('.plugin-entry')?.textContent).toContain('研究工作台');
  search.value = '不存在的插件';
  search.dispatchEvent(new Event('input'));
  await nextTick();
  button('重置筛选').click();
  await nextTick();
  const expectedCount =
    listDistroSandboxModules(tanoWorkbenchDistroManifest, { platform: 'web' }).length +
    bundledObjectPluginCatalog.length;
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(expectedCount);
  expect(search.value).toBe('');
});

it('reads factory sandboxed modules from distro manifest in 内置插件 with working enable switches', async () => {
  button('插件').click();
  await nextTick();
  const builtinSection = document.querySelector<HTMLElement>('[aria-label="内置插件"]');
  expect(builtinSection).not.toBeNull();
  const switches = builtinSection!.querySelectorAll<HTMLButtonElement>('[role="switch"]');
  expect(switches.length).toBeGreaterThanOrEqual(4);

  const wordSwitch = builtinSection!.querySelector<HTMLButtonElement>(
    '[data-autp-id="market-builtin-toggle-word-preview"]',
  )!;
  const excalidrawSwitch = builtinSection!.querySelector<HTMLButtonElement>(
    '[data-autp-id="market-builtin-toggle-excalidraw"]',
  )!;
  const agentChatSwitch = builtinSection!.querySelector<HTMLButtonElement>(
    '[data-autp-id="market-builtin-toggle-agent.chat"]',
  )!;

  expect(wordSwitch.getAttribute('aria-checked')).toBe('true');
  expect(excalidrawSwitch.getAttribute('aria-checked')).toBe('false');
  expect(agentChatSwitch.getAttribute('aria-checked')).toBe('false');

  // Toggle Excalidraw ON directly via built-in switch (no untrusted install/approval prompt)
  excalidrawSwitch.click();
  await vi.waitFor(() =>
    expect(store.installedPlugins.find((p) => p.manifest.id === 'excalidraw')?.enabled).toBe(true),
  );
  expect(excalidrawSwitch.getAttribute('aria-checked')).toBe('true');

  // Toggle Excalidraw OFF
  excalidrawSwitch.click();
  await vi.waitFor(() =>
    expect(store.installedPlugins.find((p) => p.manifest.id === 'excalidraw')).toBeUndefined(),
  );
  expect(excalidrawSwitch.getAttribute('aria-checked')).toBe('false');
});

it('does not offer the retired Git plugin for installation', () => {
  expect(bundledPluginCatalog.some(entry => entry.manifest.id === 'git-inspector')).toBe(false);
  expect(document.body.textContent).not.toContain('安装Git 变更');
});

it('opens details, installs there, and shows the installed manifest version', async () => {
  button('插件').click();
  await nextTick();
  button('查看研究工作台详情').click();
  await vi.waitFor(() => expect(document.querySelector('.plugin-detail-page')).not.toBeNull());
  const dialog = document.querySelector('.plugin-detail-page')!;
  expect(dialog.textContent).toContain('年份、DOI');
  dialog.querySelector<HTMLButtonElement>('.pc-primary')!.click();
  await vi.waitFor(() => expect(dialog.textContent).toContain('停用插件'));
  await store.changePlugin(
    { install: { ...bundledObjectPlugins[0], version: '2.0.0', name: '自定义研究台' } },
    store.workspace!.id,
  );
  await nextTick();
  expect(dialog.textContent).toContain('v2.0.0');
  expect(dialog.textContent).toContain('自定义研究台');
  expect(document.querySelector('dialog')).toBeNull();
});

it('validates imports and invalidates a preview after editing before installation', async () => {
  developerModeOverride.value = true;
  await nextTick();
  button('开发者').click();
  await nextTick();
  button('导入插件').click();
  await nextTick();
  const textarea = document.querySelector('textarea')!;
  textarea.value = '{ invalid json }';
  textarea.dispatchEvent(new Event('input'));
  await nextTick();
  button('检查清单').click();
  await nextTick();
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  expect(document.querySelector('.plugin-preview')).toBeNull();

  textarea.value = JSON.stringify(bundledObjectPlugins[1]);
  textarea.dispatchEvent(new Event('input'));
  await nextTick();
  button('检查清单').click();
  await nextTick();
  expect(document.querySelector('.plugin-preview')?.textContent).toContain('阅读书架');
  textarea.value = '{}';
  textarea.dispatchEvent(new Event('input'));
  await nextTick();
  expect(document.querySelector('.plugin-preview')).toBeNull();

  textarea.value = JSON.stringify(bundledObjectPlugins[1]);
  textarea.dispatchEvent(new Event('input'));
  await nextTick();
  button('检查清单').click();
  await nextTick();
  button('安装此插件').click();
  await vi.waitFor(() => expect(document.querySelector('dialog')).toBeNull());
  expect(store.installedPlugins[0]?.manifest.id).toBe('reading');
  expect(document.querySelector('[aria-label="已安装插件"]')?.textContent).toContain('阅读书架');
});

it('keeps a failed install actionable and reports the error in its dialog', async () => {
  vi.spyOn(store, 'changePlugin').mockRejectedValueOnce(new Error('安装记录已在另一窗口改变'));
  button('插件').click();
  await nextTick();
  const baselineNonSystem = store.installedPlugins.filter((plugin) => !plugin.system).length;
  button('查看研究工作台详情').click();
  await vi.waitFor(() => expect(document.querySelector('.plugin-detail-page')).not.toBeNull());
  const install = document.querySelector<HTMLButtonElement>('.plugin-detail-page .pc-primary')!;
  install.click();
  await vi.waitFor(() =>
    expect(document.querySelector('.plugin-detail-page [role="alert"]')?.textContent).toContain('另一窗口'),
  );
  expect(install.disabled).toBe(false);
  expect(store.installedPlugins.filter(plugin => !plugin.system)).toHaveLength(baselineNonSystem);
});

it('clears an earlier preview when a newly selected file cannot be imported', async () => {
  developerModeOverride.value = true;
  await nextTick();
  button('开发者').click();
  await nextTick();
  button('导入插件').click();
  await nextTick();
  const textarea = document.querySelector('textarea')!;
  textarea.value = JSON.stringify(bundledObjectPlugins[0]);
  textarea.dispatchEvent(new Event('input'));
  await nextTick();
  button('检查清单').click();
  await nextTick();
  expect(document.querySelector('.plugin-preview')).not.toBeNull();
  const file = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(file, 'files', { value: [{ size: 4 * 1024 * 1024 + 1 }] });
  file.dispatchEvent(new Event('change'));
  await nextTick();
  expect(document.querySelector('.plugin-preview')).toBeNull();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('不能超过 4 MiB');
});

it('browses a large catalog in batches and searches across unloaded entries', async () => {
  button('插件').click();
  await nextTick();
  catalogOverride.value = Array.from({ length: 61 }, (_, index) => ({
    manifest: {
      ...bundledObjectPlugins[0],
      id: `sample${index}`,
      name: `插件 ${String(index).padStart(2, '0')}`,
    },
    category:
      index < 30 ? { id: 'research', label: '学术研究' } : { id: 'reading', label: '阅读写作' },
  }));
  await nextTick();
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(24);
  expect(document.querySelector('.catalog-heading')?.textContent).toContain('61');
  button('显示更多').click();
  await nextTick();
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(48);
  button('显示更多').click();
  await nextTick();
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(61);
  expect(document.querySelector('.catalog-more')).toBeNull();

  const category = document.querySelector<HTMLSelectElement>('select[aria-label="插件分类"]')!;
  category.value = 'reading';
  category.dispatchEvent(new Event('change'));
  await nextTick();
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(24);
  expect(document.querySelector('.catalog-heading')?.textContent).toContain('31');
  expect(document.querySelector('.plugin-entry')?.textContent).toContain('插件 30');
  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  search.value = '插件 60';
  search.dispatchEvent(new Event('input'));
  await nextTick();
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(1);
  expect(document.querySelector('.plugin-entry')?.textContent).toContain('插件 60');
  expect(document.querySelector('.catalog-more')).toBeNull();
});

it('filters a long installed list by state before paginating', async () => {
  store.installedPlugins = Array.from({ length: 50 }, (_, index) => ({
    manifest: { ...bundledObjectPlugins[0], id: `sample${index}`, name: `已安装插件 ${index}` },
    enabled: index % 2 === 0,
  }));
  await nextTick();
  button('已安装 50').click();
  await nextTick();
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(24);
  const state = document.querySelector<HTMLSelectElement>('select[aria-label="安装状态"]')!;
  state.value = 'disabled';
  state.dispatchEvent(new Event('change'));
  await nextTick();
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(24);
  expect(document.querySelector('.catalog-heading')?.textContent).toContain('25');
  expect(
    [...document.querySelectorAll('.entry-state')].every((item) => item.textContent === '已停用'),
  ).toBe(true);
  button('显示更多').click();
  await nextTick();
  expect(document.querySelectorAll('.plugin-entry')).toHaveLength(25);
  expect(document.querySelector('.catalog-more')).toBeNull();
});

it.each(['演示文稿预览', 'Word 文档预览'])('identifies system plugin %s and exposes only its device activation control', async name => {
  button(`已安装 ${store.installedPlugins.length}`).click(); await nextTick();
  button(`管理${name}`).click(); await vi.waitFor(() => expect(document.querySelector('.plugin-detail-page')).not.toBeNull());
  expect(document.body.textContent).toContain('系统插件');
  button('权限').click(); await nextTick();
  expect(document.body.textContent).toContain('无需单独授权');
  expect(button('卸载插件')).toBeUndefined();
  expect(button('撤销此设备授权')).toBeUndefined();
  expect(button('授权此版本运行')).toBeUndefined();
  expect(document.querySelector('[aria-label="插件工作区规则"]')).toBeNull();
  button('停用插件').click();
  await vi.waitFor(() => expect(store.installedPlugins.find(p => p.system && p.manifest.name === name)?.enabled).toBe(false));
  button('启用插件').click();
  await vi.waitFor(() => expect(store.installedPlugins.find(p => p.system && p.manifest.name === name)?.enabled).toBe(true));
});

it('shows workspace personal plugin policy in Installed and hides unconfigured connections and automations', async () => {
  button(`已安装 ${store.installedPlugins.length}`).click();
  await nextTick();
  const policySelect = document.querySelector<HTMLSelectElement>('select[aria-label="本工作区对个人代码插件的策略"]');
  expect(policySelect).not.toBeNull();
  expect(document.querySelector('[aria-label="插件账号连接"]')).toBeNull();
  expect(document.querySelector('[aria-label="插件定时自动化"]')).toBeNull();
});

it('shows featured plugins and templates on the landing view and navigates to templates via store intent', async () => {
  expect(button('推荐').getAttribute('aria-pressed')).toBe('true');
  expect(document.querySelector('[aria-label="精选插件"]')).not.toBeNull();
  expect(document.querySelector('[aria-label="精选模板"]')).not.toBeNull();

  const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  search.value = '会议纪要';
  search.dispatchEvent(new Event('input'));
  await nextTick();
  expect(document.querySelector('[aria-label="精选模板"]')?.textContent).toContain('会议纪要');

  await store.openPluginsTab({ section: 'templates' });
  await nextTick();
  expect(button('模板').getAttribute('aria-pressed')).toBe('true');
});
