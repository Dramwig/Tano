// SPDX-License-Identifier: Apache-2.0
import { FileText } from 'lucide-vue-next';
import {
  featureDefinitions,
  type BulletListMarker,
  type MarkdownDialect,
  type MathRecognition,
  type MathSyntax,
  type WorkspaceCapabilities,
} from '@tano.page/editor/runtime';
import type { CapabilityPatch } from '@tano.page/workspace/workspace/workspace-capabilities';
import {
  UNIFIED_PERSONAL_SPACE_ID,
  type SettingsSectionDefinition,
  type TrustedSettingDefinition,
} from '@tano.page/workbench/settings/registry';

export interface MarkdownSettingsStorePort {
  readonly workspace: { id: string } | null;
  readonly capabilities: WorkspaceCapabilities;
  updateCapabilities(patch: CapabilityPatch): Promise<void> | void;
}

export function createMarkdownSettingsContributions(store: MarkdownSettingsStorePort): {
  settingSections: SettingsSectionDefinition[];
  settings: TrustedSettingDefinition[];
} {
  const isUnified = () => store.workspace?.id === UNIFIED_PERSONAL_SPACE_ID;
  const targetGroup = () => (isUnified() ? ('markdown' as const) : ('workspace' as const));
  const targetPage = () => (isUnified() ? 'markdown' : 'workspace.markdown');
  const targetScope = () => (isUnified() ? ('user' as const) : ('workspace' as const));

  return {
    settingSections: [
      {
        id: 'workspace.markdown',
        get group() {
          return targetGroup();
        },
        get page() {
          return targetPage();
        },
        get label() {
          return isUnified() ? 'Markdown 语法' : 'Markdown 与格式';
        },
        get description() {
          return isUnified()
            ? '配置 Markdown 公式与列表保存格式。'
            : '配置工作区共享的 Markdown 语法扩展与公式/列表保存格式。';
        },
        icon: FileText,
        order: 10,
        owner: { kind: 'builtin', id: 'tano.editor.markdown', name: 'Markdown 编辑器' },
        legacyPage: 'documents',
        isVisible: (ctx) => Boolean(ctx.workspace ?? store.workspace),
      },
      {
        id: 'markdown.extensions',
        get group() {
          return targetGroup();
        },
        get page() {
          return targetPage();
        },
        label: '内容扩展',
        description: '关闭后显示原始内容，已有文档会保留。',
        order: 20,
        owner: { kind: 'builtin', id: 'tano.editor.markdown', name: 'Markdown 编辑器' },
        legacyPage: 'documents',
        isVisible: (ctx) => Boolean(ctx.workspace ?? store.workspace),
      },
    ],
    settings: [
      {
        key: 'markdown.mathRecognition',
        type: 'select',
        get scope() {
          return targetScope();
        },
        section: 'workspace.markdown',
        order: 10,
        label: '识别的公式语法',
        description: '未选中的语法按普通文本显示，不修改 Markdown 原文。',
        keywords: '公式 渲染 识别 math LaTeX dollar',
        default: 'all',
        options: [
          { value: 'all', label: '全部（$...$ 与 \\(...\\)）' },
          { value: 'dollar', label: '仅 $...$ / $$...$$' },
          { value: 'latex', label: '仅 \\(...\\) / \\[...\\]' },
        ],
        legacySearchId: 'documents-math-recognition',
        legacyPage: 'documents',
        backing: {
          get: () => store.capabilities.mathRecognition,
          set: (value) => store.updateCapabilities({ mathRecognition: value as MathRecognition }),
        },
      },
      {
        key: 'markdown.dialect',
        type: 'select',
        get scope() {
          return targetScope();
        },
        section: 'workspace.markdown',
        order: 20,
        label: '新公式默认格式',
        description: '设置新公式的写法，不确定时保留默认即可。',
        keywords: 'Markdown 方言 dialect Obsidian GitHub Pandoc CommonMark',
        default: 'obsidian',
        options: [
          { value: 'obsidian', label: 'Obsidian' },
          { value: 'github', label: 'GitHub' },
          { value: 'pandoc', label: 'Pandoc' },
          { value: 'commonmark', label: 'CommonMark' },
        ],
        legacySearchId: 'documents-dialect',
        legacyPage: 'documents',
        backing: {
          get: () => store.capabilities.markdownDialect,
          set: (value) => store.updateCapabilities({ markdownDialect: value as MarkdownDialect }),
        },
      },
      {
        key: 'markdown.mathSyntax',
        type: 'select',
        get scope() {
          return targetScope();
        },
        section: 'workspace.markdown',
        order: 30,
        label: '已有公式保存格式',
        description:
          '保留原样：已有公式不转换，新公式使用上面的默认格式。选择统一格式：新旧公式都使用所选写法，在下次编辑保存正文时应用。',
        keywords: '公式输出语法 math formula syntax LaTeX Dollar',
        default: 'preserve',
        options: [
          { value: 'preserve', label: '保留原样' },
          { value: 'dollar', label: '统一为 $...$' },
          { value: 'latex', label: '统一为 \\(...\\)' },
        ],
        legacySearchId: 'documents-math-syntax',
        legacyPage: 'documents',
        backing: {
          get: () => store.capabilities.mathSyntax,
          set: (value) => store.updateCapabilities({ mathSyntax: value as MathSyntax }),
        },
      },
      {
        key: 'markdown.bulletListMarker',
        type: 'select',
        get scope() {
          return targetScope();
        },
        section: 'workspace.markdown',
        order: 40,
        label: '无序列表标记',
        description: '选择无序列表与待办列表的 Markdown 标记，在下一次编辑保存正文时应用。',
        keywords: 'bullet list marker',
        default: '*',
        options: [
          { value: '*', label: '*' },
          { value: '-', label: '-' },
          { value: '+', label: '+' },
        ],
        legacySearchId: 'documents-bullet-marker',
        legacyPage: 'documents',
        backing: {
          get: () => store.capabilities.bulletListMarker,
          set: (value) =>
            store.updateCapabilities({ bulletListMarker: value as BulletListMarker }),
        },
      },
      ...featureDefinitions.map<TrustedSettingDefinition>((feature, idx) => ({
        key: `markdown.feature.${feature.key}`,
        type: 'boolean',
        get scope() {
          return targetScope();
        },
        section: 'markdown.extensions',
        order: 100 + idx,
        label: feature.label,
        capabilityExample: feature.key,
        keywords: 'Markdown extension',
        default: true,
        legacySearchId: `documents-${feature.key}`,
        legacyPage: 'documents',
        backing: {
          get: () => store.capabilities.features[feature.key] !== false,
          set: (value) =>
            store.updateCapabilities({ feature: feature.key, enabled: Boolean(value) }),
        },
      })),
    ],
  };
}
