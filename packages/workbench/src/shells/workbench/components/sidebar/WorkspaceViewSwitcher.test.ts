// @vitest-environment jsdom
import { createApp, h, nextTick, reactive } from 'vue';
import { createPinia } from 'pinia';
import { Mail, MessageCircle } from 'lucide-vue-next';
import { plansContribution } from '@tano.page/distro-docs/plans/distro/contribution';
import { assistantContribution } from '@tano.page/distro-docs/assistant/distro/contribution';
import { pluginsContribution } from '@tano.page/distro-docs/plugins/distro/contribution';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import WorkspaceViewSwitcher from './WorkspaceViewSwitcher.vue';
import { registerWorkbenchStoreFactory } from '../../../../shell/contracts/workbench-store';
vi.mock('@tano.page/workspace/stores/workspace', () => ({ useWorkspaceStore: () => state }));
registerWorkbenchStoreFactory(() => state);
vi.mock('@tano.page/distro-docs/assistant/store', () => ({ useAssistantStore: () => ({ available: true }) }));
const VIEW_VISIBILITY_KEY = 'tano.preference.sidebarHiddenViewTabs';
const state = reactive({
  workspace: null as { id: string } | null,
  workspaceSettings: { showPlugins: false, showPlan: true },
  pluginViews: [] as object[],
  pluginCommands: [] as object[],
});
beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});
function createSwitcher(options?: {
  native?: boolean;
  modelValue?: { value: string };
  extraViews?: { id: string; label: string; icon: typeof MessageCircle }[];
  canHideSidebar?: boolean;
  hideSidebarShortcut?: string;
  onHideSidebar?: () => void;
  onOpen?: () => void;
}) {
  const pinia = createPinia();
  const registry = useWorkbenchContributions(pinia);
  const context = { pinia, store: useWorkspaceStore(pinia), native: options?.native ?? false, mobile: false };
  for (const group of [plansContribution, assistantContribution, pluginsContribution]) {
    const contributions = group.create(context);
    if (contributions) registry.register({ id: group.id, contributions });
    if (group === plansContribution && options?.native) {
      registry.register({
        id: 'mail',
        contributions: {
          navigation: [{ id: 'view:mail', label: '邮箱', workspaceIcon: Mail }],
        },
      });
    }
  }
  const activeModel = options?.modelValue ?? reactive({ value: 'repository' });
  return createApp(() => h(WorkspaceViewSwitcher, {
    active: true,
    modelValue: activeModel.value,
    'onUpdate:modelValue': (next: string) => { activeModel.value = next; },
    extraViews: options?.extraViews,
    canHideSidebar: options?.canHideSidebar,
    hideSidebarShortcut: options?.hideSidebarShortcut,
    onHideSidebar: options?.onHideSidebar,
    onOpen: options?.onOpen,
  })).use(pinia);
}

for (const showPlugins of [false, true]) for (const content of ['none', 'views', 'commands']) {
  it(`shows the single plugin entry with setting=${showPlugins}, content=${content}`, async () => {
    state.workspaceSettings.showPlugins = showPlugins;
    state.pluginViews = content === 'views' ? [{}] : [];
    state.pluginCommands = content === 'commands' ? [{}] : [];
    const root = document.createElement('div'); document.body.append(root);
    const app = createSwitcher();
    try {
      app.mount(root);
      const entries = [...root.querySelectorAll('[role="tab"]')].map(entry => entry.getAttribute('aria-label'));
      const plugins = entries.filter(label => label === '插件');
      expect(plugins).toHaveLength(showPlugins ? 1 : 0);
      expect(entries).toHaveLength(showPlugins ? 4 : 3);
      expect(entries).not.toContain('工作区插件');
      expect(entries).not.toContain('数据库与视图');
    } finally { app.unmount(); root.remove(); }
  });
}

