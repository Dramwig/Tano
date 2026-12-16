// SPDX-License-Identifier: Apache-2.0
import { readonly, ref } from 'vue';
import {
  SETTINGS_GROUP_IDS,
  validateSettingDefinition,
  type SettingsGroupId,
} from '@tano.page/protocol';
import { t } from '../../i18n/i18n';
import type { SettingsPage } from '../../runtime';
import type {
  SettingsRegistry,
  SettingsSectionDefinition,
  TrustedSettingDefinition,
} from './types';

const validGroupIds = new Set<string>(SETTINGS_GROUP_IDS);
const warnedLegacyGroups = new Set<string>();

const legacyGroupMappings: ReadonlyArray<readonly [string, SettingsGroupId]> = [
  ['账号', 'account'],
  ['个人偏好', 'general'],
  ['工作区设置', 'workspace'],
  ['插件设置', 'modules'],
  ['帮助', 'about'],
];

export function mapLegacySettingsGroup(
  group: string,
  groupId?: SettingsGroupId,
  pageId?: string,
): SettingsGroupId {
  if (groupId && validGroupIds.has(groupId)) return groupId;
  if (validGroupIds.has(group)) return group as SettingsGroupId;
  for (const [source, mapped] of legacyGroupMappings) {
    if (group === source || group === t(source)) {
      return mapped;
    }
  }
  const warnKey = `${pageId ?? ''}:${group}`;
  if (!warnedLegacyGroups.has(warnKey)) {
    warnedLegacyGroups.add(warnKey);
    console.warn(`[tano.settings] Unknown legacy settings group "${group}"${pageId ? ` (page: ${pageId})` : ''}; falling back to "modules".`);
  }
  return 'modules';
}

export function adaptLegacySettingsPage(page: SettingsPage): SettingsSectionDefinition {
  return {
    id: page.id,
    group: mapLegacySettingsGroup(page.group, page.groupId, page.id),
    label: page.label,
    icon: page.icon,
    component: page.component,
    keywords: page.terms,
    legacyPage: page.id,
    isVisible: page.isVisible,
    owner:
      page.groupId === 'account' || page.group === '账号' || page.group === t('账号')
        ? { kind: 'cloud', id: page.id, name: page.label }
        : undefined,
  };
}

export function resetLegacyGroupWarningsForTests() {
  warnedLegacyGroups.clear();
}

