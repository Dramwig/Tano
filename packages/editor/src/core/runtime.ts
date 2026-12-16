import type { MarkdownAutocompletePreferences } from '../plugins/source/markdown-autocomplete';
export * from '../plugins/source/markdown-autocomplete';
import type { Ctx } from '@milkdown/kit/ctx';
import { isShortId } from '@tano.page/protocol';
import type { SelectionWrappingPreferences } from './layout/selection-wrapping';
import type { ChineseInputPreferences } from './clipboard/chinese-input';
export { chineseSyntaxEdit, chineseSyntaxOptions, chineseInputOptions, defaultChineseInput, normalizeChineseInput, mapChineseInput, mappedChineseInputKey, mappedChineseBeforeInput } from './clipboard/chinese-input';
export type { ChineseInputPreferences } from './clipboard/chinese-input';
export {
  chinesePreferencesToInputRules,
  hasSlashInputRule,
  inputRuleKey,
  mappedInputRuleBeforeInput,
  mappedInputRuleKey,
  mapTextWithInputRules,
  matchInputRuleEdit,
  resolveEditorInputRules,
  ruleEditors,
  rulesConflict,
} from './clipboard/input-rules';
export type {
  ActiveEditorInputRule,
  EditorInputRuleConflict,
  EditorInputRuleConflictParticipant,
  InputRuleEdit,
  ResolvedEditorInputRules,
} from './clipboard/input-rules';
export { selectionWrap, selectionWrappingOptions, defaultSelectionWrapping, normalizeSelectionWrapping } from './layout/selection-wrapping';
export type { SelectionWrappingPreferences } from './layout/selection-wrapping';
export { workspaceCapabilityPath as capabilityPath } from '@tano.page/protocol';

