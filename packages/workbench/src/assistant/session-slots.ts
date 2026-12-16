// SPDX-License-Identifier: Apache-2.0
import { computed, reactive, ref, shallowRef, type Ref, type ShallowRef } from 'vue';
import type { AssistantQuestionAnswer, AssistantUserInput } from '@tano.page/protocol';
import type { AssistantDraftAttachment } from './context/attachments';
import type { AssistantQueuedMessage } from './composer/message-queue';
import type { StickyWorkflowMode } from './composer/workflow-commands';

export interface AssistantBtwState {
  id: string;
  question: string;
  answer: string;
  state: 'running' | 'completed' | 'cancelled' | 'failed';
  error?: string;
}

export interface PendingUserInputState {
  request: AssistantUserInput;
  step: number;
  values: string[];
  submitting: boolean;
}

export interface AssistantSelectionState {
  fileId: string;
  text: string;
  from?: number;
  to?: number;
}

export interface AssistantReplyTarget {
  label: string;
  draft: (body: string) => Promise<void>;
}

export interface AssistantSessionSlot {
  busy: Ref<boolean>;
  stopping: Ref<boolean>;
  applying: Ref<boolean>;
  progress: Ref<string>;
  error: Ref<string>;
  workflowMode: Ref<StickyWorkflowMode | null>;
  pendingUserInput: Ref<PendingUserInputState | null>;
  queuedMessages: Ref<AssistantQueuedMessage[]>;
  prompt: Ref<string>;
  files: Ref<string[]>;
  pluginContextKeys: Ref<string[]>;
  attachments: ShallowRef<AssistantDraftAttachment[]>;
  selection: Ref<AssistantSelectionState | null>;
  replyTarget: ShallowRef<AssistantReplyTarget | null>;
  btw: Ref<AssistantBtwState | null>;
  builtInPrompt: string | undefined;
  controller: AbortController | undefined;
  answerUserInput: ((id: string, answers: AssistantQuestionAnswer[]) => Promise<void>) | undefined;
  steerPending: AssistantQueuedMessage | undefined;
  btwController: AbortController | undefined;
  btwGeneration: number;
}

function createEmptySlot(): AssistantSessionSlot {
  return {
    busy: ref(false),
    stopping: ref(false),
    applying: ref(false),
    progress: ref(''),
    error: ref(''),
    workflowMode: ref<StickyWorkflowMode | null>(null),
    pendingUserInput: ref<PendingUserInputState | null>(null),
    queuedMessages: ref<AssistantQueuedMessage[]>([]),
    prompt: ref(''),
    files: ref<string[]>([]),
    pluginContextKeys: ref<string[]>([]),
    attachments: shallowRef<AssistantDraftAttachment[]>([]),
    selection: ref<AssistantSelectionState | null>(null),
    replyTarget: shallowRef<AssistantReplyTarget | null>(null),
    btw: ref<AssistantBtwState | null>(null),
    builtInPrompt: undefined,
    controller: undefined,
    answerUserInput: undefined,
    steerPending: undefined,
    btwController: undefined,
    btwGeneration: 0,
  };
}

function resetSlot(slot: AssistantSessionSlot) {
  slot.btwGeneration++;
  slot.btwController?.abort();
  slot.btwController = undefined;
  slot.steerPending = undefined;
  slot.controller?.abort();
  slot.controller = undefined;
  slot.answerUserInput = undefined;
  slot.builtInPrompt = undefined;
  slot.busy.value = false;
  slot.stopping.value = false;
  slot.applying.value = false;
  slot.progress.value = '';
  slot.error.value = '';
  slot.workflowMode.value = null;
  slot.pendingUserInput.value = null;
  slot.queuedMessages.value = [];
  slot.prompt.value = '';
  slot.files.value = [];
  slot.pluginContextKeys.value = [];
  slot.attachments.value = [];
  slot.selection.value = null;
  slot.replyTarget.value = null;
  slot.btw.value = null;
}

