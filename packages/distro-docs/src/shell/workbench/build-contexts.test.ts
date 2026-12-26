import { describe, expect, it } from 'vitest';
import { proxyRefs, reactive, ref, shallowReactive, toRefs } from 'vue';
import { buildWorkbenchContexts } from './build-contexts';

describe('buildWorkbenchContexts', () => {
  it('exposes a writable modals.fatal ref that clears store.fatal when dismissed', () => {
    const store = reactive({
      workspace: null,
      active: undefined,
      activeId: '',
      activities: [],
      fatal: '操作失败详情',
      busy: false,
    });

    const bundle = buildWorkbenchContexts({
      store,
      bridges: {},
      entryNav: {},
      prefs: {},
      views: { calendar: {} },
      docs: {},
      outlineCtrl: {},
      inlineAssist: {},
      tree: { fileTree: ref(undefined), workspaceEntryContextMenuElement: ref(undefined) },
      modals: {},
      settingsCtrl: {},
      history: {},
      help: {},
    } as never);

    // Mirror provideWorkbenchContexts + WorkbenchModals.vue (toRefs(modals)).
    const modals = shallowReactive(proxyRefs(bundle.modals));
    const { fatal } = toRefs(modals);

    expect(fatal.value).toBe('操作失败详情');
    fatal.value = '';
    expect(store.fatal).toBe('');
    expect(fatal.value).toBe('');
  });
});
