// SPDX-License-Identifier: Apache-2.0
import type { Component, InjectionKey, Ref } from 'vue';
import type {
  SettingDefinition,
  SettingScope,
  SettingsGroupId,
} from '@tano.page/protocol';
import type { SettingsPageContext } from '../../runtime';

export type SettingsOwnerKind = 'builtin' | 'cloud' | 'plugin' | 'kernel-module';

export interface SettingsOwner {
  kind: SettingsOwnerKind;
  id: string;
  name: string;
}

export interface SettingsSectionDefinition {
  id: string;
  group: SettingsGroupId;
  /** Sections sharing the same `page` merge onto one page; omitted = own page */
  page?: string;
  label: string;
  description?: string;
  /** Built-in icon component or plugin asset URL / path */
  icon?: Component | string;
  order?: number;
  owner?: SettingsOwner;
  /** Trusted whole-page custom component (account, billing, shortcuts, assistant, etc.) */
  component?: Component;
  /** Optional extra search terms (e.g. from legacy SettingsPage.terms or plugin view searchTerms) */
  keywords?: string;
  /** Optional legacy page id this section corresponds to (for compatibility) */
  legacyPage?: string;
  isVisible?: (ctx: SettingsPageContext) => boolean;
}

export interface SettingStorageCodec {
  decode(raw: string): unknown;
  encode(value: unknown): string;
}

export interface SettingStorageBinding {
  /** Existing localStorage key to read/write without migration */
  legacyKey?: string;
  codec?: SettingStorageCodec;
}

export interface SettingBacking {
  get(): unknown;
  set(value: unknown): void | Promise<void>;
  reset?(): void | Promise<void>;
  subscribe?(fn: () => void): () => void;
  /** Optional workspace-override backing for workspaceOverridable settings */
  isOverridden?(): boolean;
  getOverride?(): unknown;
  setOverride?(value: unknown): void | Promise<void>;
  resetOverride?(): void | Promise<void>;
}

export interface TrustedSettingDefinition extends SettingDefinition {
  /** Markdown capability illustrated on hover or keyboard focus. */
  capabilityExample?: string;
  component?: Component;
  isVisible?: (ctx: SettingsPageContext) => boolean;
  /** Optional live-read/write backing adapter (bypasses default storage layers) */
  backing?: SettingBacking;
  /** Optional legacy storage key mapping (zero-migration adapter) */
  storage?: SettingStorageBinding;
  /** Optional legacy DOM data-settings-key identifier for P1 compatibility */
  legacySearchId?: string;
  /** Optional legacy page id for P1 search routing */
  legacyPage?: string;
  /** Optional dynamic options provider (e.g. appearance themes populated from plugins) */
  getOptions?: () => readonly { value: string; label: string }[];
  /** Optional custom read-only / disabled check */
  isDisabled?: (ctx: SettingsPageContext) => boolean;
}

export type SettingWriteTarget = 'user' | 'workspaceOverride' | 'workspace' | 'device';
export type SettingEffectiveSource = 'default' | SettingWriteTarget;

export interface SettingInspection {
  default: unknown;
  user?: unknown;
  workspaceOverride?: unknown;
  workspace?: unknown;
  device?: unknown;
  effectiveFrom: SettingEffectiveSource;
}

export type SettingsChangeSource = 'local' | 'remote-window' | 'workspace-reload';

export interface SettingsChangeEvent {
  keys: string[];
  source: SettingsChangeSource;
}

export interface SettingsStorageProvider {
  get(key: string): unknown;
  set(key: string, value: unknown): void | Promise<void>;
  remove(key: string): void | Promise<void>;
  subscribe?(listener: (keys: string[], source: SettingsChangeSource) => void): () => void;
}

export interface SettingsService {
  readonly registry: SettingsRegistry;
  get<T = unknown>(key: string): T;
  inspect(key: string): SettingInspection;
  set(key: string, value: unknown, target?: SettingWriteTarget): Promise<void>;
  reset(key: string, target?: SettingWriteTarget): Promise<void>;
  onDidChange(listener: (event: SettingsChangeEvent) => void): () => void;
  ref<T = unknown>(key: string): Readonly<Ref<T>>;
  notifyExternalChange(keys: string[], source: SettingsChangeSource): void;
  dispose(): void;
}

export interface SettingsRegistry {
  readonly version: Readonly<Ref<number>>;
  registerSection(section: SettingsSectionDefinition, options?: { replace?: boolean }): () => void;
  registerSetting(definition: TrustedSettingDefinition, options?: { replace?: boolean }): () => void;
  registerBatch(
    batch: {
      sections?: readonly SettingsSectionDefinition[];
      settings?: readonly TrustedSettingDefinition[];
    },
    options?: { replace?: boolean },
  ): () => void;
  getSection(id: string): SettingsSectionDefinition | undefined;
  getDefinition(key: string): TrustedSettingDefinition | undefined;
  listSections(): readonly SettingsSectionDefinition[];
  listDefinitions(): readonly TrustedSettingDefinition[];
  definitionsForSection(sectionId: string): readonly TrustedSettingDefinition[];
  onDidChange(listener: () => void): () => void;
}

export type SettingsScopeLabelKey = SettingScope;

export const settingsServiceKey: InjectionKey<SettingsService> = Symbol('tano-settings-service');
