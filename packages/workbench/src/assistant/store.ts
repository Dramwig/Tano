import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';
import {
  isAssistantModelId,
  parseAssistantSession,
  parseAssistantAnswers,
} from '@tano/protocol';
import type { AssistantQuestion, AssistantQuestionAnswer, AssistantUserInput } from '@tano/protocol';
import type { AssistantActivity, AssistantConnection, AssistantQuotaResult, AssistantMessage, AssistantProposal, AssistantReasoningSelection, AssistantSession, AssistantSkillSummary, AssistantSource } from '@tano/protocol';
import { useWorkspaceStore } from '../stores/workspace';
import { recordHelpCompleted } from '../help/help-checklist';
import { useWorkbenchRuntime } from '../runtime';
import { demoAssistantTransport, nativeAssistantTransport } from './transport';
import { runAssistant, AssistantWaitingError } from './engine';
import { AssistantRunError } from './completion';
import type { AssistantTextPhase } from './completion';
import { assistantHistory, assistantToolLabel } from './results';
import { t, uiLocale } from '../i18n/i18n';
import { isFeatureEnabled } from '../features';
import { assistantCopy, assistantTaskPrompts, formatAssistantText } from './language';
import { assistantAttachmentBytes, describeAssistantAttachment, maxAssistantAttachments, readAssistantAttachments } from './context/attachments';
import type { AssistantDraftAttachment } from './context/attachments';
import {
  extractPluginContextMentions,
  runPluginAiCompletion,
} from '../plugins/runtime/assistant-bridge';
import { createAssistantConnectionActions } from './context/connection-actions';
import { loadCodingProjectRules, type ManagedDocumentBridge } from './agents/coding-harness';
import { loadExternalMcpBridge } from './agents/mcp-client';
import { buildAssistantPluginBridge } from './agents/plugin-bridge-builder';
import { executeReadOnlySubagent } from './agents/subagent';
import { buildAssistantSkillRegistry, listAvailableSkills } from './skills';
import { buildForkedSession, compactSessionWithLlm, rollbackCodeCheckpoint } from './context/compaction';
import { memoryRegistry } from './context/memory';
import { createAssistantProposalActions } from './context/proposal-actions';

export type AssistantConnectionCheck = { fingerprint: string; elapsedMs?: number; checkedAt?: number; message: string; failed: boolean };

export type AssistantDisplayMode = 'sidebar' | 'floating' | 'fullscreen';

export const assistantConnectionRequiredMessage = '请先配置模型连接';

