// SPDX-License-Identifier: Apache-2.0
import { workspaceCapabilityPath, workspaceSettingsPath, type Workspace, type WorkspaceAdapter } from '@tano.page/protocol';
import {
  defaultCapabilities,
  parseCapabilities,
  type WorkspaceCapabilities,
} from '@tano.page/editor/runtime';
import {
  defaultWorkspaceSettings,
  parseWorkspaceSettings,
  type WorkspaceSettings,
  type WorkspaceSettingsPatch,
} from '../workspace-settings';
import type { CapabilityPatch } from '../workspace-capabilities';

export const UNIFIED_SPACE_SETTINGS_KEY = 'tano.preference.unifiedSpaceSettings.v1';
export const UNIFIED_SPACE_CAPABILITIES_KEY = 'tano.preference.unifiedSpaceCapabilities.v1';

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;

function resolveStorage(explicit?: PreferenceStorage | null): PreferenceStorage | null {
  if (explicit !== undefined) return explicit;
  return typeof window !== 'undefined' ? window.localStorage : null;
}

export function hasStoredUnifiedSpaceSettings(storage?: PreferenceStorage | null): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(UNIFIED_SPACE_SETTINGS_KEY) !== null;
  } catch {
    return false;
  }
}

export function loadUnifiedSpaceSettings(storage?: PreferenceStorage | null): WorkspaceSettings {
  const store = resolveStorage(storage);
  if (!store) return { ...defaultWorkspaceSettings };
  try {
    const raw = store.getItem(UNIFIED_SPACE_SETTINGS_KEY);
    if (!raw) return { ...defaultWorkspaceSettings };
    const parsed = parseWorkspaceSettings(raw);
    // Unified personal space never overrides space identity fields.
    return { ...parsed, name: '', icon: '' };
  } catch {
    return { ...defaultWorkspaceSettings };
  }
}

export function saveUnifiedSpaceSettings(
  settings: WorkspaceSettings,
  storage?: PreferenceStorage | null,
): WorkspaceSettings {
  const normalized: WorkspaceSettings = {
    ...parseWorkspaceSettings(JSON.stringify({ ...defaultWorkspaceSettings, ...settings, version: 1 })),
    name: '',
    icon: '',
  };
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(UNIFIED_SPACE_SETTINGS_KEY, JSON.stringify(normalized));
    } catch {
      /* Private browsing or storage quota limits must not crash settings updates. */
    }
  }
  return normalized;
}

export function patchUnifiedSpaceSettings(
  patch: WorkspaceSettingsPatch,
  storage?: PreferenceStorage | null,
): WorkspaceSettings {
  if (!Object.hasOwn(defaultWorkspaceSettings, patch.key) || patch.key === ('version' as string)) {
    throw new Error('未知空间设置');
  }
  const current = loadUnifiedSpaceSettings(storage);
  const candidate = { ...current, [patch.key]: patch.value, version: 1 as const };
  const validated = parseWorkspaceSettings(JSON.stringify(candidate));
  return saveUnifiedSpaceSettings(validated, storage);
}

/**
 * One-time migration helper for unified personal space:
 * inherits portable browsing/display preferences from a legacy primary mount's
 * `.tano/settings.json` without inheriting single-workspace identity (`name`/`icon`)
 * or legacy `showPlan: false` (which used to hide Plans unexpectedly).
 */
export function inheritLegacyUnifiedSpaceSettings(
  legacy: WorkspaceSettings | null | undefined,
  storage?: PreferenceStorage | null,
): WorkspaceSettings {
  if (hasStoredUnifiedSpaceSettings(storage)) {
    return loadUnifiedSpaceSettings(storage);
  }
  const base = legacy ?? defaultWorkspaceSettings;
  const inherited: WorkspaceSettings = {
    ...defaultWorkspaceSettings,
    homePageId: base.homePageId,
    folderHomeFileName: base.folderHomeFileName,
    pageTitleSource: base.pageTitleSource,
    showPlan: true,
    showGraph: base.showGraph,
    showPlugins: base.showPlugins,
    showCollaborationViews: base.showCollaborationViews,
    showPeopleDirectory: base.showPeopleDirectory,
  };
  return saveUnifiedSpaceSettings(inherited, storage);
}

