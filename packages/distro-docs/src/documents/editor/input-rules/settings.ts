// SPDX-License-Identifier: Apache-2.0
import type { PluginInputRuleDefinition } from '@tano.page/protocol';
import { inputRuleKey } from '@tano.page/editor/runtime';
import type { SettingsSectionDefinition, TrustedSettingDefinition } from '@tano.page/workbench/settings/registry';
import type { EditorInputRulesRegistry } from './registry';

const BASE_KEYWORDS = '中文输入 标点 输入法 中文输入优化 输入规则 符号映射 Chinese IME punctuation input rules';

function slugifyGroup(label: string, index: number): string {
  const ascii = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return ascii || `group-${index}`;
}

function formatRuleDescription(
  rule: PluginInputRuleDefinition,
  companion?: PluginInputRuleDefinition,
): string {
  const leftIn = rule.displayInput ?? rule.input;
  const leftOut = rule.displayOutput ?? rule.output;
  if (!companion) return `${leftIn} → ${leftOut}`;
  const rightIn = companion.displayInput ?? companion.input;
  const rightOut = companion.displayOutput ?? companion.output;
  if (rule.requireOpenPair || companion.requireOpenPair) {
    return `${leftIn} → ${leftOut}，${rightIn} → ${rightOut}`;
  }
  return `${leftIn} ${rightIn} → ${leftOut} ${rightOut}`;
}

/**
 * Auto-generates host settings sections (grouped by `rule.group`) and per-rule boolean toggles
 * for all currently registered `editor.input-rules` providers.
 */
export function buildInputRuleSettingsContributions(registry: EditorInputRulesRegistry): {
  sections: SettingsSectionDefinition[];
  settings: TrustedSettingDefinition[];
} {
  const providers = registry.listProviders();
  if (!providers.length) return { sections: [], settings: [] };

  const resolved = registry.resolveRules();
  const sectionByGroup = new Map<string, SettingsSectionDefinition>();
  const sections: SettingsSectionDefinition[] = [];
  const settings: TrustedSettingDefinition[] = [];
  let groupOrder = 0;

  for (const provider of providers) {
    const ruleIds = new Set(provider.rules.map((r) => r.id));
    // Map primary ruleId -> companion rule (where companion.pairWith === primary.id)
    const companionByPrimary = new Map<string, PluginInputRuleDefinition>();
    for (const rule of provider.rules) {
      if (rule.pairWith && ruleIds.has(rule.pairWith) && !companionByPrimary.has(rule.pairWith)) {
        companionByPrimary.set(rule.pairWith, rule);
      }
    }

    let itemOrder = 10;
    for (const rule of provider.rules) {
      // Companion rules share their primary rule's switch.
      if (rule.pairWith && ruleIds.has(rule.pairWith)) continue;

      const groupLabel = rule.group?.trim() || provider.moduleName || '输入规则';
      let section = sectionByGroup.get(groupLabel);
      if (!section) {
        const idx = groupOrder++;
        const sectionId = `editor.input-rules.${slugifyGroup(groupLabel, idx)}`;
        section = {
          id: sectionId,
          group: 'editor',
          page: 'editor',
          label: groupLabel,
          order: 45 + idx,
          legacyPage: 'editing',
          keywords: `${BASE_KEYWORDS} ${groupLabel} ${provider.moduleName}`,
        };
        sectionByGroup.set(groupLabel, section);
        sections.push(section);
      }

      const companion = companionByPrimary.get(rule.id);
      const conflict =
        resolved.conflictByRuleKey.get(inputRuleKey(provider.moduleId, rule.id)) ??
        (companion
          ? resolved.conflictByRuleKey.get(inputRuleKey(provider.moduleId, companion.id))
          : undefined);

      const baseDescription = formatRuleDescription(rule, companion);
      const description = conflict
        ? `${baseDescription}（冲突已暂停：${conflict.reason}）`
        : baseDescription;

      const key = `editor.inputRule.${provider.moduleId}.${rule.id}`;
      settings.push({
        key,
        type: 'boolean',
        scope: 'user',
        section: section.id,
        order: itemOrder++,
        label: rule.label,
        description,
        keywords: `${BASE_KEYWORDS} ${groupLabel} ${provider.moduleName} ${rule.label} ${rule.input} ${rule.output}`,
        default: rule.defaultEnabled !== false,
        legacyPage: 'editing',
        backing: {
          get: () => registry.isRuleEnabled(provider.moduleId, rule),
          set: (value) => {
            registry.setRuleEnabled(provider.moduleId, rule.id, Boolean(value));
          },
          subscribe: (listener) => registry.onDidChange(listener),
        },
      });
    }
  }

  return { sections, settings };
}
