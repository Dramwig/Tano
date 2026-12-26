// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { defaultCapabilities } from '@tano.page/editor/runtime';
import { defaultWorkspaceSettings } from '../workspace-settings';
import {
  UNIFIED_SPACE_CAPABILITIES_KEY,
  UNIFIED_SPACE_SETTINGS_KEY,
  hasStoredUnifiedSpaceCapabilities,
  hasStoredUnifiedSpaceSettings,
  importUnifiedSpacePreferences,
  inheritLegacyUnifiedSpaceCapabilities,
  inheritLegacyUnifiedSpaceSettings,
  loadUnifiedSpaceCapabilities,
  loadUnifiedSpaceSettings,
  patchUnifiedSpaceCapabilities,
  patchUnifiedSpaceSettings,
} from './space-preferences';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    raw: map,
  };
}

describe('unified space personal preferences', () => {
  it('inherits legacy browsing/display fields once without inheriting workspace name/icon or showPlan=false', () => {
    const storage = createMemoryStorage();
    expect(hasStoredUnifiedSpaceSettings(storage)).toBe(false);

    const inherited = inheritLegacyUnifiedSpaceSettings(
      {
        ...defaultWorkspaceSettings,
        name: '旧工作区名',
        icon: '🌙',
        homePageId: 'a1b2c3',
        folderHomeFileName: '_index.md',
        pageTitleSource: 'filename',
        showPlan: false,
        showGraph: false,
        showPlugins: false,
      },
      storage,
    );

    expect(hasStoredUnifiedSpaceSettings(storage)).toBe(true);
    expect(inherited.name).toBe('');
    expect(inherited.icon).toBe('');
    expect(inherited.homePageId).toBe('a1b2c3');
    expect(inherited.folderHomeFileName).toBe('_index.md');
    expect(inherited.pageTitleSource).toBe('filename');
    expect(inherited.showPlan).toBe(true);
    expect(inherited.showGraph).toBe(false);
    expect(inherited.showPlugins).toBe(false);

    // Subsequent calls do not overwrite already-stored user preferences.
    const second = inheritLegacyUnifiedSpaceSettings(
      { ...defaultWorkspaceSettings, folderHomeFileName: 'index.md', pageTitleSource: 'frontmatter' },
      storage,
    );
    expect(second.folderHomeFileName).toBe('_index.md');
    expect(second.pageTitleSource).toBe('filename');
  });

  it('patches and persists settings including explicit showPlan toggle', () => {
    const storage = createMemoryStorage();
    const updated = patchUnifiedSpaceSettings(
      { key: 'showPlan', value: false, previous: true },
      storage,
    );
    expect(updated.showPlan).toBe(false);
    expect(loadUnifiedSpaceSettings(storage).showPlan).toBe(false);

    const updatedTitle = patchUnifiedSpaceSettings(
      { key: 'pageTitleSource', value: 'frontmatter', previous: 'frontmatter-first' },
      storage,
    );
    expect(updatedTitle.pageTitleSource).toBe('frontmatter');
    expect(storage.raw.has(UNIFIED_SPACE_SETTINGS_KEY)).toBe(true);
  });

  it('inherits and patches Markdown capabilities independently of mounted folders', () => {
    const storage = createMemoryStorage();
    expect(hasStoredUnifiedSpaceCapabilities(storage)).toBe(false);

    const inherited = inheritLegacyUnifiedSpaceCapabilities(
      {
        ...structuredClone(defaultCapabilities),
        markdownDialect: 'pandoc',
        mathSyntax: 'latex',
        bulletListMarker: '-',
      },
      storage,
    );
    expect(inherited.markdownDialect).toBe('pandoc');
    expect(inherited.mathSyntax).toBe('latex');
    expect(inherited.bulletListMarker).toBe('-');
    expect(hasStoredUnifiedSpaceCapabilities(storage)).toBe(true);

    const patched = patchUnifiedSpaceCapabilities({ feature: 'math', enabled: false }, storage);
    expect(patched.features.math).toBe(false);
    expect(loadUnifiedSpaceCapabilities(storage).features.math).toBe(false);
    expect(storage.raw.has(UNIFIED_SPACE_CAPABILITIES_KEY)).toBe(true);
  });

  it('seeds missing app-data files once without replacing space settings', async () => {
    const storage = createMemoryStorage();
    patchUnifiedSpaceSettings({ key: 'showPlan', value: false, previous: true }, storage);
    patchUnifiedSpaceCapabilities({ feature: 'math', enabled: false }, storage);
    const created = new Map<string, string>();
    const adapter = {
      create: async (path: string, content: string) => { created.set(path, content); },
      read: async () => { throw Error('unexpected read'); },
    };
    const space = { id: 'tano-personal-space', name: '我的空间', path: '', files: [
      { id: '123456', kind: 'file' as const, path: '.tano/settings.tano.json', name: 'settings', modified: 1, size: 8 },
    ] };
    expect(await importUnifiedSpacePreferences(adapter, space, storage)).toBe(true);
    expect([...created.keys()]).toEqual(['.tano/capabilities.json']);
    expect(JSON.parse(created.get('.tano/capabilities.json')!).features.math).toBe(false);
    expect(await importUnifiedSpacePreferences(adapter, { ...space, files: [] }, storage)).toBe(false);
  });
});
