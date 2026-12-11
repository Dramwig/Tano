// SPDX-License-Identifier: Apache-2.0
export {
  describeEditorInputRulesConfig,
  EDITOR_INPUT_RULES_CONFIG_SCHEMA,
  parseEditorInputRulesConfig,
  validateEditorInputRulesConfig,
  type ParsedEditorInputRulesConfig,
} from './binding';
export {
  CHINESE_INPUT_LEGACY_KEY_MAP,
  INPUT_RULES_MIGRATION_KEY,
  migrateLegacyChineseInputPreferences,
  type LegacyChineseInputMigrationResult,
} from './migration';
export {
  createEditorInputRulesRegistry,
  INPUT_RULES_PREFS_KEY,
  registerEditorInputRulesRegistry,
  resolveEditorInputRulesRegistry,
  type EditorInputRulesRegistry,
  type InputRuleProviderEntry,
  type InputRuleProviderOrigin,
} from './registry';
export { buildInputRuleSettingsContributions } from './settings';
