// SPDX-License-Identifier: Apache-2.0
import type { Component } from 'vue';
import type { SettingsGroupId } from '@tano.page/protocol';
import {
  FilePenLine,
  FileText,
  Info,
  Keyboard,
  Palette,
  Puzzle,
  SlidersHorizontal,
} from 'lucide-vue-next';
import { t } from '../../i18n/i18n';
import type { SettingsPageContext } from '../../runtime';
import type { SettingsRegistry, SettingsSectionDefinition } from './types';

export const UNIFIED_PERSONAL_SPACE_ID = 'tano-personal-space';

export function isUnifiedPersonalSpace(
  context: Pick<SettingsPageContext, 'workspace'> | null | undefined,
): boolean {
  return context?.workspace?.id === UNIFIED_PERSONAL_SPACE_ID;
}

export const SETTINGS_GROUP_ORDER: readonly SettingsGroupId[] = [
  'account',
  'general',
  'appearance',
  'editor',
  'markdown',
  'shortcuts',
  'modules',
  'workspace',
  'about',
];

const LEGACY_TO_REGISTRY_PAGE: Readonly<Record<string, string>> = {
  preferences: 'appearance',
  appearance: 'appearance',
  'document-appearance': 'appearance',
  editing: 'editor',
  shortcuts: 'shortcuts',
  assistant: 'module.assistant',
  ssh: 'module.ssh',
  workspace: 'workspace.general',
  documents: 'workspace.markdown',
  about: 'about',
};

const REGISTRY_TO_LEGACY_PAGE: Readonly<Record<string, string>> = {
  general: 'appearance',
  appearance: 'appearance',
  editor: 'editing',
  shortcuts: 'shortcuts',
  'module.assistant': 'assistant',
  'module.ssh': 'ssh',
  'module.calendar': 'appearance',
  markdown: 'documents',
  'workspace.general': 'workspace',
  'workspace.markdown': 'documents',
  about: 'about',
};

export function mapSettingsPageId(pageId: string, useRegistry: boolean): string {
  if (!pageId) return useRegistry ? 'general' : 'appearance';
  if (useRegistry) {
    if (pageId in LEGACY_TO_REGISTRY_PAGE) return LEGACY_TO_REGISTRY_PAGE[pageId];
    // Legacy plugin settings view keys look like "plugin:<pluginId>:<viewId>" or "<pluginId>:<viewId>"
    if (pageId.startsWith('plugin:')) {
      const rest = pageId.slice('plugin:'.length);
      const sep = rest.indexOf(':');
      const pluginId = sep >= 0 ? rest.slice(0, sep) : rest;
      if (pluginId) return `plugin.${pluginId}`;
    }
    if (pageId.includes(':') && !pageId.startsWith('plugin.')) {
      const pluginId = pageId.slice(0, pageId.indexOf(':'));
      if (pluginId) return `plugin.${pluginId}`;
    }
    return pageId;
  }
  if (pageId === 'preferences') return 'appearance';
  if (pageId in REGISTRY_TO_LEGACY_PAGE) return REGISTRY_TO_LEGACY_PAGE[pageId];
  return pageId;
}

export function resolveAvailableSettingsPageId(
  requested: string,
  availableIds: readonly string[],
  useRegistry: boolean,
): string {
  if (availableIds.includes(requested)) return requested;
  const mapped = mapSettingsPageId(requested, useRegistry);
  if (availableIds.includes(mapped)) return mapped;
  if (useRegistry) {
    if (
      (requested === 'documents' || requested === 'workspace.markdown') &&
      availableIds.includes('markdown')
    ) {
      return 'markdown';
    }
    if (
      (requested === 'workspace' || requested === 'workspace.general') &&
      availableIds.includes('general')
    ) {
      return 'general';
    }
  }
  const fallback = useRegistry ? 'general' : 'appearance';
  if (availableIds.includes(fallback)) return fallback;
  return availableIds[0] ?? fallback;
}

export interface SettingsNavPage {
  id: string;
  group: SettingsGroupId;
  label: string;
  description?: string;
  icon: Component | string;
  order: number;
  owner?: SettingsSectionDefinition['owner'];
  sections: SettingsSectionDefinition[];
  keywords: string;
}

export interface SettingsNavGroup {
  id: SettingsGroupId;
  label?: string;
  /** Secondary, de-emphasised text shown after the label (e.g. the workspace name). */
  hint?: string;
  dividerBefore?: boolean;
  pages: SettingsNavPage[];
}

