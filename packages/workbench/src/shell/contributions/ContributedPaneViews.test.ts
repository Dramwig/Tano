// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import type { WorkspacePane } from '@tano.page/protocol';
import ContributedPaneViews from './ContributedPaneViews.vue';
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
});