it('lists sidebar views independently while hiding other plugin locations', async () => {
 state.workspace = null;
 state.workspaceSettings.showPlugins = false;
 state.workspaceSettings.showPlan = true;
 state.pluginViews = ['sidebar','tab','panel','settings'].map(location => ({ location, key:location, label:location, pluginId:'sample' }));
 const root = document.createElement('div'); document.body.append(root);
 const app = createSwitcher();
 try { app.mount(root);
 const entries = [...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label'));
 expect(entries).toContain('sidebar'); expect(entries).not.toContain('插件');
 for (const label of ['tab','panel','settings']) expect(entries).not.toContain(label);
 } finally { app.unmount(); root.remove(); }
});

it('shows both Plans and Mail tabs on desktop unified space by default and hides Plans when toggled off', async () => {
  state.workspace = { id: 'tano-personal-space' };
  state.workspaceSettings.showPlugins = true;
  state.workspaceSettings.showPlan = true;
  state.pluginViews = [];
  const root = document.createElement('div');
  document.body.append(root);
  const app = createSwitcher({ native: true });
  try {
    app.mount(root);
    const entries = [...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label'));
    expect(entries).toEqual(['文件', '计划', '邮箱', '助手', '插件']);

    // Explicit personal preference toggle hides Plans cleanly.
    state.workspaceSettings.showPlan = false;
    await nextTick();
    const withoutPlan = [...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label'));
    expect(withoutPlan).toEqual(['文件', '邮箱', '助手', '插件']);
  } finally {
    app.unmount();
    root.remove();
    state.workspace = null;
    state.workspaceSettings.showPlan = true;
  }
});

it('collapses trailing tabs into overflow menu when sidebar width is narrow and restores them when widened', async () => {
  state.workspace = { id: 'tano-personal-space' };
  state.workspaceSettings.showPlugins = true;
  state.workspaceSettings.showPlan = true;
  state.pluginViews = [];
  let resizeCallback: ResizeObserverCallback | undefined;
  const OriginalResizeObserver = globalThis.ResizeObserver;
  class FakeResizeObserver {
    constructor(cb: ResizeObserverCallback) { resizeCallback = cb; }
    observe() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  const root = document.createElement('div');
  document.body.append(root);
  const model = reactive({ value: 'repository' });
  const app = createSwitcher({
    native: true,
    modelValue: model,
    extraViews: [{ id: 'view:chat', label: '聊天', icon: MessageCircle }],
  });
  try {
    app.mount(root);
    // Narrow sidebar (~165px): only leading 3 tabs fit + trailing overflow "..." button
    resizeCallback?.([{ contentRect: { width: 165 } } as ResizeObserverEntry], {} as ResizeObserver);
    await nextTick();
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '计划', '邮箱', '更多']);

    // Selecting an overflow tab ('聊天') places it in the last visible slot (3rd),
    // displaces '邮箱' into the overflow menu, and keeps the trailing '...' trigger.
    model.value = 'view:chat';
    await nextTick();
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '计划', '聊天', '更多']);
    const moreBtn = root.querySelector<HTMLButtonElement>('[aria-label="更多"]')!;
    moreBtn.click();
    await nextTick();
    const overflowItems = [...document.body.querySelectorAll('[role="menuitemradio"]')]
      .map(item => item.textContent?.trim());
    expect(overflowItems).toEqual(['邮箱', '助手', '插件']);

    // Wider sidebar (~230px): all 6 tabs fit cleanly without overflow button
    resizeCallback?.([{ contentRect: { width: 230 } } as ResizeObserverEntry], {} as ResizeObserver);
    await nextTick();
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '计划', '邮箱', '助手', '插件', '聊天']);
  } finally {
    globalThis.ResizeObserver = OriginalResizeObserver;
    app.unmount();
    root.remove();
    state.workspace = null;
    state.workspaceSettings.showPlan = true;
  }
});

async function openContextMenuOn(target: Element, x = 40, y = 80) {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y });
  target.dispatchEvent(event);
  await nextTick();
  expect(event.defaultPrevented).toBe(true);
  return document.body.querySelector<HTMLElement>('[aria-label="侧边栏视图显示设置"]');
}

