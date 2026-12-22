// SPDX-License-Identifier: Apache-2.0
import { isRemoteWorkspacePath, type RecentWorkspace, type Workspace } from '@tano.page/protocol';

export const MOUNTED_ROOTS_STORAGE_KEY = 'tano.preference.mountedSpaceRoots.v1';

export type MountedRootMode = 'local' | 'ssh' | 'web' | 'demo';

export interface MountedSpacePreferences {
  version: 1;
  order: string[];
  unmounted: string[];
  collapsedActive: boolean;
  focusedId: string | null;
}

export interface MountedRootItem {
  id: string;
  name: string;
  path: string;
  icon?: string;
  mode: MountedRootMode;
  active: boolean;
  readOnly?: boolean;
  recentItem?: RecentWorkspace;
}

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function defaultMountedSpacePreferences(): MountedSpacePreferences {
  return {
    version: 1,
    order: [],
    unmounted: [],
    collapsedActive: false,
    focusedId: null,
  };
}

export function loadMountedSpacePreferences(storage?: PreferenceStorage | null): MountedSpacePreferences {
  if (!storage) return defaultMountedSpacePreferences();
  try {
    const raw = storage.getItem(MOUNTED_ROOTS_STORAGE_KEY);
    if (!raw) return defaultMountedSpacePreferences();
    const parsed = JSON.parse(raw) as Partial<MountedSpacePreferences> | null;
    if (!parsed || parsed.version !== 1) return defaultMountedSpacePreferences();
    return {
      version: 1,
      order: Array.isArray(parsed.order) ? parsed.order.filter((item): item is string => typeof item === 'string' && item.length > 0) : [],
      unmounted: Array.isArray(parsed.unmounted) ? parsed.unmounted.filter((item): item is string => typeof item === 'string' && item.length > 0) : [],
      collapsedActive: Boolean(parsed.collapsedActive),
      focusedId: typeof parsed.focusedId === 'string' && parsed.focusedId.length > 0 ? parsed.focusedId : null,
    };
  } catch {
    return defaultMountedSpacePreferences();
  }
}

export function saveMountedSpacePreferences(
  prefs: MountedSpacePreferences,
  storage?: PreferenceStorage | null,
): void {
  if (!storage) return;
  try {
    storage.setItem(MOUNTED_ROOTS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* Private browsing or storage quota limits must never block workspace navigation. */
  }
}

export function ensureRootMounted(
  prefs: MountedSpacePreferences,
  rootId: string,
): MountedSpacePreferences {
  if (!rootId) return prefs;
  const unmounted = prefs.unmounted.filter((id) => id !== rootId);
  const order = prefs.order.includes(rootId) ? prefs.order : [...prefs.order, rootId];
  if (unmounted.length === prefs.unmounted.length && order.length === prefs.order.length) {
    return prefs;
  }
  return {
    ...prefs,
    order,
    unmounted,
  };
}

export function unmountRootFromSpace(
  prefs: MountedSpacePreferences,
  rootId: string,
): MountedSpacePreferences {
  if (!rootId) return prefs;
  const unmounted = prefs.unmounted.includes(rootId)
    ? prefs.unmounted
    : [...prefs.unmounted, rootId];
  const order = prefs.order.filter((id) => id !== rootId);
  const focusedId = prefs.focusedId === rootId ? null : prefs.focusedId;
  return {
    ...prefs,
    order,
    unmounted,
    focusedId,
  };
}

function resolveRootMode(
  item: { path: string; remote?: { kind?: string } },
  options: { isDemo: boolean; isWeb: boolean },
): MountedRootMode {
  if (item.remote?.kind === 'ssh' || isRemoteWorkspacePath(item.path)) return 'ssh';
  if (options.isDemo) return 'demo';
  if (options.isWeb) return 'web';
  return 'local';
}

/**
 * Resolves the user's top-level mounted roots in stable visual order so clicking
 * another mounted folder expands it in place instead of reshuffling the tree.
 */
export function resolveMountedRoots(options: {
  workspace: Workspace | null;
  activeIcon?: string;
  recent: readonly RecentWorkspace[];
  prefs: MountedSpacePreferences;
  isDemo: boolean;
  isWeb: boolean;
}): MountedRootItem[] {
  const { workspace, activeIcon, recent, prefs, isDemo, isWeb } = options;
  const unmountedSet = new Set(prefs.unmounted);
  const byId = new Map<string, MountedRootItem>();

  if (workspace) {
    const matchingRecent = recent.find((item) => item.id === workspace.id);
    byId.set(workspace.id, {
      id: workspace.id,
      name: workspace.name,
      path: workspace.path,
      icon: activeIcon ?? matchingRecent?.icon,
      mode: resolveRootMode(workspace, { isDemo, isWeb }),
      active: true,
      readOnly: workspace.readOnly,
      recentItem: matchingRecent ?? {
        id: workspace.id,
        name: workspace.name,
        path: workspace.path,
        openedAt: Date.now(),
        icon: activeIcon,
        remote: workspace.remote,
      },
    });
  }

  for (const item of recent) {
    if (byId.has(item.id) || unmountedSet.has(item.id)) continue;
    byId.set(item.id, {
      id: item.id,
      name: item.name,
      path: item.path,
      icon: item.icon,
      mode: resolveRootMode(item, { isDemo, isWeb }),
      active: false,
      recentItem: item,
    });
  }

  const ordered: MountedRootItem[] = [];
  const placed = new Set<string>();

  for (const id of prefs.order) {
    const item = byId.get(id);
    if (!item || placed.has(id)) continue;
    ordered.push(item);
    placed.add(id);
  }

  for (const item of byId.values()) {
    if (placed.has(item.id)) continue;
    ordered.push(item);
    placed.add(item.id);
  }

  return ordered;
}
