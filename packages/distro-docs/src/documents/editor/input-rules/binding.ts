// SPDX-License-Identifier: Apache-2.0
import type { CapabilityConfig, StageReport } from '@tano.page/kernel';
import {
  EDITOR_INPUT_RULES_CAPABILITY,
  parsePluginInputRules,
  pluginRecord,
  pluginText,
  type PluginInputRuleDefinition,
} from '@tano.page/protocol';

export interface ParsedEditorInputRulesConfig {
  moduleName?: string;
  rules: PluginInputRuleDefinition[];
}

export const EDITOR_INPUT_RULES_CONFIG_SCHEMA: CapabilityConfig = {
  type: 'object',
  additionalProperties: false,
  required: ['rules'],
  properties: {
    moduleName: { type: 'string', minLength: 1, maxLength: 80 },
    rules: {
      type: 'array',
      minItems: 1,
      maxItems: 64,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'input', 'output', 'scope'],
        properties: {
          id: { type: 'string', pattern: '^[a-z][a-z0-9.-]{0,79}$' },
          label: { type: 'string', minLength: 1, maxLength: 80 },
          input: { type: 'string', minLength: 1, maxLength: 8 },
          output: { type: 'string', minLength: 1, maxLength: 8 },
          scope: { type: 'string', enum: ['anywhere', 'lineStart', 'emptyBlock'] },
          editors: {
            type: 'array',
            minItems: 1,
            maxItems: 2,
            items: { type: 'string', enum: ['rich', 'source'] },
          },
          pairWith: { type: 'string', pattern: '^[a-z][a-z0-9.-]{0,79}$' },
          requireOpenPair: { type: 'boolean' },
          linePrefix: { type: 'string', enum: ['digits'] },
          displayInput: { type: 'string', minLength: 1, maxLength: 24 },
          displayOutput: { type: 'string', minLength: 1, maxLength: 24 },
          defaultEnabled: { type: 'boolean' },
          group: { type: 'string', minLength: 1, maxLength: 40 },
        },
      },
    },
  },
};

export function parseEditorInputRulesConfig(config: CapabilityConfig): ParsedEditorInputRulesConfig {
  if (!pluginRecord(config)) {
    throw new Error('editor.input-rules 能力配置必须是 JSON 对象');
  }
  const allowed = ['moduleName', 'rules'];
  for (const key of Object.keys(config)) {
    if (!allowed.includes(key)) {
      throw new Error(`editor.input-rules 配置包含不支持的字段：${key}`);
    }
  }
  let moduleName: string | undefined;
  if (config.moduleName !== undefined) {
    if (!pluginText(config.moduleName, 80)) {
      throw new Error('editor.input-rules 配置的 moduleName 无效');
    }
    moduleName = config.moduleName;
  }
  const rules = parsePluginInputRules(config.rules);
  return {
    ...(moduleName ? { moduleName } : {}),
    rules,
  };
}

export function validateEditorInputRulesConfig(config: CapabilityConfig): StageReport {
  try {
    parseEditorInputRulesConfig(config);
    return { errors: [], warnings: [] };
  } catch (error) {
    return {
      errors: [
        {
          code: 'invalid_input_rules',
          location: EDITOR_INPUT_RULES_CAPABILITY,
          message: error instanceof Error ? error.message : String(error),
        },
      ],
      warnings: [],
    };
  }
}

export function describeEditorInputRulesConfig(config: CapabilityConfig): readonly string[] {
  const count = pluginRecord(config) && Array.isArray(config.rules) ? config.rules.length : 0;
  return [`注册 ${count} 条编辑器输入规则（纯声明式数据，由编辑器同步执行）`];
}
