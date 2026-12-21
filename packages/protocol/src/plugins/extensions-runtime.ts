// SPDX-License-Identifier: Apache-2.0
import {
  pluginAttachmentWriteExtensions,
  pluginAttachmentWriteLimit,
  type PluginAiCompleteRequest,
  type PluginAiStructuredRequest,
  type PluginEditorDecoration,
  type PluginEditorDecorationTone,
  type PluginFrontmatterPatch,
  type PluginJson,
  type PluginStatusBarAlign,
  type PluginStatusBarItem,
  type PluginStatusBarTone,
  type PluginUiConfirmOptions,
  type PluginUiPickItem,
  type PluginUiPickOptions,
  type PluginUiPromptOptions,
  type PluginUiToastOptions,
  type PluginUiTone,
} from './extensions-types';

export function pluginRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function keys(value: unknown, allowed: string[]) {
  if (!pluginRecord(value) || Object.keys(value).some(key => !allowed.includes(key)))
    throw new Error('插件数据包含不支持的字段');
}
export function pluginText(value: unknown, max = 200): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f]/.test(value);
}
export function pluginKey(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9.-]{0,79}$/.test(value);
}
export function canonicalPluginJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalPluginJson).join(',')}]`;
  if (pluginRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalPluginJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function parsePluginJson(value: unknown, limit = 128 * 1024): PluginJson {
  let nodes = 0;
  const visit = (item: unknown, depth: number): void => {
    if (++nodes > 10000 || depth > 24) throw new Error('插件消息过大或嵌套过深');
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) return;
    if (Array.isArray(item)) { item.forEach(child => visit(child, depth + 1)); return; }
    if (pluginRecord(item) && Object.getPrototypeOf(item) === Object.prototype) { Object.values(item).forEach(child => visit(child, depth + 1)); return; }
    throw new Error('插件消息必须为 JSON 数据');
  };
  visit(value, 0);
  const content = JSON.stringify(value);
  if (new TextEncoder().encode(content).length > limit) throw new Error('插件消息超过大小限制');
  return JSON.parse(content);
}

export type PluginViewNode = { type: 'text' | 'heading' | 'code'; text: string }
  | { type: 'button'; label: string; action: string }
  | { type: 'input'; label: string; key: string; value: string }
  | { type: 'table'; columns: string[]; rows: string[][] }
  | { type: 'stack'; children: PluginViewNode[] };
export function parsePluginView(value: unknown): PluginViewNode {
  let count = 0;
  const visit = (node: unknown, depth: number): PluginViewNode => {
    if (++count > 300 || depth > 8 || !pluginRecord(node)) throw new Error('插件视图过大或无效');
    if (node.type === 'stack') {
      if (!Array.isArray(node.children)) throw new Error('插件视图节点无效');
      return { type: 'stack', children: node.children.map(child => visit(child, depth + 1)) };
    }
    if (node.type === 'table') {
      if (!Array.isArray(node.columns) || node.columns.length > 20 || !Array.isArray(node.rows) || node.rows.length > 500 ||
        node.columns.some(cell => !pluginText(cell, 200)) || node.rows.some(row => !Array.isArray(row) || row.length !== (node.columns as unknown[]).length || row.some(cell => typeof cell !== 'string' || cell.length > 4000))) throw new Error('插件表格无效');
      return { type: 'table', columns: node.columns as string[], rows: node.rows as string[][] };
    }
    if (node.type === 'button' && pluginText(node.label, 80) && pluginKey(node.action)) return { type: 'button', label: node.label, action: node.action };
    if (node.type === 'input' && pluginText(node.label, 80) && pluginKey(node.key) && typeof node.value === 'string' && node.value.length <= 4000) return { type: 'input', label: node.label, key: node.key, value: node.value };
    if (['text', 'heading', 'code'].includes(String(node.type)) && typeof node.text === 'string' && node.text.length <= 32000) return { type: node.type as 'text', text: node.text };
    throw new Error('插件视图节点无效');
  };
  if (JSON.stringify(value).length > 256 * 1024) throw new Error('插件视图过大');
  return visit(value, 0);
}

function pluginMultilineText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u0009\u000b-\u001f]/.test(value);
}

export function parsePluginStatusBarItem(value: unknown): PluginStatusBarItem {
  keys(value, ['id', 'text', 'tooltip', 'align', 'priority', 'tone', 'command']);
  const item = value as Record<string, unknown>;
  if (!pluginKey(item.id) || !pluginText(item.text, 60)) throw new Error('插件状态栏项 ID 或文本无效');
  if (item.tooltip !== undefined && !pluginText(item.tooltip, 200)) throw new Error('插件状态栏提示无效');
  if (item.align !== undefined && item.align !== 'left' && item.align !== 'right')
    throw new Error('插件状态栏对齐方式无效');
  if (
    item.priority !== undefined &&
    (typeof item.priority !== 'number' || !Number.isInteger(item.priority) || item.priority < -1000 || item.priority > 1000)
  )
    throw new Error('插件状态栏优先级必须为 -1000 至 1000 的整数');
  if (item.tone !== undefined && !['default', 'accent', 'warning', 'danger'].includes(String(item.tone)))
    throw new Error('插件状态栏样式类型无效');
  if (item.command !== undefined && !pluginKey(item.command)) throw new Error('插件状态栏命令标识无效');
  return {
    id: item.id,
    text: item.text,
    ...(item.tooltip !== undefined ? { tooltip: item.tooltip } : {}),
    align: (item.align as PluginStatusBarAlign | undefined) ?? 'right',
    priority: (item.priority as number | undefined) ?? 0,
    tone: (item.tone as PluginStatusBarTone | undefined) ?? 'default',
    ...(item.command !== undefined ? { command: item.command } : {}),
  };
}

export function parsePluginUiPickOptions(value: unknown): PluginUiPickOptions {
  keys(value, ['title', 'placeholder', 'items']);
  const opts = value as Record<string, unknown>;
  if (!pluginText(opts.title, 120)) throw new Error('选择框标题无效');
  if (opts.placeholder !== undefined && !pluginText(opts.placeholder, 120)) throw new Error('选择框占位提示无效');
  if (!Array.isArray(opts.items) || !opts.items.length || opts.items.length > 200)
    throw new Error('选择框必须提供 1 至 200 个选项');
  const seen = new Set<string>();
  const items = opts.items.map((raw: unknown): PluginUiPickItem => {
    keys(raw, ['id', 'label', 'description', 'detail']);
    const entry = raw as Record<string, unknown>;
    if (!pluginText(entry.id, 120) || seen.has(entry.id) || !pluginText(entry.label, 120))
      throw new Error('选择框选项 ID 重复或名称无效');
    seen.add(entry.id);
    if (entry.description !== undefined && !pluginText(entry.description, 160)) throw new Error('选择框选项摘要无效');
    if (entry.detail !== undefined && !pluginText(entry.detail, 240)) throw new Error('选择框选项详情无效');
    return {
      id: entry.id,
      label: entry.label,
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
    };
  });
  return {
    title: opts.title,
    ...(opts.placeholder !== undefined ? { placeholder: opts.placeholder } : {}),
    items,
  };
}

export function parsePluginUiPromptOptions(value: unknown): PluginUiPromptOptions {
  keys(value, ['title', 'message', 'placeholder', 'defaultValue', 'confirmLabel']);
  const opts = value as Record<string, unknown>;
  if (!pluginText(opts.title, 120)) throw new Error('输入框标题无效');
  if (opts.message !== undefined && !pluginMultilineText(opts.message, 500)) throw new Error('输入框说明无效');
  if (opts.placeholder !== undefined && !pluginText(opts.placeholder, 120)) throw new Error('输入框占位提示无效');
  if (opts.defaultValue !== undefined && (typeof opts.defaultValue !== 'string' || opts.defaultValue.length > 2000 || /[\u0000-\u001f]/.test(opts.defaultValue)))
    throw new Error('输入框默认值无效');
  if (opts.confirmLabel !== undefined && !pluginText(opts.confirmLabel, 40)) throw new Error('输入框确认按钮文案无效');
  return {
    title: opts.title,
    ...(opts.message !== undefined ? { message: opts.message } : {}),
    ...(opts.placeholder !== undefined ? { placeholder: opts.placeholder } : {}),
    ...(opts.defaultValue !== undefined ? { defaultValue: opts.defaultValue } : {}),
    ...(opts.confirmLabel !== undefined ? { confirmLabel: opts.confirmLabel } : {}),
  };
}

export function parsePluginUiConfirmOptions(value: unknown): PluginUiConfirmOptions {
  keys(value, ['title', 'message', 'confirmLabel', 'cancelLabel', 'danger']);
  const opts = value as Record<string, unknown>;
  if (!pluginText(opts.title, 120)) throw new Error('确认框标题无效');
  if (opts.message !== undefined && !pluginMultilineText(opts.message, 500)) throw new Error('确认框说明无效');
  if (opts.confirmLabel !== undefined && !pluginText(opts.confirmLabel, 40)) throw new Error('确认框确认按钮文案无效');
  if (opts.cancelLabel !== undefined && !pluginText(opts.cancelLabel, 40)) throw new Error('确认框取消按钮文案无效');
  if (opts.danger !== undefined && typeof opts.danger !== 'boolean') throw new Error('确认框危险标记无效');
  return {
    title: opts.title,
    ...(opts.message !== undefined ? { message: opts.message } : {}),
    ...(opts.confirmLabel !== undefined ? { confirmLabel: opts.confirmLabel } : {}),
    ...(opts.cancelLabel !== undefined ? { cancelLabel: opts.cancelLabel } : {}),
    ...(opts.danger !== undefined ? { danger: opts.danger } : {}),
  };
}

export function parsePluginUiToastOptions(value: unknown): PluginUiToastOptions {
  keys(value, ['message', 'tone']);
  const opts = value as Record<string, unknown>;
  if (!pluginText(opts.message, 300)) throw new Error('提示消息无效');
  if (opts.tone !== undefined && !['info', 'success', 'warning', 'error'].includes(String(opts.tone)))
    throw new Error('提示消息类型无效');
  return {
    message: opts.message,
    tone: (opts.tone as PluginUiTone | undefined) ?? 'info',
  };
}

export function parsePluginFrontmatterPatch(value: unknown): PluginFrontmatterPatch {
  keys(value, ['set', 'remove']);
  const patch = value as Record<string, unknown>;
  let set: Record<string, PluginJson> | undefined;
  let remove: string[] | undefined;
  if (patch.set !== undefined) {
    if (!pluginRecord(patch.set)) throw new Error('frontmatter.set 必须为键值对对象');
    const entries = Object.entries(patch.set);
    if (entries.length > 50) throw new Error('单次最多更新 50 个文档属性');
    const normalized: Record<string, PluginJson> = {};
    for (const [key, raw] of entries) {
      const trimmed = key.trim();
      if (!trimmed || trimmed !== key || !pluginText(trimmed, 100))
        throw new Error(`文档属性名无效：${key}`);
      normalized[trimmed] = parsePluginJson(raw, 16 * 1024);
    }
    if (entries.length) set = normalized;
  }
  if (patch.remove !== undefined) {
    if (!Array.isArray(patch.remove) || patch.remove.length > 50)
      throw new Error('frontmatter.remove 必须为不超过 50 项的属性名数组');
    const seen = new Set<string>();
    const list: string[] = [];
    for (const item of patch.remove) {
      if (typeof item !== 'string' || !item.trim() || item.trim() !== item || !pluginText(item, 100) || seen.has(item))
        throw new Error('frontmatter.remove 包含无效或重复的属性名');
      seen.add(item);
      list.push(item);
    }
    if (list.length) remove = list;
  }
  if (!set && !remove) throw new Error('frontmatter 更新必须指定 set 或 remove');
  return { ...(set ? { set } : {}), ...(remove ? { remove } : {}) };
}

export function parsePluginEditorDecorations(value: unknown): PluginEditorDecoration[] {
  if (!Array.isArray(value) || value.length > 200) throw new Error('插件编辑器装饰数量不能超过 200 项');
  return value.map((raw: unknown): PluginEditorDecoration => {
    keys(raw, ['id', 'from', 'to', 'tone', 'badge', 'tooltip', 'command']);
    const item = raw as Record<string, unknown>;
    if (item.id !== undefined && !pluginKey(item.id)) throw new Error('插件装饰 ID 无效');
    if (
      typeof item.from !== 'number' ||
      typeof item.to !== 'number' ||
      !Number.isSafeInteger(item.from) ||
      !Number.isSafeInteger(item.to) ||
      item.from < 0 ||
      item.to < item.from
    )
      throw new Error('插件装饰偏移范围无效');
    if (item.tone !== undefined && !['info', 'accent', 'warning', 'danger', 'muted'].includes(String(item.tone)))
      throw new Error('插件装饰样式类型无效');
    if (item.badge !== undefined && !pluginText(item.badge, 48)) throw new Error('插件装饰徽章文本无效');
    if (item.tooltip !== undefined && !pluginText(item.tooltip, 200)) throw new Error('插件装饰提示文本无效');
    if (item.command !== undefined && !pluginKey(item.command)) throw new Error('插件装饰命令标识无效');
    if (item.to === item.from && item.badge === undefined)
      throw new Error('空范围装饰必须提供 badge 文本');
    return {
      ...(item.id !== undefined ? { id: item.id } : {}),
      from: item.from,
      to: item.to,
      tone: (item.tone as PluginEditorDecorationTone | undefined) ?? 'accent',
      ...(item.badge !== undefined ? { badge: item.badge } : {}),
      ...(item.tooltip !== undefined ? { tooltip: item.tooltip } : {}),
      ...(item.command !== undefined ? { command: item.command } : {}),
    };
  });
}

export function parsePluginPathScopes(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 20) throw new Error('插件目录权限范围最多支持 20 项');
  if (!value.length) return undefined;
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string' || !pluginText(raw, 200)) throw new Error('插件目录权限路径无效');
    const trimmed = raw.trim().replace(/\/+$/, '');
    if (
      !trimmed ||
      trimmed.startsWith('/') ||
      trimmed.includes('\\') ||
      trimmed.includes('//') ||
      trimmed.split('/').some(seg => !seg || seg === '.' || seg === '..' || seg === '.tano')
    )
      throw new Error(`插件目录权限路径不合法：${raw}`);
    const scope = `${trimmed}/`;
    if (!seen.has(scope)) {
      seen.add(scope);
      normalized.push(scope);
    }
  }
  return normalized.length ? normalized : undefined;
}

export function matchesPluginPathScopes(path: string, scopes?: readonly string[]): boolean {
  if (!scopes?.length) return true;
  const normalized = path.replaceAll('\\', '/').replace(/^\/+/, '');
  return scopes.some(scope => normalized.startsWith(scope));
}

export function parsePluginAttachmentWrite(value: unknown): {
  name: string;
  bytes: Uint8Array;
  documentPath: string;
  mimeType: string;
  image: boolean;
} {
  keys(value, ['name', 'contentBase64', 'documentPath', 'mimeType']);
  const input = value as Record<string, unknown>;
  if (!pluginText(input.name, 160) || /[\\/]/.test(input.name) || input.name === '.' || input.name === '..')
    throw new Error('附件文件名无效');
  const lower = input.name.toLowerCase();
  const ext = pluginAttachmentWriteExtensions.find(suffix => lower.length > suffix.length && lower.endsWith(suffix));
  if (!ext) throw new Error('不支持写入此类型的附件文件');
  if (typeof input.contentBase64 !== 'string' || !input.contentBase64.length || input.contentBase64.length > 560 * 1024)
    throw new Error('附件内容无效或超过 400 KiB 写入上限');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(input.contentBase64) || input.contentBase64.length % 4 !== 0)
    throw new Error('附件 Base64 编码无效');
  let binary: string;
  try {
    binary = atob(input.contentBase64);
  } catch {
    throw new Error('附件 Base64 解码失败');
  }
  if (binary.length === 0 || binary.length > pluginAttachmentWriteLimit)
    throw new Error('附件内容不能为空且不能超过 400 KiB');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  let documentPath = '';
  if (input.documentPath !== undefined) {
    if (typeof input.documentPath !== 'string' || input.documentPath.length > 500 || /[\u0000-\u001f\\]/.test(input.documentPath))
      throw new Error('关联文档路径无效');
    if (input.documentPath.startsWith('/') || input.documentPath.split('/').some(seg => seg === '..' || seg === '.tano'))
      throw new Error('关联文档路径不合法');
    documentPath = input.documentPath;
  }
  const mimeType =
    input.mimeType !== undefined
      ? (() => {
          if (!pluginText(input.mimeType, 100) || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(input.mimeType))
            throw new Error('附件 MIME 类型无效');
          return input.mimeType;
        })()
      : 'application/octet-stream';
  const image = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext);
  return { name: input.name, bytes, documentPath, mimeType, image };
}

const allowedJsonSchemaTypes = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'null']);
function sanitizeJsonSchemaNode(value: unknown, depth = 0): Record<string, unknown> {
  if (depth > 4 || !pluginRecord(value)) throw new Error('JSON Schema 节点无效或嵌套过深');
  const node: Record<string, unknown> = {};
  const allowedKeys = [
    'type', 'description', 'enum', 'properties', 'required', 'additionalProperties',
    'items', 'minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems',
  ];
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) throw new Error(`JSON Schema 包含不支持的字段：${key}`);
  }
  if (value.type !== undefined) {
    if (typeof value.type === 'string') {
      if (!allowedJsonSchemaTypes.has(value.type)) throw new Error('JSON Schema 字段类型不受支持');
      node.type = value.type;
    } else if (Array.isArray(value.type) && value.type.length > 0 && value.type.length <= 2) {
      if (value.type.some(item => typeof item !== 'string' || !allowedJsonSchemaTypes.has(item)))
        throw new Error('JSON Schema 联合类型不受支持');
      node.type = [...value.type];
    } else {
      throw new Error('JSON Schema type 格式无效');
    }
  }
  if (value.description !== undefined) {
    if (!pluginText(value.description, 300)) throw new Error('JSON Schema 说明无效');
    node.description = value.description;
  }
  if (value.enum !== undefined) {
    if (!Array.isArray(value.enum) || !value.enum.length || value.enum.length > 32)
      throw new Error('JSON Schema 枚举数量无效');
    if (value.enum.some(item => !['string', 'number', 'boolean'].includes(typeof item) && item !== null))
      throw new Error('JSON Schema 枚举项类型无效');
    node.enum = [...value.enum];
  }
  if (value.properties !== undefined) {
    if (!pluginRecord(value.properties)) throw new Error('JSON Schema properties 必须是对象');
    const entries = Object.entries(value.properties);
    if (entries.length > 20) throw new Error('JSON Schema 属性数量超过 20 个上限');
    const props: Record<string, unknown> = {};
    for (const [propKey, propSchema] of entries) {
      if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(propKey)) throw new Error('JSON Schema 属性键无效');
      props[propKey] = sanitizeJsonSchemaNode(propSchema, depth + 1);
    }
    node.properties = props;
  }
  if (value.required !== undefined) {
    const props = (node.properties as Record<string, unknown> | undefined) ?? {};
    if (
      !Array.isArray(value.required) ||
      value.required.length > 20 ||
      value.required.some(item => typeof item !== 'string' || !Object.prototype.hasOwnProperty.call(props, item)) ||
      new Set(value.required).size !== value.required.length
    )
      throw new Error('JSON Schema required 必须引用已声明的 properties');
    node.required = [...value.required];
  }
  if (value.additionalProperties !== undefined) {
    if (typeof value.additionalProperties !== 'boolean') throw new Error('JSON Schema additionalProperties 必须为布尔值');
    node.additionalProperties = value.additionalProperties;
  }
  if (value.items !== undefined) {
    node.items = sanitizeJsonSchemaNode(value.items, depth + 1);
  }
  for (const bound of ['minLength', 'maxLength', 'minimum', 'maximum', 'minItems', 'maxItems'] as const) {
    if (value[bound] !== undefined) {
      if (typeof value[bound] !== 'number' || !Number.isFinite(value[bound]))
        throw new Error(`JSON Schema ${bound} 必须为有效数字`);
      node[bound] = value[bound];
    }
  }
  return node;
}

export function parsePluginJsonSchemaObject(value: unknown): Record<string, unknown> {
  const schema = sanitizeJsonSchemaNode(value, 0);
  if (schema.type !== 'object' || !pluginRecord(schema.properties))
    throw new Error('JSON Schema 顶层必须为 type: "object" 且声明 properties');
  if (schema.additionalProperties === undefined) schema.additionalProperties = false;
  if (JSON.stringify(schema).length > 8192) throw new Error('JSON Schema 大小不能超过 8 KiB');
  return schema;
}

function matchesSchemaType(value: unknown, expected: string): boolean {
  if (expected === 'null') return value === null;
  if (expected === 'array') return Array.isArray(value);
  if (expected === 'object') return pluginRecord(value);
  if (expected === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (expected === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === expected;
}

export function validateAgainstPluginJsonSchema(data: unknown, schema: Record<string, unknown>, path = '$'): void {
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? (schema.type as string[]) : [String(schema.type)];
    if (!allowed.some(type => matchesSchemaType(data, type)))
      throw new Error(`结构化输出字段 ${path} 类型不匹配，期望 ${allowed.join(' | ')}`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(data))
    throw new Error(`结构化输出字段 ${path} 不在允许的枚举范围内`);
  if (pluginRecord(data) && pluginRecord(schema.properties)) {
    const props = schema.properties as Record<string, Record<string, unknown>>;
    if (Array.isArray(schema.required)) {
      for (const req of schema.required) {
        if (typeof req === 'string' && !Object.prototype.hasOwnProperty.call(data, req))
          throw new Error(`结构化输出缺少必填字段 ${path}.${req}`);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(data)) {
        if (!Object.prototype.hasOwnProperty.call(props, key))
          throw new Error(`结构化输出包含未声明字段 ${path}.${key}`);
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(data, key)) {
        validateAgainstPluginJsonSchema(data[key], propSchema, `${path}.${key}`);
      }
    }
  }
  if (Array.isArray(data) && pluginRecord(schema.items)) {
    for (let i = 0; i < data.length; i++) {
      validateAgainstPluginJsonSchema(data[i], schema.items as Record<string, unknown>, `${path}[${i}]`);
    }
  }
}

export function parsePluginAiRequest(
  value: unknown,
  structured: false,
): PluginAiCompleteRequest;
export function parsePluginAiRequest(
  value: unknown,
  structured: true,
): PluginAiStructuredRequest;
export function parsePluginAiRequest(
  value: unknown,
  structured: boolean,
): PluginAiCompleteRequest | PluginAiStructuredRequest {
  keys(value, structured ? ['prompt', 'system', 'maxTokens', 'temperature', 'schema'] : ['prompt', 'system', 'maxTokens', 'temperature']);
  const input = value as Record<string, unknown>;
  if (typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 32_000)
    throw new Error('AI 请求 prompt 不能为空且不能超过 32000 字符');
  let system: string | undefined;
  if (input.system !== undefined) {
    if (typeof input.system !== 'string' || input.system.length > 4_000)
      throw new Error('AI 请求 system 提示不能超过 4000 字符');
    if (input.system.trim()) system = input.system;
  }
  let maxTokens: number | undefined;
  if (input.maxTokens !== undefined) {
    if (typeof input.maxTokens !== 'number' || !Number.isInteger(input.maxTokens) || input.maxTokens < 1 || input.maxTokens > 4096)
      throw new Error('AI 请求 maxTokens 必须为 1 至 4096 的整数');
    maxTokens = input.maxTokens;
  }
  let temperature: number | undefined;
  if (input.temperature !== undefined) {
    if (typeof input.temperature !== 'number' || !Number.isFinite(input.temperature) || input.temperature < 0 || input.temperature > 2)
      throw new Error('AI 请求 temperature 必须在 0 至 2 之间');
    temperature = input.temperature;
  }
  const base: PluginAiCompleteRequest = {
    prompt: input.prompt,
    ...(system !== undefined ? { system } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
  };
  if (!structured) return base;
  return {
    ...base,
    schema: parsePluginJsonSchemaObject(input.schema),
  };
}
