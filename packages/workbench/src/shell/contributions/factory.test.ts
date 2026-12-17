// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createPinia, disposePinia } from 'pinia';
import { afterEach, expect, it } from 'vitest';
import { isFeatureEnabled } from '../../features';
import { tanoWorkbenchDistroManifest } from '@tano.page/distro-docs/kernel-host/factory/distro-manifest';
import { configureWorkbench } from '../../runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { registerFactoryContributions } from './factory';
import { useWorkbenchContributions } from './registry';

const instances: ReturnType<typeof createPinia>[] = [];
afterEach(() => instances.splice(0).forEach(disposePinia));

function make(native: boolean, mobile: boolean) {
  const pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), native: false, mobile });
  instances.push(pinia);
  const registry = useWorkbenchContributions(pinia);
  const context = { pinia, native, mobile, store: useWorkspaceStore(pinia) };
  return { registry, context };
}

it('keeps the factory and platform ownership of the existing workbench entries', async () => {
  const { registry, context } = make(false, false);
  await registerFactoryContributions(registry, context);

  expect(
    tanoWorkbenchDistroManifest.modules
      .filter(entry => (entry.domain ?? 'trusted') === 'trusted')
      .map(entry => entry.groupId),
  ).toEqual([
    'workspace', 'editor.markdown', 'plans', 'mail', 'graph', 'assistant', 'templates', 'plugins',
    'data-tables', 'folder-home', 'attachments', 'objects', 'ssh', 'execution', 'git', 'updates', 'suggestions', 'import',
    'ui-tree-inspector',
  ]);
  expect(registry.entries('tabViews').map(view => view.id)).toEqual([
    'view:settings', 'view:calendar', 'view:graph', 'view:assistant', 'view:plugins', 'plugin-view',
  ]);
  expect(registry.entries('fileHandlers').map(handler => handler.id)).toEqual([
    'editor.markdown', 'data-tables', 'folder-home', 'attachment-preview',
  ]);
  expect(registry.entries('sidebarItems').map(item => item.id)).toEqual([
    'plan', 'events', 'assistant', 'plugin-views',
  ]);
  expect(registry.entries('uiTreeProviders').map(item => item.id)).toEqual([
    'sidebar-files', 'document-outline', 'plugin-view', 'data-tables',
  ]);

  await registerFactoryContributions(registry, context);
  expect(registry.entries('headerItems').map(item => item.id)).toEqual(['search', 'graph']);
});

it('adds desktop mail contributions only when the feature and platform enable them', async () => {
  for (const [native, mobile] of [[true, false], [true, true], [false, false]]) {
    const { registry, context } = make(native, mobile);
    await registerFactoryContributions(registry, context);
    const expected = native && !mobile && isFeatureEnabled('desktopMailClient');
    expect(!!registry.get('tabViews', 'view:mail')).toBe(expected);
    expect(!!registry.get('sidebarItems', 'view:mail')).toBe(expected);
  }
});
