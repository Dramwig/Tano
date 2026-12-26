// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from 'vitest';
import { canonicalPluginJson, parsePluginPackage } from '@tano.page/protocol';
import type { PluginCatalogRelease, PluginReleaseCatalog } from '@tano.page/protocol/plugin-catalog';
import { CustomCatalogSourcesStore, MultiSourcePluginCatalog, parsePluginCatalogDetailTabId, pluginCatalogDetailTabId } from './catalog-sources';
import { pluginIntegrity } from './packages';

afterEach(() => vi.unstubAllGlobals());
const date = '2026-12-25T00:00:00.000Z';
function storage() {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, dataValue: string) => { data.set(key, dataValue); } };
}

it('stores at most ten custom sources per device principal and validates URLs on read and write', () => {
  const local = storage();
  const sources = new CustomCatalogSourcesStore('a', local, 'https://official.test/index.json');
  for (const url of ['http://host.test/index.json', 'https://user:secret@host.test/index.json', 'https://host.test/index.json?', 'https://host.test/index.json#', 'https://host.test/index.json?v=1', 'https://host.test/catalog.json']) {
    expect(() => sources.add(url)).toThrow();
  }
  expect(() => sources.add('https://official.test/index.json')).toThrow();
  const first = sources.add('https://Custom.test/index.json', 'Custom');
  expect(() => sources.add('https://custom.test/index.json')).toThrow();
  sources.toggle(first.id, false);
  expect(new CustomCatalogSourcesStore('a', local).sources.value[0]).toMatchObject({ id: first.id, label: 'Custom', enabled: false });
  expect(new CustomCatalogSourcesStore('b', local).sources.value).toEqual([]);
  for (let index = 1; index < 10; index++) sources.add('https://custom.test/' + index + '/index.json');
  expect(() => sources.add('https://overflow.test/index.json')).toThrow();
  sources.remove(first.id);
  expect(sources.sources.value).toHaveLength(9);
});

it('keeps source-specific detail tabs distinct from plugin view IDs', () => {
  const tab = pluginCatalogDetailTabId('drawing', 'official');
  expect(parsePluginCatalogDetailTabId(tab)).toEqual({ pluginId: 'drawing', sourceId: 'official' });
  expect(parsePluginCatalogDetailTabId('plugin:drawing:official')).toBeUndefined();
});

async function fixture(name: string) {
  const pkg = parsePluginPackage(JSON.stringify({ packageVersion: 1, manifest: {
    manifestVersion: 1, id: 'sample', name, version: '1.0.0', description: '', objectTypes: [], relationTypes: [],
  } }));
  const content = canonicalPluginJson(pkg);
  const release: PluginCatalogRelease = {
    publisher: 'team', manifest: pkg.manifest, integrity: await pluginIntegrity(pkg), bytes: Buffer.byteLength(content),
    publishedAt: date, source: 'https://code.test/commit', license: 'MIT', notes: '', status: 'published',
  };
  const catalog: PluginReleaseCatalog = { catalogVersion: 1, name, updatedAt: date,
    publishers: [{ id: 'team', name: 'Team', homepage: 'https://code.test/', pluginIds: ['sample'] }], releases: [release],
  };
  return { catalog, content, release };
}

it('isolates source errors and uses only the selected index for download and withdrawal checks', async () => {
  const alpha = await fixture('Alpha'), beta = await fixture('Beta');
  const catalogs = new MultiSourcePluginCatalog(undefined, 'a', storage());
  const a = catalogs.custom.add('https://alpha.test/index.json');
  const b = catalogs.custom.add('https://beta.test/index.json');
  const c = catalogs.custom.add('https://error.test/index.json');
  let withdrawn = false;
  const fetch = vi.fn(async (url: string) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'error.test') throw new Error('Timed out');
    const plugin = hostname === 'alpha.test' ? alpha : beta;
    if (pathname.includes('/packages/')) {
      withdrawn = true;
      return new Response(plugin.content);
    }
    return Response.json(withdrawn && hostname === 'beta.test' ? {
      ...plugin.catalog, releases: [{ ...plugin.release, status: 'withdrawn', reason: 'Owner withdrew' }],
    } : plugin.catalog);
  });
  vi.stubGlobal('fetch', fetch);
  const signal = new AbortController().signal;
  const loaded = await catalogs.loadAll(signal);
  expect(loaded.map(item => [item.source.id, item.catalog?.name ?? item.error])).toEqual([
    [a.id, 'Alpha'], [b.id, 'Beta'], [c.id, 'Timed out'],
  ]);
  fetch.mockClear();
  await expect(catalogs.download(b.id, alpha.release, signal)).rejects.toThrow('变化');
  expect(fetch.mock.calls).toEqual([['https://beta.test/index.json', expect.anything()]]);
  fetch.mockClear();
  await expect(catalogs.download(b.id, beta.release, signal)).rejects.toThrow('撤回');
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    'https://beta.test/index.json', 'https://beta.test/packages/' + beta.release.integrity + '.json', 'https://beta.test/index.json',
  ]);
  catalogs.custom.toggle(b.id, false);
  await expect(catalogs.download(b.id, beta.release, signal)).rejects.toThrow('不可安装');
});
