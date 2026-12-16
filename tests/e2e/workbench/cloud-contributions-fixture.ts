// SPDX-License-Identifier: Apache-2.0
import { createApp, h } from 'vue';
import { createPinia } from 'pinia';
import { createKernel } from '@tano.page/kernel';
import Workbench from '@tano.page/workbench';
import { useWorkbenchContributions } from '@tano.page/workbench/distro';
import { CLOUD_EXTENSION_API_VERSION, configureWorkbenchWithCloudExtension, createLocalExtensions } from '@tano.page/workbench/runtime';
import { createMarkdownDemo } from '@tano.page/workbench/markdown-demo';
import { useWorkspaceStore } from '@tano.page/workbench/stores/workspace';
import { createFactoryModuleLoader, createTanoWorkbenchModule } from '@tano.page/workbench/kernel-host';
import { BookOpen } from 'lucide-vue-next';

export async function mountCloudContributions(root: HTMLElement, throughKernel: boolean) {
  const mark = (id: string, copy: string) => ({ render() { return h('div', { 'data-fixture': id }, copy); } });
  const pinia = configureWorkbenchWithCloudExtension(createPinia(), {
    ...createMarkdownDemo('zh-cn'),
    native: false,
    mobile: false,
    ...(throughKernel && { contributionLoading: 'kernel' }),
  }, {
    apiVersion: CLOUD_EXTENSION_API_VERSION,
    createWorkbenchExtensions: () => ({
      ...createLocalExtensions(),
      views: [{ id: 'view:p4-fixture', label: 'Fixture View', icon: BookOpen, component: mark('view', 'Cloud view') }],
      regions: { 'sidebar-footer': mark('region', 'Cloud region') },
      settingsPages: [{
        id: 'p4-fixture-settings', label: 'Fixture Settings', group: 'Cloud', terms: 'fixture cloud',
        component: mark('settings', 'Cloud settings'),
      }],
      commands: [{
        id: 'cloud.p4-example',
        label: 'Cloud example command',
        run() { root.dataset.fixtureCommand = 'ran'; },
      }],
    }),
  });

  let ready!: () => void;
  const initialized = new Promise<void>(resolve => { ready = resolve; });
  const view = { render: () => h(Workbench, { onReady: ready }) };
  if (throughKernel) {
    const kernel = createKernel();
    kernel.attachRoot(root);
    const registry = useWorkbenchContributions(pinia);
    const context = { pinia, store: useWorkspaceStore(pinia), native: false, mobile: false };
    let mount!: () => void;
    await kernel.load(createTanoWorkbenchModule({
      view, pinia, startTitleEffect: () => () => {},
      contributions: { registry, context },
      deferRender: render => { mount = render; },
    }));
    let failure: unknown;
    await createFactoryModuleLoader(kernel, registry, context, { onError(_id, error) { failure = error; } }).start();
    if (failure) throw failure;
    mount();
  } else {
    createApp(view).use(pinia).mount(root);
  }
  await initialized;
}