export const featureDefinitions = [
  { key: 'objectReferences', label: '工作区对象与引用' },
  { key: 'math', label: '数学公式' },
  { key: 'mermaid', label: 'Mermaid 图表' },
  { key: 'wikiLink', label: 'Wiki Links / 文档提及' },
  { key: 'callout', label: '提示块' },
  { key: 'footnotes', label: '脚注' },
  { key: 'embed', label: '嵌入预览' },
  { key: 'html', label: 'HTML 预览' },
  { key: 'enhanced', label: '折叠、标签页、分栏与附件' },
  { key: 'superscript', label: '上标' },
  { key: 'subscript', label: '下标' },
  { key: 'underline', label: '下划线' },
  { key: 'highlight', label: '高亮' },
  { key: 'inlineComment', label: '注释' },
] as const;
export type DocumentFeature = (typeof featureDefinitions)[number]['key'];
export type DocumentFeatures = Record<DocumentFeature, boolean>;
export type MarkdownDialect = 'obsidian' | 'github' | 'pandoc' | 'commonmark';
export type MathRecognition = 'all' | 'dollar' | 'latex';
export type MathSyntax = 'preserve' | 'dollar' | 'latex';
export type BulletListMarker = '-' | '+' | '*';
export type CopyFormat = 'markdown' | 'rich' | 'html' | 'text' | 'wechat' | 'zhihu';
export function normalizeCopyFormat(value: unknown): CopyFormat {
  if (value === 'word') return 'rich';
  return value === 'rich' || value === 'html' || value === 'text' || value === 'wechat' || value === 'zhihu' ? value : 'markdown';
}
export interface WorkspaceCapabilities {
  version: 1;
  features: DocumentFeatures;
  markdownDialect: MarkdownDialect;
  mathSyntax: MathSyntax;
  mathRecognition: MathRecognition;
  bulletListMarker: BulletListMarker;
  /** Shared per-document layout keyed by the stable short file ID; absent means limited width. */
  pageWidthLimits: Record<string, boolean>;
}
export interface EditorPreferences {
  /** Device-local default for copying/cutting from the visual editor. */
  copyFormat?: CopyFormat;
  /** Device-local visual spacing; never inserts characters into Markdown. */
  autoSpacing?: boolean;
  /** Device-local autocomplete that inserts spaces into Markdown while typing. */
  completeTextSpacing?: boolean;
  previewMathWhileEditing: boolean;
  /** Device-local Mermaid preview while editing revealed Markdown source. */
  previewMermaidWhileEditing?: boolean;
  folding: boolean;
  /** Pressing Space in an empty paragraph opens the one-shot AI composer. */
  blankBlockAiShortcut: boolean;
  selectionWrapping?: SelectionWrappingPreferences;
  /** Device-local source editor autocomplete. */
  markdownAutocomplete?: MarkdownAutocompletePreferences;
  /** Syntax recognition defaults on; global punctuation mappings default off. */
  chineseInput?: ChineseInputPreferences;
  /** Device-local editor motion; absent means on. Reduced motion always wins. */
  smoothCaret?: boolean;
  /** Typed text fades in, deleted text fades out. */
  typingMotion?: boolean;
  /** Added blocks rise in, removed blocks fade out, the rest glide. */
  blockMotion?: boolean;
  /** Content below a block glides when the block grows or shrinks. */
  blockResizeMotion?: boolean;
  /** Live Markdown fields (links, code, math, references) open and close smoothly. */
  sourceRevealMotion?: boolean;
  /** Pages and sidebar views build up row by row when they appear. */
  entranceMotion?: boolean;
  /** Turns interface motion (press, panels, popovers) down like the OS setting. */
  reduceInterfaceMotion?: boolean;
  /** Turns editor motion (caret, typing, block, inline source reveal) down independently of interface motion. */
  reduceEditorMotion?: boolean;
}
export const defaultCapabilities: WorkspaceCapabilities = {
  version: 1,
  features: Object.fromEntries(
    featureDefinitions.map(({ key }) => [key, true]),
  ) as DocumentFeatures,
  markdownDialect: 'obsidian',
  mathSyntax: 'preserve',
  mathRecognition: 'all',
  bulletListMarker: '*',
  pageWidthLimits: {},
};
export const defaultEditorPreferences: EditorPreferences = {
  copyFormat: 'markdown',
  autoSpacing: false,
  completeTextSpacing: false,
  previewMathWhileEditing: true,
  previewMermaidWhileEditing: true,
  folding: true,
  blankBlockAiShortcut: true,
  smoothCaret: true,
  typingMotion: true,
  blockMotion: true,
  blockResizeMotion: true,
  sourceRevealMotion: true,
  entranceMotion: true,
  reduceInterfaceMotion: false,
  reduceEditorMotion: false,
};

