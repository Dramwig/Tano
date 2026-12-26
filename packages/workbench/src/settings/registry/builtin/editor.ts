// SPDX-License-Identifier: Apache-2.0
import { FilePenLine } from 'lucide-vue-next';
import {
  chineseInputOptions,
  chineseSyntaxOptions,
  defaultEditorPreferences,
  markdownAutocompleteOptions,
  selectionWrappingOptions,
  type CopyFormat,
  type EditorPreferences,
} from '@tano.page/protocol/editor-runtime';
import { toolbarPreferenceKey, type ToolbarMode } from '../../../shells/workbench/layout/toolbar-preference';
import {
  defaultWorkspaceSettings,
  type WorkspaceSettings,
  type WorkspaceSettingsPatch,
} from '../../../shell/contracts/workspace-settings';
import type { SettingsSectionDefinition, TrustedSettingDefinition } from '../types';

export interface EditorSettingsBindings {
  getDefaultSource(): boolean;
  setDefaultSource(value: boolean): void;
  getRevealMarkdown(): boolean;
  setRevealMarkdown(value: boolean): void;
  getAutoSave(): boolean;
  setAutoSave(value: boolean): void;
  getShowPageTitle(): boolean;
  setShowPageTitle(value: boolean): void;
  getShowDocumentProperties(): boolean;
  setShowDocumentProperties(value: boolean): void;
  getShowDocumentDiscussion(): boolean;
  setShowDocumentDiscussion(value: boolean): void;
  getShowOutline(): boolean;
  setShowOutline(value: boolean): void;
  getOutlineOnLeft(): boolean;
  setOutlineOnLeft(value: boolean): void;
  getToolbarMode(): ToolbarMode;
  setToolbarMode(value: ToolbarMode): void;
  getEditorPreferences(): EditorPreferences;
  setEditorPreferences(value: EditorPreferences): void;
  updateEditorPreferences(patch: Partial<EditorPreferences>): void;
  isUnifiedSpace?(): boolean;
  getWorkspaceId?(): string | undefined;
  getWorkspaceSettings?(): WorkspaceSettings | undefined;
  patchWorkspaceSetting?(workspaceId: string, patch: WorkspaceSettingsPatch): void;
}

export function createEditorSections(): SettingsSectionDefinition[] {
  return [
    {
      id: 'editor.mode',
      group: 'editor',
      page: 'editor',
      label: '编辑模式',
      icon: FilePenLine,
      order: 10,
      legacyPage: 'editing',
    },
    {
      id: 'editor.save',
      group: 'editor',
      page: 'editor',
      label: '保存',
      order: 20,
      legacyPage: 'editing',
    },
    {
      id: 'editor.interaction',
      group: 'editor',
      page: 'editor',
      label: '编辑交互',
      order: 30,
      legacyPage: 'editing',
    },
    {
      id: 'editor.autocomplete',
      group: 'editor',
      page: 'editor',
      label: '自动补全',
      order: 40,
      legacyPage: 'editing',
    },
    {
      id: 'editor.chinese-input',
      group: 'editor',
      page: 'editor',
      label: '中文输入优化',
      order: 45,
      legacyPage: 'editing',
      isVisible: () => false,
    },
    {
      id: 'editor.elements',
      group: 'editor',
      page: 'editor',
      label: '页面元素',
      order: 50,
      legacyPage: 'document-appearance',
    },
  ];
}

