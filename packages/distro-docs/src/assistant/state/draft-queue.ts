// SPDX-License-Identifier: Apache-2.0
import type { ComputedRef, Ref, WritableComputedRef } from 'vue';
import {
  isAssistantModelId,
  type AssistantConnection,
  type AssistantSession,
  type AssistantSkillSummary,
} from '@tano.page/protocol';
import type { AssistantDraftAttachment } from '../context/attachments';
import {
  listAssistantSlashCommands,
  parseSlashCommandInvocation,
  slashCommandRequiresModel,
} from '../composer/slash-commands';
import {
  MAX_QUEUED_MESSAGES,
  cloneDraftSnapshot,
  createQueuedMessage,
  dequeueQueuedMessage,
  enqueueQueuedMessage,
  hasDraftContent,
  removeQueuedMessage,
  reorderQueuedMessage,
  takeLastQueuedMessage,
  type AssistantDraftSnapshot,
  type AssistantQueuedMessage,
} from '../composer/message-queue';
import type { createAssistantSessionSlots, AssistantSessionSlot } from '../session-slots';

export type QueuedSlashCommandResult =
  | 'not-handled'
  | 'continue'
  | 'pause'
  | { sendDraft: AssistantDraftSnapshot };

export type QueuedSlashCommandHandler = (
  draft: AssistantQueuedMessage,
) => Promise<QueuedSlashCommandResult> | QueuedSlashCommandResult;

export interface AssistantDraftQueueDeps {
  queueEnabled: boolean;
  demo: boolean;
  connectionRequiredMessage: string;
  hasTransport: () => boolean;
  getGeneration: () => number;
  sessionSlots: ReturnType<typeof createAssistantSessionSlots>;
  session: Ref<AssistantSession | null>;
  prompt: WritableComputedRef<string>;
  files: WritableComputedRef<string[]>;
  selection: WritableComputedRef<AssistantDraftSnapshot['selection']>;
  attachments: WritableComputedRef<AssistantDraftAttachment[]>;
  pluginContextKeys: WritableComputedRef<string[]>;
  queuedMessages: WritableComputedRef<AssistantQueuedMessage[]>;
  hasDraft: ComputedRef<boolean>;
  error: WritableComputedRef<string>;
  loading: Ref<boolean>;
  applying: Ref<boolean>;
  canUseCodingMode: ComputedRef<boolean>;
  codingMode: Ref<boolean>;
  availableSkills: Ref<AssistantSkillSummary[]>;
  keepsBuiltInPrompt: (slot: AssistantSessionSlot, text: string) => boolean;
  setBuiltInPrompt: (value: string) => void;
  resolveSessionModel: (target?: AssistantSession | null) => {
    resolvedConnection?: AssistantConnection;
    resolvedModel: string;
  };
  askBtw: (rawQuestion: string) => Promise<boolean>;
  compactCurrentSession: (focus?: string, targetSession?: AssistantSession | null) => Promise<boolean>;
  newSession: (options?: { preserveQueue?: boolean; preserveDraft?: boolean }) => void;
  forkSession: (fromMessageId: string, options?: { preserveQueue?: boolean; preserveDraft?: boolean }) => Promise<unknown>;
  setCodingMode: (enabled: boolean) => void;
  toggleCodingMode: () => void;
  executeDraft: (draft: AssistantDraftSnapshot, clearLiveDraft: boolean, targetSession?: AssistantSession) => Promise<void>;
}

