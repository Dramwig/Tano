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
  /** Built-in English template; the language policy picks the reply language. */
  prompt: string;
  icon: Component;
  /** Reference the active note when nothing else is attached yet. */
  attachActiveDocument?: boolean;
}

type Translate = (message: string, values?: readonly unknown[]) => string;

/** Prompts for the note-level starters live in the shared protocol catalog. */
export interface NoteStarterPrompts {
  summary: string;
  polish: string;
  translate: string;
  tasks: string;
}

export function welcomeStarters(
  kind: ComposerContextKind,
  copy: AssistantCopy['starters'],
  notePrompts: NoteStarterPrompts,
  t: Translate,
): WelcomeStarter[] {
  switch (kind) {
    case 'selection':
      return [
        { id: 'selection-explain', label: t('解释这段文字'), icon: MessageCircleQuestion,
          prompt: 'Explain the quoted passage in plain language, covering key terms and how it fits into the surrounding document.' },
        { id: 'selection-rewrite', label: t('改写得更清晰'), icon: Pencil,
          prompt: 'Rewrite the quoted passage so it is clearer and more concise, preserving its meaning and original language.' },
        { id: 'selection-translate', label: t('翻译这段文字'), icon: Languages,
          prompt: 'Translate the quoted passage, choosing an appropriate target language from its content and the conversation context. Preserve its Markdown formatting.' },
        { id: 'selection-continue', label: t('顺着这段继续写'), icon: PenLine,
          prompt: 'Continue writing from the quoted passage, matching the tone, terminology and structure of the document.' },
      ];
    case 'documents':
      return [
        { id: 'documents-compare', label: t('对比这些文档'), icon: GitCompareArrows,
          prompt: 'Compare the referenced documents. Highlight where they agree, where they differ, and anything only one of them covers.' },
        { id: 'documents-synthesize', label: t('综合提炼要点'), icon: Layers,
          prompt: 'Synthesize the referenced documents into one structured summary of their key ideas, citing which document each point comes from.' },
        { id: 'documents-conflicts', label: t('找出矛盾与重复'), icon: SearchCheck,
          prompt: 'Review the referenced documents for contradictions, outdated statements and duplicated content, and list each finding with its sources.' },
        { id: 'documents-tasks', label: t('汇总待办事项'), icon: ListChecks,
          prompt: 'Collect the action items from all referenced documents, including actions, owners and deadlines. Mark unspecified information as to be confirmed.' },
      ];
    case 'attachments':
      return [
        { id: 'attachments-describe', label: t('描述附件内容'), icon: Eye,
          prompt: 'Describe the attached content and point out the details that matter most.' },
        { id: 'attachments-extract', label: t('提取其中的文字'), icon: ScanText,
          prompt: 'Extract the text from the attachments and keep its original structure as Markdown.' },
        { id: 'attachments-note', label: t('整理成一篇笔记'), icon: Combine,
          prompt: 'Organize the attached content into a well-structured Markdown note with a title, sections and key takeaways.' },
        { id: 'attachments-summary', label: t('总结附件要点'), icon: AlignLeft,
          prompt: 'Summarize the key points of the attached content in a short bulleted list.' },
      ];
    case 'workspace':
      return [
        { id: 'workspace-draft', label: t('起草一篇新笔记'), icon: FilePen,
          prompt: 'Help me draft a new note. Ask about the topic and audience first if they are unclear.' },
        { id: 'workspace-brainstorm', label: t('一起头脑风暴'), icon: Lightbulb,
          prompt: 'Brainstorm with me. Ask what I am working on, then offer varied ideas and angles.' },
        { id: 'workspace-search', label: t('在工作区里查找'), icon: Search,
          prompt: 'Search this workspace for notes related to the topic I describe next and summarize what you find, with links to the notes.' },
        { id: 'workspace-plan', label: t('规划下一步计划'), icon: ListChecks,
          prompt: 'Help me plan my next steps. Ask what I want to achieve, then break it into concrete, ordered tasks.' },
      ];
    case 'document':
      return [
        { id: 'note-summary', label: copy.summary, prompt: notePrompts.summary, icon: AlignLeft, attachActiveDocument: true },
        { id: 'note-polish', label: copy.polish, prompt: notePrompts.polish, icon: Pencil, attachActiveDocument: true },
        { id: 'note-translate', label: copy.translate, prompt: notePrompts.translate, icon: Languages, attachActiveDocument: true },
        { id: 'note-tasks', label: copy.tasks, prompt: notePrompts.tasks, icon: CircleCheck, attachActiveDocument: true },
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
