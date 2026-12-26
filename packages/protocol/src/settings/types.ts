// SPDX-License-Identifier: Apache-2.0

export const SETTING_SCOPES = ['device', 'user', 'workspace'] as const;
export type SettingScope = (typeof SETTING_SCOPES)[number];

export const SETTING_TYPES = [
  'boolean',
  'string',
  'number',
  'select',
  'text',
  'string-list',
  'color',
  'custom',
] as const;
export type SettingType = (typeof SETTING_TYPES)[number];

export const PLUGIN_SETTING_TYPES = [
  'boolean',
  'string',
  'number',
  'select',
  'text',
  'string-list',
  'color',
] as const;
export type PluginDeclarativeSettingType = (typeof PLUGIN_SETTING_TYPES)[number];

export const SETTING_PLATFORMS = ['desktop', 'web', 'mobile'] as const;
export type SettingPlatform = (typeof SETTING_PLATFORMS)[number];

export const SETTINGS_GROUP_IDS = [
  'account',
  'general',
  'appearance',
  'editor',
  'markdown',
  'shortcuts',
  'modules',
  'workspace',
  'about',
] as const;
export type SettingsGroupId = (typeof SETTINGS_GROUP_IDS)[number];

export interface SettingOption {
  value: string;
  label: string;
}

export interface SettingEnabledWhen {
  key: string;
  equals: unknown;
}

export interface SettingDefinition {
  /** Global unique key, namespaced by contributor: e.g. `appearance.colorMode`, `calendar.panMode`, `plugin.<pluginId>.<key>` */
  key: string;
  type: SettingType;
  scope: SettingScope;
  default?: unknown;
  /** Target section id */
  section: string;
  /** Sort order within a section; smaller appears first */
  order?: number;
  label: string;
  description?: string;
  /** Extra search terms (synonyms, English aliases) */
  keywords?: string;
  options?: readonly SettingOption[];
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  required?: boolean;
  /** Only valid when scope === 'user'; override is stored per-workspace on device */
  workspaceOverridable?: boolean;
  /** Platform filter; omitted means all platforms */
  platforms?: readonly SettingPlatform[];
  /** Editable only when another setting equals the given value */
  enabledWhen?: SettingEnabledWhen;
  /** Deprecated: still readable, hidden from UI and search */
  deprecated?: boolean;
}

export interface SettingValidationSuccess<T = unknown> {
  ok: true;
  value: T;
}

export interface SettingValidationFailure {
  ok: false;
  error: string;
}

export type SettingValidationResult<T = unknown> =
  | SettingValidationSuccess<T>
  | SettingValidationFailure;
