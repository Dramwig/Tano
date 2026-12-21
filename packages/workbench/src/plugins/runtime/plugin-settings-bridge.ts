// SPDX-License-Identifier: Apache-2.0
import {
  PluginError,
  resolvePluginSettingsWithDefaults,
  validateSettingValue,
  type PluginSettingField,
  type SettingScope,
  type Workspace,
} from '@tano.page/protocol';
import {
  canManageWorkspaceSettings,
  decodeSettingRawValue,
  defaultStorageKeyFor,
  encodeSettingRawValue,
  type SettingsSectionDefinition,
  type TrustedSettingDefinition,
} from '../../settings/registry';
import type { PluginSettingsRuntimeBridge } from '../host';
import { readUserPlugins, setUserPluginSettings } from '../user-plugins';
import type { InstalledObjectPlugin, PluginChange } from '../workspace-plugins';

export interface PluginSettingsBridgeDeps {
  getPrincipal(): string;
  getWorkspace(): Workspace | null;
  getInstalledPlugins(): readonly InstalledObjectPlugin[];
  canManagePlugins(): boolean;
  changePlugin(change: PluginChange): Promise<void>;
  notifySettingsChanged(
    pluginId: string,
    keys: string[],
    nextSettings?: Record<string, unknown>,
    options?: { source?: 'external' | 'plugin' },
  ): void;
  storage?: Storage;
}

