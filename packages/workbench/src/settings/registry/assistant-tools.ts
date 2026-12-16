// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import {
  validateSettingValue,
  type AssistantProposal,
  type AssistantRequest,
} from '@tano.page/protocol';
import { uiSearchText } from '../../i18n/i18n';
import type { SettingsService, SettingWriteTarget } from './types';

export const SETTINGS_EXTENSION_NAMESPACE = 'tano.settings';
export const SETTINGS_SET_ACTION = 'settings_set';
export const SETTINGS_TOOL_NAMES = new Set(['settings_search', 'settings_set']);

const FORBIDDEN_ASSISTANT_KEYS = new Set(['general.developerMode']);

const activeSettingsServices = new WeakMap<Pinia, SettingsService>();

export function registerWorkbenchSettingsService(
  pinia: Pinia,
  service: SettingsService,
): () => void {
  activeSettingsServices.set(pinia, service);
  return () => {
    if (activeSettingsServices.get(pinia) === service) {
      activeSettingsServices.delete(pinia);
    }
  };
}

export function resolveWorkbenchSettingsService(
  pinia = getActivePinia(),
): SettingsService | undefined {
  return pinia ? activeSettingsServices.get(pinia) : undefined;
}

export function buildSettingsAssistantTools(): NonNullable<AssistantRequest['tools']> {
  return [
    {
      type: 'function',
      function: {
        name: 'settings_search',
        description:
          '搜索当前工作台与已安装模块的声明式设置项，返回 key、名称、作用域、可选值与当前有效值（不返回 custom 项的值）。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['query'],
          properties: {
            query: { type: 'string', description: '搜索关键词（中文、英文或设置键名）' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'settings_set',
        description:
          '修改一个已声明的设置项。device / user 作用域直接执行；workspace 与 workspaceOverride 作用域生成写操作审批提案。禁止修改 general.developerMode 或未声明的设置键。',
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: ['key', 'value'],
          properties: {
            key: { type: 'string', description: '完整的设置键，如 editor.autoSave 或 calendar.panMode' },
            value: { description: '要设置的新值（须符合该设置项的类型与约束）' },
            target: {
              type: 'string',
              enum: ['device', 'user', 'workspace', 'workspaceOverride'],
              description: '可选写入层；省略时按设置项自身作用域写入',
            },
          },
        },
      },
    },
  ];
}

export type SettingsAssistantToolOutcome =
  | { kind: 'result'; data: unknown; attachments?: undefined }
  | { kind: 'proposal'; proposal: AssistantProposal };

export async function executeSettingsAssistantTool(
  service: SettingsService,
  name: string,
  args: Record<string, unknown>,
  context: { workspaceId: string; runId: string; readOnly?: boolean },
): Promise<SettingsAssistantToolOutcome> {
  if (name === 'settings_search') {
    const query = typeof args.query === 'string' ? args.query.trim().toLocaleLowerCase() : '';
    const matches = service.registry
      .listDefinitions()
      .filter((def) => {
        if (def.deprecated) return false;
        if (!query) return true;
        const section = service.registry.getSection(def.section);
        const haystack = [
          def.key,
          uiSearchText(def.label),
          def.description ? uiSearchText(def.description) : '',
          def.keywords ?? '',
          section?.label ? uiSearchText(section.label) : '',
          section?.owner?.name ? uiSearchText(section.owner.name) : '',
        ]
          .join(' ')
          .toLocaleLowerCase();
        return haystack.includes(query);
      })
      .slice(0, 30)
      .map((def) => {
        const options = def.getOptions ? def.getOptions() : def.options;
        return {
          key: def.key,
          label: def.label,
          description: def.description,
          scope: def.scope,
          type: def.type,
          ...(def.workspaceOverridable ? { workspaceOverridable: true } : {}),
          ...(options?.length ? { options } : {}),
          // Never expose custom setting values per §6.5
          ...(def.type !== 'custom' ? { value: service.get(def.key) } : {}),
        };
      });
    return { kind: 'result', data: { matches } };
  }

  if (name === 'settings_set') {
    const key = typeof args.key === 'string' ? args.key.trim() : '';
    if (!key) throw new Error('settings_set 缺少有效的 key');
    if (FORBIDDEN_ASSISTANT_KEYS.has(key)) {
      throw new Error(`不允许通过助手修改受保护的设置项：${key}`);
    }
    const def = service.registry.getDefinition(key);
    if (!def || def.deprecated) {
      throw new Error(`未找到已声明的设置项：${key}`);
    }
    if (def.type === 'custom') {
      throw new Error(`设置项 ${key} 为自定义控件，不支持通过 settings_set 直接写入`);
    }

    const explicitTarget = args.target as SettingWriteTarget | undefined;
    const effectiveTarget: SettingWriteTarget = explicitTarget ?? def.scope;
    if (effectiveTarget === 'workspaceOverride' && (!def.workspaceOverridable || def.scope !== 'user')) {
      throw new Error(`设置项 ${key} 不支持 workspaceOverride`);
    }
    if (effectiveTarget !== 'workspaceOverride' && effectiveTarget !== def.scope) {
      throw new Error(`设置项 ${key} 作用域为 ${def.scope}，不能写入 ${effectiveTarget}`);
    }

    const schema = def.getOptions ? { ...def, options: def.getOptions() } : def;
    const validation = validateSettingValue(schema, args.value);
    if (!validation.ok) {
      throw new Error(validation.error);
    }

    // device / user writes execute directly; workspace & workspaceOverride require approval proposal
    if (effectiveTarget === 'device' || effectiveTarget === 'user') {
      const previous = service.get(key);
      await service.set(key, validation.value, effectiveTarget);
      return {
        kind: 'result',
        data: {
          key,
          target: effectiveTarget,
          previous,
          value: validation.value,
          applied: true,
        },
      };
    }

    if (context.readOnly) {
      throw new Error('当前处于只读模式，不能修改工作区或工作区覆盖设置');
    }

    const previous = service.get(key);
    const proposal: AssistantProposal = {
      id: crypto.randomUUID(),
      runId: context.runId,
      workspaceId: context.workspaceId,
      kind: 'extension',
      path: `settings://${key}`,
      base: JSON.stringify(previous ?? null),
      content: JSON.stringify(validation.value),
      reason: `将设置「${def.label}」(${key}, ${effectiveTarget}) 修改为 ${JSON.stringify(validation.value)}`,
      status: 'ready',
      extensionAction: {
        namespace: SETTINGS_EXTENSION_NAMESPACE,
        action: SETTINGS_SET_ACTION,
        label: `修改设置：${def.label}`,
        effect: 'write',
        payload: {
          key,
          value: validation.value,
          target: effectiveTarget,
        },
      },
    };
    return { kind: 'proposal', proposal };
  }

  throw new Error(`未知设置工具：${name}`);
}

export async function applySettingsProposal(
  service: SettingsService,
  payload: unknown,
): Promise<{ before: string; after: string; hash: string; fileId: string }> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('设置审批负载无效');
  }
  const { key, value, target } = payload as {
    key?: unknown;
    value?: unknown;
    target?: SettingWriteTarget;
  };
  if (typeof key !== 'string' || !key) throw new Error('设置审批缺少 key');
  if (FORBIDDEN_ASSISTANT_KEYS.has(key)) throw new Error(`不允许修改受保护设置：${key}`);
  const before = JSON.stringify(service.get(key) ?? null);
  await service.set(key, value, target);
  const after = JSON.stringify(service.get(key) ?? null);
  return { before, after, hash: '', fileId: '' };
}