const SINGLE_PAGE_META: Partial<Record<SettingsGroupId, { label: string; icon: Component }>> = {
  general: { label: '通用', icon: SlidersHorizontal },
  appearance: { label: '外观', icon: Palette },
  editor: { label: '编辑器', icon: FilePenLine },
  markdown: { label: 'Markdown 与格式', icon: FileText },
  shortcuts: { label: '快捷键', icon: Keyboard },
  about: { label: '关于同页', icon: Info },
};

export function settingsGroupLabel(groupId: SettingsGroupId): string | undefined {
  switch (groupId) {
    case 'account':
      return t('账号');
    case 'modules':
      return t('功能模块');
    case 'workspace':
      return t('工作区');
    case 'general':
    case 'appearance':
    case 'editor':
    case 'markdown':
    case 'shortcuts':
    case 'about':
    default:
      return undefined;
  }
}

export function buildSettingsNavGroups(
  registry: SettingsRegistry,
  context: SettingsPageContext,
  options?: {
    pluginViewCounts?: ReadonlyMap<string, number>;
    platform?: 'desktop' | 'web' | 'mobile';
  },
): SettingsNavGroup[] {
  const platform = options?.platform ?? 'desktop';
  const unified = isUnifiedPersonalSpace(context);
  const sections = registry.listSections().filter((section) => {
    if (section.group === 'workspace' && (!context.workspace || unified)) return false;
    if (section.isVisible && !section.isVisible(context)) return false;
    return true;
  });

  // Group sections by (group, pageId)
  const pagesByGroup = new Map<SettingsGroupId, Map<string, SettingsSectionDefinition[]>>();
  for (const section of sections) {
    const pageId = section.page ?? section.id;
    let groupPages = pagesByGroup.get(section.group);
    if (!groupPages) {
      groupPages = new Map();
      pagesByGroup.set(section.group, groupPages);
    }
    const existing = groupPages.get(pageId) ?? [];
    existing.push(section);
    groupPages.set(pageId, existing);
  }

  const result: SettingsNavGroup[] = [];
  for (const groupId of SETTINGS_GROUP_ORDER) {
    const groupPages = pagesByGroup.get(groupId);
    if (!groupPages || groupPages.size === 0) continue;

    const pages: SettingsNavPage[] = [];
    for (const [pageId, pageSections] of groupPages.entries()) {
      const sortedSections = [...pageSections].sort(
        (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id),
      );
      const primary = sortedSections[0];

      // In 'modules' group, hide modules that have neither visible settings nor custom component nor settings views
      if (groupId === 'modules') {
        const hasVisibleSetting = sortedSections.some((sec) =>
          registry.definitionsForSection(sec.id).some((def) => {
            if (def.deprecated) return false;
            if (def.platforms && !def.platforms.includes(platform)) return false;
            if (def.isVisible && !def.isVisible(context)) return false;
            return true;
          }),
        );
        const hasComponent = sortedSections.some((sec) => Boolean(sec.component));
        const hasPluginViews = (options?.pluginViewCounts?.get(pageId) ?? 0) > 0;
        const isBuiltinCustomModule =
          pageId === 'module.assistant' || pageId === 'module.ssh';
        if (!hasVisibleSetting && !hasComponent && !hasPluginViews && !isBuiltinCustomModule) {
          continue;
        }
      }

      const singleMeta = SINGLE_PAGE_META[groupId];
      const useGroupTitle = Boolean(singleMeta && primary.page === groupId);
      const label = useGroupTitle ? t(singleMeta!.label) : t(primary.label);
      const icon =
        (useGroupTitle ? singleMeta?.icon : primary.icon) ??
        primary.icon ??
        singleMeta?.icon ??
        Puzzle;

      const keywords = sortedSections
        .map((s) => `${s.label} ${s.description ?? ''} ${s.keywords ?? ''} ${s.owner?.name ?? ''}`)
        .join(' ');

      pages.push({
        id: pageId,
        group: groupId,
        label,
        description: primary.description ? t(primary.description) : undefined,
        icon,
        order: primary.order ?? 100,
        owner: primary.owner,
        sections: sortedSections,
        keywords,
      });
    }

    if (!pages.length) continue;

    if (groupId === 'modules') {
      pages.sort((a, b) => {
        if (a.id === 'modules.manage') return -1;
        if (b.id === 'modules.manage') return 1;
        return a.label.localeCompare(b.label, 'zh-CN');
      });
    } else {
      pages.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    }

    result.push({
      id: groupId,
      label: settingsGroupLabel(groupId),
      hint: groupId === 'workspace' ? context.workspace?.name || undefined : undefined,
      dividerBefore:
        groupId === 'modules' || groupId === 'workspace' || groupId === 'about',
      pages,
    });
  }

  return result;
}
