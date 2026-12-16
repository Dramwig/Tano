// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  chinesePreferencesToInputRules,
  hasSlashInputRule,
  inputRuleKey,
  mapTextWithInputRules,
  matchInputRuleEdit,
  resolveEditorInputRules,
  type ActiveEditorInputRule,
} from './input-rules';

describe('declarative editor input rules engine', () => {
  it('detects cross-module conflicts when input and scope/editors overlap and suppresses all conflicting rules', () => {
    const modA: ActiveEditorInputRule = {
      moduleId: 'tano.editor.chinese-input',
      moduleName: '中文输入优化',
      id: 'comma',
      label: '中文逗号',
      input: '，',
      output: ',',
      scope: 'anywhere',
    };
    const modB: ActiveEditorInputRule = {
      moduleId: 'custom.rules',
      moduleName: '自定义规则',
      id: 'comma-space',
      label: '逗号加空格',
      input: '，',
      output: ', ',
      scope: 'lineStart',
    };
    const nonConflicting: ActiveEditorInputRule = {
      moduleId: 'custom.rules',
      moduleName: '自定义规则',
      id: 'arrow',
      label: '箭头',
      input: '->',
      output: '→',
      scope: 'anywhere',
    };

    const resolved = resolveEditorInputRules([modA, modB, nonConflicting]);
    expect(resolved.active).toEqual([nonConflicting]);
    expect(resolved.conflicts).toHaveLength(1);
    expect(resolved.conflicts[0]!.input).toBe('，');
    expect(resolved.conflicts[0]!.reason).toContain('中文输入优化');
    expect(resolved.conflicts[0]!.reason).toContain('自定义规则');
    expect(resolved.conflictByRuleKey.has(inputRuleKey('tano.editor.chinese-input', 'comma'))).toBe(true);
    expect(resolved.conflictByRuleKey.has(inputRuleKey('custom.rules', 'comma-space'))).toBe(true);
  });

  it('does not flag a conflict when editors or scopes are disjoint', () => {
    const richOnly: ActiveEditorInputRule = {
      moduleId: 'mod-a',
      id: 'r1',
      label: '富文本规则',
      input: '、',
      output: '/',
      scope: 'emptyBlock',
      editors: ['rich'],
    };
    const sourceOnly: ActiveEditorInputRule = {
      moduleId: 'mod-b',
      id: 'r2',
      label: '源码规则',
      input: '、',
      output: '\\',
      scope: 'emptyBlock',
      editors: ['source'],
    };
    const digitsLineStart: ActiveEditorInputRule = {
      moduleId: 'mod-c',
      id: 'r3',
      label: '数字句号',
      input: '。 ',
      output: '. ',
      scope: 'lineStart',
      linePrefix: 'digits',
    };
    const plainLineStart: ActiveEditorInputRule = {
      moduleId: 'mod-d',
      id: 'r4',
      label: '行首句号',
      input: '。 ',
      output: '- ',
      scope: 'lineStart',
    };

    const resolved = resolveEditorInputRules([richOnly, sourceOnly, digitsLineStart, plainLineStart]);
    expect(resolved.conflicts).toEqual([]);
    expect(resolved.active).toHaveLength(4);
  });

  it('executes migrated Chinese input rules and custom declarative rules without regexes', () => {
    const defaultRules = chinesePreferencesToInputRules();
    expect(hasSlashInputRule(defaultRules, 'rich')).toBe(true);
    expect(hasSlashInputRule(defaultRules, 'source')).toBe(false);
    expect(hasSlashInputRule([], 'rich')).toBe(false);

    for (const mode of ['rich', 'source'] as const) {
      expect(matchInputRuleEdit('》', ' ', defaultRules, mode)).toEqual({ deleteBefore: 1, insert: '> ' });
      expect(matchInputRuleEdit('1。', '　', defaultRules, mode)).toEqual({ deleteBefore: 1, insert: '. ' });
      expect(matchInputRuleEdit('', '···', defaultRules, mode)).toEqual({ deleteBefore: 0, insert: '```' });
      expect(matchInputRuleEdit('【', '【', defaultRules, mode)).toEqual({ deleteBefore: 1, insert: '[[' });
      expect(matchInputRuleEdit('[[页面】', '】', defaultRules, mode)).toEqual({ deleteBefore: 1, insert: ']]' });
      expect(matchInputRuleEdit('文字》', ' ', defaultRules, mode)).toBeNull();
    }
    expect(matchInputRuleEdit('', '、', defaultRules, 'rich')).toEqual({
      deleteBefore: 0,
      insert: '/',
      route: 'slash',
    });
    expect(matchInputRuleEdit('', '、', defaultRules, 'source')).toBeNull();

    // Custom agent-added rule with regex metacharacters treated strictly literally
    const literalRule: ActiveEditorInputRule = {
      moduleId: 'agent.custom',
      id: 'arrow',
      label: '右箭头',
      input: '->',
      output: '→',
      scope: 'anywhere',
    };
    const regexCharsRule: ActiveEditorInputRule = {
      moduleId: 'agent.custom',
      id: 'literal-dots',
      label: '字面量省略',
      input: '.*',
      output: '•',
      scope: 'anywhere',
    };
    expect(matchInputRuleEdit('-', '>', [literalRule], 'rich')).toEqual({ deleteBefore: 1, insert: '→' });
    expect(mapTextWithInputRules('ab.*', [regexCharsRule], 'rich')).toBe('ab•');
    expect(mapTextWithInputRules('abxy', [regexCharsRule], 'rich')).toBe('abxy');
  });
});
