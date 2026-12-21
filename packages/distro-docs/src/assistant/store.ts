import { computed, onScopeDispose, ref, watch } from 'vue';
import { defineStore, getActivePinia } from 'pinia';
import {
  fileHandlers,
  isAssistantModelId,
  parseAssistantSession,
  parseAssistantAnswers,
  relativeWorkspaceReference,
} from '@tano.page/protocol';
import type { AssistantQuestion, AssistantQuestionAnswer, AssistantUserInput, FileEntry } from '@tano.page/protocol';
import type { AssistantActivity, AssistantConnection, AssistantQuotaResult, AssistantMessage, AssistantProposal, AssistantReasoningSelection, AssistantSession, AssistantSkillSummary, AssistantSource, AssistantTranscriptionRequest } from '@tano.page/protocol';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { nativeAttachments } from '@tano.page/workspace/files/attachments';
import { recordHelpCompleted } from '@tano.page/workbench/help/help-checklist';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { currentAssistantTransport } from './distro/native';
import { demoAssistantTransport, nativeAssistantTransport } from './transport';
import { runAssistant, AssistantWaitingError } from './engine';
import { AssistantRunError } from './completion';
import type { AssistantTextPhase } from './completion';
import { assistantHistory, assistantToolLabel } from './results';
import { t, uiLocale } from '@tano.page/workbench/i18n/i18n';
import { assistantCopy, assistantTaskPrompts, formatAssistantText } from './language';
import { assistantAttachmentBytes, describeAssistantAttachment, maxAssistantAttachments, readAssistantAttachments } from './context/attachments';
import type { AssistantDraftAttachment } from './context/attachments';
import { extractAttachment } from './distro/ports/document-ports';
import { isReadableOfficeOrPdfPath } from './agents/office-reader';
import {
  extractPluginContextMentions,
} from '@tano.page/workbench/plugins/agent-tools/contracts';
import { runPluginAiCompletion } from './agents/plugin-completion';
import { createAssistantConnectionActions } from './context/connection-actions';
import { loadCodingProjectRules, type ManagedDocumentBridge } from './agents/coding-harness';
import { loadExternalMcpBridge } from './agents/mcp-client';
import { buildAssistantPluginBridge } from './agents/plugin-bridge-builder';
import { resolveTrustedAssistantTools } from '@tano.page/workbench/shell/contributions/assistant-tools';
import type { AssistantAgentSuiteEvent } from '@tano.page/protocol';
import { buildAssistantSkillRegistry, listAvailableSkills } from './skills';
import { buildForkedSession, compactSessionWithLlm, rollbackCodeCheckpoint } from './context/compaction';
import { memoryRegistry } from './context/memory';
import { ASSISTANT_TAB_ID } from './context/navigation';
import { createAssistantProposalActions } from './context/proposal-actions';
import {
  resolveWorkflowRuntimePolicy,
  type StickyWorkflowMode,
} from './composer/workflow-commands';
import {
  listAssistantSlashCommands,
  parseSlashCommandInvocation,
  slashCommandRequiresModel,
} from './composer/slash-commands';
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
} from './composer/message-queue';
import {
  createAssistantSessionSlots,
  type AssistantBtwState,
  type AssistantSessionSlot,
} from './session-slots';

export type { AssistantBtwState } from './session-slots';

export type AssistantConnectionCheck = { fingerprint: string; elapsedMs?: number; checkedAt?: number; message: string; failed: boolean };

export type AssistantDisplayMode = 'sidebar' | 'floating' | 'fullscreen' | 'window';

export type QueuedSlashCommandResult =
  | 'not-handled'
  | 'continue'
  | 'pause'
  | { sendDraft: AssistantDraftSnapshot };
export type QueuedSlashCommandHandler = (
  draft: AssistantQueuedMessage,
) => Promise<QueuedSlashCommandResult> | QueuedSlashCommandResult;

export const assistantConnectionRequiredMessage = '请先配置模型连接';

const displayModePreferenceKey = 'tano.preference.assistantDisplayMode';
const codingModePreferenceKey = 'tano.preference.assistantCodingMode';
const autoReferenceActiveFilePreferenceKey = 'tano.preference.assistantAutoReferenceActiveFile';
const eagerUiTreePreferenceKey = 'tano.preference.assistantEagerUiTree';
function preferredDisplayMode(): 'sidebar' | 'floating' {
  try { return localStorage.getItem(displayModePreferenceKey) === 'sidebar' ? 'sidebar' : 'floating'; }
  catch { return 'floating'; }
}
function preferredCodingMode(): boolean {
  try { return localStorage.getItem(codingModePreferenceKey) !== '0'; }
  catch { return true; }
}
function preferredAutoReferenceActiveFile(): boolean {
  try { return localStorage.getItem(autoReferenceActiveFilePreferenceKey) !== '0'; }
  catch { return true; }
}
function preferredEagerUiTree(): boolean {
  try { return localStorage.getItem(eagerUiTreePreferenceKey) === '1'; }
  catch { return false; }
}

export const useAssistantStore = defineStore('assistant', () => createAssistantState());
export const useInlineAssistantStore = defineStore('inline-assistant', () => createAssistantState(true));

