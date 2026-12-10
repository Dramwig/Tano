// SPDX-License-Identifier: Apache-2.0
import type { CapabilityConfig, Disposer } from '@tano/kernel';
import {
  parsePluginManifest,
  pluginRecord,
  validateSettingValue,
  type ExecutablePluginManifest,
  type PluginSettingField,
  type SettingScope,
} from '@tano/protocol';
import { isFeatureEnabled } from '../../features';
import type { WorkbenchContributionRegistry } from '../../shell/contributions';
import {
  decodeSettingRawValue,
  defaultStorageKeyFor,
  encodeSettingRawValue,
} from './storage-device';
import type { SettingsSectionDefinition, TrustedSettingDefinition } from './types';

export interface KernelModuleSettingsHandle {
  get(key?: string): unknown;
  set(key: string, value: unknown): Promise<void>;
  onDidChange(listener: (event: { keys: string[] }) => void): () => void;
  dispose: Disposer;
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

export function bindKernelModuleSettings(
  contributions: WorkbenchContributionRegistry,
  moduleId: string,
  config: CapabilityConfig,
  options?: {
    moduleName?: string;
    description?: string;
    storage?: Storage;
    isWorkspaceWritable?: () => boolean;
  },
): KernelModuleSettingsHandle | undefined {
  if (!isFeatureEnabled('agentKernel') || !isFeatureEnabled('settingsRegistry')) {
    return undefined;
  }
  if (!pluginRecord(config) || !Array.isArray(config.fields) || !config.fields.length) {
    return undefined;
  }

  const normalizedId = moduleId.replaceAll('.', '-').slice(0, 40);
  const parsed = parsePluginManifest({
    manifestVersion: 2,
    apiVersion: 1,
    id: /^[a-z][a-z0-9-]{0,39}$/.test(normalizedId) ? normalizedId : 'kernel-module',
    name: options?.moduleName ?? moduleId,
    version: '1.0.0',
    description: options?.description ?? '',
    objectTypes: [],
    relationTypes: [],
    permissions: [],
    networkOrigins: [],
    nativeCommands: [],
    commands: [],
    views: [],
    settingsSchema: config.fields,
  }) as ExecutablePluginManifest;

  const fields: readonly PluginSettingField[] = parsed.settingsSchema ?? [];
  const storage = getStorage(options?.storage);
  const memoryFallback = new Map<string, unknown>();
  const listeners = new Set<(event: { keys: string[] }) => void>();
  const sectionId = `module.${moduleId}`;

  function fullKey(fieldKey: string): string {
    return `module.${moduleId}.${fieldKey}`;
  }

  function effectiveScope(field: PluginSettingField): SettingScope {
    return field.scope ?? 'user';
  }

  function readField(field: PluginSettingField): unknown {
    const key = fullKey(field.key);
    if (storage) {
      const raw = storage.getItem(defaultStorageKeyFor(key));
      if (raw !== null) {
        const decoded = decodeSettingRawValue(field.type, raw);
        if (decoded !== undefined) return decoded;
      }
    } else if (memoryFallback.has(key)) {
      return memoryFallback.get(key);
    }
    return field.default;
  }

  async function writeField(field: PluginSettingField, value: unknown): Promise<void> {
    const key = fullKey(field.key);
    const validation = validateSettingValue(
      {
        key,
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
      throw new Error(validation.error);
    }
    if (effectiveScope(field) === 'workspace' && options?.isWorkspaceWritable && !options.isWorkspaceWritable()) {
      const err = new Error(`当前无权限修改工作区级模块设置：${field.key}`) as Error & { code?: string };
      err.code = 'settings_forbidden';
      throw err;
    }
    if (storage) {
      storage.setItem(defaultStorageKeyFor(key), encodeSettingRawValue(field.type, validation.value));
    } else {
      memoryFallback.set(key, validation.value);
    }
    for (const listener of [...listeners]) {
      listener({ keys: [field.key] });
    }
  }

  const section: SettingsSectionDefinition = {
    id: sectionId,
    group: 'modules',
    page: sectionId,
    label: options?.moduleName ?? moduleId,
    description: options?.description,
    owner: {
      kind: 'kernel-module',
      id: moduleId,
      name: options?.moduleName ?? moduleId,
    },
  };

  const definitions: TrustedSettingDefinition[] = fields.map((field, idx) => ({
    key: fullKey(field.key),
    type: field.type,
    scope: effectiveScope(field),
    section: sectionId,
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
      ? { key: fullKey(field.enabledWhen.key), equals: field.enabledWhen.equals }
      : undefined,
    backing: {
      get: () => readField(field),
      set: (val) => writeField(field, val),
    },
  }));

  const withdraw = contributions.register(
    {
      id: `kernel-module-settings:${moduleId}`,
      contributions: {
        settingSections: [section],
        settings: definitions,
      },
    },
    true,
  );

  return {
    get(key?: string) {
      if (key !== undefined) {
        const field = fields.find((f) => f.key === key);
        return field ? readField(field) : undefined;
      }
      const out: Record<string, unknown> = {};
      for (const field of fields) {
        out[field.key] = readField(field);
      }
      return out;
    },
    async set(key: string, value: unknown) {
      const field = fields.find((f) => f.key === key);
      if (!field) {
        throw new Error(`模块未声明设置项：${key}`);
      }
      await writeField(field, value);
    },
    onDidChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      listeners.clear();
      void withdraw().catch(() => {});
    },
  };
}
