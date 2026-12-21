// SPDX-License-Identifier: Apache-2.0
import type { CapabilityConfig, ModuleManifest, SandboxedModulePackage, StageReport } from '@tano.page/kernel';
import { CalendarDays, ChartNoAxesColumn, Clock, FileText, LayoutDashboard, ListTodo, Sparkles, Timer } from 'lucide-vue-next';

export const sandboxViewsCapability = 'workbench.views';
export const sandboxCommandsCapability = 'workbench.commands';
export const sandboxWorkbenchCapabilities = [sandboxViewsCapability, sandboxCommandsCapability, 'workbench.collections'] as const;
export const viewIcons = { CalendarDays, ChartNoAxesColumn, Clock, FileText, LayoutDashboard, ListTodo, Sparkles, Timer };
const maxId = 48;
const maxLabel = 80;
const maxCommands = 8;
const idPattern = '^[a-z][a-z0-9-]*$';
const validId = new RegExp(idPattern);
const idSchema = { type: 'string', pattern: idPattern, maxLength: maxId };
const labelSchema = { type: 'string', minLength: 1, maxLength: maxLabel };

function entriesSchema(key: string, maxItems: number, properties: Record<string, CapabilityConfig>, required: string[]) {
  return {
    type: 'object', additionalProperties: false, required: [key],
    properties: {
      [key]: {
        type: 'array', maxItems,
        items: { type: 'object', additionalProperties: false, properties, required },
      },
    },
  } satisfies CapabilityConfig;
}

export const viewConfigSchema = entriesSchema('views', 1, {
  home: { type: 'boolean' },
  id: idSchema, label: labelSchema, icon: { type: 'string', enum: Object.keys(viewIcons) },
}, ['id', 'label']);
export const commandConfigSchema = entriesSchema('commands', maxCommands, {
  id: idSchema, title: labelSchema,
}, ['id', 'title']);

export interface SandboxView {
  home?: boolean;
  id: string;
  label: string;
  icon?: keyof typeof viewIcons;
}

interface SandboxCommand {
  id: string;
  title: string;
}

function record(input: CapabilityConfig, allowed: readonly string[]) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('配置必须是 JSON 对象。');
  const result = input as Record<string, CapabilityConfig>;
  if (Object.keys(result).some(key => !allowed.includes(key))) throw new Error('配置含有未支持的字段。');
  return result;
}

function items(input: CapabilityConfig, key: string, limit: number) {
  const value = record(input, [key])[key];
  if (!Array.isArray(value) || value.length > limit) {
    throw new Error(`${key} 必须是数组，且最多包含 ${limit} 项。`);
  }
  return value as readonly CapabilityConfig[];
}

function readId(value: CapabilityConfig | undefined) {
  if (typeof value !== 'string' || value.length > maxId || !validId.test(value)) {
    throw new Error(`标识须以小写字母开头，仅使用小写字母、数字和短横线，最多 ${maxId} 字符。`);
  }
  return value;
}

function readLabel(value: CapabilityConfig | undefined) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLabel || /\p{Cc}/u.test(value)) {
    throw new Error(`名称须为 1 到 ${maxLabel} 字符的单行纯文本。`);
  }
  return value.trim();
}

export function readView(config: CapabilityConfig, manifest: ModuleManifest): SandboxView | undefined {
  if (manifest.surfaces?.includes('root')) throw new Error('添加工作台标签页时不能同时申请接管窗口。');
  const first = items(config, 'views', 1)[0];
  if (first === undefined) return undefined;
  const entry = record(first, ['id', 'label', 'icon', 'home']);
  if (entry.home !== undefined && typeof entry.home !== 'boolean') throw new Error('首页标记须为布尔值。');
  const { icon } = entry;
  if (icon !== undefined && (typeof icon !== 'string' || !Object.hasOwn(viewIcons, icon))) {
    throw new Error('图标必须是能力说明中列出的 lucide 图标名称。');
  }
  return { id: readId(entry.id), label: readLabel(entry.label), ...(entry.home === true && { home: true }), ...(typeof icon === 'string' && { icon: icon as keyof typeof viewIcons }) };
}

export function readCommands(config: CapabilityConfig): SandboxCommand[] {
  const commands = items(config, 'commands', maxCommands).map(value => {
    const { id, title } = record(value, ['id', 'title']);
    return { id: readId(id), title: readLabel(title) };
  });
  if (new Set(commands.map(({ id }) => id)).size !== commands.length) throw new Error('命令标识不能重复。');
  return commands;
}

export function validateWorkbenchConfig(name: string, validate: () => unknown): StageReport {
  try { validate(); return { errors: [], warnings: [] }; }
  catch (error) {
    return { errors: [{ code: 'workbench_config', location: name, message: String(error instanceof Error ? error.message : error) }], warnings: [] };
  }
}

export function sandboxViewId(moduleId: string, viewId: string) {
  const escape = (id: string) => id.replaceAll('-', '-h').replaceAll('.', '-d');
  return `view:sandbox-${escape(moduleId)}-v-${escape(viewId)}`;
}

export function hasSandboxView(pkg: SandboxedModulePackage) {
  const config = pkg.manifest.requires?.find(({ name }) => name === sandboxViewsCapability)?.config;
  const views: unknown = config && typeof config === 'object' && 'views' in config && config.views;
  return Array.isArray(views) && views.length > 0;
}