export function createEditorSettings(
  bindings: EditorSettingsBindings,
): TrustedSettingDefinition[] {
  return [
    {
      key: 'editor.defaultSource',
      type: 'select',
      scope: 'user',
      section: 'editor.mode',
      order: 10,
      label: '默认编辑模式',
      description: '选择打开文档时使用的视图。',
      keywords: 'editor visual Markdown source',
      default: 'visual',
      options: [
        { value: 'visual', label: '可视化编辑' },
        { value: 'source', label: 'Markdown 源码' },
      ],
      storage: { legacyKey: 'tano.preference.defaultSource' },
      legacySearchId: 'editing-default-mode',
      legacyPage: 'editing',
      backing: {
        get: () => (bindings.getDefaultSource() ? 'source' : 'visual'),
        set: (value) => bindings.setDefaultSource(value === 'source'),
      },
    },
    {
      key: 'editor.revealMarkdown',
      type: 'boolean',
      scope: 'user',
      section: 'editor.mode',
      order: 20,
      label: '光标进入时展开 Markdown 源码',
      description: '类似 Typora、Obsidian 的实时预览：光标进入时显示 Markdown 语法，离开后恢复排版。',
      keywords: 'live preview source syntax',
      default: true,
      storage: { legacyKey: 'tano.preference.revealMarkdown' },
      legacySearchId: 'editing-reveal-markdown',
      legacyPage: 'editing',
      backing: {
        get: () => bindings.getRevealMarkdown(),
        set: (value) => bindings.setRevealMarkdown(Boolean(value)),
      },
    },
    {
      key: 'editor.previewMathWhileEditing',
      type: 'boolean',
      scope: 'user',
      section: 'editor.mode',
      order: 30,
      label: '编辑时预览公式',
      description: '展开 Markdown 源码编辑公式时同步显示排版效果。',
      keywords: 'math formula preview',
      default: true,
      enabledWhen: { key: 'editor.revealMarkdown', equals: true },
      storage: { legacyKey: 'tano.preference.previewMathWhileEditing' },
      legacySearchId: 'editing-preview-math',
      legacyPage: 'editing',
      backing: {
        get: () => bindings.getEditorPreferences().previewMathWhileEditing !== false,
        set: (value) =>
          bindings.updateEditorPreferences({ previewMathWhileEditing: Boolean(value) }),
      },
    },
    {
      key: 'editor.previewMermaidWhileEditing',
      type: 'boolean',
      scope: 'user',
      section: 'editor.mode',
      order: 40,
      label: '编辑时预览 Mermaid',
      description: '展开 Markdown 源码编辑 Mermaid 时同步显示图表。',
      keywords: 'mermaid diagram chart preview 图表',
      default: true,
      enabledWhen: { key: 'editor.revealMarkdown', equals: true },
      storage: { legacyKey: 'tano.preference.previewMermaidWhileEditing' },
      legacySearchId: 'editing-preview-mermaid',
      legacyPage: 'editing',
      backing: {
        get: () => bindings.getEditorPreferences().previewMermaidWhileEditing !== false,
        set: (value) =>
          bindings.updateEditorPreferences({ previewMermaidWhileEditing: Boolean(value) }),
      },
    },
    {
      key: 'editor.autoSave',
      type: 'boolean',
      scope: 'user',
      section: 'editor.save',
      order: 10,
      label: '自动保存',
      description:
        '编辑后自动将修改写入文件；关闭后需按 Ctrl+S / Cmd+S 或执行“立即保存”，未保存草稿仍受恢复保护。',
      keywords: 'auto save manual save Ctrl+S Cmd+S 自动保存 手动保存 写入',
      default: true,
      storage: { legacyKey: 'tano.preference.autoSave' },
      legacySearchId: 'editing-auto-save',
      legacyPage: 'editing',
      backing: {
        get: () => bindings.getAutoSave(),
        set: (value) => bindings.setAutoSave(Boolean(value)),
      },
    },
    {
      key: 'editor.copyFormat',
      type: 'select',
      scope: 'user',
      section: 'editor.interaction',
      order: 10,
      label: '默认复制格式',
      description: '设置可视化编辑区的默认复制与剪切格式，右键菜单仍可单次选择其他格式。',
      keywords: 'copy clipboard Ctrl+C Command+C Word HTML Markdown 富文本 纯文本 剪贴板 复制 仅保存在当前设备',
      default: 'markdown',
      options: [
        { value: 'markdown', label: 'Markdown' },
        { value: 'rich', label: '富文本（Word / 飞书）' },
        { value: 'wechat', label: '微信公众号' },
        { value: 'zhihu', label: '知乎' },
        { value: 'html', label: 'HTML' },
        { value: 'text', label: '纯文本' },
      ],
      storage: { legacyKey: 'tano.preference.copyFormat' },
      legacySearchId: 'editing-copy-format',
      legacyPage: 'editing',
      backing: {
        get: () => bindings.getEditorPreferences().copyFormat ?? 'markdown',
        set: (value) => bindings.updateEditorPreferences({ copyFormat: value as CopyFormat }),
      },
    },
    {
      key: 'editor.folding',
      type: 'boolean',
      scope: 'user',
      section: 'editor.interaction',
      order: 20,
      label: '标题与列表折叠',
      description: '显示折叠按钮，临时收起标题下的内容或列表项。',
      keywords: 'heading list folding collapse',
      default: true,
      storage: { legacyKey: 'tano.preference.folding' },
      legacySearchId: 'editing-folding',
      legacyPage: 'editing',
      backing: {
        get: () => bindings.getEditorPreferences().folding !== false,
        set: (value) => bindings.updateEditorPreferences({ folding: Boolean(value) }),
      },
    },
    {
      key: 'editor.blankBlockAiShortcut',
      type: 'boolean',
      scope: 'user',
      section: 'editor.interaction',
      order: 30,
      label: '空白块按空格启动 AI',
      description: '在空白 block 中按空格，直接展开一次性 AI 编辑输入框。',
      keywords: 'AI space block',
      default: true,
      storage: { legacyKey: 'tano.preference.blankBlockAiShortcut' },
      legacySearchId: 'editing-ai-shortcut',
      legacyPage: 'editing',
      backing: {
        get: () => bindings.getEditorPreferences().blankBlockAiShortcut !== false,
        set: (value) =>
          bindings.updateEditorPreferences({ blankBlockAiShortcut: Boolean(value) }),
      },
    },
    {
      key: 'editor.selectionWrapping.enabled',
      type: 'boolean',
      scope: 'user',
      section: 'editor.interaction',
      order: 40,
      label: '输入符号包裹选区',
      description: '选中文字后输入符号，自动补齐两端。可视化与源码模式通用。',
      keywords: 'selection wrapping symbols',
      default: true,
      storage: { legacyKey: 'tano.preference.selectionWrapping' },
      legacySearchId: 'editing-wrapping',
      legacyPage: 'editing',
      backing: {
        get: () =>
          (bindings.getEditorPreferences().selectionWrapping ?? defaultEditorPreferences.selectionWrapping!)
            .enabled,
        set: (value) => {
          const prefs = bindings.getEditorPreferences();
          const current = {
            ...defaultEditorPreferences.selectionWrapping!,
            ...prefs.selectionWrapping,
          };
          bindings.updateEditorPreferences({
            selectionWrapping: { ...current, enabled: Boolean(value) },
          });
        },
      },
    },
    ...selectionWrappingOptions.map<TrustedSettingDefinition>((option, idx) => ({
      key: `editor.selectionWrapping.${option.key}`,
      type: 'boolean',
      scope: 'user',
      section: 'editor.interaction',
      order: 41 + idx,
      label: option.label,
      description: option.example,
      keywords: 'selection wrapping Markdown',
      default: Boolean(defaultEditorPreferences.selectionWrapping?.[option.key]),
      enabledWhen: { key: 'editor.selectionWrapping.enabled', equals: true },
      legacySearchId: `editing-wrapping-${option.key}`,
      legacyPage: 'editing',
      backing: {
        get: () =>
          (bindings.getEditorPreferences().selectionWrapping ?? defaultEditorPreferences.selectionWrapping!)[
            option.key
          ],
        set: (value) => {
          const prefs = bindings.getEditorPreferences();
          const current = {
            ...defaultEditorPreferences.selectionWrapping!,
            ...prefs.selectionWrapping,
          };
          bindings.updateEditorPreferences({
            selectionWrapping: { ...current, [option.key]: Boolean(value) },
          });
        },
      },
    })),
    {
      key: 'editor.completeTextSpacing',
      type: 'boolean',
      scope: 'user',
      section: 'editor.autocomplete',
      order: 5,
      label: '输入时自动补空格',
      description: '输入时在中文与英文、数字、行内公式及引用之间补空格，写入 Markdown 原文。可视化与源码模式通用。',
      keywords: '正文自动间距 中英文 spacing',
      default: false,
      storage: { legacyKey: 'tano.preference.completeTextSpacing' },
      legacySearchId: 'editing-autocomplete-spacing',
      legacyPage: 'editing',
      backing: {
        get: () => bindings.getEditorPreferences().completeTextSpacing === true,
        set: (value) =>
          bindings.updateEditorPreferences({ completeTextSpacing: Boolean(value) }),
      },
    },
    ...markdownAutocompleteOptions.map<TrustedSettingDefinition>((option, idx) => ({
      key: `editor.markdownAutocomplete.${option.key}`,
      type: 'boolean',
      scope: 'user',
      section: 'editor.autocomplete',
      order: 10 + idx,
      label: option.label,
      keywords: '自动补全 列表 续行 代码块 括号 autocomplete list continuation fence bracket',
      default: Boolean(defaultEditorPreferences.markdownAutocomplete?.[option.key]),
      legacySearchId: `editing-autocomplete-${option.key}`,
      legacyPage: 'editing',
      backing: {
        get: () =>
          (
            bindings.getEditorPreferences().markdownAutocomplete ??
            defaultEditorPreferences.markdownAutocomplete!
          )[option.key],
        set: (value) => {
          const prefs = bindings.getEditorPreferences();
          const current = {
            ...defaultEditorPreferences.markdownAutocomplete!,
            ...prefs.markdownAutocomplete,
          };
          bindings.updateEditorPreferences({
            markdownAutocomplete: { ...current, [option.key]: Boolean(value) },
          });
        },
      },
    })),
    ...[...chineseSyntaxOptions, ...chineseInputOptions].map<TrustedSettingDefinition>((option, idx) => ({
      key: `editor.chineseInput.${option.key}`,
      type: 'boolean',
      scope: 'user',
      section: 'editor.chinese-input',
      order: 10 + idx,
      label: option.label,
      description: `${option.input} → ${option.output}`,
      keywords: '中文输入优化 输入法 标点 符号映射 Chinese IME punctuation',
      default: Boolean(defaultEditorPreferences.chineseInput?.[option.key]),
      legacySearchId: `editing-chinese-input-${option.key}`,
      legacyPage: 'editing',
      deprecated: true,
      backing: {
        get: () =>
          (bindings.getEditorPreferences().chineseInput ?? defaultEditorPreferences.chineseInput!)[
            option.key
          ],
        set: () => {
          // Legacy `editor.chineseInput.*` keys are read-only; rule toggles are persisted under `editor.inputRule.*`.
        },
      },
    })),
    {
      key: 'editor.showPageTitle',
      type: 'boolean',
      scope: 'user',
      section: 'editor.elements',
      order: 10,
      label: '页面内标题',
      description: '在编辑区顶部显示当前文档标题。',
      keywords: 'title',
      default: true,
      storage: { legacyKey: 'tano.preference.showPageTitle' },
      legacySearchId: 'appearance-page-title',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getShowPageTitle(),
        set: (value) => bindings.setShowPageTitle(Boolean(value)),
      },
    },
    {
      key: 'space.pageTitleSource',
      type: 'select',
      scope: 'user',
      section: 'editor.elements',
      order: 15,
      label: '页面标题来源',
      description: '适用于所有文档页面。仅“YAML title 优先”在字段为空或无效时使用文件名。',
      keywords: 'title source filename YAML 页面标题来源 文件名',
      default: 'frontmatter-first',
      options: [
        { value: 'filename', label: '文件名' },
        { value: 'frontmatter', label: 'YAML title' },
        { value: 'frontmatter-first', label: 'YAML title 优先' },
      ],
      isVisible: () => Boolean(bindings.isUnifiedSpace?.()),
      backing: {
        get: () => bindings.getWorkspaceSettings?.()?.pageTitleSource ?? 'frontmatter-first',
        set: (value) => {
          const id = bindings.getWorkspaceId?.();
          if (!id) return;
          const previous =
            bindings.getWorkspaceSettings?.()?.pageTitleSource ??
            defaultWorkspaceSettings.pageTitleSource;
          bindings.patchWorkspaceSetting?.(id, {
            key: 'pageTitleSource',
            value: value as WorkspaceSettings['pageTitleSource'],
            previous,
          });
        },
      },
    },
    {
      key: 'editor.showDocumentProperties',
      type: 'boolean',
      scope: 'user',
      section: 'editor.elements',
      order: 20,
      label: '文档属性',
      description: '在可视化编辑区显示文档属性。',
      keywords: 'properties frontmatter',
      default: true,
      storage: { legacyKey: 'tano.preference.showDocumentProperties' },
      legacySearchId: 'appearance-properties',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getShowDocumentProperties(),
        set: (value) => bindings.setShowDocumentProperties(Boolean(value)),
      },
    },
    {
      key: 'editor.showDocumentDiscussion',
      type: 'boolean',
      scope: 'user',
      section: 'editor.elements',
      order: 30,
      label: '文档讨论',
      description: '有讨论时在文档底部显示，没有讨论时自动隐藏。',
      keywords: 'comments discussion',
      default: true,
      storage: { legacyKey: 'tano.preference.showDocumentDiscussion' },
      legacySearchId: 'appearance-discussion',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getShowDocumentDiscussion(),
        set: (value) => bindings.setShowDocumentDiscussion(Boolean(value)),
      },
    },
    {
      key: 'editor.showOutline',
      type: 'boolean',
      scope: 'user',
      section: 'editor.elements',
      order: 40,
      label: '显示目录',
      keywords: 'outline table of contents',
      default: true,
      storage: { legacyKey: 'tano.preference.showOutline' },
      legacySearchId: 'appearance-outline',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getShowOutline(),
        set: (value) => bindings.setShowOutline(Boolean(value)),
      },
    },
    {
      key: 'editor.outlineOnLeft',
      type: 'boolean',
      scope: 'user',
      section: 'editor.elements',
      order: 50,
      label: '目录显示在左侧',
      description: '将文档大纲放到编辑区左侧。',
      keywords: 'outline left right',
      default: false,
      enabledWhen: { key: 'editor.showOutline', equals: true },
      storage: { legacyKey: 'tano.preference.outlineOnLeft' },
      legacySearchId: 'appearance-outline-position',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getOutlineOnLeft(),
        set: (value) => bindings.setOutlineOnLeft(Boolean(value)),
      },
    },
    {
      key: 'editor.toolbarMode',
      type: 'select',
      scope: 'user',
      section: 'editor.elements',
      order: 60,
      label: '编辑工具栏',
      description: '随选区显示，或停靠在顶部、底部、左侧、右侧；也可拖动工具栏手柄调整。',
      keywords: 'toolbar selection top bottom left right 仅影响当前设备',
      default: 'selection',
      options: [
        { value: 'selection', label: '选中文字时显示' },
        { value: 'fixed', label: '固定在顶部' },
        { value: 'bottom', label: '固定在底部' },
        { value: 'left', label: '固定在左侧' },
        { value: 'right', label: '固定在右侧' },
      ],
      storage: { legacyKey: toolbarPreferenceKey },
      legacySearchId: 'editing-toolbar',
      legacyPage: 'document-appearance',
      backing: {
        get: () => bindings.getToolbarMode(),
        set: (value) => bindings.setToolbarMode(value as ToolbarMode),
      },
    },
    {
      key: 'editor.preferences',
      type: 'custom',
      scope: 'user',
      section: 'editor.interaction',
      order: 999,
      label: '编辑器偏好集合',
      deprecated: true,
      backing: {
        get: () => bindings.getEditorPreferences(),
        set: (value) => bindings.setEditorPreferences(value as EditorPreferences),
      },
    },
  ];
}