it('opens a VS Code-style context menu to hide, toggle, persist, and restore views', async () => {
  state.workspace = { id: 'tano-personal-space' };
  state.workspaceSettings.showPlugins = true;
  state.workspaceSettings.showPlan = true;
  state.pluginViews = [];
  const onOpen = vi.fn();
  const onHideSidebar = vi.fn();
  const root = document.createElement('div');
  document.body.append(root);
  const model = reactive({ value: 'repository' });
  let app = createSwitcher({
    native: true,
    modelValue: model,
    extraViews: [{ id: 'view:chat', label: '聊天', icon: MessageCircle }],
    canHideSidebar: true,
    hideSidebarShortcut: 'Ctrl + B',
    onHideSidebar,
    onOpen,
  });
  try {
    app.mount(root);
    const mailTab = root.querySelector<HTMLButtonElement>('[role="tab"][aria-label="邮箱"]')!;
    const menu = await openContextMenuOn(mailTab);
    expect(menu).not.toBeNull();
    expect(onOpen).toHaveBeenCalledOnce();
    const hideMailBtn = [...menu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(btn => btn.textContent?.includes('隐藏“邮箱”'))!;
    expect(hideMailBtn).toBeTruthy();
    const checkboxes = [...menu!.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')];
    expect(checkboxes.map(btn => btn.textContent?.trim())).toEqual(['文件', '计划', '邮箱', '助手', '插件', '聊天']);
    expect(checkboxes.every(btn => btn.getAttribute('aria-checked') === 'true')).toBe(true);

    // Quick-hide via "隐藏“邮箱”" hides Mail and persists to localStorage.
    hideMailBtn.click();
    await nextTick();
    expect(document.body.querySelector('[aria-label="侧边栏视图显示设置"]')).toBeNull();
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '计划', '助手', '插件', '聊天']);
    expect(JSON.parse(localStorage.getItem(VIEW_VISIBILITY_KEY)!)).toEqual(['view:mail']);

    // Preference survives remount, and right-clicking blank space omits "隐藏“...”" while offering "显示全部视图".
    app.unmount();
    app = createSwitcher({
      native: true,
      modelValue: model,
      extraViews: [{ id: 'view:chat', label: '聊天', icon: MessageCircle }],
      canHideSidebar: true,
      hideSidebarShortcut: 'Ctrl + B',
      onHideSidebar,
    });
    app.mount(root);
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '计划', '助手', '插件', '聊天']);

    const blankMenu = await openContextMenuOn(root.querySelector('[role="tablist"]')!);
    expect([...blankMenu!.querySelectorAll('[role="menuitem"]')].some(btn => btn.textContent?.includes('隐藏“'))).toBe(false);
    const mailCheckbox = [...blankMenu!.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')]
      .find(btn => btn.textContent?.trim() === '邮箱')!;
    expect(mailCheckbox.getAttribute('aria-checked')).toBe('false');
    mailCheckbox.click();
    await nextTick();
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '计划', '邮箱', '助手', '插件', '聊天']);

    // Clicking "收起侧栏" emits hide-sidebar and closes the menu.
    const menuForCollapse = await openContextMenuOn(root.querySelector('[role="tablist"]')!);
    const collapseBtn = [...menuForCollapse!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(btn => btn.textContent?.includes('收起侧栏'))!;
    expect(collapseBtn.textContent).toContain('Ctrl + B');
    collapseBtn.click();
    await nextTick();
    expect(onHideSidebar).toHaveBeenCalledOnce();
    expect(document.body.querySelector('[aria-label="侧边栏视图显示设置"]')).toBeNull();
  } finally {
    app.unmount();
    root.remove();
    state.workspace = null;
    state.workspaceSettings.showPlan = true;
    state.workspaceSettings.showPlugins = false;
  }
});

it('switches away when hiding the active view, keeps at least one view visible, and supports showing all', async () => {
  state.workspace = { id: 'tano-personal-space' };
  state.workspaceSettings.showPlugins = false;
  state.workspaceSettings.showPlan = true;
  state.pluginViews = [];
  const root = document.createElement('div');
  document.body.append(root);
  const model = reactive({ value: 'events' });
  const app = createSwitcher({ modelValue: model });
  try {
    app.mount(root);
    // Available views: 文件 (repository), 计划 (events), 助手 (assistant)
    const planTab = root.querySelector<HTMLButtonElement>('[role="tab"][aria-label="计划"]')!;
    const menu1 = await openContextMenuOn(planTab);
    const hidePlan = [...menu1!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(btn => btn.textContent?.includes('隐藏“计划”'))!;
    hidePlan.click();
    await nextTick();
    expect(model.value).toBe('repository');
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '助手']);

    // Hide 助手 as well so only 文件 remains.
    const assistantTab = root.querySelector<HTMLButtonElement>('[role="tab"][aria-label="助手"]')!;
    const menu2 = await openContextMenuOn(assistantTab);
    const hideAssistant = [...menu2!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(btn => btn.textContent?.includes('隐藏“助手”'))!;
    hideAssistant.click();
    await nextTick();
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件']);

    // The last remaining view cannot be hidden.
    const filesTab = root.querySelector<HTMLButtonElement>('[role="tab"][aria-label="文件"]')!;
    const menu3 = await openContextMenuOn(filesTab);
    const hideFiles = [...menu3!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(btn => btn.textContent?.includes('隐藏“文件”'))!;
    const filesCheckbox = [...menu3!.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]')]
      .find(btn => btn.textContent?.trim() === '文件')!;
    expect(hideFiles.disabled).toBe(true);
    expect(filesCheckbox.disabled).toBe(true);

    // "显示全部视图" restores every hidden view.
    const showAll = [...menu3!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(btn => btn.textContent?.trim() === '显示全部视图')!;
    showAll.click();
    await nextTick();
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '计划', '助手']);
    expect(JSON.parse(localStorage.getItem(VIEW_VISIBILITY_KEY)!)).toEqual([]);
  } finally {
    app.unmount();
    root.remove();
    state.workspace = null;
    state.workspaceSettings.showPlan = true;
  }
});

