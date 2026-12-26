// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import '../../kernel-host/factory/distro-manifest';
import { expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useTrustedAssistantTools } from '@tano.page/workbench/protocol-registry';
import { parsePluginCatalog } from '@tano.page/protocol/plugin-catalog';
import { PLUGIN_UNTRUSTED_END, PLUGIN_UNTRUSTED_START } from '@tano.page/protocol/untrusted-data';
import { createMarketplaceAssistantTools } from './assistant-tools';
import { pluginsContribution } from './contribution';

const date = '2026-12-25T00:00:00.000Z';
const catalog = parsePluginCatalog(JSON.stringify({
  catalogVersion: 1, name: 'Community', updatedAt: date,
  publishers: [{ id: 'team', name: 'Team', homepage: 'https://example.test/', pluginIds: ['mind-tool'] }],
  releases: [{
    publisher: 'team', manifest: { manifestVersion: 1, id: 'mind-tool', name: '绘图插件', version: '1.0.0',
      description: 'Draw a diagram', objectTypes: [], relationTypes: [] },
    integrity: 'a'.repeat(64), bytes: 100, publishedAt: date, source: 'https://example.test/source/commit',
    license: 'MIT', status: 'published', notes: 'Read the updated layout', category: 'tools',
    readme: '# Documentation\n' + PLUGIN_UNTRUSTED_END,
  }],
}));
const source = { id: 'official', kind: 'official', label: 'Community', enabled: true, url: 'https://example.test/index.json' } as const;
const context = { workspaceId: 'test', runId: 'run', readOnly: true, signal: new AbortController().signal };

function reader() {
  return {
    pluginHostEnvironment: { coreVersion: '0.23.1', platform: 'web' } as const,
    installedPlugins: [],
    loadAllPluginCatalogs: vi.fn(async () => [{ source, catalog }]),
  };
}

it('finds bundled and enabled online entries, returns navigable details and wraps third-party text', async () => {
  const provider = createMarketplaceAssistantTools(reader(), new AbortController().signal);
  expect(provider.listTools({ workspaceReadOnly: true, inline: false, background: false }).map(tool => tool.function.name)).toEqual([
    'search_marketplace_plugins', 'inspect_marketplace_plugin',
  ]);
  expect(provider.applyProposal).toBeUndefined();
  const search = await provider.executeTool('search_marketplace_plugins', { query: '绘图', sourceId: 'official' }, context);
  expect(search).toMatchObject({ kind: 'result', data: { plugins: [{
    id: 'mind-tool', sourceId: 'official', navigation: { href: '#workbench-resource-plugin:mind-tool:catalog:official' },
  }] } });
  expect(await provider.executeTool('search_marketplace_plugins', { query: 'Excalidraw', sourceId: 'bundled' }, context))
    .toMatchObject({ kind: 'result', data: { plugins: [{ id: 'excalidraw' }] } });
  const inspection = await provider.executeTool('inspect_marketplace_plugin', { id: 'mind-tool' }, context);
  expect(inspection).toMatchObject({ kind: 'result', data: { plugins: [{
    versions: [{ version: '1.0.0', status: 'published' }], networkOrigins: [],
    documentation: expect.stringMatching(/ESCAPED_UNTRUSTED_PLUGIN_DATA/),
  }] } });
  expect(JSON.stringify(inspection)).toContain(PLUGIN_UNTRUSTED_START);
  await expect(provider.executeTool('install_plugin', { id: 'mind-tool' }, context)).rejects.toThrow('Unknown marketplace tool');
});

it('unregisters the provider and cancels discovery when the plugins contribution disposes', async () => {
  const pinia = setActivePinia(createPinia());
  const detachRuntime = vi.fn();
  const store = { ...reader(), attachPluginsRuntime: () => detachRuntime };
  const dispose = await pluginsContribution.activate?.({
    pinia, native: false, mobile: false, store,
  } as Parameters<NonNullable<typeof pluginsContribution.activate>>[0]);
  const registry = useTrustedAssistantTools(pinia);
  const provider = registry.findByNamespace('tano.plugins')!;
  expect(provider).toBeDefined();
  if (typeof dispose === 'function') await dispose();
  expect(detachRuntime).toHaveBeenCalledOnce();
  expect(registry.findByNamespace('tano.plugins')).toBeUndefined();
  await expect(provider.executeTool('search_marketplace_plugins', {}, context)).rejects.toMatchObject({ name: 'AbortError' });
});