export function createAssistantDraftQueue(deps: AssistantDraftQueueDeps) {
  let queuedSlashHandler: QueuedSlashCommandHandler | undefined;

  function captureDraft(): AssistantDraftSnapshot {
    return cloneDraftSnapshot({
      prompt: deps.prompt.value,
      files: deps.files.value,
      selection: deps.selection.value,
      attachments: deps.attachments.value,
      pluginContextKeys: deps.pluginContextKeys.value,
      promptOrigin: deps.keepsBuiltInPrompt(deps.sessionSlots.active.value, deps.prompt.value) ? 'builtin' : 'user',
    });
  }

  function clearLiveComposer(clearSelection = false) {
    deps.prompt.value = '';
    deps.attachments.value = [];
    deps.pluginContextKeys.value = [];
    if (clearSelection) deps.selection.value = null;
  }

  function restoreDraftToComposer(draft: AssistantDraftSnapshot) {
    if (draft.promptOrigin === 'builtin') deps.setBuiltInPrompt(draft.prompt);
    else deps.prompt.value = draft.prompt;
    deps.files.value = [...draft.files];
    deps.selection.value = draft.selection ? { ...draft.selection } : null;
    deps.attachments.value = [...draft.attachments];
    deps.pluginContextKeys.value = [...draft.pluginContextKeys];
  }

  function parseQueuedSlashCommand(draft: AssistantDraftSnapshot, targetSession = deps.session.value) {
    const commands = listAssistantSlashCommands({
      canUseCodingMode: deps.canUseCodingMode.value,
      codingMode: deps.codingMode.value,
      hasMessages: !!targetSession?.messages.length,
      skillCount: deps.availableSkills.value.length,
      demo: deps.demo,
    });
    const parsed = parseSlashCommandInvocation(draft.prompt, commands);
    if (!parsed) return null;
    if (draft.attachments.length && !slashCommandRequiresModel(parsed)) return null;
    return parsed;
  }

  function validateDraftForDispatch(draft: AssistantDraftSnapshot, targetSession = deps.session.value): boolean {
    if (!hasDraftContent(draft)) return false;
    const slot = deps.sessionSlots.forId(targetSession?.id);
    const parsedSlash = parseQueuedSlashCommand(draft, targetSession);
    const requiresModel = !parsedSlash || slashCommandRequiresModel(parsedSlash);
    if (requiresModel) {
      const { resolvedConnection, resolvedModel } = deps.resolveSessionModel(targetSession);
      if (!resolvedConnection) { slot.error.value = deps.connectionRequiredMessage; return false; }
      if (!isAssistantModelId(resolvedModel)) { slot.error.value = '请为当前对话选择模型'; return false; }
    }
    if (draft.prompt.length > 20_000) { slot.error.value = '问题超过 20,000 字，请缩短后发送'; return false; }
    return true;
  }

  function enqueue(override?: Partial<AssistantDraftSnapshot>): boolean {
    if (!deps.hasTransport() || !deps.queueEnabled || deps.applying.value || deps.loading.value) return false;
    if (!override && !deps.hasDraft.value) return false;
    const draft = override
      ? cloneDraftSnapshot({
          prompt: override.prompt ?? '',
          files: override.files ?? [],
          selection: override.selection ?? null,
          attachments: override.attachments ?? [],
          pluginContextKeys: override.pluginContextKeys ?? [],
          promptOrigin: override.promptOrigin ?? 'user',
        })
      : captureDraft();
    if (!validateDraftForDispatch(draft)) return false;
    const queued = createQueuedMessage(draft);
    const result = enqueueQueuedMessage(deps.queuedMessages.value, queued, MAX_QUEUED_MESSAGES);
    if (!result.added) {
      deps.error.value = `待发送队列已满（最多 ${MAX_QUEUED_MESSAGES} 条）`;
      return false;
    }
    deps.queuedMessages.value = result.queue;
    deps.error.value = '';
    if (!override) clearLiveComposer(true);
    return true;
  }

  function setQueuedSlashCommandHandler(handler?: QueuedSlashCommandHandler): () => void {
    queuedSlashHandler = handler;
    return () => {
      if (queuedSlashHandler === handler) queuedSlashHandler = undefined;
    };
  }

  async function tryRunQueuedSlashCommand(
    draft: AssistantQueuedMessage,
    targetSession: AssistantSession | null,
  ): Promise<QueuedSlashCommandResult> {
    const isActive = !targetSession || deps.session.value?.id === targetSession.id;
    if (isActive && queuedSlashHandler) return queuedSlashHandler(draft);
    const parsed = parseQueuedSlashCommand(draft, targetSession);
    if (!parsed) return 'not-handled';
    if (parsed.command.requiresModel && !parsed.command.allowWhileBusy) return 'not-handled';
    switch (parsed.command.id) {
      case 'btw': {
        if (!isActive) return 'pause';
        const question = parsed.args.trim();
        if (!question) return 'pause';
        void deps.askBtw(question);
        return 'continue';
      }
      case 'compact': {
        if (!targetSession?.messages.length) return 'continue';
        const completed = await deps.compactCurrentSession(parsed.args || undefined, targetSession);
        return completed && !deps.sessionSlots.forId(targetSession.id).error.value ? 'continue' : 'pause';
      }
      case 'new': {
        if (!isActive) return 'pause';
        deps.newSession({ preserveQueue: true, preserveDraft: true });
        return parsed.args ? { sendDraft: { ...draft, prompt: parsed.args } } : 'continue';
      }
      case 'fork': {
        if (!isActive) return 'pause';
        const lastMessage = targetSession?.messages.at(-1);
        if (!lastMessage) return parsed.args ? 'pause' : 'continue';
        await deps.forkSession(lastMessage.id, { preserveQueue: true, preserveDraft: true });
        if (deps.error.value) return 'pause';
        return parsed.args ? { sendDraft: { ...draft, prompt: parsed.args } } : 'continue';
      }
      case 'coding': {
        if (!isActive) return 'pause';
        if (!deps.canUseCodingMode.value) return parsed.args ? 'pause' : 'continue';
        if (parsed.args) {
          if (!deps.codingMode.value) deps.setCodingMode(true);
          return { sendDraft: { ...draft, prompt: parsed.args } };
        }
        deps.toggleCodingMode();
        return 'continue';
      }
      default:
        return 'pause';
    }
  }

  async function dispatchQueuedDraft(draft: AssistantQueuedMessage, targetSession?: AssistantSession | null) {
    let target = targetSession ?? deps.session.value;
    let current: AssistantQueuedMessage | undefined = draft;
    while (current) {
      const slot = deps.sessionSlots.forId(target?.id);
      if (!deps.hasTransport() || slot.busy.value || slot.applying.value || deps.loading.value) return;
      const epoch = deps.getGeneration();
      const wasActive = !target || deps.session.value?.id === target.id;
      const outcome = await tryRunQueuedSlashCommand(current, target);
      if (outcome === 'not-handled') {
        await deps.executeDraft(current, false, target ?? undefined);
        return;
      }
      if (wasActive && deps.session.value && deps.session.value.id !== target?.id) {
        target = deps.session.value;
      }
      const activeSlot = deps.sessionSlots.forId(target?.id);
      if (epoch !== deps.getGeneration() || activeSlot.busy.value || activeSlot.applying.value || deps.loading.value) return;
      if (typeof outcome === 'object' && 'sendDraft' in outcome) {
        await deps.executeDraft(outcome.sendDraft, false, target ?? undefined);
        return;
      }
      if (activeSlot.steerPending) {
        current = activeSlot.steerPending;
        activeSlot.steerPending = undefined;
        continue;
      }
      if (outcome === 'pause' || activeSlot.pendingUserInput.value || !deps.queueEnabled || !activeSlot.queuedMessages.value.length) return;
      const next = dequeueQueuedMessage(activeSlot.queuedMessages.value);
      activeSlot.queuedMessages.value = next.queue;
      current = next.item;
    }
  }

  function removeQueued(id: string) {
    const result = removeQueuedMessage(deps.queuedMessages.value, id);
    deps.queuedMessages.value = result.queue;
  }

  function reorderQueued(id: string, toIndex: number) {
    if (!deps.queueEnabled || deps.applying.value || deps.loading.value) return;
    deps.queuedMessages.value = reorderQueuedMessage(deps.queuedMessages.value, id, toIndex);
  }

  function editQueued(id?: string): boolean {
    if (!deps.queueEnabled || deps.applying.value || deps.loading.value) return false;
    const taken = id ? removeQueuedMessage(deps.queuedMessages.value, id) : takeLastQueuedMessage(deps.queuedMessages.value);
    if (!taken.item) return false;
    let nextQueue = taken.queue;
    if (deps.hasDraft.value) {
      const current = createQueuedMessage(captureDraft());
      const pushed = enqueueQueuedMessage(nextQueue, current, MAX_QUEUED_MESSAGES);
      if (!pushed.added) {
        deps.error.value = `待发送队列已满（最多 ${MAX_QUEUED_MESSAGES} 条）`;
        return false;
      }
      nextQueue = pushed.queue;
    }
    deps.queuedMessages.value = nextQueue;
    deps.error.value = '';
    restoreDraftToComposer(taken.item);
    return true;
  }

  async function steerQueued(id: string) {
    if (!deps.hasTransport() || !deps.queueEnabled || deps.applying.value || deps.loading.value) return;
    const target = deps.session.value;
    const slot = deps.sessionSlots.forId(target?.id);
    const taken = removeQueuedMessage(slot.queuedMessages.value, id);
    if (!taken.item) return;
    if (!validateDraftForDispatch(taken.item, target)) return;
    slot.queuedMessages.value = taken.queue;
    if (slot.busy.value) {
      if (slot.steerPending) slot.queuedMessages.value = [slot.steerPending, ...slot.queuedMessages.value];
      slot.steerPending = taken.item;
      slot.controller?.abort();
      return;
    }
    await dispatchQueuedDraft(taken.item, target);
  }

  async function steerDraft() {
    if (!deps.hasTransport() || !deps.queueEnabled || deps.applying.value || deps.loading.value || !deps.hasDraft.value) return;
    const target = deps.session.value;
    const slot = deps.sessionSlots.forId(target?.id);
    const draft = captureDraft();
    if (!validateDraftForDispatch(draft, target)) return;
    const item = createQueuedMessage(draft);
    slot.error.value = '';
    clearLiveComposer(true);
    if (slot.busy.value) {
      if (slot.steerPending) slot.queuedMessages.value = [slot.steerPending, ...slot.queuedMessages.value];
      slot.steerPending = item;
      slot.controller?.abort();
      return;
    }
    if (slot.pendingUserInput.value) {
      slot.pendingUserInput.value.request.status = 'cancelled';
      delete slot.pendingUserInput.value.request.answers;
      deps.sessionSlots.setPendingUserInput(target?.id, null);
      slot.answerUserInput = undefined;
    }
    await dispatchQueuedDraft(item, target);
  }

  async function resumeQueue() {
    const target = deps.session.value;
    const slot = deps.sessionSlots.forId(target?.id);
    if (!deps.hasTransport() || !deps.queueEnabled || slot.busy.value || slot.applying.value || deps.loading.value || !slot.queuedMessages.value.length) return;
    const next = dequeueQueuedMessage(slot.queuedMessages.value);
    if (!next.item) return;
    slot.queuedMessages.value = next.queue;
    await dispatchQueuedDraft(next.item, target);
  }

  return {
    captureDraft,
    clearLiveComposer,
    restoreDraftToComposer,
    parseQueuedSlashCommand,
    validateDraftForDispatch,
    enqueue,
    setQueuedSlashCommandHandler,
    tryRunQueuedSlashCommand,
    dispatchQueuedDraft,
    removeQueued,
    reorderQueued,
    editQueued,
    steerQueued,
    steerDraft,
    resumeQueue,
  };
}