/** Separate task controllers and sessions, with the same guarded execution path. */
export interface BackgroundAssistantHooks {
  workspace?: ReturnType<typeof useWorkspaceStore>;
  runtime?: ReturnType<typeof useWorkbenchRuntime>;
  guard(): Promise<void>;
  askUser(questions: AssistantQuestion[]): Promise<never>;
}
export function createAssistantState(inline = false, background?: BackgroundAssistantHooks) {
  const workspace = background?.workspace ?? useWorkspaceStore();
  const runtime = background?.runtime ?? useWorkbenchRuntime();
  const pinia = getActivePinia();
  const transport = runtime.assistant ?? (runtime.native && !runtime.mobile && runtime.adapter.mode === 'desktop'
    ? (pinia && !background ? currentAssistantTransport(pinia, () => nativeAssistantTransport(pinia)) : nativeAssistantTransport(pinia)) : runtime.adapter.mode === 'demo' ? demoAssistantTransport() : undefined);
  const available = !!transport;
  const demo = !!transport?.demo;
  const canConfigure = transport?.canConfigure !== false;
  const canUseCodingMode = computed(
    () =>
      !inline &&
      !background &&
      runtime.native &&
      !runtime.mobile &&
      runtime.adapter.mode === 'desktop' &&
      !workspace.workspace?.readOnly,
  );
  const codingMode = ref<boolean>(inline || background ? false : preferredCodingMode());
  const opened = ref(false), loading = ref(false);
  const sessions = ref<AssistantSession[]>([]);
  const externalSessions = ref<AssistantSession[]>([]);
  const session = ref<AssistantSession | null>(null);
  const sessionSlots = createAssistantSessionSlots(() => session.value?.id);
  const busy = computed({
    get: () => sessionSlots.active.value.busy.value,
    set: (value: boolean) => sessionSlots.setBusy(session.value?.id, value),
  });
  const stopping = computed({
    get: () => sessionSlots.active.value.stopping.value,
    set: (value: boolean) => { sessionSlots.active.value.stopping.value = value; },
  });
  const applying = computed({
    get: () => sessionSlots.active.value.applying.value,
    set: (value: boolean) => sessionSlots.setApplying(session.value?.id, value),
  });
  const workflowMode = computed({
    get: () => sessionSlots.active.value.workflowMode.value,
    set: (value: StickyWorkflowMode | null) => { sessionSlots.active.value.workflowMode.value = value; },
  });
  function setWorkflowMode(mode: StickyWorkflowMode | null) {
    if (inline || background) return;
    workflowMode.value = mode;
  }
  const btw = computed({
    get: () => sessionSlots.active.value.btw.value,
    set: (value: AssistantBtwState | null) => { sessionSlots.active.value.btw.value = value; },
  });
  function stopBtw() {
    sessionSlots.active.value.btwController?.abort();
  }
  function dismissBtw(sessionId?: string) {
    sessionSlots.dismissBtw(sessionId);
  }
  async function askBtw(rawQuestion: string): Promise<boolean> {
    const question = rawQuestion.trim();
    if (!question || !transport || inline || background) return false;
    const targetId = session.value?.id;
    const slot = sessionSlots.forId(targetId);
    if (!connection.value) { slot.error.value = assistantConnectionRequiredMessage; return false; }
    if (!isAssistantModelId(modelId.value)) { slot.error.value = '请为当前对话选择模型'; return false; }
    if (question.length > 20_000) { slot.error.value = '问题超过 20,000 字，请缩短后发送'; return false; }
    const config = { ...connection.value };
    const model = modelId.value;
    const effort = config.kind === 'codex-cli' ? reasoningEffort.value : undefined;
    const requestLocale = uiLocale.value;
    const wsId = workspace.workspace?.id ?? 'ephemeral';
    slot.btwController?.abort();
    const abort = new AbortController();
    slot.btwController = abort;
    const runGen = ++slot.btwGeneration;
    const id = crypto.randomUUID();
    slot.btw.value = { id, question, answer: '', state: 'running' };
    // Read-only snapshot of recent main-thread history so /btw understands references without polluting main session.
    const recentHistory = assistantHistory(session.value?.messages ?? []).slice(-6);
    try {
      await runAssistant({
        transport,
        connectionId: config.id,
        model,
        reasoningEffort: effort,
        tools: false,
        readOnly: true,
        maxRounds: 1,
        mode: 'sidebar',
        locale: requestLocale,
        promptOrigin: 'user',
        workspaceId: wsId,
        runId: `btw-${id}`,
        sources: [],
        history: recentHistory,
        rules: [
          {
            path: 'workflow://btw',
            content:
              '当前是 /btw（顺便问一下）临时插问，独立于主对话上下文且不会写入主会话历史。请直接、简洁、准确地回答用户的这个临时问题，不要修改任何文件，也不要延续或打断主任务流程。',
          },
        ],
        prompt: question,
        signal: abort.signal,
        delta: text => {
          if (runGen !== slot.btwGeneration || !slot.btw.value || slot.btw.value.id !== id) return;
          slot.btw.value.answer += text;
        },
        proposal: () => {},
        progress: () => {},
      });
      if (runGen === slot.btwGeneration && slot.btw.value?.id === id) {
        slot.btw.value.state = 'completed';
      }
      return true;
    } catch (reason) {
      if (runGen === slot.btwGeneration && slot.btw.value?.id === id) {
        const cancelled = abort.signal.aborted;
        slot.btw.value.state = cancelled ? 'cancelled' : 'failed';
        if (!cancelled) slot.btw.value.error = String(reason);
      }
      return false;
    } finally {
      if (slot.btwController === abort) slot.btwController = undefined;
    }
  }
  function setCodingMode(enabled: boolean) {
    if (inline || background || busy.value || loading.value || applying.value) return;
    codingMode.value = enabled;
    try {
      localStorage.setItem(codingModePreferenceKey, enabled ? '1' : '0');
    } catch {
      /* Storage may be unavailable. */
    }
  }
  function toggleCodingMode() {
    if (!canUseCodingMode.value) return;
    setCodingMode(!codingMode.value);
  }
  const autoReferenceActiveFile = ref(preferredAutoReferenceActiveFile());
  function setAutoReferenceActiveFile(enabled: boolean) {
    autoReferenceActiveFile.value = enabled;
    try {
      localStorage.setItem(autoReferenceActiveFilePreferenceKey, enabled ? '1' : '0');
    } catch {
      /* Storage may be unavailable. */
    }
  }
  const eagerUiTree = ref<boolean>(inline || background ? false : preferredEagerUiTree());
  function setEagerUiTree(enabled: boolean) {
    if (inline || background) return;
    eagerUiTree.value = enabled;
    try {
      localStorage.setItem(eagerUiTreePreferenceKey, enabled ? '1' : '0');
    } catch {
      /* Storage may be unavailable. */
    }
  }
  const displayMode = ref<AssistantDisplayMode>(inline ? 'floating' : preferredDisplayMode());
  const fullscreenTabId = ref('');
  const fullscreenPaneId = computed(() => workspace.panes.find(pane => pane.tabs.includes(fullscreenTabId.value))?.id);
  let lastNonAssistantTabId =
    workspace.activeId && workspace.activeId !== ASSISTANT_TAB_ID ? workspace.activeId : '';
  watch(
    () => workspace.activeId,
    (id) => {
      if (id && id !== ASSISTANT_TAB_ID) lastNonAssistantTabId = id;
    },
    { flush: 'sync' },
  );
  function isTabVisibleInAnyPane(id: string) {
    if (!id || !workspace.tabs.some(tab => tab.id === id)) return false;
    if (workspace.activeId === id) return true;
    return workspace.panes.some(pane => pane.id !== workspace.activePaneId && pane.activeId === id);
  }
  function openAssistantTab() {
    if (!workspace.workspace || typeof workspace.openViewTab !== 'function') return;
    if (workspace.activeId === ASSISTANT_TAB_ID && workspace.tabs.some(tab => tab.id === ASSISTANT_TAB_ID)) return;
    try { workspace.openViewTab(ASSISTANT_TAB_ID); } catch { /* View tab may be unregistered in isolated tests. */ }
  }
  function leaveAssistantTab() {
    const preferred =
      lastNonAssistantTabId &&
      lastNonAssistantTabId !== ASSISTANT_TAB_ID &&
      workspace.tabs.some(tab => tab.id === lastNonAssistantTabId)
        ? lastNonAssistantTabId
        : '';
    if (typeof workspace.close === 'function' && workspace.tabs.some(tab => tab.id === ASSISTANT_TAB_ID)) {
      void workspace.close(ASSISTANT_TAB_ID);
      if (preferred && workspace.tabs.some(tab => tab.id === preferred)) {
        workspace.activeId = preferred;
      }
    } else if (preferred && workspace.activeId === ASSISTANT_TAB_ID) {
      workspace.activeId = preferred;
    }
  }
  function isFullscreenTab(id: string) {
    return opened.value && displayMode.value === 'fullscreen' && !!fullscreenTabId.value && fullscreenTabId.value === id;
  }
  function setDisplayMode(mode: AssistantDisplayMode) {
    const wasFullscreen = displayMode.value === 'fullscreen';
    const wasAssistantTabActive =
      fullscreenTabId.value === ASSISTANT_TAB_ID && isTabVisibleInAnyPane(ASSISTANT_TAB_ID);
    if (mode === 'fullscreen') {
      // Fullscreen opens or activates the dedicated assistant tab instead of covering the active document.
      if (opened.value) openAssistantTab();
      fullscreenTabId.value = workspace.activeId === ASSISTANT_TAB_ID ? ASSISTANT_TAB_ID : '';
    } else {
      fullscreenTabId.value = '';
    }
    displayMode.value = mode;
    // Fullscreen and detached window are transient layouts; remember the reusable in-window layout.
    if (!inline && mode !== 'fullscreen' && mode !== 'window') {
      try { localStorage.setItem(displayModePreferenceKey, mode); } catch { /* Storage may be unavailable. */ }
    }
    if (wasFullscreen && mode !== 'fullscreen' && wasAssistantTabActive) {
      leaveAssistantTab();
    }
  }
  function exitFullscreen() {
    if (displayMode.value === 'fullscreen') setDisplayMode(preferredDisplayMode());
  }
  watch(
    opened,
    (isOpen, wasOpen) => {
      if (isOpen && displayMode.value === 'fullscreen' && !fullscreenTabId.value) {
        openAssistantTab();
        fullscreenTabId.value = workspace.activeId === ASSISTANT_TAB_ID ? ASSISTANT_TAB_ID : '';
        return;
      }
      if (wasOpen && !isOpen && displayMode.value === 'fullscreen' && fullscreenTabId.value === ASSISTANT_TAB_ID) {
        const activeInPane = isTabVisibleInAnyPane(ASSISTANT_TAB_ID);
        fullscreenTabId.value = '';
        if (activeInPane) leaveAssistantTab();
      }
    },
    { flush: 'sync' },
  );
  const connections = ref<AssistantConnection[]>([]);
  const connectionCheckResults = ref<Record<string, AssistantConnectionCheck>>({});
  const connectionQuotaResults = ref<Record<string, { fingerprint: string; result: AssistantQuotaResult }>>({});
  watch(() => connections.value.map(connection => JSON.stringify(connection)), fingerprints => {
    for (const cache of [connectionCheckResults.value, connectionQuotaResults.value]) {
      for (const [id, entry] of Object.entries(cache)) {
        if (!fingerprints.includes(entry.fingerprint)) delete cache[id];
      }
    }
  });
  const connectionId = ref('');
  const modelId = ref('');
  const reasoningEffort = ref<AssistantReasoningSelection>('medium');
  const models = ref<string[]>([]);
  const modelsLoading = ref(false), modelsError = ref('');
  const files = computed({
    get: () => sessionSlots.active.value.files.value,
    set: (value: string[]) => { sessionSlots.active.value.files.value = value; },
  });
  const pluginContextKeys = computed({
    get: () => sessionSlots.active.value.pluginContextKeys.value,
    set: (value: string[]) => { sessionSlots.active.value.pluginContextKeys.value = value; },
  });
  const availableSkills = ref<AssistantSkillSummary[]>([]);
  async function refreshSkills() {
    if (inline || background || !workspace.workspace) {
      availableSkills.value = [];
      return;
    }
    const nativeDesktop = runtime.native && !runtime.mobile && runtime.adapter.mode === 'desktop';
    try {
      availableSkills.value = await listAvailableSkills({
        workspaceId: workspace.workspace.id,
        nativeDesktop,
        installedPlugins: workspace.installedPlugins ?? [],
      });
    } catch {
      availableSkills.value = [];
    }
  }
  const queueEnabled = !inline && !background;
  const queuedMessages = computed({
    get: () => sessionSlots.active.value.queuedMessages.value,
    set: (value: AssistantQueuedMessage[]) => { sessionSlots.active.value.queuedMessages.value = value; },
  });
  let queuedSlashHandler: QueuedSlashCommandHandler | undefined;
  function togglePluginContext(key: string) {
    if (loading.value || applying.value || (!queueEnabled && busy.value)) return;
    pluginContextKeys.value = pluginContextKeys.value.includes(key)
      ? pluginContextKeys.value.filter(item => item !== key)
      : [...pluginContextKeys.value, key].slice(0, 4);
  }
  const attachmentsEnabled = !inline && !background && available;
  const attachments = computed({
    get: () => sessionSlots.active.value.attachments.value,
    set: (value: AssistantDraftAttachment[]) => { sessionSlots.active.value.attachments.value = value; },
  });
  const selection = computed({
    get: () => sessionSlots.active.value.selection.value,
    set: (value: { fileId: string; text: string; from?: number; to?: number } | null) => { sessionSlots.active.value.selection.value = value; },
  });
  // 引用以 `@…` 串写进正文（追加在末尾）时，内置提示词仍算内置来源。
  const keepsBuiltInPrompt = (slot: AssistantSessionSlot, value: string) =>
    slot.builtInPrompt !== undefined &&
    value.startsWith(slot.builtInPrompt) &&
    /^(?:[ \t\u2002]+@[^\n]+)?[ \t\u2002]*$/.test(value.slice(slot.builtInPrompt.length));
  const prompt = computed({
    get: () => sessionSlots.active.value.prompt.value,
    set: (value: string) => {
      const slot = sessionSlots.active.value;
      slot.prompt.value = value;
      if (!keepsBuiltInPrompt(slot, value)) slot.builtInPrompt = undefined;
    },
  });
  const error = computed({
    get: () => sessionSlots.active.value.error.value,
    set: (value: string) => { sessionSlots.active.value.error.value = value; },
  });
  const progress = computed({
    get: () => sessionSlots.active.value.progress.value,
    set: (value: string) => { sessionSlots.active.value.progress.value = value; },
  });
  const hasDraft = computed(() => !!(prompt.value.trim() || attachments.value.length));
  function addClipboardAttachments(
    pasted: readonly File[],
    fingerprints?: readonly (string | undefined)[],
    workspacePaths?: readonly (string | undefined)[],
  ): { notice: string; items: AssistantDraftAttachment[] } {
    if (!attachmentsEnabled || !workspace.workspace || loading.value || applying.value || (!queueEnabled && busy.value))
      return { notice: t('当前无法添加附件'), items: [] };
    let notice = '';
    const next = [...attachments.value];
    const items: AssistantDraftAttachment[] = [];
    let bytes = next.reduce((total, item) => total + (item.workspacePath && item.kind !== 'image' ? 0 : item.file.size), 0);
    for (const [index, file] of pasted.entries()) {
      const attachment = describeAssistantAttachment(file, fingerprints?.[index], workspacePaths?.[index]);
      if (!attachment) {
        notice ||= t('无法读取附件：{0}', [file.name]);
        continue;
      }
      // 同一张图片多次粘贴时复用已有附件，只上传一份，正文各处共享同一索引。
      const existing = attachment.kind === 'image' && attachment.fingerprint
        ? next.find(item => item.kind === 'image' && item.file.size === attachment.file.size && item.fingerprint === attachment.fingerprint)
        : undefined;
      if (existing) {
        items.push(existing);
        continue;
      }
      if (next.length >= maxAssistantAttachments) {
        notice ||= t('一次最多添加 {0} 个附件', [maxAssistantAttachments]);
        break;
      }
      if (next.some(item => item.name === attachment.name)) {
        const dot = attachment.name.lastIndexOf('.');
        const stem = dot > 0 ? attachment.name.slice(0, dot) : attachment.name;
        const ext = dot > 0 ? attachment.name.slice(dot) : '';
        let suffix = 2;
        while (next.some(item => item.name === `${stem} (${suffix})${ext}`)) suffix++;
        attachment.name = `${stem} (${suffix})${ext}`;
      }
      const countsTowardUpload = !(attachment.workspacePath && attachment.kind !== 'image');
      if (countsTowardUpload && bytes + file.size > assistantAttachmentBytes.text + assistantAttachmentBytes.media) {
        notice ||= t('附件超过大小限制：{0}', [attachment.name]);
        continue;
      }
      next.push(attachment);
      items.push(attachment);
      if (countsTowardUpload) bytes += file.size;
    }
    attachments.value = next;
    return { notice, items };
  }
  function removeAttachment(id: string) {
    if (!loading.value && !applying.value && (queueEnabled || !busy.value)) attachments.value = attachments.value.filter(item => item.id !== id);
  }
  async function attachWorkspaceFileWithResult(
    file: Pick<FileEntry, 'path' | 'name'>,
  ): Promise<{ attached: boolean; alreadyAttached?: boolean; item?: AssistantDraftAttachment; notice: string }> {
    const currentWorkspace = workspace.workspace;
    const targetSessionId = session.value?.id;
    if (!attachmentsEnabled || !currentWorkspace || (!queueEnabled && busy.value) || loading.value || applying.value) {
      return { attached: false, notice: t('当前无法添加附件') };
    }
    const fingerprint = `workspace:${currentWorkspace.id}:${file.path}`;
    const existing = attachments.value.find(item => item.fingerprint === fingerprint);
    if (existing) return { attached: false, alreadyAttached: true, item: existing, notice: '' };
    if (attachments.value.length >= maxAssistantAttachments) {
      return { attached: false, notice: t('一次最多添加 {0} 个附件', [maxAssistantAttachments]) };
    }
    const attachmentService = runtime.attachments
      ?? (runtime.native && runtime.adapter.mode === 'desktop' ? nativeAttachments : undefined);
    let bytes: Uint8Array | undefined;
    try {
      if (attachmentService?.readAttachment) {
        bytes = await attachmentService.readAttachment(currentWorkspace.id, file.path);
      } else if (attachmentService?.imageUrl) {
        const url = attachmentService.imageUrl(currentWorkspace, '', relativeWorkspaceReference('', file.path));
        if (!url) return { attached: false, notice: t('无法读取附件：{0}', [file.path]) };
        const response = await fetch(url);
        if (!response.ok) return { attached: false, notice: t('无法读取附件：{0}', [file.path]) };
        bytes = new Uint8Array(await response.arrayBuffer());
      } else {
        return { attached: false, notice: t('无法读取附件：{0}', [file.path]) };
      }
    } catch {
      return { attached: false, notice: t('无法读取附件：{0}', [file.path]) };
    }
    if (
      !opened.value ||
      session.value?.id !== targetSessionId ||
      (!queueEnabled && busy.value) ||
      loading.value ||
      applying.value ||
      workspace.workspace?.id !== currentWorkspace.id
    ) {
      return { attached: false, notice: '' };
    }
    const afterExisting = attachments.value.find(item => item.fingerprint === fingerprint);
    if (afterExisting) return { attached: false, alreadyAttached: true, item: afterExisting, notice: '' };
    const mime = fileHandlers.resolve(file.path).mimeType;
    const attachmentFile = new File([bytes.slice().buffer], file.name, { type: mime });
    const added = addClipboardAttachments([attachmentFile], [fingerprint], [file.path]);
    return { attached: added.items.length > 0, item: added.items[0], notice: added.notice };
  }
  async function attachWorkspaceFile(file: Pick<FileEntry, 'path' | 'name'>): Promise<boolean> {
    const result = await attachWorkspaceFileWithResult(file);
    return result.attached;
  }
  function setBuiltInPrompt(value: string) {
    const slot = sessionSlots.active.value;
    slot.builtInPrompt = value;
    slot.prompt.value = value;
  }
  const pendingUserInput = computed({
    get: () => sessionSlots.active.value.pendingUserInput.value,
    set: value => sessionSlots.setPendingUserInput(session.value?.id, value),
  });
  const replyTarget = computed({
    get: () => sessionSlots.active.value.replyTarget.value,
    set: value => { sessionSlots.active.value.replyTarget.value = value; },
  });
  const connection = computed(() => connections.value.find(item => item.id === connectionId.value));
  function pickTranscriptionConnection(): AssistantConnection | undefined {
    const isApi = (item: AssistantConnection | undefined): item is AssistantConnection =>
      !!item && (!item.kind || item.kind === 'api') && !item.platformProvider && !!item.endpoint;
    if (isApi(connection.value)) return connection.value;
    return connections.value.find(item => isApi(item));
  }
  const canTranscribeApi = computed(() => !!(transport?.transcribe && pickTranscriptionConnection()));
  async function transcribeAudio(request: AssistantTranscriptionRequest, signal: AbortSignal): Promise<string> {
    if (!transport?.transcribe) throw new Error('当前环境未启用语音转录接口');
    const target = pickTranscriptionConnection();
    if (!target) throw new Error('请先配置支持语音转录的 API 模型连接');
    return transport.transcribe(target.id, request, signal);
  }
  let generation = 0;
  let persistTask = Promise.resolve();
  let managed: (fileId: string) => boolean = () => false;
  const scope = () => {
    if (!workspace.workspace) throw new Error('请先打开工作区');
    return { id: workspace.workspace.id, path: workspace.workspace.path, epoch: workspace.assistantEpoch };
  };
  function newSession(options?: { preserveQueue?: boolean; preserveDraft?: boolean }) {
    const previousId = session.value?.id;
    const now = Date.now();
    const created: AssistantSession = { version: 1, id: crypto.randomUUID(), workspaceId: scope().id,
      title: '新会话', createdAt: now, updatedAt: now, revision: 0, messages: [],
      ...(connectionId.value ? { connectionId: connectionId.value } : {}),
      ...(modelId.value ? { model: modelId.value } : {}),
      ...(connection.value?.kind === 'codex-cli' ? { reasoningEffort: reasoningEffort.value } : {}) };
    session.value = created;
    if (options?.preserveQueue || options?.preserveDraft) {
      sessionSlots.transferTo(previousId, created.id, {
        queue: options.preserveQueue,
        draft: options.preserveDraft,
      });
    }
  }
  async function persist(target = session.value) {
    if (!target || !transport) return;
    const epoch = generation;
    const saved = persistTask.catch(() => {}).then(async () => {
      if (epoch !== generation || workspace.workspace?.id !== target.workspaceId) throw new Error('工作区会话已变化，旧记录未写入当前工作区');
      const snapshot = parseAssistantSession(JSON.parse(JSON.stringify(target)));
      const revision = await transport.saveSession(snapshot);
      target.revision = revision;
      if (epoch !== generation) return;
      const index = sessions.value.findIndex(item => item.id === target.id);
      if (index >= 0) sessions.value[index] = target;
      else sessions.value.unshift(target);
    });
    persistTask = saved;
    await saved;
  }
  const connectionActions = createAssistantConnectionActions({
    transport,
    canConfigure,
    opened,
    loading,
    busy,
    applying,
    anyBusy: sessionSlots.anyBusy,
    anyApplying: sessionSlots.anyApplying,
    connections,
    connectionId,
    connection,
    modelId,
    reasoningEffort,
    models,
    modelsLoading,
    modelsError,
    session,
    workspace,
    getGeneration: () => generation,
    newSession,
    persist,
  });
  const {
    abortModels,
    canImportCcSwitch,
    reloadConnections,
    reloadModels,
    refreshModels,
    readConnectionKey,
    queryQuota,
    saveQuota,
    checkConnection,
    selectConnection,
    selectModel,
    restoreModelSelection,
    selectReasoningEffort,
    saveConnection,
    scanCcSwitch,
    importCcSwitch,
    removeConnection,
  } = connectionActions;

  const {
    executeChange,
    review,
    publishSuggestions,
    verify,
    reject,
    undo,
  } = createAssistantProposalActions({
    workspace,
    runtime,
    transport,
    guard: background?.guard,
    busy,
    applying,
    error,
    progress,
    session,
    sessions,
    setApplying: sessionSlots.setApplying,
    setProgress: (id, value) => { sessionSlots.forId(id).progress.value = value; },
    setError: (id, value) => { sessionSlots.forId(id).error.value = value; },
    scope,
    persist,
    isManaged: (fileId: string) => managed(fileId),
  });

  function stop(sessionId?: string) {
    sessionSlots.stopSession(sessionId);
  }
  function stopAll() {
    sessionSlots.stopAll(false);
  }
  async function settle() {
    sessionSlots.stopAll(false);
    abortModels();
    if (sessionSlots.anyBusy.value || sessionSlots.anyApplying.value) {
      await new Promise<void>(resolve => {
        const unwatch = watch([sessionSlots.anyBusy, sessionSlots.anyApplying], ([running, writing]) => {
          if (!running && !writing) { unwatch(); resolve(); }
        });
      });
    }
    await persistTask.catch(() => {});
  }
  function open(fileId?: string, selected?: { text: string; from?: number; to?: number }) {
    if (!available) return;
    opened.value = true;
    if (displayMode.value === 'fullscreen') setDisplayMode('fullscreen');
    recordHelpCompleted('assistant');
    if (fileId && !busy.value) {
      if (!files.value.includes(fileId)) files.value.push(fileId);
      selection.value = selected ? { fileId, ...selected } : null;
    }
  }
  async function startDocumentDraft(fileId: string) {
    if (!available || loading.value) return;
    const doc = workspace.documents.find(item => item.id === fileId);
    if (!doc || workspace.workspace?.files.find(file => file.id === fileId)?.readOnly || workspace.workspace?.readOnly || doc.missing || doc.conflict || doc.error) return;
    newSession();
    files.value = [fileId]; selection.value = null;
    setDisplayMode('floating');
    open(fileId);
    setBuiltInPrompt(assistantTaskPrompts.startDraft);
    await send();
  }
  async function askUser(questions: AssistantQuestion[], target: AssistantSession, reply: AssistantMessage, signal: AbortSignal) {
    signal.throwIfAborted();
    if ((reply.userInputs?.length ?? 0) >= 8) throw new Error('本轮提问次数已达上限，请在下一条消息继续');
    reply.userInputs ??= [];
    reply.userInputs.push({ id: crypto.randomUUID(), questions, status: 'pending', contentOffset: reply.content.length });
    const request = reply.userInputs.at(-1)!;
    reply.state = 'waiting';
    reply.activity?.push({ kind: 'input', inputId: request.id });
    try { await persist(target); signal.throwIfAborted(); }
    catch (reason) { request.status = 'cancelled'; throw reason; }
    if (background) return background.askUser(questions);
    const slot = sessionSlots.forId(target.id);
    return new Promise<AssistantQuestionAnswer[]>((resolve, reject) => {
      const clear = () => {
        signal.removeEventListener('abort', cancel);
        if (slot.pendingUserInput.value?.request.id === request.id) {
          sessionSlots.setPendingUserInput(target.id, null);
          slot.answerUserInput = undefined;
        }
      };
      const cancel = () => {
        request.status = 'cancelled'; delete request.answers;
        clear(); reject(signal.reason ?? new DOMException('已停止', 'AbortError'));
      };
      sessionSlots.setPendingUserInput(target.id, { request, step: 0, values: questions.map(() => ''), submitting: false });
      signal.addEventListener('abort', cancel, { once: true });
      slot.answerUserInput = async (id, answers) => {
        const pending = slot.pendingUserInput.value;
        if (id !== request.id || pending?.request.id !== id || pending.submitting || signal.aborted) return;
        pending.submitting = true;
        request.answers = answers; request.status = 'answered';
        try {
          await persist(target); signal.throwIfAborted();
          reply.state = 'running';
          slot.error.value = ''; clear(); resolve(answers);
        } catch (reason) {
          if (signal.aborted) return;
          request.status = 'pending'; delete request.answers;
          pending.submitting = false;
          slot.error.value = `回答保存失败，请重试：${String(reason)}`;
        }
      };
      if (signal.aborted) cancel();
    });
  }
  async function submitUserInput(id: string) {
    const slot = sessionSlots.active.value;
    const pending = slot.pendingUserInput.value;
    if (!pending || pending.request.id !== id || pending.submitting || !slot.answerUserInput) return;
    try {
      const answers = parseAssistantAnswers(pending.request.questions.map((question, index) => ({
        questionId: question.id, answer: pending.values[index]?.trim() || null,
      })), pending.request.questions);
      await slot.answerUserInput(id, answers);
    } catch (reason) { slot.error.value = String(reason); }
  }
  function resolveSessionModel(target?: AssistantSession | null) {
    const isActive = !target || session.value?.id === target.id;
    const resolvedConnection = isActive
      ? connection.value
      : (connections.value.find(item => item.id === target.connectionId) ?? connection.value);
    const resolvedModel = isActive
      ? modelId.value
      : (target.model || modelId.value);
    const resolvedEffort = isActive
      ? reasoningEffort.value
      : (target.reasoningEffort ?? resolvedConnection?.reasoningEffort ?? reasoningEffort.value);
    return { resolvedConnection, resolvedModel, resolvedEffort };
  }
  async function compactCurrentSession(focus?: string, targetSession = session.value): Promise<boolean> {
    if (!transport || loading.value || !targetSession) return false;
    const slot = sessionSlots.forId(targetSession.id);
    if (slot.busy.value || slot.applying.value) return false;
    const { resolvedConnection, resolvedModel } = resolveSessionModel(targetSession);
    if (!resolvedConnection) { slot.error.value = assistantConnectionRequiredMessage; return false; }
    if (!isAssistantModelId(resolvedModel)) { slot.error.value = '请为当前对话选择模型'; return false; }
    sessionSlots.setBusy(targetSession.id, true); slot.error.value = ''; slot.progress.value = '正在压缩上下文…';
    const abort = sessionSlots.startRequest(targetSession.id);
    const epoch = generation;
    let completed = false;
    try {
      await compactSessionWithLlm({
        session: targetSession,
        transport,
        connectionId: resolvedConnection.id,
        model: resolvedModel,
        signal: abort.signal,
        ...(focus?.trim() ? { focus: focus.trim() } : {}),
      });
      await persist(targetSession);
      completed = true;
    } catch (reason) {
      if (epoch === generation && !abort.signal.aborted) slot.error.value = String(reason);
    } finally {
      if (slot.controller === abort) slot.controller = undefined;
      if (epoch === generation) {
        sessionSlots.setBusy(targetSession.id, false);
        slot.stopping.value = false;
        slot.progress.value = '';
      }
    }
    return completed;
  }
  async function forkSession(fromMessageId: string, options?: { preserveQueue?: boolean; preserveDraft?: boolean }) {
    if (!transport || busy.value || applying.value || loading.value || !session.value) return;
    const previousId = session.value.id;
    try {
      const forked = buildForkedSession(session.value, fromMessageId);
      session.value = forked;
      if (options?.preserveQueue || options?.preserveDraft) {
        sessionSlots.transferTo(previousId, forked.id, {
          queue: options.preserveQueue,
          draft: options.preserveDraft,
        });
      }
      await persist(forked);
    } catch (reason) {
      error.value = String(reason);
    }
  }
  async function rollbackCodeRun(runId: string) {
    if (busy.value || applying.value || loading.value || !workspace.workspace) return null;
    try {
      const res = await rollbackCodeCheckpoint(workspace.workspace.id, runId);
      return res;
    } catch (reason) {
      error.value = String(reason);
      return null;
    }
  }
  function captureDraft(): AssistantDraftSnapshot {
    return cloneDraftSnapshot({
      prompt: prompt.value,
      files: files.value,
      selection: selection.value,
      attachments: attachments.value,
      pluginContextKeys: pluginContextKeys.value,
      promptOrigin: keepsBuiltInPrompt(sessionSlots.active.value, prompt.value) ? 'builtin' : 'user',
    });
  }
  function clearLiveComposer(clearSelection = false) {
    prompt.value = '';
    attachments.value = [];
    pluginContextKeys.value = [];
    if (clearSelection) selection.value = null;
  }
  function restoreDraftToComposer(draft: AssistantDraftSnapshot) {
    if (draft.promptOrigin === 'builtin') setBuiltInPrompt(draft.prompt);
    else prompt.value = draft.prompt;
    files.value = [...draft.files];
    selection.value = draft.selection ? { ...draft.selection } : null;
    attachments.value = [...draft.attachments];
    pluginContextKeys.value = [...draft.pluginContextKeys];
  }
  function parseQueuedSlashCommand(draft: AssistantDraftSnapshot, targetSession = session.value) {
    const commands = listAssistantSlashCommands({
      canUseCodingMode: canUseCodingMode.value,
      codingMode: codingMode.value,
      hasMessages: !!targetSession?.messages.length,
      skillCount: availableSkills.value.length,
      demo,
    });
    const parsed = parseSlashCommandInvocation(draft.prompt, commands);
    if (!parsed) return null;
    if (draft.attachments.length && !slashCommandRequiresModel(parsed)) return null;
    return parsed;
  }
  function validateDraftForDispatch(draft: AssistantDraftSnapshot, targetSession = session.value): boolean {
    if (!hasDraftContent(draft)) return false;
    const slot = sessionSlots.forId(targetSession?.id);
    const parsedSlash = parseQueuedSlashCommand(draft, targetSession);
    const requiresModel = !parsedSlash || slashCommandRequiresModel(parsedSlash);
    if (requiresModel) {
      const { resolvedConnection, resolvedModel } = resolveSessionModel(targetSession);
      if (!resolvedConnection) { slot.error.value = assistantConnectionRequiredMessage; return false; }
      if (!isAssistantModelId(resolvedModel)) { slot.error.value = '请为当前对话选择模型'; return false; }
    }
    if (draft.prompt.length > 20_000) { slot.error.value = '问题超过 20,000 字，请缩短后发送'; return false; }
    return true;
  }
  function enqueue(override?: Partial<AssistantDraftSnapshot>): boolean {
    if (!transport || !queueEnabled || applying.value || loading.value) return false;
    if (!override && !hasDraft.value) return false;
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
    const result = enqueueQueuedMessage(queuedMessages.value, queued, MAX_QUEUED_MESSAGES);
    if (!result.added) {
      error.value = `待发送队列已满（最多 ${MAX_QUEUED_MESSAGES} 条）`;
      return false;
    }
    queuedMessages.value = result.queue;
    error.value = '';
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
    const isActive = !targetSession || session.value?.id === targetSession.id;
    if (isActive && queuedSlashHandler) return queuedSlashHandler(draft);
    const parsed = parseQueuedSlashCommand(draft, targetSession);
    if (!parsed) return 'not-handled';
    if (parsed.command.requiresModel && !parsed.command.allowWhileBusy) return 'not-handled';
    switch (parsed.command.id) {
      case 'btw': {
        if (!isActive) return 'pause';
        const question = parsed.args.trim();
        if (!question) return 'pause';
        void askBtw(question);
        return 'continue';
      }
      case 'compact': {
        if (!targetSession?.messages.length) return 'continue';
        const completed = await compactCurrentSession(parsed.args || undefined, targetSession);
        return completed && !sessionSlots.forId(targetSession.id).error.value ? 'continue' : 'pause';
      }
      case 'new': {
        if (!isActive) return 'pause';
        newSession({ preserveQueue: true, preserveDraft: true });
        return parsed.args ? { sendDraft: { ...draft, prompt: parsed.args } } : 'continue';
      }
      case 'fork': {
        if (!isActive) return 'pause';
        const lastMessage = targetSession?.messages.at(-1);
        if (!lastMessage) return parsed.args ? 'pause' : 'continue';
        await forkSession(lastMessage.id, { preserveQueue: true, preserveDraft: true });
        if (error.value) return 'pause';
        return parsed.args ? { sendDraft: { ...draft, prompt: parsed.args } } : 'continue';
      }
      case 'coding': {
        if (!isActive) return 'pause';
        if (!canUseCodingMode.value) return parsed.args ? 'pause' : 'continue';
        if (parsed.args) {
          if (!codingMode.value) setCodingMode(true);
          return { sendDraft: { ...draft, prompt: parsed.args } };
        }
        toggleCodingMode();
        return 'continue';
      }
      default:
        return 'pause';
    }
  }
  async function dispatchQueuedDraft(draft: AssistantQueuedMessage, targetSession?: AssistantSession | null) {
    let target = targetSession ?? session.value;
    let current: AssistantQueuedMessage | undefined = draft;
    while (current) {
      const slot = sessionSlots.forId(target?.id);
      if (!transport || slot.busy.value || slot.applying.value || loading.value) return;
      const epoch = generation;
      const wasActive = !target || session.value?.id === target.id;
      const outcome = await tryRunQueuedSlashCommand(current, target);
      if (outcome === 'not-handled') {
        await executeDraft(current, false, target ?? undefined);
        return;
      }
      if (wasActive && session.value && session.value.id !== target?.id) {
        target = session.value;
      }
      const activeSlot = sessionSlots.forId(target?.id);
      if (epoch !== generation || activeSlot.busy.value || activeSlot.applying.value || loading.value) return;
      if (typeof outcome === 'object' && 'sendDraft' in outcome) {
        await executeDraft(outcome.sendDraft, false, target ?? undefined);
        return;
      }
      if (activeSlot.steerPending) {
        current = activeSlot.steerPending;
        activeSlot.steerPending = undefined;
        continue;
      }
      if (outcome === 'pause' || activeSlot.pendingUserInput.value || !queueEnabled || !activeSlot.queuedMessages.value.length) return;
      const next = dequeueQueuedMessage(activeSlot.queuedMessages.value);
      activeSlot.queuedMessages.value = next.queue;
      current = next.item;
    }
  }
  function removeQueued(id: string) {
    const result = removeQueuedMessage(queuedMessages.value, id);
    queuedMessages.value = result.queue;
  }
  function reorderQueued(id: string, toIndex: number) {
    if (!queueEnabled || applying.value || loading.value) return;
    queuedMessages.value = reorderQueuedMessage(queuedMessages.value, id, toIndex);
  }
  function editQueued(id?: string): boolean {
    if (!queueEnabled || applying.value || loading.value) return false;
    const taken = id ? removeQueuedMessage(queuedMessages.value, id) : takeLastQueuedMessage(queuedMessages.value);
    if (!taken.item) return false;
    let nextQueue = taken.queue;
    if (hasDraft.value) {
      const current = createQueuedMessage(captureDraft());
      const pushed = enqueueQueuedMessage(nextQueue, current, MAX_QUEUED_MESSAGES);
      if (!pushed.added) {
        error.value = `待发送队列已满（最多 ${MAX_QUEUED_MESSAGES} 条）`;
        return false;
      }
      nextQueue = pushed.queue;
    }
    queuedMessages.value = nextQueue;
    error.value = '';
    restoreDraftToComposer(taken.item);
    return true;
  }
  async function steerQueued(id: string) {
    if (!transport || !queueEnabled || applying.value || loading.value) return;
    const target = session.value;
    const slot = sessionSlots.forId(target?.id);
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
    if (!transport || !queueEnabled || applying.value || loading.value || !hasDraft.value) return;
    const target = session.value;
    const slot = sessionSlots.forId(target?.id);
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
      sessionSlots.setPendingUserInput(target?.id, null);
      slot.answerUserInput = undefined;
    }
    await dispatchQueuedDraft(item, target);
  }
  async function resumeQueue() {
    const target = session.value;
    const slot = sessionSlots.forId(target?.id);
    if (!transport || !queueEnabled || slot.busy.value || slot.applying.value || loading.value || !slot.queuedMessages.value.length) return;
    const next = dequeueQueuedMessage(slot.queuedMessages.value);
    if (!next.item) return;
    slot.queuedMessages.value = next.queue;
    await dispatchQueuedDraft(next.item, target);
  }
  async function executeDraft(draft: AssistantDraftSnapshot, clearLiveDraft: boolean, targetSession?: AssistantSession) {
    if (!transport || loading.value || !hasDraftContent(draft)) return;
    const requestLocale = uiLocale.value;
    const promptOrigin = draft.promptOrigin;
    if (!targetSession && !session.value) newSession();
    const target = targetSession ?? session.value!;
    const slot = sessionSlots.forId(target.id);
    if (slot.busy.value || slot.applying.value) return;
    if (!validateDraftForDispatch(draft, target)) return;
    const { resolvedConnection, resolvedModel, resolvedEffort } = resolveSessionModel(target);
    const config = { ...resolvedConnection! };
    const pasted = draft.attachments;
    const question = draft.prompt;
    if (target.messages.length >= 290) { slot.error.value = '会话已达到消息上限，请新建会话'; return; }
    const expected = scope();
    const epoch = generation;
    const objectContext = workspace.capabilities.features.objectReferences;
    const model = resolvedModel;
    const effort = config.kind === 'codex-cli' ? resolvedEffort : undefined;
    target.connectionId = config.id; target.model = model;
    if (effort !== undefined) target.reasoningEffort = effort;
    const addedToList = !sessions.value.some(item => item.id === target.id);
    if (addedToList) sessions.value.unshift(target);
    sessionSlots.setBusy(target.id, true); slot.error.value = ''; slot.progress.value = assistantCopy(requestLocale).progress.reading;
    const startedAt = performance.now();
    let firstContentMs: number | undefined;
    const abort = sessionSlots.startRequest(target.id);
    let reply: AssistantMessage | undefined;
    let completedNormally = false;
    const workflowPolicy = !inline && !background
      ? resolveWorkflowRuntimePolicy(slot.workflowMode.value, question)
      : null;
    const kernelTurn = !inline && !background &&
      !workflowPolicy?.readOnlySandbox && !workspace.workspace?.readOnly
      ? runtime.kernel?.harness?.(abort.signal)
      : undefined;
    const unsubscribe = kernelTurn?.onSwitched(event => {
      if (reply) addAgentSuiteEvent(reply, event);
    });
    try {
      const inputs = pasted.length ? await readAssistantAttachments(
        pasted,
        kind => transport.supportsMediaAttachments?.(config, kind) ?? false,
        abort.signal,
        {
          preferWorkspacePath: config.kind === 'codex-cli' || config.kind === 'claude-cli',
          allowWorkspacePathFallback: Boolean(config.tools || config.kind === 'codex-cli' || config.kind === 'claude-cli'),
          fallbackText: async (bytes, name) => isReadableOfficeOrPdfPath(name) ? extractAttachment(runtime, background ? 'harness' : 'panel', bytes, name) : undefined,
        },
      ) : undefined;
      const sources: AssistantSource[] = [];
      const rules = await workspace.assistantRules(expected);
      const matchedProviders = extractPluginContextMentions(
        question,
        workspace.pluginContextProviders ?? [],
        draft.pluginContextKeys,
      );
      const pluginContext: {
        pluginId: string;
        pluginName: string;
        providerId: string;
        title: string;
        content: string;
      }[] = [];
      for (const entry of matchedProviders) {
        abort.signal.throwIfAborted();
        const block = await workspace.queryPluginAssistantContext(entry.pluginId, entry.provider.id, question);
        pluginContext.push({
          pluginId: entry.pluginId,
          pluginName: entry.pluginName,
          providerId: entry.provider.id,
          title: block.title,
          content: block.content,
        });
      }
      for (const id of [...new Set(draft.files)]) {
        abort.signal.throwIfAborted();
        const source = await workspace.assistantSnapshot(expected, id);
        source.id = `S${sources.length + 1}`;
        if (draft.selection?.fileId === id) {
          const selected = { text: draft.selection.text, from: draft.selection.from, to: draft.selection.to };
          if (selected.from !== undefined && source.content.slice(selected.from, selected.to).replace(/\r\n?/g, '\n') !== selected.text.replace(/\r\n?/g, '\n'))
            throw new Error('选区内容已变化，请重新选择后发送');
          if (selected.from === undefined) {
            const from = source.content.indexOf(selected.text);
            if (from >= 0 && source.content.indexOf(selected.text, from + 1) < 0) {
              selected.from = from; selected.to = from + selected.text.length;
            }
          }
          source.selection = selected;
        }
        sources.push(source);
      }
      abort.signal.throwIfAborted();
      if (epoch !== generation) return;
      const history = assistantHistory(target.messages);
      const now = Date.now();
      const user: AssistantMessage = { id: crypto.randomUUID(), role: 'user', content: question, createdAt: now,
        ...(inputs ? { attachments: inputs.info } : {}) };
      target.messages.push(user);
      reply = { id: crypto.randomUUID(), role: 'assistant', content: '', createdAt: now, sources,
        attachedSourceIds: sources.map(source => source.id), proposals: [], toolResults: [], activity: [], rules: rules.map(rule => rule.path), state: 'running', model,
        connectionId: config.id, connectionName: config.name };
      target.messages.push(reply);
      // Use the reactive instance for streaming; the plain object pushed above is not reactive.
      reply = target.messages[target.messages.length - 1];
      const first = target.messages.find(message => message.role === 'user')!;
      target.title = (first.content || first.attachments?.[0]?.name || target.title).slice(0, 50);
      target.updatedAt = now;
      if (clearLiveDraft) { slot.prompt.value = ''; slot.builtInPrompt = undefined; }
      await persist(target);
      if (clearLiveDraft && epoch === generation) { slot.attachments.value = []; slot.pluginContextKeys.value = []; }
      const codingActive = canUseCodingMode.value && codingMode.value;
      if (workflowPolicy && epoch === generation) {
        slot.workflowMode.value = workflowPolicy.activeMode;
      }
      const effectiveRules = [...rules];
      if (workflowPolicy) {
        for (const directive of workflowPolicy.directives) {
          effectiveRules.push({
            path: `workflow://${directive.id}`,
            content: directive.content,
          });
        }
      }
      if (codingActive) {
        const projectRules = await loadCodingProjectRules(expected.id);
        abort.signal.throwIfAborted();
        for (const item of projectRules) {
          if (!effectiveRules.some(existing => existing.path === item.path)) {
            effectiveRules.push(item);
          }
        }
      }
      if (!inline && !background) {
        try {
          const recalled = await memoryRegistry.active().recall({
            workspaceId: expected.id,
            query: question,
            limit: 6,
          });
          abort.signal.throwIfAborted();
          const memLines: string[] = [];
          if (recalled.profileSummary) {
            memLines.push(`### 用户长期画像 (L3)\n${recalled.profileSummary}`);
          }
          if (recalled.items.length) {
            memLines.push(
              `### 相关长期记忆 (L1/L2)\n${recalled.items
                .map(item => `- [${item.tier}][${item.id}]${item.scene ? `(${item.scene}) ` : ' '}${item.content}`)
                .join('\n')}`,
            );
          }
          if (memLines.length) {
            effectiveRules.push({
              path: `memory://${recalled.providerId}`,
              content: memLines.join('\n\n'),
            });
          }
        } catch {
          /* Memory recall is best-effort */
        }
      }
      const useUnifiedFiles = !inline && !background;
      const managedDocs: ManagedDocumentBridge = {
        findFiles: async (glob, subPath, limit) => {
          const max = Math.max(1, Math.min(300, limit ?? 100));
          const prefix = subPath ? `${subPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}/` : '';
          const matched = (workspace.workspace?.files ?? [])
            .filter(file => file.kind === 'file')
            .map(file => file.path)
            .filter(p => !prefix || p.startsWith(prefix))
            .filter(p => !glob || p.toLowerCase().includes(glob.replace(/\*/g, '').toLowerCase()));
          return {
            files: matched.slice(0, max),
            totalMatched: matched.length,
            truncated: matched.length > max,
          };
        },
        grepFiles: async (pattern, subPath, _glob, limit) => {
          const max = Math.max(1, Math.min(200, limit ?? 50));
          const hits = await workspace.assistantSearch(expected, pattern);
          const prefix = subPath ? `${subPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}/` : '';
          const filtered = hits
            .filter(hit => !prefix || hit.path.startsWith(prefix))
            .slice(0, max)
            .map(hit => ({ path: hit.path, line: 1, text: hit.excerpt }));
          return { matches: filtered, scannedFiles: hits.length, truncated: hits.length > max };
        },
        readByPath: async (relPath: string) => {
          const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
          const file = workspace.workspace?.files.find(
            item => item.kind === 'file' && item.path.replace(/\\/g, '/') === normalized,
          );
          if (!file) return null;
          return workspace.assistantSnapshot(expected, file.id);
        },
        extractText: (bytes: Uint8Array, name: string) =>
          extractAttachment(runtime, background ? 'harness' : 'panel', bytes, name),
        readAttachmentBytes: async (relPath: string) => {
          const currentWorkspace = workspace.workspace;
          if (!currentWorkspace || currentWorkspace.id !== expected.id) return null;
          const normalized = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
          const file = currentWorkspace.files.find(
            item => item.kind === 'file' && item.path.replace(/\\/g, '/') === normalized,
          );
          if (!file) return null;
          const attachmentService = runtime.attachments
            ?? (runtime.native && runtime.adapter.mode === 'desktop' ? nativeAttachments : undefined);
          if (attachmentService?.readAttachment) {
            return attachmentService.readAttachment(currentWorkspace.id, file.path);
          }
          if (attachmentService?.imageUrl) {
            const url = attachmentService.imageUrl(currentWorkspace, '', relativeWorkspaceReference('', file.path));
            if (!url) return null;
            const response = await fetch(url);
            if (!response.ok) return null;
            return new Uint8Array(await response.arrayBuffer());
          }
          return null;
        },
        applyProposal: async (proposal: AssistantProposal, direct: boolean) => {
          reply!.proposals!.push(proposal);
          if (!direct) return { status: 'ready', written: false };
          const result = await executeChange(
            reply!.proposals!.find(item => item.id === proposal.id)!,
            target,
            expected,
            abort.signal,
          );
          if (result.written === true) structureChanged = true;
          return result;
        },
      };
      const nativeDesktop = runtime.native && !runtime.mobile && runtime.adapter.mode === 'desktop';
      const externalMcp = !inline && !background
        ? await loadExternalMcpBridge({ workspaceId: expected.id, nativeDesktop })
        : undefined;
      abort.signal.throwIfAborted();
      const skillsRegistry = !inline && !background
        ? await buildAssistantSkillRegistry({
            workspaceId: expected.id,
            prompt: question,
            nativeDesktop,
            installedPlugins: workspace.installedPlugins ?? [],
            cachedList: availableSkills.value,
          })
        : undefined;
      abort.signal.throwIfAborted();
      const executionTransport = background ? { ...transport, request: async (...args: Parameters<typeof transport.request>) => {
        await background.guard();
        return transport.request(...args);
      } } : transport;
      const { assistantExtension, pluginBridge, deferredToolGroups } = buildAssistantPluginBridge({
        runtime,
        workspace,
        expected,
        runId: reply.id,
        inline: !!inline,
        background: !!background,
        unifiedFiles: useUnifiedFiles,
        codingMode: codingActive,
        eagerUiTree: !inline && !background && eagerUiTree.value,
        managedDocs,
        mentionedPluginIds: matchedProviders.map(entry => entry.pluginId),
        externalMcp,
        supportsImageAttachments: transport.supportsMediaAttachments?.(config, 'image') ?? true,
        readOnlySandbox: workflowPolicy?.readOnlySandbox,
        eagerMemoryTools: workflowPolicy?.eagerMemoryTools,
        kernelHarness: kernelTurn,
      });
      // Module edits can require separate checkout, reads, edits, staging,
      // approval, and a final reply in the same pinned Agent turn.
      const moduleEditing = kernelTurn?.description.tools.some(tool => tool.name === 'kernel_checkout');
      const baseRounds = codingActive || moduleEditing ? 20 : undefined;
      const effectiveMaxRounds = workflowPolicy?.maxRounds
        ? Math.max(baseRounds ?? 0, workflowPolicy.maxRounds)
        : baseRounds;
      let structureSnapshot: Awaited<ReturnType<typeof workspace.assistantStructures>> | undefined;
      let structureChanged = false;
      let responseActivity: Extract<AssistantActivity, { kind: 'text' }> | undefined;
      let textPhase: AssistantTextPhase = 'pending';
      let responseStart = 0, activityStart = 0, runCompleted = false;
      let toolActivity: Extract<AssistantActivity, { kind: 'tool' }> | undefined;
      reply.usage = await runAssistant({ transport: executionTransport, connectionId: config.id, model, reasoningEffort: effort, tools: config.tools,
        mode: inline ? 'inline' : 'sidebar', locale: requestLocale, promptOrigin,
        ...(effectiveMaxRounds ? { maxRounds: effectiveMaxRounds } : {}),
        ...(workflowPolicy?.readOnlySandbox ? { readOnly: true } : {}),
        ...(workflowPolicy?.goalMode ? { goalMode: true } : {}),
        unifiedFiles: useUnifiedFiles,
        deferFileManage: useUnifiedFiles,
        deferStructures: useUnifiedFiles,
        ...(deferredToolGroups.length ? { deferredToolGroups } : {}),
        ...(skillsRegistry ? { skills: skillsRegistry } : {}),
        workspaceId: expected.id, runId: reply.id, sources: reply.sources!, history, rules: effectiveRules, prompt: question, signal: abort.signal,
        ...(pluginContext.length ? { pluginContext } : {}),
        ...(pluginBridge ? { pluginBridge } : {}),
        beforeExecuteTool: async (payload) => {
          const deny = await resolveTrustedAssistantTools()?.checkBeforeExecute(payload);
          return deny ? { deny } : undefined;
        },
        ...(inputs ? { attachments: inputs } : {}),
        ...(inline ? {} : { askUser: (questions: AssistantQuestion[]) => askUser(questions, target, reply!, abort.signal) }),
        execute: async (proposal: AssistantProposal) => {
          const result = await executeChange(reply!.proposals!.find(item => item.id === proposal.id)!, target, expected, abort.signal);
          if (result.written === true) structureChanged = true;
          return result;
        },
        ...(objectContext ? {
          references: (identity: import('@tano.page/protocol').ReferenceIdentity) => workspace.assistantReferenceContext(expected, identity),
          tasks: async (query: import('./tasks').TaskQuery) => {
            if (!structureSnapshot || structureChanged) { structureSnapshot = await workspace.assistantStructures(expected); structureChanged = false; }
            return workspace.assistantTaskQuery(expected, query, structureSnapshot);
          },
          structures: {
            read: async () => {
              if (!structureSnapshot || structureChanged) { structureSnapshot = await workspace.assistantStructures(expected); structureChanged = false; }
              return { targets: structureSnapshot.targets, relations: structureSnapshot.relations, relationTypes: structureSnapshot.relationTypes };
            },
            propose: (call: import('@tano.page/protocol').AssistantToolCall) => workspace.proposeAssistantStructure(expected, reply!.id, call, structureSnapshot),
          },
        } : {}),
        lookup: {
          search: (query: string) => workspace.assistantSearch(expected, query),
          read: (fileId: string) => workspace.assistantSnapshot(expected, fileId),
        },
        delta: text => {
          if (epoch !== generation) return;
          if (text.trim() && firstContentMs === undefined) firstContentMs = Math.round(performance.now() - startedAt);
          if (!responseActivity && !text.trim()) { reply!.content += text; return; }
          if (!responseActivity || responseActivity.phase !== textPhase) {
            reply!.activity!.push({ kind: 'text', start: reply!.content.length, end: reply!.content.length, phase: textPhase });
            responseActivity = reply!.activity!.at(-1) as typeof responseActivity;
          }
          reply!.content += text;
          responseActivity!.end = reply!.content.length;
        },
        activity: event => {
          if (epoch !== generation) return;
          if (event.type === 'response-start') {
            responseStart = reply!.content.length; activityStart = reply!.activity!.length;
            responseActivity = undefined; textPhase = 'pending';
          } else if (event.type === 'response-end') {
            reply!.activity!.splice(activityStart, reply!.activity!.length - activityStart, ...event.segments
              .filter(segment => segment.end > segment.start)
              .map(segment => ({ kind: 'text' as const, start: responseStart + segment.start, end: responseStart + segment.end, phase: segment.phase })));
            responseActivity = undefined; textPhase = 'working';
          } else if (event.type === 'text-phase') {
            textPhase = event.phase;
          } else if (event.type === 'run-complete') {
            runCompleted = true;
          } else {
            reply!.activity!.push({ kind: 'tool', name: event.name, status: 'running', ...(event.input ? { input: event.input } : {}) });
            toolActivity = reply!.activity!.at(-1) as typeof toolActivity;
            const toolLabel = (assistantCopy(requestLocale).tools as Record<string, string>)[event.name]
              ?? assistantExtension?.toolLabel?.(event.name)
              ?? assistantToolLabel(event.name);
            slot.progress.value = formatAssistantText(assistantCopy(requestLocale).progress.executing, [toolLabel]);
          }
        },
        proposal: proposal => { if (epoch === generation) reply!.proposals!.push(proposal); },
        toolResult: (result, output) => {
          if (epoch !== generation) return;
          reply!.toolResults!.push(result);
          if (toolActivity) {
            toolActivity.status = result.status;
            toolActivity.resultIndex = reply!.toolResults!.length - 1;
            if (output) toolActivity.output = output;
            toolActivity = undefined;
          }
        },
        progress: text => { if (epoch === generation) slot.progress.value = text; },
      });
      abort.signal.throwIfAborted();
      if (!runCompleted || reply.userInputs?.some(input => input.status === 'pending') || reply.activity?.some(item => item.kind === 'tool' && item.status === 'running'))
        throw new AssistantRunError('incomplete', '助手运行尚未完成');
      reply.state = 'completed';
      reply.termination = { reason: 'completed' };
      completedNormally = true;
      if (workflowPolicy?.goalMode && epoch === generation && slot.workflowMode.value === 'goal') {
        slot.workflowMode.value = null;
      }
      if (!background) {
        recordHelpCompleted('assistant-question');
        if (sources.length) recordHelpCompleted('assistant-context');
      }
    } catch (reason) {
      const cancelled = abort.signal.aborted;
      if (reply) {
        reply.state = reason instanceof AssistantWaitingError ? 'waiting' : cancelled ? 'cancelled' : 'failed';
        reply.termination = reason instanceof AssistantWaitingError ? undefined
          : { reason: cancelled ? 'cancelled' : reason instanceof AssistantRunError ? reason.reason : 'error' };
        for (const item of reply.activity ?? []) if (item.kind === 'text') item.phase = 'working';
        reply.error = cancelled ? '已停止，已完成的修改保留在变更清单中，未完成的操作不会继续执行' : String(reason);
      } else if (epoch === generation) slot.error.value = String(reason);
    } finally {
      try { await kernelTurn?.finish(completedNormally && epoch === generation && !abort.signal.aborted); }
      catch (reason) { if (epoch === generation) slot.error.value = String(reason); }
      finally { unsubscribe?.(); }
      if (reply && epoch === generation) {
        for (const item of reply.activity ?? []) if (item.kind === 'tool' && item.status === 'running') item.status = 'interrupted';
        reply.timing = { totalMs: Math.round(performance.now() - startedAt),
          ...(firstContentMs === undefined ? {} : { firstContentMs }) };
        target.updatedAt = Date.now();
        try { await persist(target); } catch (reason) { slot.error.value = `会话保存失败：${String(reason)}`; }
      } else if (epoch === generation && addedToList && !target.messages.length && target.revision === 0) {
        sessions.value = sessions.value.filter(item => item.id !== target.id);
      }
      let nextDraft: AssistantQueuedMessage | undefined;
      if (epoch === generation) {
        sessionSlots.setBusy(target.id, false);
        slot.stopping.value = false;
        slot.progress.value = '';
        if (slot.controller === abort) slot.controller = undefined;
        if (queueEnabled && !slot.applying.value && !loading.value) {
          if (slot.steerPending) {
            nextDraft = slot.steerPending;
            slot.steerPending = undefined;
          } else if (completedNormally && !slot.pendingUserInput.value && slot.queuedMessages.value.length > 0) {
            const next = dequeueQueuedMessage(slot.queuedMessages.value);
            slot.queuedMessages.value = next.queue;
            nextDraft = next.item;
          }
        }
      }
      if (nextDraft) void dispatchQueuedDraft(nextDraft, target);
    }
  }

  function addAgentSuiteEvent(message: AssistantMessage, event: AssistantAgentSuiteEvent) {
    const bounded = event.kind === 'discarded' ? { ...event, reason: event.reason.slice(0, 1000) }
      : event.kind === 'first-call-failed' ? { ...event, error: event.error.slice(0, 1000) } : event;
    message.agentSuiteEvents = [...(message.agentSuiteEvents ?? []).slice(-15), bounded];
  }

  async function rollbackAgentSuite(messageId: string, hash: string) {
    const target = session.value;
    const message = target?.messages.find(item => item.id === messageId);
    const rollback = runtime.kernel?.rollbackAgentSuite;
    if (!target || !message || !rollback) return;
    const slot = sessionSlots.forId(target.id);
    if (slot.busy.value || slot.applying.value) return;
    sessionSlots.setApplying(target.id, true);
    const epoch = generation;
    try {
      const outcome = await rollback(hash);
      if (!outcome.ok) throw new Error(outcome.error);
      addAgentSuiteEvent(message, { kind: 'switched', version: outcome.version, hash: outcome.hash });
      target.updatedAt = Date.now();
      if (epoch === generation) await persist(target);
    } catch (reason) {
      if (epoch === generation) slot.error.value = String(reason);
    } finally {
      if (epoch === generation) sessionSlots.setApplying(target.id, false);
    }
  }

  async function send() {
    if (!transport || applying.value || loading.value || !hasDraft.value) return;
    if (busy.value) {
      if (queueEnabled) enqueue();
      return;
    }
    if (prompt.value.trim() === '/compact' && !attachments.value.length) {
      prompt.value = '';
      await compactCurrentSession();
      return;
    }
    await executeDraft(captureDraft(), true);
  }
  async function approvePlanAndExecute() {
    if (busy.value || applying.value || loading.value) return;
    workflowMode.value = null;
    setBuiltInPrompt('已确认上述计划，请开始按计划逐步执行，并在完成后汇报实际改动与验证结果。');
    await send();
  }
  async function synthesizeGrillToPlan() {
    if (busy.value || applying.value || loading.value) return;
    workflowMode.value = 'plan';
    setBuiltInPrompt('/plan 基于以上追问已对齐的结论，整理一份结构化的实施计划。');
    await send();
  }
  async function continueGoal() {
    if (busy.value || applying.value || loading.value) return;
    workflowMode.value = 'goal';
    setBuiltInPrompt('/goal 请从上次进度继续推进未完成的目标步骤，完成后调用 goal_complete 并汇总验证结果。');
    await send();
  }
  async function deleteSession(id: string) {
    if (!transport || sessionSlots.isSessionBusy(id) || sessionSlots.isSessionApplying(id)) return;
    await persistTask.catch(() => {});
    const target = sessions.value.find(item => item.id === id);
    if (!target) return;
    await transport.deleteSession(scope().id, id, target.revision);
    sessions.value = sessions.value.filter(item => item.id !== id);
    sessionSlots.deleteSlot(id);
    if (session.value?.id === id) newSession();
  }
  function selectSession(id: string) {
    session.value = sessions.value.find(item => item.id === id) ?? null;
    restoreModelSelection(session.value);
  }
  async function loadExternal() {
    if (!transport?.loadExternalSessions || loading.value) return;
    const epoch = generation;
    try {
      const loaded = await transport.loadExternalSessions(scope().id);
      if (epoch === generation) externalSessions.value = loaded.filter(item => !sessions.value.some(local => local.id === item.id));
    } catch (reason) { if (epoch === generation) error.value = String(reason); }
  }
  async function importExternal(target: AssistantSession) {
    if (loading.value || target.workspaceId !== scope().id) return;
    const parsed = parseAssistantSession(JSON.parse(JSON.stringify(target)));
    if (!parsed.external || parsed.messages.length !== 1 || parsed.messages[0].proposals?.length !== 1 || parsed.messages[0].proposals[0].id !== parsed.id)
      throw new Error('外部提案封装无效');
    await persist(parsed);
    session.value = parsed; opened.value = true;
    restoreModelSelection(parsed);
    externalSessions.value = externalSessions.value.filter(item => item.id !== target.id);
  }
  watch(() => workspace.workspace ? `${workspace.workspace.id}:${workspace.workspace.path}:${workspace.assistantEpoch}` : '', async key => {
    sessionSlots.resetAll(); abortModels(); const epoch = ++generation;
    if (displayMode.value === 'fullscreen') exitFullscreen();
    session.value = null; sessions.value = [];
    connectionId.value = ''; modelId.value = ''; models.value = []; modelsError.value = ''; modelsLoading.value = false;
    if (!key || !transport) return;
    externalSessions.value = [];
    const expected = scope(); loading.value = true; error.value = '';
    try {
      await reloadConnections();
      const loaded = inline || background ? [] : await transport.loadSessions(expected.id);
      if (epoch !== generation) return;
      for (const target of loaded) for (const message of target.messages) {
        if (message.state === 'running' || message.state === 'waiting') {
          message.state = 'interrupted'; message.termination = { reason: 'interrupted' };
          for (const item of message.activity ?? []) if (item.kind === 'text') item.phase = 'working';
        }
        for (const item of message.activity ?? []) if (item.kind === 'tool' && item.status === 'running') item.status = 'interrupted';
        for (const input of message.userInputs ?? []) if (input.status === 'pending') input.status = 'cancelled';
        for (const proposal of message.proposals ?? []) if (proposal.status === 'applying') proposal.status = 'unknown';
      }
      sessions.value = loaded.sort((a, b) => b.updatedAt - a.updatedAt);
      session.value = sessions.value[0] ?? null;
      restoreModelSelection(session.value);
      if (!session.value) newSession();
    } catch (reason) { if (epoch === generation) error.value = String(reason); }
    finally { if (epoch === generation) loading.value = false; }
  }, { immediate: true });
  watch(
    () => [
      workspace.tabs.map(tab => tab.id).join(','),
      workspace.activePaneId,
      workspace.activeId,
      workspace.panes.map(pane => `${pane.id}:${pane.activeId}`).join(','),
    ] as const,
    () => {
      if (
        opened.value &&
        displayMode.value === 'fullscreen' &&
        fullscreenTabId.value &&
        !isTabVisibleInAnyPane(fullscreenTabId.value)
      ) {
        fullscreenTabId.value = '';
        opened.value = false;
        displayMode.value = preferredDisplayMode();
      }
    },
  );
  watch([connection, opened], () => { void reloadModels(); });
  watch(
    () => [workspace.workspace?.id, opened.value, workspace.installedPlugins?.length ?? 0] as const,
    ([wsId, isOpen]) => {
      if (wsId && isOpen && !inline && !background) void refreshSkills();
    },
    { immediate: true },
  );
  if (!inline && !background && transport) {
    workspace.setPluginAiRunner?.(async ({ structured, request, signal }) => {
      let availableConnections = connections.value;
      if (!availableConnections.length) {
        await reloadConnections();
        availableConnections = connections.value;
      }
      const selectedConn =
        availableConnections.find(item => item.id === connectionId.value) ?? availableConnections[0];
      if (!selectedConn) throw new Error('尚未配置同页助手模型连接，无法执行插件 AI 推理');
      let targetModel = modelId.value;
      if (!targetModel) {
        const fetched = models.value.length ? models.value : await transport.models(selectedConn.id, signal);
        targetModel = fetched.find(item => isAssistantModelId(item)) ?? '';
      }
      if (!targetModel) throw new Error('当前模型连接没有可用模型，请先在助手设置中选择模型');
      return runPluginAiCompletion({
        transport,
        connectionId: selectedConn.id,
        model: targetModel,
        request,
        structured,
        signal,
      });
    });
  }
  onScopeDispose(() => {
    if (!inline && !background) workspace.setPluginAiRunner?.(undefined);
    sessionSlots.resetAll();
    abortModels();
  });
  return { connectionCheckResults, connectionQuotaResults, canImportCcSwitch, scanCcSwitch, importCcSwitch, available, demo, canConfigure, canUseCodingMode, codingMode, setCodingMode, toggleCodingMode, autoReferenceActiveFile, setAutoReferenceActiveFile, eagerUiTree, setEagerUiTree, workflowMode, setWorkflowMode, approvePlanAndExecute, synthesizeGrillToPlan, continueGoal, btw, askBtw, stopBtw, dismissBtw, opened, displayMode, fullscreenTabId, fullscreenPaneId, isFullscreenTab, setDisplayMode, exitFullscreen, loading, busy, stopping, applying, anyBusy: sessionSlots.anyBusy, anyApplying: sessionSlots.anyApplying, runningSessionIds: sessionSlots.runningSessionIds, isSessionBusy: sessionSlots.isSessionBusy, isSessionApplying: sessionSlots.isSessionApplying, isSessionWaiting: sessionSlots.isSessionWaiting, connections, connectionId, connection, modelId, models, modelsLoading, modelsError, reloadModels, refreshModels, selectModel, selectConnection, sessions, session, externalSessions, loadExternal, importExternal,
    files, pluginContextKeys, togglePluginContext, availableSkills, refreshSkills, compactCurrentSession, forkSession, rollbackCodeRun, attachmentsEnabled, attachments, addClipboardAttachments, attachWorkspaceFile, attachWorkspaceFileWithResult, removeAttachment, selection, prompt, hasDraft, setBuiltInPrompt, queuedMessages, enqueue, removeQueued, reorderQueued, editQueued, steerQueued, steerDraft, resumeQueue, canTranscribeApi, transcribeAudio, error, progress, pendingUserInput, startDocumentDraft, submitUserInput, reasoningEffort, selectReasoningEffort, replyTarget, open, stop, stopAll, settle, send, newSession, selectSession, deleteSession, review, verify,
    undo, reject, publishSuggestions, saveConnection, removeConnection, reloadConnections, checkConnection, readConnectionKey, queryQuota, saveQuota, rollbackAgentSuite, setQueuedSlashCommandHandler, setManaged: (check: (id: string) => boolean) => { managed = check; } };
}
