// SPDX-License-Identifier: Apache-2.0
import { parseSandboxPackage } from '@tano.page/kernel';
import { EDITOR_INPUT_RULES_CAPABILITY, parsePluginInputRules, type PluginInputRuleDefinition } from '@tano.page/protocol';
import manifestRaw from './manifest.json?raw';
import worker from './worker.js?raw';

export const CHINESE_INPUT_MODULE_ID = 'tano.editor.chinese-input' as const;
export const CHINESE_INPUT_MODULE_NAME = '中文输入优化' as const;

const parsedManifest = JSON.parse(manifestRaw);

export const factoryChineseInputModule = parseSandboxPackage(
  { manifest: parsedManifest, worker },
  'factory',
);

const rulesReq = (
  parsedManifest.requires as Array<{ name: string; config?: { rules?: unknown } }> | undefined
)?.find((req) => req.name === EDITOR_INPUT_RULES_CAPABILITY);

export const factoryChineseInputRules: readonly PluginInputRuleDefinition[] = Object.freeze(
  parsePluginInputRules(rulesReq?.config?.rules ?? []),
);
