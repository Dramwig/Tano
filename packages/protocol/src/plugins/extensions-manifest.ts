// SPDX-License-Identifier: Apache-2.0
import { parseFileIconTheme, type FileIconThemeRef } from '../appearance';
import { parseObjectPlugin, type ObjectPluginManifest } from './plugins';
import { validateActivationHints } from '../modules/distro';
import {
  SETTING_COLOR_PATTERN,
  SETTING_SCOPES,
  SETTING_STRING_LIST_ITEM_MAX_LENGTH,
  SETTING_STRING_LIST_MAX_ITEMS,
  type SettingEnabledWhen,
  type SettingScope,
} from '../settings';
import {
  pluginAssistantContextMaxBytes,
  pluginInputRuleEditors,
  pluginInputRuleLimit,
  pluginInputRuleLinePrefixes,
  pluginInputRuleScopes,
  pluginPermissions,
  pluginViewLocations,
  type ExecutablePluginManifest,
  type PluginActivationEvent,
  type PluginAssistantContextProviderDefinition,
  type PluginAssistantSkillDefinition,
  type PluginAssistantToolDefinition,
  type PluginAssistantToolEffect,
  type PluginAssistantToolGroupDefinition,
  type PluginAutomationDefinition,
  type PluginCodeBlockRendererDefinition,
  type PluginCommandDefinition,
  type PluginFileHandlerDefinition,
  type PluginFileHandlerMode,
  type PluginInputRuleDefinition,
  type PluginInputRuleEditor,
  type PluginInputRuleLinePrefix,
  type PluginInputRuleScope,
  type PluginManifest,
  type PluginMemoryProviderDefinition,
  type PluginMenuLocation,
  type PluginPermission,
  type PluginServiceDefinition,
  type PluginServiceDependency,
  type PluginSettingField,
  type PluginSettingFieldType,
  type PluginSettingsSectionDefinition,
  type PluginSlashCommandDefinition,
  type PluginViewDefinition,
  type PluginViewLayout,
  type PluginViewLocation,
} from './extensions-types';
import {
  canonicalPluginJson,
  keys,
  parsePluginJson,
  parsePluginJsonSchemaObject,
  pluginKey,
  pluginRecord,
  pluginText,
} from './extensions-runtime';