/** Validate portable policy without discarding unknown fields from newer clients. */
export function parseCapabilities(content: string): WorkspaceCapabilities {
  const value: unknown = JSON.parse(content);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('工作区规则必须是 JSON 对象');
  const data = value as Record<string, unknown>;
  if (data.version !== undefined && data.version !== 1) throw new Error('不支持此工作区规则版本');
  const features = { ...defaultCapabilities.features };
  if (data.features !== undefined) {
    if (!data.features || typeof data.features !== 'object' || Array.isArray(data.features))
      throw new Error('features 必须是对象');
    for (const { key } of featureDefinitions) {
      const enabled = (data.features as Record<string, unknown>)[key];
      if (enabled !== undefined && typeof enabled !== 'boolean')
        throw new Error(`${key} 必须是布尔值`);
      if (typeof enabled === 'boolean') features[key] = enabled;
    }
  }
  const markdownDialect = data.markdownDialect ?? defaultCapabilities.markdownDialect;
  const mathSyntax = data.mathSyntax ?? defaultCapabilities.mathSyntax;
  const mathRecognition = data.mathRecognition ?? defaultCapabilities.mathRecognition;
  if (!['all', 'dollar', 'latex'].includes(String(mathRecognition)))
    throw new Error('未知的公式识别语法');
  const bulletListMarker = data.bulletListMarker ?? defaultCapabilities.bulletListMarker;
  if (!['obsidian', 'github', 'pandoc', 'commonmark'].includes(String(markdownDialect)))
    throw new Error('未知的 Markdown 方言');
  if (!['preserve', 'dollar', 'latex'].includes(String(mathSyntax)))
    throw new Error('未知的公式输出语法');
  if (!['-', '+', '*'].includes(bulletListMarker as string))
    throw new Error('未知的无序列表标记');
  const pageWidthLimits: Record<string, boolean> = {};
  if (data.pageWidthLimits !== undefined) {
    if (!data.pageWidthLimits || typeof data.pageWidthLimits !== 'object' || Array.isArray(data.pageWidthLimits))
      throw new Error('pageWidthLimits 必须是对象');
    for (const [id, limited] of Object.entries(data.pageWidthLimits)) {
      if (!isShortId(id) || typeof limited !== 'boolean')
        throw new Error('pageWidthLimits 必须以文档 ID 对应布尔值');
      pageWidthLimits[id] = limited;
    }
  }
  return {
    version: 1,
    features,
    markdownDialect: markdownDialect as MarkdownDialect,
    mathSyntax: mathSyntax as MathSyntax,
    mathRecognition: mathRecognition as MathRecognition,
    bulletListMarker: bulletListMarker as BulletListMarker,
    pageWidthLimits,
  };
}

export const commandFeatures: Record<string, DocumentFeature> = {
  superscript: 'superscript', subscript: 'subscript', underline: 'underline',
  highlight: 'highlight', inline_comment: 'inlineComment',
  reference: 'objectReferences', 'object-reference': 'objectReferences',
  math: 'math',
  'math-block': 'math',
  mermaid: 'mermaid',
  mention: 'wikiLink',
  callout: 'callout',
  footnote: 'footnotes',
  embed: 'embed',
  toggle: 'enhanced',
  tabs: 'enhanced',
  columns: 'enhanced',
  file: 'enhanced',
};
export function featureEnabled(command: string, features = defaultCapabilities.features) {
  const feature = commandFeatures[command];
  return !feature || features[feature];
}

/** Device shortcuts cannot enable syntax disabled by the workspace. */
export function workspaceWrapping(options: Partial<SelectionWrappingPreferences> | undefined, features = defaultCapabilities.features) {
  const result = { ...options };
  for (const key of ['superscript', 'subscript', 'underline', 'highlight', 'math'] as const)
    if (!features[key]) result[key] = false;
  if (!features.inlineComment) result.comment = false;
  return result;
}

// Policy belongs to the codec instance, never to a process-wide current workspace.
const runtimes = new WeakMap<Ctx, { policy: () => WorkspaceCapabilities; completeSpacing?: () => boolean }>();
export function configureMarkdownRuntime(ctx: Ctx, policy: () => WorkspaceCapabilities, completeSpacing?: () => boolean) {
  runtimes.set(ctx, { policy, completeSpacing });
}
export function markdownPolicy(ctx: Ctx) {
  return runtimes.get(ctx)?.policy() ?? defaultCapabilities;
}
export function completesMarkdownSpacing(ctx: Ctx) {
  return runtimes.get(ctx)?.completeSpacing?.() === true;
}
export function newMathSyntax(policy: WorkspaceCapabilities) {
  return policy.mathSyntax === 'preserve'
    ? policy.markdownDialect === 'pandoc'
      ? 'latex'
      : 'dollar'
    : policy.mathSyntax;
}

/** Recognition changes presentation, never the shared schema or original source. */
export function recognizesMath(policy: WorkspaceCapabilities, delimiter: string) {
  return policy.features.math && (policy.mathRecognition === 'all' ||
    !policy.mathRecognition || policy.mathRecognition === delimiter);
}
