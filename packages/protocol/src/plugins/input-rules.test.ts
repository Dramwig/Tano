// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  EDITOR_INPUT_RULES_CAPABILITY,
  parsePluginInputRules,
  parsePluginManifest,
  pluginInputRuleLimit,
  pluginManifestToKernelRequirements,
  summarizeTanoCapabilities,
  type ExecutablePluginManifest,
  type PluginInputRuleDefinition,
} from '../index';

function baseV2Manifest(extra: Record<string, unknown> = {}) {
  return {
    manifestVersion: 2,
    apiVersion: 1,
    id: 'sample-input-rules',
    name: '示例输入规则',
    version: '1.0.0',
    description: '测试输入规则清单校验',
    objectTypes: [],
    relationTypes: [],
    permissions: [],
    networkOrigins: [],
    nativeCommands: [],
    commands: [],
    views: [],
    ...extra,
  };
}

describe('Plugin V2 inputRules manifest validation', () => {
  it('accepts valid declarative input rules and maps them to optional editor.input-rules kernel requirement', () => {
    const rules: PluginInputRuleDefinition[] = [
      {
        id: 'quote-marker',
        label: '行首 》 识别为引用',
        input: '》 ',
        output: '> ',
        scope: 'lineStart',
        defaultEnabled: true,
        group: '语法快捷输入',
      },
      {
        id: 'ordered-marker',
        label: '行首 数字。 识别为有序列表',
        input: '。 ',
        output: '. ',
        scope: 'lineStart',
        linePrefix: 'digits',
        displayInput: '1。 ',
        displayOutput: '1. ',
        defaultEnabled: true,
        group: '语法快捷输入',
      },
      {
        id: 'wiki-link',
        label: '双链左右括号分别识别',
        input: '【【',
        output: '[[',
        scope: 'anywhere',
        defaultEnabled: true,
        group: '语法快捷输入',
      },
      {
        id: 'wiki-link-close',
        label: '双链右括号',
        input: '】】',
        output: ']]',
        scope: 'anywhere',
        pairWith: 'wiki-link',
        requireOpenPair: true,
        defaultEnabled: true,
        group: '语法快捷输入',
      },
      {
        id: 'slash-command',
        label: '空行 、 打开块菜单',
        input: '、',
        output: '/',
        scope: 'emptyBlock',
        editors: ['rich'],
        defaultEnabled: true,
        group: '语法快捷输入',
      },
    ];

    const manifest = parsePluginManifest(baseV2Manifest({ inputRules: rules })) as ExecutablePluginManifest;
    expect(manifest.inputRules).toEqual(rules);

    const { requires } = pluginManifestToKernelRequirements(manifest);
    const req = requires.find((entry) => entry.name === EDITOR_INPUT_RULES_CAPABILITY);
    expect(req).toEqual({
      name: 'editor.input-rules',
      optional: true,
      config: { rules },
    });
    expect(summarizeTanoCapabilities(requires)).toContain('注册 5 条编辑器输入规则（纯声明式数据）');
  });

  it('enforces the 64-rule limit per module', () => {
    const sixtyFour = Array.from({ length: pluginInputRuleLimit }, (_, index) => ({
      id: `rule-${index}`,
      label: `规则 ${index}`,
      input: `a${index}`,
      output: `b${index}`,
      scope: 'anywhere' as const,
    }));
    expect(parsePluginInputRules(sixtyFour)).toHaveLength(64);

    const sixtyFive = [
      ...sixtyFour,
      { id: 'rule-64', label: '规则 64', input: 'x', output: 'y', scope: 'anywhere' as const },
    ];
    expect(() => parsePluginInputRules(sixtyFive)).toThrow(/64/);
    expect(() => parsePluginInputRules([])).toThrow(/1 至 64/);
  });

  it('validates input/output length (1-8 chars), forbids newlines in output, and rejects regex/unknown fields', () => {
    const valid = { id: 'arrow', label: '箭头', input: '->', output: '→', scope: 'anywhere' as const };
    expect(parsePluginInputRules([valid])).toEqual([valid]);

    // 8 chars OK
    expect(
      parsePluginInputRules([{ ...valid, input: '12345678', output: 'abcdefgh' }]),
    ).toHaveLength(1);

    // 0 or 9 chars rejected
    expect(() => parsePluginInputRules([{ ...valid, input: '' }])).toThrow(/1 至 8/);
    expect(() => parsePluginInputRules([{ ...valid, input: '123456789' }])).toThrow(/1 至 8/);
    expect(() => parsePluginInputRules([{ ...valid, output: '' }])).toThrow(/1 至 8/);
    expect(() => parsePluginInputRules([{ ...valid, output: '123456789' }])).toThrow(/1 至 8/);

    // Newlines forbidden
    expect(() => parsePluginInputRules([{ ...valid, output: 'a\nb' }])).toThrow(/不含换行/);
    expect(() => parsePluginInputRules([{ ...valid, output: 'a\rb' }])).toThrow(/不含换行/);
    expect(() => parsePluginInputRules([{ ...valid, input: 'a\nb' }])).toThrow(/不含控制字符或换行/);

    // Regex or extra fields rejected
    expect(() => parsePluginInputRules([{ ...valid, regex: true }])).toThrow(/不支持的字段/);
    expect(() => parsePluginInputRules([{ ...valid, pattern: '/foo/' }])).toThrow(/不支持的字段/);
  });

  it('validates scope, editors, pairWith, requireOpenPair, linePrefix, and duplicate ids', () => {
    const valid = { id: 'comma', label: '逗号', input: '，', output: ',', scope: 'anywhere' as const };

    expect(() => parsePluginInputRules([{ ...valid, scope: 'selection' }])).toThrow(/scope/);
    expect(() => parsePluginInputRules([{ ...valid, editors: [] }])).toThrow(/editors/);
    expect(() => parsePluginInputRules([{ ...valid, editors: ['rich', 'rich'] }])).toThrow(/editors/);
    expect(() => parsePluginInputRules([{ ...valid, editors: ['plain'] }])).toThrow(/editors/);
    expect(() => parsePluginInputRules([{ ...valid, pairWith: 'comma' }])).toThrow(/pairWith/);
    expect(() => parsePluginInputRules([{ ...valid, pairWith: 'missing-rule' }])).toThrow(/pairWith/);
    expect(() => parsePluginInputRules([{ ...valid, requireOpenPair: true }])).toThrow(/requireOpenPair/);
    expect(() => parsePluginInputRules([{ ...valid, linePrefix: 'digits' }])).toThrow(/lineStart/);
    expect(() =>
      parsePluginInputRules([valid, { ...valid, input: '。', output: '.' }]),
    ).toThrow(/ID 重复/);
  });

  it('keeps packages/protocol/manifest.schema.json aligned with inputRules', () => {
    const schema = JSON.parse(
      readFileSync(resolve('packages/protocol/manifest.schema.json'), 'utf8'),
    );
    const inputRuleDef = schema.$defs.inputRuleDefinition;
    expect(inputRuleDef).toBeDefined();
    expect(inputRuleDef.additionalProperties).toBe(false);
    expect(inputRuleDef.required).toEqual(['id', 'label', 'input', 'output', 'scope']);
    expect(inputRuleDef.properties.input.maxLength).toBe(8);
    expect(inputRuleDef.properties.output.maxLength).toBe(8);
    expect(schema.$defs.executableManifest.properties.inputRules.maxItems).toBe(64);
  });
});