export function hasStoredUnifiedSpaceCapabilities(storage?: PreferenceStorage | null): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    return store.getItem(UNIFIED_SPACE_CAPABILITIES_KEY) !== null;
  } catch {
    return false;
  }
}

export function loadUnifiedSpaceCapabilities(
  storage?: PreferenceStorage | null,
): WorkspaceCapabilities {
  const store = resolveStorage(storage);
  if (!store) return structuredClone(defaultCapabilities);
  try {
    const raw = store.getItem(UNIFIED_SPACE_CAPABILITIES_KEY);
    if (!raw) return structuredClone(defaultCapabilities);
    return parseCapabilities(raw);
  } catch {
    return structuredClone(defaultCapabilities);
  }
}

export function saveUnifiedSpaceCapabilities(
  capabilities: WorkspaceCapabilities,
  storage?: PreferenceStorage | null,
): WorkspaceCapabilities {
  const normalized = parseCapabilities(JSON.stringify(capabilities));
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(UNIFIED_SPACE_CAPABILITIES_KEY, JSON.stringify(normalized));
    } catch {
      /* Ignore quota/private-mode errors gracefully. */
    }
  }
  return normalized;
}

export function patchUnifiedSpaceCapabilities(
  patch: CapabilityPatch,
  storage?: PreferenceStorage | null,
): WorkspaceCapabilities {
  const current = loadUnifiedSpaceCapabilities(storage);
  const next: WorkspaceCapabilities = {
    ...current,
    features: { ...current.features },
    pageWidthLimits: { ...current.pageWidthLimits },
  };
  if ('feature' in patch) {
    next.features[patch.feature] = patch.enabled;
  } else {
    Object.assign(next, patch);
  }
  return saveUnifiedSpaceCapabilities(next, storage);
}

export function inheritLegacyUnifiedSpaceCapabilities(
  legacy: WorkspaceCapabilities | null | undefined,
  storage?: PreferenceStorage | null,
): WorkspaceCapabilities {
  if (hasStoredUnifiedSpaceCapabilities(storage)) {
    return loadUnifiedSpaceCapabilities(storage);
  }
  return saveUnifiedSpaceCapabilities(legacy ?? structuredClone(defaultCapabilities), storage);
}

export function subscribeUnifiedSpacePreferences(handlers: {
  onSettingsChange?: (settings: WorkspaceSettings) => void;
  onCapabilitiesChange?: (capabilities: WorkspaceCapabilities) => void;
}): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (event: StorageEvent) => {
    if (event.key === UNIFIED_SPACE_SETTINGS_KEY) {
      handlers.onSettingsChange?.(loadUnifiedSpaceSettings());
    } else if (event.key === UNIFIED_SPACE_CAPABILITIES_KEY) {
      handlers.onCapabilitiesChange?.(loadUnifiedSpaceCapabilities());
    }
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

// Older desktop builds stored personal preferences only in the WebView.
// Seed missing files without replacing an existing space or deleting the old preferences.
export async function importUnifiedSpacePreferences(
  adapter: Pick<WorkspaceAdapter, 'create' | 'read'>,
  space: Workspace,
  storage: PreferenceStorage | null,
): Promise<boolean> {
  if (!storage) return false;
  const marker = 'tano.preference.unifiedSpaceImported.v1';
  try {
    if (storage.getItem(marker)) return false;
  } catch {
    return false;
  }
  let changed = false;
  async function seed(path: string, value: unknown) {
    if (space.files.some(file => file.path === path)) return;
    try {
      await adapter.create(path, JSON.stringify(value, null, 2) + '\n');
    } catch (error) {
      // A concurrent opener may have won the create.
      try { await adapter.read(path); } catch { throw error; }
    }
    changed = true;
  }
  if (hasStoredUnifiedSpaceSettings(storage)) {
    await seed(workspaceSettingsPath, loadUnifiedSpaceSettings(storage));
  }
  if (hasStoredUnifiedSpaceCapabilities(storage)) {
    await seed(workspaceCapabilityPath, loadUnifiedSpaceCapabilities(storage));
  }
  try { storage.setItem(marker, '1'); } catch { /* Existing files still win on restart. */ }
  return changed;
}
