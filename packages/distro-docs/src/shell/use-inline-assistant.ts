// SPDX-License-Identifier: Apache-2.0
import { ref, shallowRef, type Ref } from 'vue';
import type { EditorSelectionContext } from '@tano.page/editor/selection-context';
import type { WorkbenchExtensions } from '@tano.page/workbench/runtime';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions/registry';
import type {
  WorkbenchButterflyHandle,
  WorkbenchInlineAssistantController,
  WorkbenchInlineAssistantTarget,
  WorkbenchSelectionTodoSession,
} from '@tano.page/workbench/shell/contributions/types';
import type { OpenDocument } from '@tano.page/workbench/shell/contracts/workbench-session';
import type { WindowContext } from '@tano.page/workbench/windows/context';
import type MarkdownEditor from '@tano.page/editor';
import type SourceEditor from '@tano.page/editor/source-editor';
import type { DocumentComments } from '@tano.page/workbench/shell/workbench-async-components';

export type InlineAssistantTarget = WorkbenchInlineAssistantTarget;

export interface InlineAssistantDeps {
  store: unknown;
  butterfly: WorkbenchButterflyHandle;
  editing: WorkbenchExtensions['editing'];
  activeWindow: Ref<WindowContext>;
  sidebar: Ref<boolean>;
  paneEditors: Map<string, InstanceType<typeof MarkdownEditor>>;
  paneSourceEditors: Map<string, InstanceType<typeof SourceEditor>>;
  paneComments: Map<string, InstanceType<typeof DocumentComments>>;
  paneSelections: Record<string, EditorSelectionContext>;
  paneSourceSelections: Record<string, boolean>;
  paneSource: (id: string) => boolean;
  paneReadonly: (doc: OpenDocument) => boolean;
  restoreActiveEditorFocus: (canFocus: () => boolean) => void;
  paneButterflyScope: (paneId: string, fileId: string) => string;
}

function createNoopInlineAssistant(): WorkbenchInlineAssistantController {
  return {
    inlineAssistant: shallowRef<WorkbenchInlineAssistantTarget | undefined>(),
    inlineAssistantPrompt: ref(''),
    inlineAssistantState: ref<'input' | 'loading' | 'completed' | 'response' | 'error'>('input'),
    inlineAssistantError: ref(''),
    inlineAssistantMessage: ref(''),
    assistantTaskActive: () => false,
    closeInlineAssistant: () => {},
    openInlineAssistant: () => {},
    submitInlineAssistant: async () => {},
    openBlankBlockAssistant: () => {},
    undoInlineAssistant: async () => {},
    continueInlineConversation: () => {},
    selectionTodo: shallowRef<WorkbenchSelectionTodoSession | undefined>(),
    showSourceTodo: () => false,
    beginSelectionTodo: () => {},
    openAssistant: () => {},
    toggleAssistant: () => {},
    startDocumentDraft: () => {},
    discussWithAssistant: () => {},
  };
}

/**
 * Pure shell bridge for inline assistant interactions.
 * Delegates to the `tano.assistant` service when active and cleanly degrades to no-op
 * controls when `tano.assistant` is omitted or unloaded — zero static business imports.
 */
export function useInlineAssistant(deps: InlineAssistantDeps): WorkbenchInlineAssistantController {
  const contributions = useWorkbenchContributions();
  const service = contributions.service('assistant');
  if (service) {
    return service.createInlineController(deps as unknown as Record<string, unknown>);
  }
  return createNoopInlineAssistant();
}