export function createSettingsRegistry(): SettingsRegistry {
  const sections = new Map<string, SettingsSectionDefinition>();
  const definitions = new Map<string, TrustedSettingDefinition>();
  const listeners = new Set<() => void>();
  const version = ref(0);

  function notify() {
    version.value += 1;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  function registerSection(
    section: SettingsSectionDefinition,
    options?: { replace?: boolean },
  ): () => void {
    if (!section.id || typeof section.id !== 'string') {
      throw new Error('Settings section must have a non-empty id.');
    }
    if (!validGroupIds.has(section.group)) {
      throw new Error(`Settings section "${section.id}" has invalid group "${String(section.group)}".`);
    }
    if (sections.has(section.id) && !options?.replace) {
      throw new Error(`Duplicate settings section id: "${section.id}".`);
    }
    sections.set(section.id, section);
    notify();
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (sections.get(section.id) === section) {
        sections.delete(section.id);
        notify();
      }
    };
  }

  function assertWorkspaceBacking(definition: TrustedSettingDefinition) {
    if (
      definition.scope === 'workspace' &&
      definition.type !== 'custom' &&
      !definition.deprecated &&
      !definition.backing
    ) {
      throw new Error(
        `Workspace setting "${definition.key}" must declare a persistent backing adapter.`,
      );
    }
  }

  function registerSetting(
    definition: TrustedSettingDefinition,
    options?: { replace?: boolean },
  ): () => void {
    const validated = validateSettingDefinition(definition);
    if (!validated.ok) {
      throw new Error(validated.error);
    }
    assertWorkspaceBacking(definition);
    if (!sections.has(definition.section)) {
      throw new Error(
        `Setting "${definition.key}" references unregistered section "${definition.section}".`,
      );
    }
    if (definitions.has(definition.key) && !options?.replace) {
      throw new Error(`Duplicate setting key: "${definition.key}".`);
    }
    definitions.set(definition.key, definition);
    notify();
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (definitions.get(definition.key) === definition) {
        definitions.delete(definition.key);
        notify();
      }
    };
  }

  function registerBatch(
    batch: {
      sections?: readonly SettingsSectionDefinition[];
      settings?: readonly TrustedSettingDefinition[];
    },
    options?: { replace?: boolean },
  ): () => void {
    const addedSections: SettingsSectionDefinition[] = [];
    const addedDefinitions: TrustedSettingDefinition[] = [];
    const previousSections = new Map<string, SettingsSectionDefinition | undefined>();
    const previousDefinitions = new Map<string, TrustedSettingDefinition | undefined>();

    try {
      for (const section of batch.sections ?? []) {
        if (!section.id || typeof section.id !== 'string') {
          throw new Error('Settings section must have a non-empty id.');
        }
        if (!validGroupIds.has(section.group)) {
          throw new Error(`Settings section "${section.id}" has invalid group "${String(section.group)}".`);
        }
        if (sections.has(section.id) && !options?.replace) {
          throw new Error(`Duplicate settings section id: "${section.id}".`);
        }
        previousSections.set(section.id, sections.get(section.id));
        sections.set(section.id, section);
        addedSections.push(section);
      }

      for (const definition of batch.settings ?? []) {
        const validated = validateSettingDefinition(definition);
        if (!validated.ok) {
          throw new Error(validated.error);
        }
        assertWorkspaceBacking(definition);
        if (!sections.has(definition.section)) {
          throw new Error(
            `Setting "${definition.key}" references unregistered section "${definition.section}".`,
          );
        }
        if (definitions.has(definition.key) && !options?.replace) {
          throw new Error(`Duplicate setting key: "${definition.key}".`);
        }
        previousDefinitions.set(definition.key, definitions.get(definition.key));
        definitions.set(definition.key, definition);
        addedDefinitions.push(definition);
      }
    } catch (error) {
      for (const [key, prev] of previousDefinitions) {
        if (prev) definitions.set(key, prev);
        else definitions.delete(key);
      }
      for (const [id, prev] of previousSections) {
        if (prev) sections.set(id, prev);
        else sections.delete(id);
      }
      throw error;
    }

    if (addedSections.length || addedDefinitions.length) {
      notify();
    }

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      let changed = false;
      for (const definition of addedDefinitions) {
        if (definitions.get(definition.key) === definition) {
          definitions.delete(definition.key);
          changed = true;
        }
      }
      for (const section of addedSections) {
        if (sections.get(section.id) === section) {
          sections.delete(section.id);
          changed = true;
        }
      }
      if (changed) notify();
    };
  }

  function listSections(): readonly SettingsSectionDefinition[] {
    void version.value;
    return [...sections.values()].sort(
      (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id),
    );
  }

  function listDefinitions(): readonly TrustedSettingDefinition[] {
    void version.value;
    return [...definitions.values()].sort(
      (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.key.localeCompare(b.key),
    );
  }

  function definitionsForSection(sectionId: string): readonly TrustedSettingDefinition[] {
    void version.value;
    return [...definitions.values()]
      .filter((def) => def.section === sectionId)
      .sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.key.localeCompare(b.key));
  }

  return {
    version: readonly(version),
    registerSection,
    registerSetting,
    registerBatch,
    getSection(id) {
      void version.value;
      return sections.get(id);
    },
    getDefinition(key) {
      void version.value;
      return definitions.get(key);
    },
    listSections,
    listDefinitions,
    definitionsForSection,
    onDidChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
