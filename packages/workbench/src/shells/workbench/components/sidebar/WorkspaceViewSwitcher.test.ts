// @vitest-environment jsdom
import { createApp, h, nextTick, reactive } from 'vue';
import { createPinia } from 'pinia';
import { Mail, MessageCircle } from 'lucide-vue-next';
import { plansContribution } from '@tano.page/distro-docs/plans/distro/contribution';
import { assistantContribution } from '@tano.page/distro-docs/assistant/distro/contribution';
import { pluginsContribution } from '@tano.page/distro-docs/plugins/distro/contribution';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import { expect, it, vi } from 'vitest';
import WorkspaceViewSwitcher from './WorkspaceViewSwitcher.vue';
import { registerWorkbenchStoreFactory } from '../../../../shell/contracts/workbench-store';
vi.mock('@tano.page/workspace/stores/workspace', () => ({ useWorkspaceStore: () => state }));
registerWorkbenchStoreFactory(() => state);
vi.mock('@tano.page/distro-docs/assistant/store', () => ({ useAssistantStore: () => ({ available: true }) }));
const state = reactive({
  workspace: null as { id: string } | null,
  workspaceSettings: { showPlugins: false, showPlan: true },
  pluginViews: [] as object[],
  pluginCommands: [] as object[],
});
function createSwitcher(options?: { native?: boolean; extraViews?: { id: string; label: string; icon: typeof MessageCircle }[] }) {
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
  return createApp(() => h(WorkspaceViewSwitcher, {
    active: true,
    modelValue: 'repository',
    extraViews: options?.extraViews,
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

it('shows both Plans and Mail tabs on desktop unified space even when legacy showPlan is false', async () => {
  state.workspace = { id: 'tano-personal-space' };
  state.workspaceSettings.showPlugins = true;
  state.workspaceSettings.showPlan = false;
  state.pluginViews = [];
  const root = document.createElement('div');
  document.body.append(root);
  const app = createSwitcher({ native: true });
  try {
    app.mount(root);
    const entries = [...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label'));
    expect(entries).toEqual(['文件', '计划', '邮箱', '助手', '插件']);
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
  state.workspaceSettings.showPlan = false;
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
    // Narrow sidebar (~165px): only leading 3 tabs fit + trailing overflow "..." button
    resizeCallback?.([{ contentRect: { width: 165 } } as ResizeObserverEntry], {} as ResizeObserver);
    await nextTick();
    expect([...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label')))
      .toEqual(['文件', '计划', '邮箱', '更多']);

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