function getStorage(explicit?: Storage): Storage | undefined {
  if (explicit) return explicit;
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function resolvePluginFieldScope(
  field: PluginSettingField,
  installationScope: InstalledObjectPlugin['scope'],
): SettingScope {
  // User-installed plugins do not write into workspace plugin policies; treat workspace fields as user-scoped.
  if (installationScope === 'user' && field.scope === 'workspace') {
    return 'user';
  }
  if (field.scope) return field.scope;
  return installationScope === 'user' ? 'user' : 'workspace';
}

function fullPluginSettingKey(pluginId: string, fieldKey: string): string {
  return `plugin.${pluginId}.${fieldKey}`;
}

function readHostLocalValue(
  storage: Storage | undefined,
  pluginId: string,
  field: PluginSettingField,
): unknown {
  if (!storage) return undefined;
  const raw = storage.getItem(defaultStorageKeyFor(fullPluginSettingKey(pluginId, field.key)));
  if (raw === null) return undefined;
  return decodeSettingRawValue(field.type, raw);
}

function writeHostLocalValue(
  storage: Storage | undefined,
  pluginId: string,
  field: PluginSettingField,
  value: unknown,
): void {
  if (!storage) return;
  const raw = encodeSettingRawValue(field.type, value);
  storage.setItem(defaultStorageKeyFor(fullPluginSettingKey(pluginId, field.key)), raw);
}

export function readEffectivePluginFieldValue(
  deps: PluginSettingsBridgeDeps,
  installation: InstalledObjectPlugin,
  field: PluginSettingField,
): unknown {
  const pluginId = installation.manifest.id;
  const effectiveScope = resolvePluginFieldScope(field, installation.scope);
  const storage = getStorage(deps.storage);

  if (effectiveScope === 'device') {
    const val = readHostLocalValue(storage, pluginId, field);
    return val !== undefined ? val : field.default;
  }

  if (effectiveScope === 'user') {
    if (installation.scope === 'user') {
      const record = readUserPlugins(storage, deps.getPrincipal()).find((r) => r.id === pluginId);
      const val = record?.settings?.[field.key] ?? installation.rule?.settings?.[field.key];
      return val !== undefined ? val : field.default;
    }
    const val = readHostLocalValue(storage, pluginId, field);
    return val !== undefined ? val : field.default;
  }

  // effectiveScope === 'workspace'
  const wsVal = installation.rule?.settings?.[field.key];
  return wsVal !== undefined ? wsVal : field.default;
}

export async function writeEffectivePluginFieldValue(
  deps: PluginSettingsBridgeDeps,
  installation: InstalledObjectPlugin,
  field: PluginSettingField,
  value: unknown,
  options?: { source?: 'external' | 'plugin' },
): Promise<void> {
  const pluginId = installation.manifest.id;
  const validation = validateSettingValue(
    {
      key: fullPluginSettingKey(pluginId, field.key),
      type: field.type,
      options: field.options,
      min: field.min,
      max: field.max,
      step: field.step,
      required: field.required,
    },
    value,
  );
  if (!validation.ok) {
    throw new PluginError('INVALID_ARGUMENT', validation.error);
  }
  const normalized = validation.value;
  const effectiveScope = resolvePluginFieldScope(field, installation.scope);
  const storage = getStorage(deps.storage);

  if (effectiveScope === 'device') {
    writeHostLocalValue(storage, pluginId, field, normalized);
    deps.notifySettingsChanged(pluginId, [field.key], undefined, options);
    return;
  }

  if (effectiveScope === 'user') {
    if (installation.scope === 'user') {
      const principal = deps.getPrincipal();
      const existing = readUserPlugins(storage, principal).find((r) => r.id === pluginId);
      const next = { ...(existing?.settings ?? installation.rule?.settings ?? {}), [field.key]: normalized };
      setUserPluginSettings(pluginId, next, storage, principal, existing?.pathScopes);
      deps.notifySettingsChanged(pluginId, [field.key], next, options);
      return;
    }
    writeHostLocalValue(storage, pluginId, field, normalized);
    deps.notifySettingsChanged(pluginId, [field.key], undefined, options);
    return;
  }

  // effectiveScope === 'workspace'
  const workspace = deps.getWorkspace();
  if (!workspace || workspace.readOnly || !deps.canManagePlugins()) {
    throw new PluginError('settings_forbidden', `当前无权限修改工作区级插件设置：${field.key}`);
  }
  const currentSettings = installation.rule?.settings ?? {};
  const nextSettings = { ...currentSettings, [field.key]: normalized };
  await deps.changePlugin({
    id: pluginId,
    mode: installation.rule?.mode ?? 'optional',
    settings: nextSettings,
    sourceUrl: installation.rule?.sourceUrl,
    pathScopes: installation.rule?.pathScopes,
  });
  deps.notifySettingsChanged(pluginId, [field.key], nextSettings, options);
}

export function buildPluginSettingsContributions(
  deps: PluginSettingsBridgeDeps,
  installations: readonly InstalledObjectPlugin[],
  isCurrent: () => boolean = () => true,
): {
  sections: SettingsSectionDefinition[];
  settings: TrustedSettingDefinition[];
} {
  const sections: SettingsSectionDefinition[] = [];
  const settings: TrustedSettingDefinition[] = [];

  for (const installation of installations) {
    if (!installation.enabled || installation.manifest.manifestVersion !== 2) continue;
    const manifest = installation.manifest;
    function requireCurrent() {
      if (!isCurrent() || !installation.enabled) {
        throw new PluginError('settings_forbidden', '插件设置已失效，请重新打开设置');
      }
    }
    const schema = manifest.settingsSchema ?? [];
    const hasSettingsViews = manifest.views.some((view) => view.location === 'settings');
    if (!schema.length && !hasSettingsViews) continue;

    const pageId = `plugin.${manifest.id}`;
    const owner = {
      kind: 'plugin' as const,
      id: manifest.id,
      name: manifest.name,
    };

    const subSections = manifest.settingsSections ?? [];
    const subSectionIds = new Set(subSections.map((s) => s.id));
    const hasUnsectionedFields = schema.some((f) => !f.section || !subSectionIds.has(f.section));

    if (hasUnsectionedFields || !subSections.length) {
      sections.push({
        id: pageId,
        group: 'modules',
        page: pageId,
        label: manifest.name,
        description: manifest.description,
        order: 10,
        owner,
        keywords: manifest.id,
      });
    }

    for (const [idx, sub] of subSections.entries()) {
      sections.push({
        id: `${pageId}.${sub.id}`,
        group: 'modules',
        page: pageId,
        label: sub.label,
        description: sub.description ?? manifest.description,
        order: sub.order ?? 20 + idx,
        owner,
        keywords: `${manifest.name} ${manifest.id}`,
      });
    }

    for (const [idx, field] of schema.entries()) {
      const effectiveScope = resolvePluginFieldScope(field, installation.scope);
      const targetSection =
        field.section && subSectionIds.has(field.section)
          ? `${pageId}.${field.section}`
          : pageId;

      settings.push({
        key: fullPluginSettingKey(manifest.id, field.key),
        type: field.type,
        scope: effectiveScope,
        section: targetSection,
        order: field.order ?? 10 + idx,
        label: field.label,
        description: field.description,
        keywords: field.keywords,
        default: field.default,
        options: field.options,
        min: field.min,
        max: field.max,
        step: field.step,
        placeholder: field.placeholder,
        required: field.required,
        enabledWhen: field.enabledWhen
          ? {
              key: fullPluginSettingKey(manifest.id, field.enabledWhen.key),
              equals: field.enabledWhen.equals,
            }
          : undefined,
        isDisabled:
          effectiveScope === 'workspace'
            ? (ctx) => !canManageWorkspaceSettings(ctx) || !deps.canManagePlugins()
            : undefined,
        backing: {
          get: () => {
            requireCurrent();
            return readEffectivePluginFieldValue(deps, installation, field);
          },
          set: async (val) => {
            requireCurrent();
            await writeEffectivePluginFieldValue(deps, installation, field, val);
          },
        },
      });
    }
  }

  return { sections, settings };
}

export function createPluginHostSettingsBridge(
  deps: PluginSettingsBridgeDeps,
): PluginSettingsRuntimeBridge {
  return {
    get(pluginId, schema, key) {
      const installation = deps.getInstalledPlugins().find((p) => p.manifest.id === pluginId);
      if (!installation || !schema?.length) {
        const raw = resolvePluginSettingsWithDefaults(installation?.rule?.settings ?? {}, schema);
        return key === undefined ? raw : raw[key];
      }
      if (key !== undefined) {
        const field = schema.find((f) => f.key === key);
        if (!field) return undefined;
        return readEffectivePluginFieldValue(deps, installation, field);
      }
      const result: Record<string, unknown> = {};
      for (const field of schema) {
        result[field.key] = readEffectivePluginFieldValue(deps, installation, field);
      }
      return result;
    },
    async set(pluginId, schema, key, value) {
      const installation = deps.getInstalledPlugins().find((p) => p.manifest.id === pluginId);
      const field = schema?.find((f) => f.key === key);
      if (!installation || !field) {
        throw new PluginError('PERMISSION_DENIED', `只能修改插件清单中已声明的设置项：${key}`);
      }
      await writeEffectivePluginFieldValue(deps, installation, field, value, { source: 'plugin' });
    },
  };
}
