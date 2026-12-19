// @vitest-environment jsdom
import { createApp, h, reactive } from 'vue';
import { createPinia } from 'pinia';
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
const state = reactive({ workspaceSettings: { showPlugins: false, showPlan: true }, pluginViews: [] as object[], pluginCommands: [] as object[] });
function createSwitcher() {
  const pinia = createPinia();
  const registry = useWorkbenchContributions(pinia);
  const context = { pinia, store: useWorkspaceStore(pinia), native: false, mobile: false };
  for (const group of [plansContribution, assistantContribution, pluginsContribution]) {
    registry.register({ id: group.id, contributions: group.create(context)! });
  }
  return createApp(() => h(WorkspaceViewSwitcher, { active: true, modelValue: 'repository' })).use(pinia);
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
 state.workspaceSettings.showPlugins = false;
 state.pluginViews = ['sidebar','tab','panel','settings'].map(location => ({ location, key:location, label:location, pluginId:'sample' }));
 const root = document.createElement('div'); document.body.append(root);
 const app = createSwitcher();
 try { app.mount(root);
 const entries = [...root.querySelectorAll('[role="tab"]')].map(item => item.getAttribute('aria-label'));
 expect(entries).toContain('sidebar'); expect(entries).not.toContain('插件');
 for (const label of ['tab','panel','settings']) expect(entries).not.toContain(label);
 } finally { app.unmount(); root.remove(); }
});
