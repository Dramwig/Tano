// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createPinia, disposePinia } from 'pinia';
import { afterEach, expect, it } from 'vitest';
import { tanoWorkbenchDistroManifest } from '@tano.page/distro-docs/kernel-host/factory/distro-manifest';
import { getDefaultFactoryModuleLoaders } from '../../kernel-host/factory/distro-manifest-schema';
import { configureWorkbench } from '../../runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { registerFactoryContributions } from './factory';
import { useWorkbenchContributions } from './registry';

// Import the actual lazy entry points during collection. The assertions
// below exercise registration and disposal, independent of Vite transform time.
const loaders = getDefaultFactoryModuleLoaders();
await Promise.all(tanoWorkbenchDistroManifest.modules.map(entry => loaders[entry.id]?.()));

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
    'workspace', 'editor.markdown', 'plans', 'mail', 'graph', 'models', 'models-extensions', 'session',
    'agent-harness', 'assistant', 'agent-gateway', 'model-gateway', 'templates', 'plugins',
    'data-tables', 'attachments', 'objects', 'ssh', 'terminal', 'browser', 'execution', 'git', 'updates', 'suggestions', 'import',
    'ui-tree-inspector',
  ]);
  expect(tanoWorkbenchDistroManifest.modules.find(entry => entry.id === 'tano.folder-home')?.domain).toBe('sandboxed');
  expect(registry.entries('views').map(view => view.id)).toEqual([
    'view:settings', 'view:calendar', 'view:graph', 'view:assistant', 'view:plugins', 'plugin-detail', 'plugin-view',
  ]);
  // Embedded fallback only executes trusted loaders. The Worker-backed
  // collection is covered by the full distro activation matrix.
  expect(registry.entries('fileHandlers').map(handler => handler.id)).toEqual([
    'editor.markdown', 'data-tables', 'attachment-preview',
  ]);
  expect(registry.entries('navigation').filter(item => item.hints?.priority !== 'secondary').map(item => item.id)).toEqual([
    'plan', 'events', 'assistant', 'plugin-views',
  ]);
  expect(registry.entries('uiTreeProviders').map(item => item.id)).toEqual([
    'sidebar-files', 'document-outline', 'plugin-view', 'data-tables',
  ]);

  await registerFactoryContributions(registry, context);
  expect(registry.entries('navigation').filter(item => item.hints?.priority === 'secondary').map(item => item.id)).toEqual(['search', 'graph']);
});

it('adds desktop mail contributions only on desktop platforms', async () => {
  for (const [native, mobile] of [[true, false], [true, true], [false, false]]) {
    const { registry, context } = make(native, mobile);
    await registerFactoryContributions(registry, context);
    const expected = native && !mobile;
    expect(!!registry.get('views', 'view:mail')).toBe(expected);
    expect(!!registry.get('navigation', 'view:mail')).toBe(expected);
  }
});