it('supports right-clicking overflow items, keyboard menu navigation, and cross-window storage sync', async () => {
  state.workspace = { id: 'tano-personal-space' };
  state.workspaceSettings.showPlugins = true;
  state.workspaceSettings.showPlan = true;
  state.pluginViews = [];
  let resizeCallback: ResizeObserverCallback | undefined;
  const OriginalResizeObserver = globalThis.ResizeObserver;
  class FakeResizeObserver {
    constructor(cb: ResizeObserverCallback) { resizeCallback = cb; }
    observe() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  const root = document.createElement('div');
  document.body.append(root);
  const app = createSwitcher({
    native: true,
    extraViews: [{ id: 'view:chat', label: '聊天', icon: MessageCircle }],
  });
  try {
    app.mount(root);
    resizeCallback?.([{ contentRect: { width: 165 } } as ResizeObserverEntry], {} as ResizeObserver);
    await nextTick();

    // Open overflow menu and right-click "助手" inside it.
    root.querySelector<HTMLButtonElement>('[aria-label="更多"]')!.click();
    await nextTick();
    const overflowAssistant = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
      .find(btn => btn.textContent?.trim() === '助手')!;
    const contextMenu = await openContextMenuOn(overflowAssistant);
    expect(document.body.querySelector('[role="menuitemradio"]')).toBeNull();
    const hideAssistant = [...contextMenu!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(btn => btn.textContent?.includes('隐藏“助手”'))!;
    hideAssistant.click();
    await nextTick();
    expect(JSON.parse(localStorage.getItem(VIEW_VISIBILITY_KEY)!)).toEqual(['assistant']);

    // Keyboard ContextMenu key opens menu and Escape restores focus.
    const planTab = root.querySelector<HTMLButtonElement>('[role="tab"][aria-label="计划"]')!;
    planTab.focus();
    planTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
    await nextTick();
    const kbMenu = document.body.querySelector<HTMLElement>('[aria-label="侧边栏视图显示设置"]')!;
    const items = [...kbMenu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    expect(document.activeElement).toBe(items[0]);
    items[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(items.at(-1));
    items.at(-1)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await nextTick();
    expect(document.body.querySelector('[aria-label="侧边栏视图显示设置"]')).toBeNull();
    expect(document.activeElement).toBe(planTab);

    // Cross-window storage sync updates visible tabs immediately and tolerates malformed storage.
    resizeCallback?.([{ contentRect: { width: 280 } } as ResizeObserverEntry], {} as ResizeObserver);
    await nextTick();
    localStorage.setItem(VIEW_VISIBILITY_KEY, JSON.stringify(['events', 'plugin-views']));
    window.dispatchEvent(new StorageEvent('storage', { key: VIEW_VISIBILITY_KEY }));
    await nextTick();
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '邮箱', '助手', '聊天']);

    localStorage.setItem(VIEW_VISIBILITY_KEY, 'not-json');
    window.dispatchEvent(new StorageEvent('storage', { key: VIEW_VISIBILITY_KEY }));
    await nextTick();
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '计划', '邮箱', '助手', '插件', '聊天']);
  } finally {
    globalThis.ResizeObserver = OriginalResizeObserver;
    app.unmount();
    root.remove();
    state.workspace = null;
    state.workspaceSettings.showPlan = true;
    state.workspaceSettings.showPlugins = false;
  }
});