const displayModePreferenceKey = 'tano.preference.assistantDisplayMode';
const codingModePreferenceKey = 'tano.preference.assistantCodingMode';
function preferredDisplayMode(): 'sidebar' | 'floating' {
  try { return localStorage.getItem(displayModePreferenceKey) === 'sidebar' ? 'sidebar' : 'floating'; }
  catch { return 'floating'; }
}
function preferredCodingMode(): boolean {
  try { return localStorage.getItem(codingModePreferenceKey) !== '0'; }
  catch { return true; }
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
  const transport = runtime.assistant ?? (runtime.native && !runtime.mobile && runtime.adapter.mode === 'desktop'
    ? nativeAssistantTransport() : runtime.adapter.mode === 'demo' ? demoAssistantTransport() : undefined);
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
  function toggleCodingMode() {
    if (!canUseCodingMode.value || busy.value || loading.value || applying.value) return;
    codingMode.value = !codingMode.value;
    try {
      localStorage.setItem(codingModePreferenceKey, codingMode.value ? '1' : '0');
    } catch {
      /* Storage may be unavailable. */
    }
  }
  const opened = ref(false), loading = ref(false), busy = ref(false), applying = ref(false);
  const displayMode = ref<AssistantDisplayMode>(inline ? 'floating' : preferredDisplayMode());
  const fullscreenTabId = ref('');
  const fullscreenPaneId = computed(() => workspace.panes.find(pane => pane.tabs.includes(fullscreenTabId.value))?.id);
  function isFullscreenTab(id: string) {
    return opened.value && displayMode.value === 'fullscreen' && fullscreenTabId.value === id;
  }
  function setDisplayMode(mode: AssistantDisplayMode) {
    if (mode === 'fullscreen' && !workspace.activeId) workspace.createBlankTab();
    fullscreenTabId.value = mode === 'fullscreen' ? workspace.activeId : '';
    displayMode.value = mode;
    // Fullscreen belongs to a document tab; remember the reusable panel layout.
    if (!inline && mode !== 'fullscreen') {
      try { localStorage.setItem(displayModePreferenceKey, mode); } catch { /* Storage may be unavailable. */ }
    }
  }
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
  const sessions = ref<AssistantSession[]>([]);
  const externalSessions = ref<AssistantSession[]>([]);
  const session = ref<AssistantSession | null>(null);
  const files = ref<string[]>([]);
  const pluginContextKeys = ref<string[]>([]);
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
  function togglePluginContext(key: string) {
    if (busy.value || loading.value || applying.value) return;
    pluginContextKeys.value = pluginContextKeys.value.includes(key)
      ? pluginContextKeys.value.filter(item => item !== key)
      : [...pluginContextKeys.value, key].slice(0, 4);
  }
  const attachmentsEnabled = !inline && !background && available && isFeatureEnabled('assistantClipboardAttachments');
  const attachments = shallowRef<AssistantDraftAttachment[]>([]);
  const selection = ref<{ fileId: string; text: string; from?: number; to?: number } | null>(null);
  const prompt = ref(''), error = ref(''), progress = ref('');
  const hasDraft = computed(() => !!(prompt.value.trim() || attachments.value.length));
  function addClipboardAttachments(pasted: readonly File[]): string {
    if (!attachmentsEnabled || !workspace.workspace || loading.value || busy.value || applying.value)
      return t('当前无法添加附件');
    let notice = '';
    const next = [...attachments.value];
    let bytes = next.reduce((total, item) => total + item.file.size, 0);
    for (const file of pasted) {
      if (next.length >= maxAssistantAttachments) {
        notice ||= t('一次最多添加 {0} 个附件', [maxAssistantAttachments]);
        break;
      }
      const attachment = describeAssistantAttachment(file);
      if (!attachment) {
        notice ||= t('无法读取附件：{0}', [file.name]);
        continue;
      }
      if (bytes + file.size > assistantAttachmentBytes.text + assistantAttachmentBytes.media) {
        notice ||= t('附件超过大小限制：{0}', [attachment.name]);
        continue;
      }
      next.push(attachment);
      bytes += file.size;
    }
    attachments.value = next;
    return notice;
  }
  function removeAttachment(id: string) {
    if (!busy.value && !loading.value && !applying.value) attachments.value = attachments.value.filter(item => item.id !== id);
  }
  let builtInPrompt: string | undefined;
  watch(prompt, value => { if (value !== builtInPrompt) builtInPrompt = undefined; }, { flush: 'sync' });
  function setBuiltInPrompt(value: string) {
    builtInPrompt = value;
    prompt.value = value;
  }
  const pendingUserInput = ref<{ request: AssistantUserInput; step: number; values: string[]; submitting: boolean } | null>(null);
  let answerUserInput: ((id: string, answers: AssistantQuestionAnswer[]) => Promise<void>) | undefined;
  const replyTarget = shallowRef<{ label: string; draft: (body: string) => Promise<void> } | null>(null);
  const connection = computed(() => connections.value.find(item => item.id === connectionId.value));
  let controller: AbortController | undefined;
  let generation = 0;
  let persistTask = Promise.resolve();
  let managed: (fileId: string) => boolean = () => false;
  const scope = () => {
    if (!workspace.workspace) throw new Error('请先打开工作区');
    return { id: workspace.workspace.id, path: workspace.workspace.path, epoch: workspace.assistantEpoch };
  };
  function newSession() {
    if (busy.value || applying.value) return;
    const now = Date.now();
    session.value = { version: 1, id: crypto.randomUUID(), workspaceId: scope().id,
      title: '新会话', createdAt: now, updatedAt: now, revision: 0, messages: [],
      ...(connectionId.value ? { connectionId: connectionId.value } : {}),
      ...(modelId.value ? { model: modelId.value } : {}),
      ...(connection.value?.kind === 'codex-cli' ? { reasoningEffort: reasoningEffort.value } : {}) };
    prompt.value = ''; attachments.value = []; pluginContextKeys.value = []; error.value = '';
    replyTarget.value = null;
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
    scope,
    persist,
    isManaged: (fileId: string) => managed(fileId),
  });

  function stop() { controller?.abort(); }
  async function settle() {
    stop(); abortModels();
    if (busy.value || applying.value) {
      await new Promise<void>(resolve => {
        const unwatch = watch([busy, applying], ([running, writing]) => {
          if (!running && !writing) { unwatch(); resolve(); }
        });
      });
    }
    await persistTask.catch(() => {});
  }
  function open(fileId?: string, selected?: { text: string; from?: number; to?: number }) {
    if (!available) return;
    if (displayMode.value === 'fullscreen') setDisplayMode('fullscreen');
    opened.value = true;
    recordHelpCompleted('assistant');
    if (fileId && !busy.value) {
      if (!files.value.includes(fileId)) files.value.push(fileId);
      selection.value = selected ? { fileId, ...selected } : null;
    }
  }
  async function startDocumentDraft(fileId: string) {
    if (!available || busy.value || applying.value || loading.value) return;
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
    return new Promise<AssistantQuestionAnswer[]>((resolve, reject) => {
      const clear = () => {
        signal.removeEventListener('abort', cancel);
        if (pendingUserInput.value?.request.id === request.id) { pendingUserInput.value = null; answerUserInput = undefined; }
      };
      const cancel = () => {
        request.status = 'cancelled'; delete request.answers;
        clear(); reject(signal.reason ?? new DOMException('已停止', 'AbortError'));
      };
      pendingUserInput.value = { request, step: 0, values: questions.map(() => ''), submitting: false };
      signal.addEventListener('abort', cancel, { once: true });
      answerUserInput = async (id, answers) => {
        const pending = pendingUserInput.value;
        if (id !== request.id || pending?.request.id !== id || pending.submitting || signal.aborted || session.value?.id !== target.id) return;
        pending.submitting = true;
        request.answers = answers; request.status = 'answered';
        try {
          await persist(target); signal.throwIfAborted();
          reply.state = 'running';
          error.value = ''; clear(); resolve(answers);
        } catch (reason) {
          if (signal.aborted) return;
          request.status = 'pending'; delete request.answers;
          pending.submitting = false;
          error.value = `回答保存失败，请重试：${String(reason)}`;
        }
      };
      if (signal.aborted) cancel();
    });
  }
  async function submitUserInput(id: string) {
    const pending = pendingUserInput.value;
    if (!pending || pending.request.id !== id || pending.submitting || !answerUserInput) return;
    try {
      const answers = parseAssistantAnswers(pending.request.questions.map((question, index) => ({
        questionId: question.id, answer: pending.values[index]?.trim() || null,
      })), pending.request.questions);
      await answerUserInput(id, answers);
    } catch (reason) { error.value = String(reason); }
  }
  async function compactCurrentSession() {
    if (!transport || busy.value || applying.value || loading.value || !session.value) return;
    if (!connection.value) { error.value = assistantConnectionRequiredMessage; return; }
    if (!isAssistantModelId(modelId.value)) { error.value = '请为当前对话选择模型'; return; }
    busy.value = true; error.value = ''; progress.value = '正在压缩上下文…';
    const abort = new AbortController(); controller = abort;
    try {
      await compactSessionWithLlm({
        session: session.value,
        transport,
        connectionId: connection.value.id,
        model: modelId.value,
        signal: abort.signal,
      });
      await persist(session.value);
    } catch (reason) {
      if (!abort.signal.aborted) error.value = String(reason);
    } finally {
      if (controller === abort) controller = undefined;
      busy.value = false; progress.value = '';
    }
  }
  async function forkSession(fromMessageId: string) {
    if (!transport || busy.value || applying.value || loading.value || !session.value) return;
    try {
      const forked = buildForkedSession(session.value, fromMessageId);
      session.value = forked;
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
  async function send() {
    if (!transport || busy.value || applying.value || loading.value || !hasDraft.value) return;
    if (prompt.value.trim() === '/compact' && !attachments.value.length) {
      prompt.value = '';
      await compactCurrentSession();
      return;
    }
    const requestLocale = uiLocale.value;
    const promptOrigin = prompt.value === builtInPrompt ? 'builtin' : 'user';
    if (!connection.value) { error.value = assistantConnectionRequiredMessage; return; }
    if (!isAssistantModelId(modelId.value)) { error.value = '请为当前对话选择模型'; return; }
    const config = { ...connection.value };
    const pasted = attachments.value;
    const question = prompt.value.trim();
    if (!session.value) newSession();
    const target = session.value!;
    if (target.messages.length >= 290) { error.value = '会话已达到消息上限，请新建会话'; return; }
    const expected = scope();
    const epoch = generation;
    const objectContext = workspace.capabilities.features.objectReferences;
    const model = modelId.value;
    const effort = config.kind === 'codex-cli' ? reasoningEffort.value : undefined;
    target.connectionId = config.id; target.model = model;
    if (effort !== undefined) target.reasoningEffort = effort;
    if (question.length > 20_000) { error.value = '问题超过 20,000 字，请缩短后发送'; return; }
    busy.value = true; error.value = ''; progress.value = assistantCopy(requestLocale).progress.reading;
    const startedAt = performance.now();
    let firstContentMs: number | undefined;
    const abort = new AbortController(); controller = abort;
    let reply: AssistantMessage | undefined;
    try {
      const inputs = pasted.length ? await readAssistantAttachments(pasted,
        kind => transport.supportsMediaAttachments?.(config, kind) ?? false, abort.signal) : undefined;
      const sources: AssistantSource[] = [];
      const rules = await workspace.assistantRules(expected);
      const matchedProviders = extractPluginContextMentions(
        question,
        workspace.pluginContextProviders ?? [],
        pluginContextKeys.value,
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
      for (const id of [...new Set(files.value)]) {
        abort.signal.throwIfAborted();
        const source = await workspace.assistantSnapshot(expected, id);
        source.id = `S${sources.length + 1}`;
        if (selection.value?.fileId === id) {
          const selected = { text: selection.value.text, from: selection.value.from, to: selection.value.to };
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
      target.updatedAt = now; prompt.value = '';
      await persist(target);
      if (epoch === generation) { attachments.value = []; pluginContextKeys.value = []; }
      const codingActive = canUseCodingMode.value && codingMode.value;
      const effectiveRules = [...rules];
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
        managedDocs,
        mentionedPluginIds: matchedProviders.map(entry => entry.pluginId),
        externalMcp,
        ...(!inline && !background
          ? {
              subagentRunner: (task: string, scopePath: string | undefined, signal: AbortSignal) =>
                executeReadOnlySubagent({
                  task,
                  scopePath,
                  transport: executionTransport,
                  connectionId: config.id,
                  model,
                  workspaceId: expected.id,
                  runId: reply!.id,
                  nativeCodeEnabled: nativeDesktop && codingActive,
                  managedDocs,
                  skills: skillsRegistry,
                  signal,
                }),
            }
          : {}),
        supportsImageAttachments: connection.value
          ? (transport.supportsMediaAttachments?.(connection.value, 'image') ?? true)
          : true,
      });
      let structureSnapshot: Awaited<ReturnType<typeof workspace.assistantStructures>> | undefined;
      let structureChanged = false;
      let responseActivity: Extract<AssistantActivity, { kind: 'text' }> | undefined;
      let textPhase: AssistantTextPhase = 'pending';
      let responseStart = 0, activityStart = 0, runCompleted = false;
      let toolActivity: Extract<AssistantActivity, { kind: 'tool' }> | undefined;
      reply.usage = await runAssistant({ transport: executionTransport, connectionId: config.id, model, reasoningEffort: effort, tools: config.tools,
        mode: inline ? 'inline' : 'sidebar', locale: requestLocale, promptOrigin,
        ...(codingActive ? { maxRounds: 20 } : {}),
        unifiedFiles: useUnifiedFiles,
        deferFileManage: useUnifiedFiles,
        deferStructures: useUnifiedFiles,
        ...(deferredToolGroups.length ? { deferredToolGroups } : {}),
        ...(skillsRegistry ? { skills: skillsRegistry } : {}),
        workspaceId: expected.id, runId: reply.id, sources: reply.sources!, history, rules: effectiveRules, prompt: question, signal: abort.signal,
        ...(pluginContext.length ? { pluginContext } : {}),
        ...(pluginBridge ? { pluginBridge } : {}),
        ...(inputs ? { attachments: inputs } : {}),
        ...(inline ? {} : { askUser: (questions: AssistantQuestion[]) => askUser(questions, target, reply!, abort.signal) }),
        execute: async (proposal: AssistantProposal) => {
          const result = await executeChange(reply!.proposals!.find(item => item.id === proposal.id)!, target, expected, abort.signal);
          if (result.written === true) structureChanged = true;
          return result;
        },
        ...(objectContext ? {
          references: (identity: import('@tano/protocol').ReferenceIdentity) => workspace.assistantReferenceContext(expected, identity),
          tasks: async (query: import('./tasks').TaskQuery) => {
            if (!structureSnapshot || structureChanged) { structureSnapshot = await workspace.assistantStructures(expected); structureChanged = false; }
            return workspace.assistantTaskQuery(expected, query, structureSnapshot);
          },
          structures: {
            read: async () => {
              if (!structureSnapshot || structureChanged) { structureSnapshot = await workspace.assistantStructures(expected); structureChanged = false; }
              return { targets: structureSnapshot.targets, relations: structureSnapshot.relations, relationTypes: structureSnapshot.relationTypes };
            },
            propose: (call: import('@tano/protocol').AssistantToolCall) => workspace.proposeAssistantStructure(expected, reply!.id, call, structureSnapshot),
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
            reply!.activity!.push({ kind: 'tool', name: event.name, status: 'running' });
            toolActivity = reply!.activity!.at(-1) as typeof toolActivity;
            const toolLabel = (assistantCopy(requestLocale).tools as Record<string, string>)[event.name]
              ?? assistantExtension?.toolLabel?.(event.name)
              ?? assistantToolLabel(event.name);
            progress.value = formatAssistantText(assistantCopy(requestLocale).progress.executing, [toolLabel]);
          }
        },
        proposal: proposal => { if (epoch === generation) reply!.proposals!.push(proposal); },
        toolResult: result => {
          if (epoch !== generation) return;
          reply!.toolResults!.push(result);
          if (toolActivity) {
            toolActivity.status = result.status;
            toolActivity.resultIndex = reply!.toolResults!.length - 1;
            toolActivity = undefined;
          }
        },
        progress: text => { if (epoch === generation) progress.value = text; },
      });
      abort.signal.throwIfAborted();
      if (!runCompleted || reply.userInputs?.some(input => input.status === 'pending') || reply.activity?.some(item => item.kind === 'tool' && item.status === 'running'))
        throw new AssistantRunError('incomplete', '助手运行尚未完成');
      reply.state = 'completed';
      reply.termination = { reason: 'completed' };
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
      } else if (epoch === generation) error.value = String(reason);
    } finally {
      if (reply && epoch === generation) {
        for (const item of reply.activity ?? []) if (item.kind === 'tool' && item.status === 'running') item.status = 'interrupted';
        reply.timing = { totalMs: Math.round(performance.now() - startedAt),
          ...(firstContentMs === undefined ? {} : { firstContentMs }) };
        target.updatedAt = Date.now();
        try { await persist(target); } catch (reason) { error.value = `会话保存失败：${String(reason)}`; }
      }
      if (epoch === generation) { busy.value = false; progress.value = ''; controller = undefined; }
    }
  }
  async function deleteSession(id: string) {
    if (!transport || busy.value || applying.value) return;
    await persistTask.catch(() => {});
    const target = sessions.value.find(item => item.id === id);
    if (!target) return;
    await transport.deleteSession(scope().id, id, target.revision);
    sessions.value = sessions.value.filter(item => item.id !== id);
    if (session.value?.id === id) newSession();
  }
  function selectSession(id: string) {
    if (busy.value || applying.value) return;
    session.value = sessions.value.find(item => item.id === id) ?? null;
    restoreModelSelection(session.value);
    files.value = []; attachments.value = []; pluginContextKeys.value = []; selection.value = null; prompt.value = ''; error.value = '';
    replyTarget.value = null;
  }
  async function loadExternal() {
    if (!transport?.loadExternalSessions || busy.value || applying.value || loading.value) return;
    const epoch = generation;
    try {
      const loaded = await transport.loadExternalSessions(scope().id);
      if (epoch === generation) externalSessions.value = loaded.filter(item => !sessions.value.some(local => local.id === item.id));
    } catch (reason) { if (epoch === generation) error.value = String(reason); }
  }
  async function importExternal(target: AssistantSession) {
    if (busy.value || applying.value || loading.value || target.workspaceId !== scope().id) return;
    const parsed = parseAssistantSession(JSON.parse(JSON.stringify(target)));
    if (!parsed.external || parsed.messages.length !== 1 || parsed.messages[0].proposals?.length !== 1 || parsed.messages[0].proposals[0].id !== parsed.id)
      throw new Error('外部提案封装无效');
    await persist(parsed);
    session.value = parsed; opened.value = true; files.value = []; attachments.value = []; selection.value = null; replyTarget.value = null;
    restoreModelSelection(parsed);
    externalSessions.value = externalSessions.value.filter(item => item.id !== target.id);
  }
  watch(() => workspace.workspace ? `${workspace.workspace.id}:${workspace.workspace.path}:${workspace.assistantEpoch}` : '', async key => {
    stop(); abortModels(); const epoch = ++generation;
    if (displayMode.value === 'fullscreen') setDisplayMode('sidebar');
    busy.value = false; prompt.value = ''; files.value = []; attachments.value = []; pluginContextKeys.value = []; selection.value = null; session.value = null; sessions.value = [];
    replyTarget.value = null;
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
  watch(() => workspace.tabs.map(tab => tab.id), ids => {
    if (fullscreenTabId.value && !ids.includes(fullscreenTabId.value)) setDisplayMode('sidebar');
  });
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
    stop();
    abortModels();
  });
  return { connectionCheckResults, connectionQuotaResults, canImportCcSwitch, scanCcSwitch, importCcSwitch, available, demo, canConfigure, canUseCodingMode, codingMode, toggleCodingMode, opened, displayMode, fullscreenTabId, fullscreenPaneId, isFullscreenTab, setDisplayMode, loading, busy, applying, connections, connectionId, connection, modelId, models, modelsLoading, modelsError, reloadModels, refreshModels, selectModel, selectConnection, sessions, session, externalSessions, loadExternal, importExternal,
    files, pluginContextKeys, togglePluginContext, availableSkills, refreshSkills, compactCurrentSession, forkSession, rollbackCodeRun, attachmentsEnabled, attachments, addClipboardAttachments, removeAttachment, selection, prompt, hasDraft, setBuiltInPrompt, error, progress, pendingUserInput, startDocumentDraft, submitUserInput, reasoningEffort, selectReasoningEffort, replyTarget, open, stop, settle, send, newSession, selectSession, deleteSession, review, verify,
    undo, reject, publishSuggestions, saveConnection, removeConnection, reloadConnections, checkConnection, readConnectionKey, queryQuota, saveQuota, setManaged: (check: (id: string) => boolean) => { managed = check; } };
}
