// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { RecentWorkspace, Workspace } from '@tano.page/protocol';
import {
  MOUNTED_ROOTS_STORAGE_KEY,
  defaultMountedSpacePreferences,
  ensureRootMounted,
  expandRoot,
  loadMountedSpacePreferences,
  resolveMountedRoots,
  saveMountedSpacePreferences,
  toggleRootExpanded,
  unmountRootFromSpace,
} from './mounted-roots';

function makeRecent(id: string, name: string, path: string, openedAt = 100): RecentWorkspace {
  return { id, name, path, openedAt };
}

function makeWorkspace(id: string, name: string, path: string): Workspace {
  return { id, name, path, files: [] };
}

describe('mounted-roots', () => {
  it('preserves stable visual order across active folder switches', () => {
    const recent = [
      makeRecent('b', 'codex-learn', '/docs/codex-learn', 300),
      makeRecent('a', 'Tano-文件预览测试', '/docs/preview', 200),
      makeRecent('c', 'ai-research', '/docs/ai-research', 100),
    ];
    const prefs = {
      ...defaultMountedSpacePreferences(),
      order: ['a', 'b', 'c'],
    };

    const roots = resolveMountedRoots({
      workspace: makeWorkspace('b', 'codex-learn', '/docs/codex-learn'),
      recent,
      prefs,
      isDemo: false,
      isWeb: false,
    });

    expect(roots.map((r) => ({ id: r.id, active: r.active }))).toEqual([
      { id: 'a', active: false },
      { id: 'b', active: true },
      { id: 'c', active: false },
    ]);
  });

  it('supports expanding and collapsing multiple top-level folders independently', () => {
    let prefs = defaultMountedSpacePreferences();
    prefs = expandRoot(prefs, 'a');
    prefs = expandRoot(prefs, 'b');
    expect(prefs.expanded).toEqual(['a', 'b']);

    prefs = toggleRootExpanded(prefs, 'a');
    expect(prefs.expanded).toEqual(['b']);

    prefs = toggleRootExpanded(prefs, 'c');
    expect(prefs.expanded).toEqual(['b', 'c']);
  });

  it('excludes unmounted folders without dropping active workspace and re-mounts on re-open', () => {
    const recent = [
      makeRecent('a', 'Alpha', '/docs/a', 200),
      makeRecent('b', 'Beta', '/docs/b', 100),
    ];
    let prefs = { ...defaultMountedSpacePreferences(), order: ['a', 'b'], expanded: ['a', 'b'] };
    prefs = unmountRootFromSpace(prefs, 'b');
    expect(prefs.expanded).toEqual(['a']);

    const afterUnmount = resolveMountedRoots({
      workspace: makeWorkspace('a', 'Alpha', '/docs/a'),
      recent,
      prefs,
      isDemo: false,
      isWeb: false,
    });
    expect(afterUnmount.map((r) => r.id)).toEqual(['a']);

    prefs = ensureRootMounted(prefs, 'b');
    const afterRemount = resolveMountedRoots({
      workspace: makeWorkspace('b', 'Beta', '/docs/b'),
      recent,
      prefs,
      isDemo: false,
      isWeb: false,
    });
    expect(afterRemount.map((r) => r.id)).toEqual(['a', 'b']);
    expect(afterRemount[1].active).toBe(true);
  });

  it('classifies ssh, web, demo, and local mount modes accurately', () => {
    const roots = resolveMountedRoots({
      workspace: makeWorkspace('local-1', 'Local', '/docs/local'),
      recent: [makeRecent('ssh-1', 'Remote', 'ssh://dev@host/repo', 50)],
      prefs: defaultMountedSpacePreferences(),
      isDemo: false,
      isWeb: false,
    });
    expect(roots.find((r) => r.id === 'local-1')?.mode).toBe('local');
    expect(roots.find((r) => r.id === 'ssh-1')?.mode).toBe('ssh');
  });

  it('persists and safely recovers from corrupt or unavailable storage', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    const saved = {
      ...defaultMountedSpacePreferences(),
      order: ['a', 'b'],
      unmounted: ['c'],
      expanded: ['a', 'b'],
    };
    saveMountedSpacePreferences(saved, storage);
    expect(loadMountedSpacePreferences(storage)).toEqual(saved);

    map.set(MOUNTED_ROOTS_STORAGE_KEY, '{bad-json');
    expect(loadMountedSpacePreferences(storage)).toEqual(defaultMountedSpacePreferences());
  });
});
