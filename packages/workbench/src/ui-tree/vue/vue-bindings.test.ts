// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { createPinia } from 'pinia';
import { registerWorkbenchUiTreeHost } from '../../runtime';
import { resolveHighlight } from '../dom-highlight';
import { WorkbenchUiTreeHost } from '../registry';
import { provideUiNodeRegistry, useUiNode, vUiNode } from './index';

function createTestHost() {
  const host = new WorkbenchUiTreeHost({
    hostName: 'Test Workbench',
    supportsVisualFallback: true,
    buildRoot() {
      return {
        focusedNodeId: 'workbench',
        root: {
          id: 'workbench',
          kind: 'app',
          label: 'Test',
          children: [
            {
              id: 'sidebar',
              kind: 'sidebar',
              children: [
                {
                  id: 'sidebar:header',
                  kind: 'section',
                  label: '顶部快捷栏',
                  children: [],
                },
              ],
            },
            {
              id: 'tab:table:t1',
              kind: 'table_tab',
              label: '默认标题',
            },
            {
              id: 'modals',
              kind: 'modal_layer',
              children: [],
            },
          ],
        },
      };
    },
    executeAction() {
      throw new Error('should be handled by live component node');
    },
  });
  return host;
}

describe('AUTP component-native Vue bindings (v-ui-node, useUiNode, ARIA fallback)', () => {
  it('mounts v-ui-node elements, auto-inherits DOM parents, triggers native clicks, and unmounts cleanly', async () => {
    const pinia = createPinia();
    const host = createTestHost();
    const unregister = registerWorkbenchUiTreeHost(pinia, host);

    const clicked = vi.fn();
    const showBtn = ref(true);

    const Root = defineComponent({
      setup() {
        provideUiNodeRegistry(host.getLiveRegistry());
        return { clicked, showBtn };
      },
      directives: { uiNode: vUiNode },
      template: `
        <div v-ui-node="{ id: 'sidebar:header', parent: 'sidebar', kind: 'section', label: '顶部快捷栏', defaultAction: false }">
          <button
            v-if="showBtn"
            v-ui-node="{ id: 'sidebar:btn:search', kind: 'item', label: '查找文档' }"
            type="button"
            @click="clicked"
          >查找</button>
        </div>
      `,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp(Root);
    app.use(pinia);
    app.mount(container);
    await nextTick();

    const snap = await host.inspect({ format: 'compact', depth: 5 });
    expect(snap.compact).toContain('item#sidebar:btn:search "查找文档" [activate] *visual');

    // Direct DOM element resolution (no CSS selector guessing!)
    const btnEl = host.resolveNodeElement('sidebar:btn:search');
    expect(btnEl?.tagName).toBe('BUTTON');
    expect(btnEl?.getAttribute('data-autp-node')).toBe('sidebar:btn:search');

    // Default `activate` action invokes the real button's click handler
    const actRes = await host.act(
      { nodeId: 'sidebar:btn:search', action: 'activate' },
      { access: 'review' },
    );
    expect(actRes.ok).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);

    // v-if hide removes the node automatically
    showBtn.value = false;
    await nextTick();
    const afterHide = await host.inspect({ format: 'compact', depth: 5 });
    expect(afterHide.compact).not.toContain('sidebar:btn:search');
    expect(host.resolveNodeElement('sidebar:btn:search')).toBeNull();

    app.unmount();
    container.remove();
    unregister();
  });

  it('enriches existing host nodes via useUiNode and executes component-local business actions', async () => {
    const pinia = createPinia();
    const host = createTestHost();
    const unregister = registerWorkbenchUiTreeHost(pinia, host);

    const activeView = ref('grid');
    const query = ref('');

    const TableChild = defineComponent({
      setup() {
        useUiNode({
          id: 'tab:table:t1',
          kind: 'table_tab',
          label: '项目清单',
          state: () => ({ activeViewId: activeView.value, filterQuery: query.value }),
          actions: () => [
            {
              name: 'switch_view',
              risk: 'reversible',
              paramsSchema: {
                type: 'object',
                additionalProperties: false,
                required: ['viewId'],
                properties: { viewId: { type: 'string' } },
              },
              run: (args) => {
                activeView.value = String(args.viewId);
                return { message: `switched to ${activeView.value}` };
              },
            },
          ],
        });
        return () => h('div', 'table');
      },
    });

    const Root = defineComponent({
      setup() {
        provideUiNodeRegistry(host.getLiveRegistry());
        return () => h(TableChild);
      },
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp(Root);
    app.use(pinia);
    app.mount(container);
    await nextTick();

    const before = await host.inspect({ format: 'compact', depth: 4 });
    expect(before.compact).toContain('table_tab#tab:table:t1 "项目清单" (activeViewId=grid, filterQuery="") [switch_view]');

    const res = await host.act(
      { nodeId: 'tab:table:t1', action: 'switch_view', args: { viewId: 'kanban' } },
      { access: 'review' },
    );
    expect(res.ok).toBe(true);
    expect(activeView.value).toBe('kanban');
    expect(res.updatedCompact).toContain('activeViewId=kanban');

    app.unmount();
    container.remove();
    unregister();
  });

  it('auto-discovers ARIA controls inside containers, skips explicit v-ui-node children, and redacts passwords', async () => {
    const pinia = createPinia();
    const host = createTestHost();
    const unregister = registerWorkbenchUiTreeHost(pinia, host);

    const search = ref('');
    const enabled = ref(false);
    const saved = vi.fn();

    const Root = defineComponent({
      setup() {
        provideUiNodeRegistry(host.getLiveRegistry());
        return { search, enabled, saved };
      },
      directives: { uiNode: vUiNode },
      template: `
        <section
          v-ui-node="{ id: 'modal:settings', parent: 'modals', kind: 'modal', label: '设置', ariaFallback: true }"
        >
          <input aria-label="搜索设置" v-model="search" />
          <input type="password" aria-label="API 密钥" value="sk-secret-123" />
          <button
            type="button"
            role="switch"
            aria-label="常驻 AUTP"
            :aria-checked="String(enabled)"
            @click="enabled = !enabled"
          >切换</button>
          <button type="button" @click="saved">保存配置</button>
          <button
            v-ui-node="{ id: 'modal:settings:explicit-close', kind: 'item', label: '显式关闭按钮' }"
            type="button"
          >关闭</button>
        </section>
      `,
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp(Root);
    app.use(pinia);
    app.mount(container);
    await nextTick();

    const snap = await host.inspect({ format: 'json', depth: 6 });
    const modalsNode = snap.root?.children?.find(c => c.id === 'modals');
    const settingsNode = modalsNode?.children?.find(c => c.id === 'modal:settings');
    expect(settingsNode).toBeTruthy();

    const children = settingsNode?.children ?? [];
    // Explicit v-ui-node child exists once and is NOT duplicated by ARIA fallback
    const explicitMatches = children.filter(c => c.label === '显式关闭按钮');
    expect(explicitMatches).toHaveLength(1);
    expect(explicitMatches[0]?.id).toBe('modal:settings:explicit-close');

    // ARIA-discovered input, redacted password, switch, and button
    const searchNode = children.find(c => c.label === '搜索设置');
    const pwdNode = children.find(c => c.label === 'API 密钥');
    const switchNode = children.find(c => c.label === '常驻 AUTP');
    const saveNode = children.find(c => c.label === '保存配置');
    expect(searchNode?.kind).toBe('input');
    expect(pwdNode?.state?.redacted).toBe(true);
    expect(pwdNode?.state?.value).toBeUndefined();
    expect(switchNode?.kind).toBe('switch');
    expect(saveNode?.kind).toBe('button');

    // Operate ARIA-discovered input -> updates Vue v-model!
    const typeRes = await host.act(
      { nodeId: searchNode!.id, action: 'set_value', args: { value: '外观' } },
      { access: 'review' },
    );
    expect(typeRes.ok).toBe(true);
    expect(search.value).toBe('外观');

    // Operate ARIA-discovered switch -> toggles state!
    const toggleRes = await host.act(
      { nodeId: switchNode!.id, action: 'toggle' },
      { access: 'review' },
    );
    expect(toggleRes.ok).toBe(true);
    expect(enabled.value).toBe(true);

    // Operate ARIA-discovered button -> fires click handler!
    const saveRes = await host.act(
      { nodeId: saveNode!.id, action: 'activate' },
      { access: 'review' },
    );
    expect(saveRes.ok).toBe(true);
    expect(saved).toHaveBeenCalledTimes(1);

    // Direct DOM highlight resolves ARIA-discovered nodes too (when visible with non-zero rect)
    const saveEl = host.resolveNodeElement(saveNode!.id);
    expect(saveEl?.tagName).toBe('BUTTON');
    if (saveEl) {
      vi.spyOn(saveEl, 'getBoundingClientRect').mockReturnValue({
        left: 10, top: 20, right: 110, bottom: 50, width: 100, height: 30, x: 10, y: 20, toJSON: () => ({}),
      });
      const hl = resolveHighlight(document, [snap.root!, modalsNode!, settingsNode!, saveNode!], id => host.resolveNodeElement(id));
      expect(hl?.exact).toBe(true);
      expect(hl?.elements[0]).toBe(saveEl);
    }

    app.unmount();
    container.remove();
    unregister();
  });
});
