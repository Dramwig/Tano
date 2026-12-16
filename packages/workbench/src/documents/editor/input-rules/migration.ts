// SPDX-License-Identifier: Apache-2.0
import { normalizeChineseInput, type ChineseInputPreferences } from '@tano.page/editor/runtime';
import { CHINESE_INPUT_MODULE_ID } from '../chinese-input-module';
import type { EditorInputRulesRegistry } from './registry';

export const INPUT_RULES_MIGRATION_KEY = 'tano.editor.input-rules.migrated.v1';
const LEGACY_CHINESE_INPUT_PREF_KEY = 'tano.preference.chineseInput';
const LEGACY_WRAPPING_PREF_KEY = 'tano.preference.selectionWrapping';
const LEGACY_SETTING_PREFIX = 'tano.setting.editor.chineseInput.';

export const CHINESE_INPUT_LEGACY_KEY_MAP: Readonly<Record<keyof ChineseInputPreferences, string>> = Object.freeze({
  quoteMarker: 'quote-marker',
  orderedMarker: 'ordered-marker',
  codeFence: 'code-fence',
  wikiLink: 'wiki-link',
  slashCommand: 'slash-command',
  middleDot: 'middle-dot',
  brackets: 'brackets',
  parentheses: 'parentheses',
  semicolon: 'semicolon',
  comma: 'comma',
  period: 'period',
  exclamation: 'exclamation',
  ellipsisToCaret: 'ellipsis-to-caret',
  yenToDollar: 'yen-to-dollar',
});

export interface LegacyChineseInputMigrationResult {
  alreadyMigrated: boolean;
  migratedRuleIds: string[];
}

function resolveStorage(
  explicit?: Pick<Storage, 'getItem' | 'setItem'>,
): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  if (explicit) return explicit;
  if (typeof window === 'undefined') return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function readJson(storage: Pick<Storage, 'getItem'>, key: string): unknown {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * One-time, strictly idempotent migration from legacy `editor.chineseInput.*` preferences
 * into the declarative input-rules toggle store for `tano.editor.chinese-input`.
 *
 * Legacy storage keys (`tano.preference.chineseInput`, `tano.preference.selectionWrapping`,
 * `tano.setting.editor.chineseInput.*`) are read-only and never modified or removed.
 */
export function migrateLegacyChineseInputPreferences(
  registry: EditorInputRulesRegistry,
  options?: {
    storage?: Pick<Storage, 'getItem' | 'setItem'>;
    legacyPreferences?: Partial<ChineseInputPreferences>;
  },
): LegacyChineseInputMigrationResult {
  const storage = resolveStorage(options?.storage);
  if (storage?.getItem(INPUT_RULES_MIGRATION_KEY)) {
    return { alreadyMigrated: true, migratedRuleIds: [] };
  }

  const rawPref =
    options?.legacyPreferences ??
    (storage ? readJson(storage, LEGACY_CHINESE_INPUT_PREF_KEY) : undefined);
  const rawWrapping = storage ? readJson(storage, LEGACY_WRAPPING_PREF_KEY) : undefined;

  let hasLegacySource = Boolean(
    (rawPref && typeof rawPref === 'object') ||
      (rawWrapping &&
        typeof rawWrapping === 'object' &&
        (rawWrapping as Record<string, unknown>).yenToDollar === true),
  );

  // Also check individual `tano.setting.editor.chineseInput.<key>` entries if present.
  const perKeyOverrides: Partial<ChineseInputPreferences> = {};
  if (storage) {
    for (const legacyKey of Object.keys(CHINESE_INPUT_LEGACY_KEY_MAP) as (keyof ChineseInputPreferences)[]) {
      const raw = storage.getItem(`${LEGACY_SETTING_PREFIX}${legacyKey}`);
      if (raw === 'true' || raw === 'false') {
        perKeyOverrides[legacyKey] = raw === 'true';
        hasLegacySource = true;
      }
    }
  }

  const migratedRuleIds: string[] = [];
  if (hasLegacySource) {
    const normalized = {
      ...normalizeChineseInput(rawPref, rawWrapping),
      ...perKeyOverrides,
    };
    for (const [legacyKey, ruleId] of Object.entries(CHINESE_INPUT_LEGACY_KEY_MAP) as [
      keyof ChineseInputPreferences,
      string,
    ][]) {
      // Never overwrite an explicitly recorded post-migration rule toggle.
      if (registry.readStoredToggle(CHINESE_INPUT_MODULE_ID, ruleId) !== undefined) continue;
      registry.setRuleEnabled(CHINESE_INPUT_MODULE_ID, ruleId, normalized[legacyKey]);
      migratedRuleIds.push(ruleId);
    }
  }

  try {
    storage?.setItem(
      INPUT_RULES_MIGRATION_KEY,
      JSON.stringify({ version: 1, migratedAt: new Date().toISOString(), migratedRuleIds }),
    );
  } catch {
    // Ignore storage quota errors.
  }

  return { alreadyMigrated: false, migratedRuleIds };
}