export function parsePluginSettings(value: unknown): Record<string, unknown> {
  if (!pluginRecord(value)) throw new Error('插件设置必须是 JSON 对象');
  const serialized = JSON.stringify(value);
  if (serialized.length > 32 * 1024) throw new Error('插件设置不能超过 32 KB');
  return JSON.parse(serialized);
}
export function parsePluginInputRules(value: unknown): PluginInputRuleDefinition[] {
  if (!Array.isArray(value) || !value.length || value.length > pluginInputRuleLimit) {
    throw new Error(`插件输入规则必须为 1 至 ${pluginInputRuleLimit} 条`);
  }
  const seenIds = new Set<string>();
  const rules: PluginInputRuleDefinition[] = value.map((item: unknown): PluginInputRuleDefinition => {
    keys(item, [
      'id',
      'label',
      'input',
      'output',
      'scope',
      'editors',
      'pairWith',
      'requireOpenPair',
      'linePrefix',
      'displayInput',
      'displayOutput',
      'defaultEnabled',
      'group',
    ]);
    const row = item as Record<string, unknown>;
    if (!pluginKey(row.id) || seenIds.has(row.id)) {
      throw new Error('输入规则 ID 重复或无效');
    }
    if (!pluginText(row.label, 80)) {
      throw new Error('输入规则名称无效');
    }
    if (
      typeof row.input !== 'string' ||
      /[\r\n\u0000-\u001f\u007f]/.test(row.input) ||
      [...row.input].length < 1 ||
      [...row.input].length > 8
    ) {
      throw new Error('输入规则 input 必须为 1 至 8 个不含控制字符或换行的字符');
    }
    if (
      typeof row.output !== 'string' ||
      /[\r\n\u0000-\u001f\u007f]/.test(row.output) ||
      [...row.output].length < 1 ||
      [...row.output].length > 8
    ) {
      throw new Error('输入规则 output 必须为 1 至 8 个不含换行的字符');
    }
    if (typeof row.scope !== 'string' || !pluginInputRuleScopes.includes(row.scope as PluginInputRuleScope)) {
      throw new Error('输入规则 scope 无效');
    }
    let editors: PluginInputRuleEditor[] | undefined;
    if (row.editors !== undefined) {
      if (
        !Array.isArray(row.editors) ||
        !row.editors.length ||
        row.editors.length > pluginInputRuleEditors.length ||
        row.editors.some((ed) => typeof ed !== 'string' || !pluginInputRuleEditors.includes(ed as PluginInputRuleEditor)) ||
        new Set(row.editors).size !== row.editors.length
      ) {
        throw new Error('输入规则 editors 无效');
      }
      editors = [...(row.editors as PluginInputRuleEditor[])];
    }
    if (row.pairWith !== undefined && !pluginKey(row.pairWith)) {
      throw new Error('输入规则 pairWith 必须是有效的规则 ID');
    }
    if (row.requireOpenPair !== undefined && typeof row.requireOpenPair !== 'boolean') {
      throw new Error('输入规则 requireOpenPair 必须为布尔值');
    }
    if (row.requireOpenPair === true && row.pairWith === undefined) {
      throw new Error('输入规则启用 requireOpenPair 时必须指定 pairWith');
    }
    if (row.linePrefix !== undefined) {
      if (
        typeof row.linePrefix !== 'string' ||
        !pluginInputRuleLinePrefixes.includes(row.linePrefix as PluginInputRuleLinePrefix)
      ) {
        throw new Error('输入规则 linePrefix 无效');
      }
      if (row.scope !== 'lineStart') {
        throw new Error('输入规则 linePrefix 仅允许用于 lineStart 范围');
      }
    }
    if (row.displayInput !== undefined && !pluginText(row.displayInput, 24)) {
      throw new Error('输入规则 displayInput 无效');
    }
    if (row.displayOutput !== undefined && !pluginText(row.displayOutput, 24)) {
      throw new Error('输入规则 displayOutput 无效');
    }
    if (row.defaultEnabled !== undefined && typeof row.defaultEnabled !== 'boolean') {
      throw new Error('输入规则 defaultEnabled 必须为布尔值');
    }
    if (row.group !== undefined && !pluginText(row.group, 40)) {
      throw new Error('输入规则 group 无效');
    }
    seenIds.add(row.id);
    return {
      id: row.id,
      label: row.label,
      input: row.input,
      output: row.output,
      scope: row.scope as PluginInputRuleScope,
      ...(editors ? { editors } : {}),
      ...(typeof row.pairWith === 'string' ? { pairWith: row.pairWith } : {}),
      ...(row.requireOpenPair !== undefined ? { requireOpenPair: row.requireOpenPair } : {}),
      ...(typeof row.linePrefix === 'string' ? { linePrefix: row.linePrefix as PluginInputRuleLinePrefix } : {}),
      ...(typeof row.displayInput === 'string' ? { displayInput: row.displayInput } : {}),
      ...(typeof row.displayOutput === 'string' ? { displayOutput: row.displayOutput } : {}),
      ...(row.defaultEnabled !== undefined ? { defaultEnabled: row.defaultEnabled } : {}),
      ...(typeof row.group === 'string' ? { group: row.group } : {}),
    };
  });
  for (const rule of rules) {
    if (rule.pairWith !== undefined) {
      if (rule.pairWith === rule.id || !seenIds.has(rule.pairWith)) {
        throw new Error(`输入规则「${rule.id}」的 pairWith 必须引用同一模块中的其他规则 ID`);
      }
    }
  }
  return rules;
}
export function parsePluginManifest(value: unknown): PluginManifest {
  if (!pluginRecord(value)) throw new Error('插件清单无效');
  if (value.manifestVersion === 1) return parseObjectPlugin(JSON.stringify(value));
  keys(value, ['manifestVersion', 'apiVersion', 'id', 'name', 'version', 'description', 'objectTypes',
    'relationTypes', 'permissions', 'networkOrigins', 'nativeCommands', 'commands', 'slashCommands', 'inputRules', 'views',
    'codeBlockRenderers', 'fileHandlers', 'assistantToolGroups', 'assistantTools', 'assistantContextProviders', 'assistantSkills', 'memoryProvider', 'services', 'usesServices',
    'settingsSchema', 'settingsSections', 'activationEvents', 'activationHints', 'automations', 'appearance', 'engines', 'platforms',
    'icon', 'iconDark', 'iconBackground']);
  if (value.manifestVersion !== 2 || value.apiVersion !== 1) throw new Error('不支持此插件 API 版本');
  const base = parseObjectPlugin(JSON.stringify({ manifestVersion: 1, id: value.id, name: value.name,
    version: value.version, description: value.description, objectTypes: value.objectTypes ?? [], relationTypes: value.relationTypes ?? [],
    ...(value.appearance === undefined ? {} : { appearance: value.appearance }),
    ...(value.engines === undefined ? {} : { engines: value.engines }),
    ...(value.platforms === undefined ? {} : { platforms: value.platforms }),
    ...(value.icon === undefined ? {} : { icon: value.icon }),
    ...(value.iconDark === undefined ? {} : { iconDark: value.iconDark }),
    ...(value.iconBackground === undefined ? {} : { iconBackground: value.iconBackground }) }));
  const uniqueStrings = (input: unknown, check: (item: unknown) => boolean, limit = 50): string[] => {
    if (!Array.isArray(input) || input.length > limit || input.some(item => !check(item)) || new Set(input).size !== input.length)
      throw new Error('插件权限或扩展入口无效');
    return input as string[];
  };
  const permissions = uniqueStrings(value.permissions, item => pluginPermissions.includes(item as PluginPermission)) as PluginPermission[];
  const networkOrigins = uniqueStrings(value.networkOrigins ?? [], item => {
    if (!pluginText(item, 250)) return false;
    try { const url = new URL(item); return url.protocol === 'https:' && url.origin === item && !url.username && !url.password; } catch { return false; }
  });
  const nativeCommands = uniqueStrings(value.nativeCommands ?? [], pluginKey);
  if ((networkOrigins.length && !permissions.includes('network') && !permissions.includes('connections')) || (nativeCommands.length && !permissions.includes('native')))
    throw new Error('网络或本机能力必须声明权限');
  const contributions = (input: unknown, limit: number, kind: 'command' | 'view') => {
    if (!Array.isArray(input) || input.length > limit) throw new Error('插件入口数量无效');
    const ids = new Set<string>();
    return input.map(item => {
      keys(item, kind === 'command' ? ['id', 'label', 'shortcut', 'menus'] : ['id', 'label', 'location', 'layout', 'searchTerms']);
      if (!pluginKey(item.id) || !pluginText(item.label, 80) || ids.has(item.id)) throw new Error('插件入口重复或无效');
      ids.add(item.id);
      const entry: PluginCommandDefinition & PluginViewDefinition = { id: item.id, label: item.label };
      if (kind === 'command' && item.shortcut !== undefined) {
        if (typeof item.shortcut !== 'string' || !/^(?:(?:Mod|Alt|Shift)\+){0,3}(?:[A-Z0-9]|F(?:[1-9]|1\d|2[0-4]))$/.test(item.shortcut) ||
          (!item.shortcut.includes('Mod+') && !item.shortcut.includes('Alt+') && !/^F\d+$/.test(item.shortcut)) || item.shortcut.includes('Mod+Alt+')) throw new Error('插件快捷键无效');
        const modifiers = item.shortcut.split('+').slice(0, -1);
        if (new Set(modifiers).size !== modifiers.length || modifiers.join('+') !== ['Mod', 'Alt', 'Shift'].filter(key => modifiers.includes(key)).join('+')) throw new Error('插件快捷键修饰符顺序无效');
        entry.shortcut = item.shortcut;
      }
      if (kind === 'command' && item.menus !== undefined) entry.menus = uniqueStrings(item.menus, location => typeof location === 'string' && ['workspace', 'document', 'file'].includes(location), 3) as PluginMenuLocation[];
      if (kind === 'view' && item.location !== undefined) {
        if (typeof item.location !== 'string' || !pluginViewLocations.includes(item.location as PluginViewLocation)) throw new Error('插件视图位置无效');
        entry.location = item.location as PluginViewLocation;
      }
      if (kind === 'view' && item.layout !== undefined) {
        if (typeof item.layout !== 'string' || !['contained', 'fill'].includes(item.layout)) throw new Error('插件视图布局无效');
        if (item.layout === 'fill' && entry.location !== 'tab') throw new Error('只有标签页视图支持全高填充布局');
        entry.layout = item.layout as PluginViewLayout;
      }
      if (kind === 'view' && item.searchTerms !== undefined) {
        if (!pluginText(item.searchTerms, 200)) throw new Error('插件视图搜索词无效');
        entry.searchTerms = item.searchTerms;
      }
      return entry;
    });
  };
  const commands = contributions(value.commands ?? [], 50, 'command');
  let slashCommands: PluginSlashCommandDefinition[] | undefined;
  if (value.slashCommands !== undefined) {
    if (!Array.isArray(value.slashCommands) || !value.slashCommands.length || value.slashCommands.length > 20)
      throw new Error('插件斜杠命令数量无效');
    const seenSlash = new Set<string>();
    slashCommands = value.slashCommands.map((item: unknown): PluginSlashCommandDefinition => {
      keys(item, ['id', 'label', 'command', 'description', 'keywords']);
      const row = item as Record<string, unknown>;
      if (!pluginKey(row.id) || seenSlash.has(row.id) || !pluginText(row.label, 80))
        throw new Error('插件斜杠命令 ID 重复或名称无效');
      if (typeof row.command !== 'string' || !commands.some(command => command.id === row.command))
        throw new Error('斜杠命令必须引用已声明的插件命令');
      if (row.description !== undefined && !pluginText(row.description, 120))
        throw new Error('插件斜杠命令说明无效');
      const keywords =
        row.keywords === undefined
          ? undefined
          : uniqueStrings(row.keywords, word => pluginText(word, 40), 10);
      seenSlash.add(row.id);
      return {
        id: row.id,
        label: row.label,
        command: row.command,
        ...(row.description !== undefined ? { description: row.description } : {}),
        ...(keywords?.length ? { keywords } : {}),
      };
    });
  }
  let inputRules: PluginInputRuleDefinition[] | undefined;
  if (value.inputRules !== undefined) {
    inputRules = parsePluginInputRules(value.inputRules);
  }
  const views = contributions(value.views ?? [], 10, 'view');
  let codeBlockRenderers: PluginCodeBlockRendererDefinition[] | undefined;
  if (value.codeBlockRenderers !== undefined) {
    if (!permissions.includes('ui')) throw new Error('代码块渲染器必须声明 ui 权限');
    if (!Array.isArray(value.codeBlockRenderers) || !value.codeBlockRenderers.length || value.codeBlockRenderers.length > 10)
      throw new Error('插件代码块渲染器数量无效');
    const seenLanguages = new Set<string>();
    const reservedLanguages = new Set(['mermaid']);
    codeBlockRenderers = value.codeBlockRenderers.map((item: unknown): PluginCodeBlockRendererDefinition => {
      keys(item, ['languages', 'view', 'label', 'height']);
      const row = item as Record<string, unknown>;
      if (typeof row.view !== 'string' || !views.some(view => view.id === row.view))
        throw new Error('代码块渲染器必须引用已声明的视图');
      if (!Array.isArray(row.languages) || !row.languages.length || row.languages.length > 8)
        throw new Error('代码块渲染器语言数量无效');
      const languages = uniqueStrings(
        row.languages,
        lang =>
          typeof lang === 'string' &&
          /^[a-z][a-z0-9-]{0,31}$/.test(lang) &&
          !reservedLanguages.has(lang) &&
          !seenLanguages.has(lang),
        8,
      );
      languages.forEach(lang => seenLanguages.add(lang));
      if (row.label !== undefined && !pluginText(row.label, 80)) throw new Error('代码块渲染器名称无效');
      if (
        row.height !== undefined &&
        (typeof row.height !== 'number' || !Number.isInteger(row.height) || row.height < 120 || row.height > 720)
      )
        throw new Error('代码块渲染器高度必须为 120 至 720 像素的整数');
      return {
        languages,
        view: row.view,
        ...(row.label !== undefined ? { label: row.label } : {}),
        ...(row.height !== undefined ? { height: row.height } : {}),
      };
    });
  }
  let fileHandlers: PluginFileHandlerDefinition[] | undefined;
  if (value.fileHandlers !== undefined) {
    if (!Array.isArray(value.fileHandlers) || !value.fileHandlers.length || value.fileHandlers.length > 10) throw new Error('插件文件打开器数量无效');
    const seenExtensions = new Set<string>();
    const reservedPreviewExtensions = new Set(['.md', '.markdown', '.tano']);
    fileHandlers = value.fileHandlers.map(item => {
      keys(item, ['extensions', 'mode', 'view', 'command']);
      if (item.mode !== 'preview' && item.mode !== 'editor') throw new Error('插件文件打开器模式无效');
      if (item.mode === 'editor' && !permissions.includes('documents.read')) throw new Error('Markdown 文件打开器必须声明 documents.read 权限');
      if (item.mode === 'preview' && !permissions.includes('attachments.read')) throw new Error('附件预览打开器必须声明 attachments.read 权限');
      if (typeof item.view !== 'string' || !views.some(view => view.id === item.view && view.location === 'tab')) throw new Error('文件打开器必须引用已声明的标签页视图');
      if (typeof item.command !== 'string' || !commands.some(command => command.id === item.command)) throw new Error('文件打开器必须引用已声明的命令');
      if (!Array.isArray(item.extensions) || !item.extensions.length || item.extensions.length > 16) throw new Error('文件打开器扩展名数量无效');
      const extensions = uniqueStrings(item.extensions, ext => {
        if (typeof ext !== 'string' || seenExtensions.has(ext)) return false;
        if (item.mode === 'editor') return /^\.[a-z0-9][a-z0-9-]{0,30}\.(?:md|markdown)$/.test(ext);
        return /^\.[a-z0-9][a-z0-9-]{0,15}$/.test(ext) && !reservedPreviewExtensions.has(ext);
      }, 16);
      extensions.forEach(ext => seenExtensions.add(ext));
      return { extensions, mode: item.mode as PluginFileHandlerMode, view: item.view, command: item.command };
    });
  }
  let settingsSections: PluginSettingsSectionDefinition[] | undefined;
  const declaredSectionIds = new Set<string>();
  if (value.settingsSections !== undefined) {
    if (!Array.isArray(value.settingsSections) || !value.settingsSections.length || value.settingsSections.length > 15)
      throw new Error('插件设置分组数量无效');
    settingsSections = value.settingsSections.map((item: unknown): PluginSettingsSectionDefinition => {
      keys(item, ['id', 'label', 'description', 'order']);
      const row = item as Record<string, unknown>;
      if (!pluginKey(row.id) || declaredSectionIds.has(row.id) || !pluginText(row.label, 80))
        throw new Error('插件设置分组 ID 重复或名称无效');
      if (row.description !== undefined && !pluginText(row.description, 200))
        throw new Error('插件设置分组说明无效');
      if (row.order !== undefined && (typeof row.order !== 'number' || !Number.isFinite(row.order)))
        throw new Error('插件设置分组排序无效');
      declaredSectionIds.add(row.id);
      return {
        id: row.id,
        label: row.label,
        ...(row.description !== undefined ? { description: row.description } : {}),
        ...(row.order !== undefined ? { order: row.order } : {}),
      };
    });
  }
  let settingsSchema: PluginSettingField[] | undefined;
  if (value.settingsSchema !== undefined) {
    if (!Array.isArray(value.settingsSchema) || !value.settingsSchema.length || value.settingsSchema.length > 30)
      throw new Error('插件设置表单定义数量无效');
    const fieldKeys = new Set<string>();
    const allowedFieldTypes = ['string', 'number', 'boolean', 'select', 'text', 'string-list', 'color'];
    settingsSchema = value.settingsSchema.map(item => {
      keys(item, [
        'key',
        'label',
        'description',
        'type',
        'default',
        'options',
        'min',
        'max',
        'step',
        'placeholder',
        'required',
        'scope',
        'section',
        'order',
        'keywords',
        'enabledWhen',
      ]);
      if (!pluginKey(item.key) || fieldKeys.has(item.key) || !pluginText(item.label, 80))
        throw new Error('插件设置字段键或名称无效');
      if (item.description !== undefined && !pluginText(item.description, 200))
        throw new Error('插件设置字段说明无效');
      if (item.required !== undefined && typeof item.required !== 'boolean')
        throw new Error('插件设置字段必填声明无效');
      if (item.scope !== undefined && !SETTING_SCOPES.includes(item.scope as SettingScope))
        throw new Error('插件设置字段作用域无效');
      if (item.section !== undefined && !pluginKey(item.section))
        throw new Error('插件设置字段分组 ID 无效');
      if (item.order !== undefined && (typeof item.order !== 'number' || !Number.isFinite(item.order)))
        throw new Error('插件设置字段排序无效');
      if (item.keywords !== undefined && !pluginText(item.keywords, 200))
        throw new Error('插件设置字段搜索词无效');
      if (item.placeholder !== undefined && !pluginText(item.placeholder, 120))
        throw new Error('插件设置字段占位提示无效');
      if (item.enabledWhen !== undefined) {
        keys(item.enabledWhen, ['key', 'equals']);
        const cond = item.enabledWhen as Record<string, unknown>;
        if (!pluginKey(cond.key) || !('equals' in cond))
          throw new Error('插件设置字段条件依赖无效');
      }
      if (!allowedFieldTypes.includes(String(item.type)))
        throw new Error('插件设置字段类型无效');
      const type = item.type as PluginSettingFieldType;
      const field: PluginSettingField = { key: item.key, label: item.label, type };
      if (item.description !== undefined) field.description = item.description;
      if (item.required !== undefined) field.required = item.required;
      if (item.scope !== undefined) field.scope = item.scope as SettingScope;
      if (item.section !== undefined) field.section = item.section;
      if (item.order !== undefined) field.order = item.order;
      if (item.keywords !== undefined) field.keywords = item.keywords;
      if (item.placeholder !== undefined) field.placeholder = item.placeholder;
      if (item.enabledWhen !== undefined) {
        const cond = item.enabledWhen as { key: string; equals: unknown };
        field.enabledWhen = { key: cond.key, equals: cond.equals };
      }
      if (type === 'select') {
        if (!Array.isArray(item.options) || !item.options.length || item.options.length > 30)
          throw new Error('下拉设置字段必须提供 1 至 30 个选项');
        const optionValues = new Set<string>();
        field.options = item.options.map((opt: unknown) => {
          keys(opt, ['value', 'label']);
          const option = opt as Record<string, unknown>;
          if (!pluginText(option.value, 100) || !pluginText(option.label, 80) || optionValues.has(option.value))
            throw new Error('下拉设置选项无效或重复');
          optionValues.add(option.value);
          return { value: option.value, label: option.label };
        });
        if (item.default !== undefined) {
          if (typeof item.default !== 'string' || !optionValues.has(item.default))
            throw new Error('下拉设置默认值必须在选项列表中');
          field.default = item.default;
        }
        if (item.min !== undefined || item.max !== undefined || item.step !== undefined)
          throw new Error('只有数字设置字段支持范围限制');
      } else {
        if (item.options !== undefined) throw new Error('只有下拉设置字段支持 options');
        if (type === 'number') {
          if (item.min !== undefined && (typeof item.min !== 'number' || !Number.isFinite(item.min)))
            throw new Error('数字设置最小值无效');
          if (item.max !== undefined && (typeof item.max !== 'number' || !Number.isFinite(item.max)))
            throw new Error('数字设置最大值无效');
          if (item.min !== undefined && item.max !== undefined && item.min > item.max)
            throw new Error('数字设置最小值不能大于最大值');
          if (item.step !== undefined && (typeof item.step !== 'number' || !Number.isFinite(item.step) || item.step <= 0))
            throw new Error('数字设置步长无效');
          if (item.min !== undefined) field.min = item.min;
          if (item.max !== undefined) field.max = item.max;
          if (item.step !== undefined) field.step = item.step;
          if (item.default !== undefined) {
            if (typeof item.default !== 'number' || !Number.isFinite(item.default))
              throw new Error('数字设置默认值无效');
            if ((field.min !== undefined && item.default < field.min) || (field.max !== undefined && item.default > field.max))
              throw new Error('数字设置默认值超出允许范围');
            field.default = item.default;
          }
        } else {
          if (item.min !== undefined || item.max !== undefined || item.step !== undefined)
            throw new Error('只有数字设置字段支持范围限制');
          if (item.default !== undefined) {
            if (type === 'string' && (typeof item.default !== 'string' || item.default.length > 2000))
              throw new Error('文本设置默认值无效');
            if (type === 'text' && (typeof item.default !== 'string' || item.default.length > 20000))
              throw new Error('多行文本设置默认值无效');
            if (type === 'boolean' && typeof item.default !== 'boolean')
              throw new Error('开关设置默认值无效');
            if (type === 'color' && (typeof item.default !== 'string' || !SETTING_COLOR_PATTERN.test(item.default)))
              throw new Error('颜色设置默认值必须为 #rrggbb 格式');
            if (type === 'string-list') {
              if (
                !Array.isArray(item.default) ||
                item.default.length > SETTING_STRING_LIST_MAX_ITEMS ||
                item.default.some(
                  (entry: unknown) => typeof entry !== 'string' || entry.length > SETTING_STRING_LIST_ITEM_MAX_LENGTH,
                )
              ) {
                throw new Error('列表设置默认值无效');
              }
              field.default = [...item.default];
            } else {
              field.default = item.default;
            }
          }
        }
      }
      fieldKeys.add(item.key);
      return field;
    });
    for (const field of settingsSchema) {
      if (field.enabledWhen) {
        if (!fieldKeys.has(field.enabledWhen.key) || field.enabledWhen.key === field.key) {
          throw new Error('插件设置字段条件依赖只能引用本插件已声明的其他字段');
        }
      }
    }
  }
  let assistantToolGroups: PluginAssistantToolGroupDefinition[] | undefined;
  if (value.assistantToolGroups !== undefined) {
    if (!Array.isArray(value.assistantToolGroups) || !value.assistantToolGroups.length || value.assistantToolGroups.length > 8)
      throw new Error('插件助手工具分组数量无效');
    const seenGroups = new Set<string>();
    assistantToolGroups = value.assistantToolGroups.map((item: unknown): PluginAssistantToolGroupDefinition => {
      keys(item, ['id', 'label', 'description']);
      const row = item as Record<string, unknown>;
      if (typeof row.id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(row.id) || seenGroups.has(row.id))
        throw new Error('插件助手工具分组 ID 重复或无效');
      if (row.label !== undefined && !pluginText(row.label, 60))
        throw new Error('插件助手工具分组标题无效');
      if (!pluginText(row.description, 200))
        throw new Error('插件助手工具分组说明无效');
      seenGroups.add(row.id);
      return {
        id: row.id,
        ...(typeof row.label === 'string' ? { label: row.label } : {}),
        description: row.description,
      };
    });
  }
  let assistantTools: PluginAssistantToolDefinition[] | undefined;
  if (value.assistantTools !== undefined) {
    if (!Array.isArray(value.assistantTools) || !value.assistantTools.length || value.assistantTools.length > 16)
      throw new Error('插件助手工具数量无效');
    const seenTools = new Set<string>();
    assistantTools = value.assistantTools.map((item: unknown): PluginAssistantToolDefinition => {
      keys(item, ['name', 'label', 'description', 'effect', 'parameters', 'group', 'eager']);
      const row = item as Record<string, unknown>;
      if (typeof row.name !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/.test(row.name) || seenTools.has(row.name))
        throw new Error('插件助手工具名称重复或无效');
      if (!pluginText(row.label, 60) || !pluginText(row.description, 300))
        throw new Error('插件助手工具标题或说明无效');
      if (row.effect !== 'read' && row.effect !== 'write' && row.effect !== 'external')
        throw new Error('插件助手工具副作用等级无效');
      if (row.group !== undefined && (typeof row.group !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(row.group)))
        throw new Error('插件助手工具 group 字段无效');
      if (row.eager !== undefined && typeof row.eager !== 'boolean')
        throw new Error('插件助手工具 eager 字段必须为布尔值');
      const parameters = parsePluginJsonSchemaObject(row.parameters);
      seenTools.add(row.name);
      return {
        name: row.name,
        label: row.label,
        description: row.description,
        effect: row.effect,
        parameters,
        ...(typeof row.group === 'string' ? { group: row.group } : {}),
        ...(row.eager ? { eager: true } : {}),
      };
    });
  }
  let assistantContextProviders: PluginAssistantContextProviderDefinition[] | undefined;
  if (value.assistantContextProviders !== undefined) {
    if (
      !Array.isArray(value.assistantContextProviders) ||
      !value.assistantContextProviders.length ||
      value.assistantContextProviders.length > 8
    )
      throw new Error('插件助手上下文提供者数量无效');
    const seenProviders = new Set<string>();
    assistantContextProviders = value.assistantContextProviders.map(
      (item: unknown): PluginAssistantContextProviderDefinition => {
        keys(item, ['id', 'label', 'description', 'maxBytes']);
        const row = item as Record<string, unknown>;
        if (typeof row.id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(row.id) || seenProviders.has(row.id))
          throw new Error('插件助手上下文提供者 ID 重复或无效');
        if (!pluginText(row.label, 60) || !pluginText(row.description, 200))
          throw new Error('插件助手上下文提供者标题或说明无效');
        let maxBytes: number | undefined;
        if (row.maxBytes !== undefined) {
          if (
            typeof row.maxBytes !== 'number' ||
            !Number.isInteger(row.maxBytes) ||
            row.maxBytes < 256 ||
            row.maxBytes > pluginAssistantContextMaxBytes
          )
            throw new Error(`插件上下文上限必须为 256 至 ${pluginAssistantContextMaxBytes} 字节的整数`);
          maxBytes = row.maxBytes;
        }
        seenProviders.add(row.id);
        return {
          id: row.id,
          label: row.label,
          description: row.description,
          ...(maxBytes !== undefined ? { maxBytes } : {}),
        };
      },
    );
  }
  let assistantSkills: PluginAssistantSkillDefinition[] | undefined;
  if (value.assistantSkills !== undefined) {
    if (!Array.isArray(value.assistantSkills) || !value.assistantSkills.length || value.assistantSkills.length > 8)
      throw new Error('插件助手技能数量无效');
    const seenSkills = new Set<string>();
    assistantSkills = value.assistantSkills.map((item: unknown): PluginAssistantSkillDefinition => {
      keys(item, ['name', 'description', 'content', 'requiresTools', 'references']);
      const row = item as Record<string, unknown>;
      if (typeof row.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(row.name) || seenSkills.has(row.name))
        throw new Error('插件助手技能名称重复或无效');
      if (!pluginText(row.description, 300))
        throw new Error('插件助手技能说明无效');
      if (typeof row.content !== 'string' || !row.content.trim() || new TextEncoder().encode(row.content).length > 32 * 1024)
        throw new Error('插件助手技能正文不能为空且不能超过 32 KB');
      let requiresTools: string[] | undefined;
      if (row.requiresTools !== undefined) {
        if (
          !Array.isArray(row.requiresTools) ||
          row.requiresTools.length > 8 ||
          row.requiresTools.some(g => typeof g !== 'string' || !/^[a-z0-9][a-z0-9_:/-]{0,63}$/i.test(g))
        )
          throw new Error('插件助手技能 requiresTools 格式无效');
        requiresTools = [...new Set(row.requiresTools as string[])];
      }
      let references: Record<string, string> | undefined;
      if (row.references !== undefined) {
        if (!pluginRecord(row.references)) throw new Error('插件助手技能 references 必须是对象');
        const entries = Object.entries(row.references);
        if (entries.length > 8) throw new Error('插件助手技能 references 最多包含 8 个文件');
        references = {};
        for (const [refPath, refContent] of entries) {
          if (
            !refPath ||
            refPath.length > 120 ||
            refPath.startsWith('/') ||
            refPath.includes('..') ||
            refPath.includes('\\') ||
            typeof refContent !== 'string' ||
            new TextEncoder().encode(refContent).length > 32 * 1024
          )
            throw new Error('插件助手技能 reference 路径或内容无效');
          references[refPath] = refContent;
        }
      }
      seenSkills.add(row.name);
      return {
        name: row.name,
        description: row.description,
        content: row.content,
        ...(requiresTools?.length ? { requiresTools } : {}),
        ...(references && Object.keys(references).length ? { references } : {}),
      };
    });
  }
  let memoryProvider: PluginMemoryProviderDefinition | undefined;
  if (value.memoryProvider !== undefined) {
    keys(value.memoryProvider, ['id', 'label', 'description', 'architecture', 'tiers', 'supportsTrace']);
    const mp = value.memoryProvider as Record<string, unknown>;
    if (!pluginKey(mp.id) || !pluginText(mp.label, 80) || !pluginText(mp.description, 240))
      throw new Error('插件长期记忆提供者元数据无效');
    if (mp.architecture !== undefined && !pluginText(mp.architecture, 40))
      throw new Error('插件长期记忆架构标识无效');
    if (mp.supportsTrace !== undefined && typeof mp.supportsTrace !== 'boolean')
      throw new Error('插件长期记忆 supportsTrace 必须为布尔值');
    let tiers: string[] | undefined;
    if (mp.tiers !== undefined) {
      if (
        !Array.isArray(mp.tiers) ||
        !mp.tiers.length ||
        mp.tiers.length > 8 ||
        mp.tiers.some(t => typeof t !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(t))
      )
        throw new Error('插件长期记忆 tiers 格式无效');
      tiers = [...new Set(mp.tiers as string[])];
    }
    memoryProvider = {
      id: mp.id as string,
      label: mp.label as string,
      description: mp.description as string,
      ...(typeof mp.architecture === 'string' ? { architecture: mp.architecture } : {}),
      ...(tiers?.length ? { tiers } : {}),
      ...(typeof mp.supportsTrace === 'boolean' ? { supportsTrace: mp.supportsTrace } : {}),
    };
  }
  let services: PluginServiceDefinition[] | undefined;
  if (value.services !== undefined) {
    if (!Array.isArray(value.services) || !value.services.length || value.services.length > 16)
      throw new Error('插件公开服务数量无效');
    const seenServices = new Set<string>();
    services = value.services.map((item: unknown): PluginServiceDefinition => {
      keys(item, ['name', 'description', 'parameters', 'returns']);
      const row = item as Record<string, unknown>;
      if (typeof row.name !== 'string' || !/^[a-z][a-z0-9_.-]{0,47}$/.test(row.name) || seenServices.has(row.name))
        throw new Error('插件服务名称重复或无效');
      if (!pluginText(row.description, 240)) throw new Error('插件服务说明无效');
      const parameters = row.parameters !== undefined ? parsePluginJsonSchemaObject(row.parameters) : undefined;
      const returns = row.returns !== undefined ? parsePluginJsonSchemaObject(row.returns) : undefined;
      seenServices.add(row.name);
      return {
        name: row.name,
        description: row.description,
        ...(parameters ? { parameters } : {}),
        ...(returns ? { returns } : {}),
      };
    });
  }
  let usesServices: PluginServiceDependency[] | undefined;
  if (value.usesServices !== undefined) {
    if (!Array.isArray(value.usesServices) || !value.usesServices.length || value.usesServices.length > 20)
      throw new Error('插件依赖服务数量无效');
    const seenDeps = new Set<string>();
    usesServices = value.usesServices.map((item: unknown): PluginServiceDependency => {
      keys(item, ['pluginId', 'service', 'optional']);
      const row = item as Record<string, unknown>;
      if (!pluginKey(row.pluginId) || typeof row.service !== 'string' || !/^[a-z][a-z0-9_.-]{0,47}$/.test(row.service))
        throw new Error('插件依赖服务声明无效');
      if (row.optional !== undefined && typeof row.optional !== 'boolean')
        throw new Error('插件依赖服务 optional 字段必须为布尔值');
      const depKey = `${row.pluginId}:${row.service}`;
      if (seenDeps.has(depKey)) throw new Error('插件依赖服务声明重复');
      seenDeps.add(depKey);
      return {
        pluginId: row.pluginId,
        service: row.service,
        ...(row.optional !== undefined ? { optional: row.optional } : {}),
      };
    });
  }
  let activationEvents: PluginActivationEvent[] | undefined;
  if (value.activationEvents !== undefined) {
    if (!Array.isArray(value.activationEvents) || !value.activationEvents.length || value.activationEvents.length > 20)
      throw new Error('插件激活事件数量无效');
    const declaredExtensions = new Set((fileHandlers ?? []).flatMap(handler => handler.extensions));
    const declaredCodeBlockLanguages = new Set((codeBlockRenderers ?? []).flatMap(renderer => renderer.languages));
    const declaredSlashCommands = new Set((slashCommands ?? []).map(slash => slash.id));
    const declaredTools = new Set((assistantTools ?? []).map(tool => tool.name));
    const declaredProviders = new Set((assistantContextProviders ?? []).map(provider => provider.id));
    const declaredServices = new Set((services ?? []).map(service => service.name));
    activationEvents = uniqueStrings(value.activationEvents, item => {
      if (typeof item !== 'string') return false;
      if (item === 'onStartup') return true;
      if (item.startsWith('onCommand:')) return commands.some(command => command.id === item.slice('onCommand:'.length));
      if (item.startsWith('onView:')) return views.some(view => view.id === item.slice('onView:'.length));
      if (item.startsWith('onFile:')) return declaredExtensions.has(item.slice('onFile:'.length));
      if (item.startsWith('onCodeBlock:')) return declaredCodeBlockLanguages.has(item.slice('onCodeBlock:'.length));
      if (item.startsWith('onSlashCommand:')) return declaredSlashCommands.has(item.slice('onSlashCommand:'.length));
      if (item.startsWith('onAssistantTool:')) return declaredTools.has(item.slice('onAssistantTool:'.length));
      if (item.startsWith('onAssistantContext:')) return declaredProviders.has(item.slice('onAssistantContext:'.length));
      if (item.startsWith('onService:')) return declaredServices.has(item.slice('onService:'.length));
      return false;
    }, 20) as PluginActivationEvent[];
  }
  let automations: PluginAutomationDefinition[] | undefined;
  if (value.automations !== undefined) {
    if (!Array.isArray(value.automations) || !value.automations.length || value.automations.length > 10) throw new Error('插件自动化入口数量无效');
    const ids = new Set<string>();
    automations = value.automations.map(item => {
      keys(item, ['id', 'label']);
      if (!pluginKey(item.id) || !pluginText(item.label, 80) || ids.has(item.id)) throw new Error('插件自动化入口重复或无效');
      ids.add(item.id); return { id: item.id, label: item.label };
    });
  }
  return { ...base, manifestVersion: 2, apiVersion: 1, permissions, networkOrigins, nativeCommands,
    commands,
    ...(slashCommands ? { slashCommands } : {}),
    ...(inputRules ? { inputRules } : {}),
    views,
    ...(codeBlockRenderers ? { codeBlockRenderers } : {}),
    ...(fileHandlers ? { fileHandlers } : {}),
    ...(assistantToolGroups ? { assistantToolGroups } : {}),
    ...(assistantTools ? { assistantTools } : {}),
    ...(assistantContextProviders ? { assistantContextProviders } : {}),
    ...(assistantSkills ? { assistantSkills } : {}),
    ...(memoryProvider ? { memoryProvider } : {}),
    ...(services ? { services } : {}),
    ...(usesServices ? { usesServices } : {}),
    ...(settingsSchema ? { settingsSchema } : {}),
    ...(settingsSections ? { settingsSections } : {}),
    ...(activationEvents ? { activationEvents } : {}),
    ...(value.activationHints !== undefined && { activationHints: validateActivationHints(value.activationHints, base.id) }),
    ...(automations ? { automations } : {}) };
}
export function resolvePluginSettingsWithDefaults(
  settings: Record<string, unknown>,
  schema?: readonly PluginSettingField[],
): Record<string, unknown> {
  const result = parsePluginSettings(settings);
  if (!schema?.length) return result;
  for (const field of schema) {
    if (result[field.key] === undefined && field.default !== undefined) {
      result[field.key] = Array.isArray(field.default) ? [...field.default] : field.default;
    }
  }
  return result;
}
export function validatePluginSettingsAgainstSchema(
  settings: Record<string, unknown>,
  schema?: readonly PluginSettingField[],
): Record<string, unknown> {
  const parsed = parsePluginSettings(settings);
  if (!schema?.length) return parsed;
  for (const field of schema) {
    const val = parsed[field.key];
    if (val === undefined || val === null || val === '') {
      if (field.required && field.default === undefined)
        throw new Error(`插件设置项「${field.label}」为必填项`);
      continue;
    }
    if ((field.type === 'string' || field.type === 'text') && typeof val !== 'string')
      throw new Error(`插件设置项「${field.label}」必须为文本`);
    if (field.type === 'boolean' && typeof val !== 'boolean')
      throw new Error(`插件设置项「${field.label}」必须为布尔值`);
    if (field.type === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val))
        throw new Error(`插件设置项「${field.label}」必须为数字`);
      if (field.min !== undefined && val < field.min)
        throw new Error(`插件设置项「${field.label}」不能小于 ${field.min}`);
      if (field.max !== undefined && val > field.max)
        throw new Error(`插件设置项「${field.label}」不能大于 ${field.max}`);
    }
    if (field.type === 'select') {
      if (typeof val !== 'string' || !field.options?.some(opt => opt.value === val))
        throw new Error(`插件设置项「${field.label}」取值不在允许选项中`);
    }
    if (field.type === 'color') {
      if (typeof val !== 'string' || !SETTING_COLOR_PATTERN.test(val))
        throw new Error(`插件设置项「${field.label}」必须为 #rrggbb 颜色值`);
    }
    if (field.type === 'string-list') {
      if (
        !Array.isArray(val) ||
        val.length > SETTING_STRING_LIST_MAX_ITEMS ||
        val.some(item => typeof item !== 'string' || item.length > SETTING_STRING_LIST_ITEM_MAX_LENGTH)
      ) {
        throw new Error(`插件设置项「${field.label}」必须为不超过 ${SETTING_STRING_LIST_MAX_ITEMS} 项的字符串数组`);
      }
    }
  }
  return parsed;
}
export function matchPluginFileExtension(path: string, extension: string): boolean {
  const normalized = path.replaceAll('\\', '/');
  const name = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
  const suffix = extension.toLowerCase();
  return suffix.startsWith('.') && name.length > suffix.length && name.endsWith(suffix);
}
