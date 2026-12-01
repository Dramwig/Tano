import type { Component } from 'vue';
import {
  AlignLeft,
  CircleCheck,
  Combine,
  FilePen,
  GitCompareArrows,
  Languages,
  Layers,
  Lightbulb,
  ListChecks,
  MessageCircleQuestion,
  Pencil,
  PenLine,
  ScanText,
  Search,
  SearchCheck,
  Eye,
} from 'lucide-vue-next';
import type { AssistantCopy } from '@tano/protocol/assistant-language';

/**
 * What the composer currently carries. The welcome screen adapts its heading
 * and starters to it so each state advertises the actions that fit.
 */
export type ComposerContextKind = 'selection' | 'document' | 'documents' | 'attachments' | 'workspace';

export interface ComposerContextState {
  hasSelection: boolean;
  fileCount: number;
  attachmentCount: number;
  hasActiveDocument: boolean;
}

export function composerContextKind(state: ComposerContextState): ComposerContextKind {
  if (state.hasSelection) return 'selection';
  if (state.fileCount >= 2) return 'documents';
  if (state.attachmentCount > 0 && state.fileCount === 0) return 'attachments';
  if (state.fileCount === 1 || state.hasActiveDocument) return 'document';
  return 'workspace';
}

export interface WelcomeStarter {
  id: string;
  label: string;
  /** Localized starter prompt matching the current UI language. */
  prompt: string;
  icon: Component;
  /** Reference the active note when nothing else is attached yet. */
  attachActiveDocument?: boolean;
}

type Translate = (message: string, values?: readonly unknown[]) => string;

export function welcomeStarters(
  kind: ComposerContextKind,
  copy: AssistantCopy['starters'],
  t: Translate,
): WelcomeStarter[] {
  switch (kind) {
    case 'selection':
      return [
        { id: 'selection-explain', label: t('解释这段文字'), icon: MessageCircleQuestion,
          prompt: t('请用通俗易懂的语言解释这段引用内容，说明关键概念以及它在上下文中的作用。') },
        { id: 'selection-rewrite', label: t('改写得更清晰'), icon: Pencil,
          prompt: t('请改写这段引用内容，使其更清晰简洁，同时保留原意和原文语言。') },
        { id: 'selection-translate', label: t('翻译这段文字'), icon: Languages,
          prompt: t('请结合这段引用内容与对话上下文，将其翻译为合适的目标语言，并保留原有的 Markdown 格式。') },
        { id: 'selection-continue', label: t('顺着这段继续写'), icon: PenLine,
          prompt: t('请顺着这段引用内容继续写，保持与原文一致的语气、术语和结构。') },
      ];
    case 'documents':
      return [
        { id: 'documents-compare', label: t('对比这些文档'), icon: GitCompareArrows,
          prompt: t('请对比这些参考文档，指出它们的共同点、差异点，以及仅在某篇文档中出现的内容。') },
        { id: 'documents-synthesize', label: t('综合提炼要点'), icon: Layers,
          prompt: t('请综合这些参考文档，整理成一份结构化的核心要点总结，并标注每条要点的来源文档。') },
        { id: 'documents-conflicts', label: t('找出矛盾与重复'), icon: SearchCheck,
          prompt: t('请检查这些参考文档中的矛盾、过时表述和重复内容，并逐条列出及注明来源。') },
        { id: 'documents-tasks', label: t('汇总待办事项'), icon: ListChecks,
          prompt: t('请汇总所有参考文档中的待办事项，列出行动、负责人和截止时间；未明确的信息请标为待确认。') },
      ];
    case 'attachments':
      return [
        { id: 'attachments-describe', label: t('描述附件内容'), icon: Eye,
          prompt: t('请描述这些附件的内容，并指出其中最关键的细节。') },
        { id: 'attachments-extract', label: t('提取其中的文字'), icon: ScanText,
          prompt: t('请提取附件中的文字，并按原有结构整理为 Markdown。') },
        { id: 'attachments-note', label: t('整理成一篇笔记'), icon: Combine,
          prompt: t('请将附件内容整理成一篇结构清晰的 Markdown 笔记，包含标题、章节和核心要点。') },
        { id: 'attachments-summary', label: t('总结附件要点'), icon: AlignLeft,
          prompt: t('请用简短的项目符号列表总结附件内容的核心要点。') },
      ];
    case 'workspace':
      return [
        { id: 'workspace-draft', label: t('起草一篇新笔记'), icon: FilePen,
          prompt: t('请帮我起草一篇新笔记。如果主题和受众还不明确，请先向我确认。') },
        { id: 'workspace-brainstorm', label: t('一起头脑风暴'), icon: Lightbulb,
          prompt: t('请和我一起头脑风暴。先问问我正在做什么，然后从不同角度给出多样化的想法。') },
        { id: 'workspace-search', label: t('在工作区里查找'), icon: Search,
          prompt: t('请在这个工作区中查找与我接下来描述的主题相关的笔记，总结找到的内容并附上笔记链接。') },
        { id: 'workspace-plan', label: t('规划下一步计划'), icon: ListChecks,
          prompt: t('请帮我规划下一步计划。先问问我想达成什么目标，再拆解为具体、有序的任务。') },
      ];
    case 'document':
      return [
        { id: 'note-summary', label: copy.summary, prompt: t('请总结这篇笔记，提炼核心观点与重点。'), icon: AlignLeft, attachActiveDocument: true },
        { id: 'note-polish', label: copy.polish, prompt: t('请直接润色这篇笔记，保留原意与原文语言，让表达更清晰自然。'), icon: Pencil, attachActiveDocument: true },
        { id: 'note-translate', label: copy.translate, prompt: t('请结合这篇笔记的内容与对话上下文，将其翻译为合适的目标语言，并保留原有的 Markdown 格式。'), icon: Languages, attachActiveDocument: true },
        { id: 'note-tasks', label: copy.tasks, prompt: t('请从这篇笔记中提取待办事项，列出行动、负责人和截止时间；未明确的信息请标为待确认。'), icon: CircleCheck, attachActiveDocument: true },
      ];
  }
}

export function welcomeHeading(kind: ComposerContextKind, t: Translate): string {
  switch (kind) {
    case 'selection': return t('想对这段文字做什么？');
    case 'documents': return t('想对这些文档做什么？');
    case 'attachments': return t('想怎么处理这些附件？');
    default: return t('今天想从哪里开始？');
  }
}

/** The welcome list always shows exactly this many starters. */
export const WELCOME_STARTER_LIMIT = 4;

/**
 * Merge workbench/plugin starters into the context starters without growing
 * the list. They need no reference, so they take the leading slots only when
 * nothing is referenced; with a quote or documents attached, the context
 * actions stay in front.
 */
export function mergeWelcomeStarters<T, E>(
  kind: ComposerContextKind,
  context: readonly T[],
  extensions: readonly E[],
): (T | E)[] {
  const ordered = kind === 'workspace' ? [...extensions, ...context] : [...context];
  return ordered.slice(0, WELCOME_STARTER_LIMIT);
}
