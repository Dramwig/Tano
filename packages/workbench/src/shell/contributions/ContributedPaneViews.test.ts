// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import type { WorkspacePane } from '@tano.page/protocol';
import ContributedPaneViews from './ContributedPaneViews.vue';
import { workbenchShellKey, type WorkbenchShellContext } from '../workbench-context';
import { useWorkbenchContributions } from './registry';

describe('ContributedPaneViews multi-instance views', () => {
  it('mounts and retains independent instances per tabId for multiInstance open views', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const registry = useWorkbenchContributions(pinia);

    let mountCount = 0;
    const MockTerminalView = defineComponent({
      props: {
        tabId: { type: String, required: true },
      },
      setup(props) {
        mountCount += 1;
        const instanceNo = mountCount;
        const counter = ref(0);
        return () =>
          h(
            'button',
            {
              class: 'mock-multi-view',
              'data-tab-id': props.tabId,
              'data-instance': String(instanceNo),
              onClick: () => {
                counter.value += 1;
              },
            },
            `${props.tabId}#${instanceNo}:${counter.value}`,
          );
      },
    });

    registry.register({
      id: 'terminal',
      contributions: {
        views: [
          {
            id: 'view:terminal',
            component: MockTerminalView,
            multiInstance: true,
            lifetime: 'open',
            matches: ({ tabId }) => tabId.startsWith('terminal:'),
          },
        ],
      },
    });

    const pane = ref<WorkspacePane>({
      kind: 'pane',
      id: 'pane-1',
      tabs: ['terminal:a', 'terminal:b'],
      activeId: 'terminal:a',
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp(
      defineComponent({
        setup() {
          return () => h(ContributedPaneViews, { pane: pane.value, isAuxiliaryWindow: false });
        },
      }),
    );
    app.use(pinia);
    app.mount(host);

    try {
      const views = () => Array.from(host.querySelectorAll<HTMLElement>('.mock-multi-view'));
      expect(views()).toHaveLength(2);
      expect(views()[0].dataset.tabId).toBe('terminal:a');
      expect(views()[1].dataset.tabId).toBe('terminal:b');
      expect(views()[0].style.display).not.toBe('none');
      expect(views()[1].style.display).toBe('none');

      // Mutate state in terminal:a, switch to terminal:b, then switch back to terminal:a.
      views()[0].click();
      await nextTick();
      expect(views()[0].textContent).toContain(':1');

      pane.value = { ...pane.value, activeId: 'terminal:b' };
      await nextTick();
      expect(views()[0].style.display).toBe('none');
      expect(views()[1].style.display).not.toBe('none');

      pane.value = { ...pane.value, activeId: 'terminal:a' };
      await nextTick();
      expect(views()[0].textContent).toContain(':1');
      expect(mountCount).toBe(2);

      // Closing terminal:b unmounts only its instance.
      pane.value = { ...pane.value, tabs: ['terminal:a'], activeId: 'terminal:a' };
      await nextTick();
      expect(views()).toHaveLength(1);
      expect(views()[0].dataset.tabId).toBe('terminal:a');
    } finally {
      app.unmount();
      host.remove();
    }
  });

  it('remounts only the refreshed tab for both cached (KeepAlive) and multi-instance open views', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const registry = useWorkbenchContributions(pinia);

    const graphMounts: number[] = [];
    let graphCounter = 0;
    const MockGraphView = defineComponent({
      setup() {
        graphCounter += 1;
        const id = graphCounter;
        graphMounts.push(id);
        return () => h('div', { class: 'mock-graph-view', 'data-instance': String(id) }, `graph#${id}`);
      },
    });

    const termMounts: Record<string, number> = {};
    const MockTermView = defineComponent({
      props: { tabId: { type: String, required: true } },
      setup(props) {
        termMounts[props.tabId] = (termMounts[props.tabId] ?? 0) + 1;
        const id = termMounts[props.tabId];
        return () =>
          h('div', { class: 'mock-term-view', 'data-tab-id': props.tabId, 'data-instance': String(id) }, `${props.tabId}#${id}`);
      },
    });

    registry.register({
      id: 'refresh-test',
      contributions: {
        views: [
          { id: 'graph', component: MockGraphView, lifetime: 'cached' },
          {
            id: 'view:terminal',
            component: MockTermView,
            multiInstance: true,
            lifetime: 'open',
            matches: ({ tabId }) => tabId.startsWith('terminal:'),
          },
        ],
      },
    });

    const tabRefreshRevisions = reactive<Record<string, number>>({});
    const pane = ref<WorkspacePane>({
      kind: 'pane',
      id: 'pane-1',
      tabs: ['graph', 'terminal:a', 'terminal:b'],
      activeId: 'graph',
    });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const app = createApp(
      defineComponent({
        setup() {
          return () => h(ContributedPaneViews, { pane: pane.value, isAuxiliaryWindow: false });
        },
      }),
    );
    app.use(pinia);
    app.provide(workbenchShellKey, {
      store: {},
      workspace: null,
      documentToolItems: [],
      tabRefreshRevisions,
    } as WorkbenchShellContext);
    app.mount(host);

    try {
      expect(host.querySelector('.mock-graph-view')?.textContent).toBe('graph#1');
      expect(termMounts).toEqual({ 'terminal:a': 1, 'terminal:b': 1 });

      // Refreshing only graph remounts graph without remounting terminal tabs.
      tabRefreshRevisions['pane-1:graph'] = 1;
      await nextTick();
      expect(host.querySelector('.mock-graph-view')?.textContent).toBe('graph#2');
      expect(graphMounts).toEqual([1, 2]);
      expect(termMounts).toEqual({ 'terminal:a': 1, 'terminal:b': 1 });

      // Refreshing only terminal:a remounts terminal:a while keeping terminal:b and graph untouched.
      pane.value = { ...pane.value, activeId: 'terminal:a' };
      await nextTick();
      tabRefreshRevisions['pane-1:terminal:a'] = 1;
      await nextTick();
      expect(termMounts).toEqual({ 'terminal:a': 2, 'terminal:b': 1 });
      expect(graphMounts).toEqual([1, 2]);
    } finally {
      app.unmount();
      host.remove();
    }
  });
});