export function createAssistantSessionSlots(getActiveSessionId: () => string | null | undefined) {
  const slots = new Map<string, AssistantSessionSlot>();
  const fallbackSlot = createEmptySlot();
  const busyIds = reactive(new Set<string>());
  const applyingIds = reactive(new Set<string>());
  const waitingIds = reactive(new Set<string>());

  function forId(id?: string | null): AssistantSessionSlot {
    if (!id) return fallbackSlot;
    let slot = slots.get(id);
    if (!slot) {
      slot = createEmptySlot();
      slots.set(id, slot);
    }
    return slot;
  }

  const active = computed(() => forId(getActiveSessionId()));

  function setBusy(id: string | null | undefined, value: boolean) {
    const slot = forId(id);
    slot.busy.value = value;
    if (!id) return;
    if (value) busyIds.add(id);
    else busyIds.delete(id);
  }

  function setApplying(id: string | null | undefined, value: boolean) {
    const slot = forId(id);
    slot.applying.value = value;
    if (!id) return;
    if (value) applyingIds.add(id);
    else applyingIds.delete(id);
  }

  function setPendingUserInput(id: string | null | undefined, value: PendingUserInputState | null) {
    const slot = forId(id);
    slot.pendingUserInput.value = value;
    if (!id) return;
    if (value) waitingIds.add(id);
    else waitingIds.delete(id);
  }

  function startRequest(id: string | null | undefined): AbortController {
    const slot = forId(id);
    const abort = new AbortController();
    slot.controller = abort;
    slot.stopping.value = false;
    abort.signal.addEventListener(
      'abort',
      () => {
        if (slot.controller === abort) slot.stopping.value = true;
      },
      { once: true },
    );
    return abort;
  }

  function stopSlot(slot: AssistantSessionSlot, restoreSteer = true) {
    if (restoreSteer && slot.steerPending) {
      slot.queuedMessages.value = [slot.steerPending, ...slot.queuedMessages.value];
      slot.steerPending = undefined;
    } else if (!restoreSteer) {
      slot.steerPending = undefined;
    }
    slot.controller?.abort();
  }

  function stopSession(id?: string | null) {
    stopSlot(forId(id ?? getActiveSessionId()), true);
  }

  function stopAll(restoreSteer = false) {
    stopSlot(fallbackSlot, restoreSteer);
    for (const slot of slots.values()) stopSlot(slot, restoreSteer);
  }

  function dismissBtw(id?: string | null) {
    const slot = forId(id ?? getActiveSessionId());
    slot.btwGeneration++;
    slot.btwController?.abort();
    slot.btwController = undefined;
    slot.btw.value = null;
  }

  function transferTo(fromId: string | null | undefined, toId: string, options: { queue?: boolean; draft?: boolean }) {
    const from = forId(fromId);
    const to = forId(toId);
    if (from === to) return;
    if (options.draft) {
      to.builtInPrompt = from.builtInPrompt;
      to.prompt.value = from.prompt.value;
      to.files.value = [...from.files.value];
      to.attachments.value = [...from.attachments.value];
      to.pluginContextKeys.value = [...from.pluginContextKeys.value];
      to.selection.value = from.selection.value ? { ...from.selection.value } : null;
      from.builtInPrompt = undefined;
      from.prompt.value = '';
      from.files.value = [];
      from.attachments.value = [];
      from.pluginContextKeys.value = [];
      from.selection.value = null;
    }
    if (options.queue) {
      to.queuedMessages.value = [...from.queuedMessages.value];
      to.steerPending = from.steerPending;
      from.queuedMessages.value = [];
      from.steerPending = undefined;
    }
  }

  function deleteSlot(id: string) {
    const existing = slots.get(id);
    if (existing) resetSlot(existing);
    slots.delete(id);
    busyIds.delete(id);
    applyingIds.delete(id);
    waitingIds.delete(id);
  }

  function resetAll() {
    resetSlot(fallbackSlot);
    for (const slot of slots.values()) resetSlot(slot);
    slots.clear();
    busyIds.clear();
    applyingIds.clear();
    waitingIds.clear();
  }

  const anyBusy = computed(() => busyIds.size > 0 || fallbackSlot.busy.value);
  const anyApplying = computed(() => applyingIds.size > 0 || fallbackSlot.applying.value);
  const runningSessionIds = computed(() => [...new Set([...busyIds, ...applyingIds])]);

  return {
    active,
    forId,
    setBusy,
    setApplying,
    setPendingUserInput,
    startRequest,
    stopSession,
    stopAll,
    dismissBtw,
    transferTo,
    deleteSlot,
    resetAll,
    anyBusy,
    anyApplying,
    runningSessionIds,
    isSessionBusy: (id: string) => busyIds.has(id),
    isSessionApplying: (id: string) => applyingIds.has(id),
    isSessionWaiting: (id: string) => waitingIds.has(id),
  };
}
