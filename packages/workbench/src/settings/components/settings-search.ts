// SPDX-License-Identifier: Apache-2.0
import type { SettingPlatform } from '@tano/protocol';
import { t, uiSearchText } from '../../i18n/i18n';
import type { SettingsPageContext } from '../../runtime';
import type { SettingsRegistry, SettingsSectionDefinition } from '../registry';

export type SettingSearchEntry = {
  id: string;
  page: string;
  label: string;
  description?: string;
  terms: string;
};

export interface BuildSettingSearchOptions {
  context: SettingsPageContext;
  platform: SettingPlatform;
  /** 'legacy' maps to legacy page ids & data-settings-key; 'registry' maps to new section/page ids & setting keys. */
  mode?: 'legacy' | 'registry';
}

function sectionPageId(section: SettingsSectionDefinition, mode: 'legacy' | 'registry'): string {
  if (mode === 'legacy') {
    return section.legacyPage ?? section.page ?? section.id;
  }
  return section.page ?? section.id;
}

export function buildSettingSearchEntriesFromRegistry(
  registry: SettingsRegistry,
  options: BuildSettingSearchOptions,
): SettingSearchEntry[] {
  const { context, platform, mode = 'registry' } = options;
  const entries: SettingSearchEntry[] = [];

  for (const def of registry.listDefinitions()) {
    if (def.deprecated) continue;
    if (mode === 'registry' && def.key === 'appearance.scope') continue;
    if (def.platforms && !def.platforms.includes(platform)) continue;
    const section = registry.getSection(def.section);
    if (!section) continue;
    if (section.isVisible && !section.isVisible(context)) continue;
    if (def.isVisible && !def.isVisible(context)) continue;

    const page =
      mode === 'legacy'
        ? (def.legacyPage ?? sectionPageId(section, 'legacy'))
        : sectionPageId(section, 'registry');
    const id = mode === 'legacy' ? (def.legacySearchId ?? def.key) : def.key;
    const description = def.description ?? '';
    const sectionLabel = section.label ?? '';
    const ownerName = section.owner?.name ?? '';

    entries.push({
      id,
      page,
      label: t(def.label),
      description: description ? t(description) : undefined,
      terms: [
        uiSearchText(def.label),
        description ? uiSearchText(description) : '',
        def.keywords ?? '',
        sectionLabel ? uiSearchText(sectionLabel) : '',
        ownerName ? uiSearchText(ownerName) : '',
      ]
        .filter(Boolean)
        .join(' '),
    });
  }

  return entries;
}
