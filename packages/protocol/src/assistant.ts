export const ASSISTANT_PROTOCOL_VERSION = 15;


export type AssistantReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export type AssistantReasoningSelection = AssistantReasoningEffort | 'cli-default';

export function isAssistantReasoningSelection(value: unknown): value is AssistantReasoningSelection {
  return typeof value === 'string' && ['cli-default', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(value);
}

export type AssistantExecutionTarget =
  | { mode: 'local' }
  | { mode: 'remote-active-ssh' }
  | { mode: 'remote-host'; hostId: string };

export interface AssistantConnection {
  id: string;
  name: string;
  /** Bundled provider icon ID, `initials`, or omitted for automatic detection. */
  icon?: string;
  quota?: AssistantQuotaConfig;
  kind?: 'api' | 'codex-cli' | 'claude-cli';
  cliPath?: string;
  /** When true on CLI connections, keep native CLI tools, files, terminal, web, MCP, and hooks instead of strict isolation. */
  cliNativeCapabilities?: boolean;
  executionTarget?: AssistantExecutionTarget;
  /** Legacy connection default, used when restoring a conversation without its own selection. */
  reasoningEffort?: AssistantReasoningEffort;
  endpoint: string;
  protocol?: 'chat-completions' | 'responses';
  autoAdapt?: boolean;
  tools: boolean;
  maxOutputTokens: number;
  hasKey: boolean;
  /** Configured by the hosting application. */
  platformProvider?: boolean;
  /** Legacy wire field for released servers. Normalize at the transport boundary. */
  managed?: boolean;
}

export interface AssistantQuotaConfig {
  mode: 'disabled' | 'official' | 'generic' | 'newapi' | 'deepseek' | 'siliconflow' | 'openrouter' | 'sub2api' | 'custom';
  baseUrl?: string;
  userId?: string;
  timeoutSeconds?: number;
  intervalMinutes?: number;
  path?: string;
  method?: 'GET' | 'POST';
  auth?: 'bearer' | 'x-api-key' | 'none';
  body?: string;
  remainingPath?: string;
  usedPath?: string;
  totalPath?: string;
  unit?: string;
}
export interface AssistantQuotaResult {
  checkedAt: number;
  items: { label: string; remaining?: number; used?: number; total?: number; unit: string; resetsAt?: string }[];
}

export interface AssistantSource {
  id: string;
  workspaceId: string;
  fileId: string;
  path: string;
  content: string;
  hash: string;
  origin: 'draft' | 'disk';
  selection?: { text: string; from?: number; to?: number };
}

export type AssistantProposalStatus = 'ready' | 'applying' | 'applied' | 'rejected' | 'conflicted' | 'unknown';
export interface AssistantPreview {
  before: string;
  after: string;
  diskHash: string | null;
  path: string;
  destination?: string;
}
export interface AssistantProposalPluginAction {
  pluginId: string;
  pluginName: string;
  toolName: string;
  label?: string;
  effect: 'write' | 'external';
}
export interface AssistantProposalExtensionAction {
  namespace: string;
  action: string;
  label?: string;
  effect: 'write' | 'external';
  payload: Record<string, unknown>;
}
export interface AssistantProposal {
  id: string;
  runId: string;
  workspaceId: string;
  kind: 'edit' | 'create' | 'delete' | 'rename' | 'move' | 'object' | 'relation' | 'plugin' | 'extension';
  fileId?: string;
  path: string;
  destination?: string;
  base: string;
  content: string;
  reason: string;
  status: AssistantProposalStatus;
  /** Omitted on legacy and manually reviewed proposals. */
  execution?: 'direct';
  preview?: AssistantPreview;
  applied?: { before: string; after: string; hash: string; fileId: string; undoSnapshot?: string };
  error?: string;
  /** Once published, per-edit review belongs to the portable document records. */
  suggestionGroupId?: string;
  /** Host receipt for a completed reversal, persisted with the session. */
  undone?: boolean;
  /** Present only when kind === 'plugin' (write/external plugin tool awaiting confirmation). */
  pluginAction?: AssistantProposalPluginAction;
  /** Present only when kind === 'extension' (host extension action awaiting confirmation). */
  extensionAction?: AssistantProposalExtensionAction;
}

/** Application-recorded receipts; never inferred from the model's answer. */
export interface AssistantToolResult {
  name: string;
  status: 'succeeded' | 'failed';
  proposalId?: string;
  error?: string;
}

/** Ordered display events. Text ranges refer to content; tool outcomes refer to real receipts. */
export type AssistantActivity =
  | { kind: 'text'; start: number; end: number; phase: 'pending' | 'working' | 'answer' }
  | {
    kind: 'tool'; name: string; status: 'running' | 'succeeded' | 'failed' | 'interrupted'; resultIndex?: number;
    /** Bounded, display-only previews of the call arguments and its result (never sent to the model). */
    input?: string; output?: string;
  }
  | { kind: 'input'; inputId: string };

export type AssistantTerminationReason = 'completed' | 'cancelled' | 'interrupted' | 'round_limit' | 'no_progress' | 'output_limit' | 'incomplete' | 'empty_response' | 'error';

export interface AssistantQuestion {
  id: string;
  question: string;
  multiple?: boolean;
  options?: string[];
}
export interface AssistantQuestionAnswer {
  questionId: string;
  /** Null means the user explicitly skipped this question. */
  answer: string | null;
}
export interface AssistantUserInput {
  id: string;
  questions: AssistantQuestion[];
  answers?: AssistantQuestionAnswer[];
  status: 'pending' | 'answered' | 'cancelled';
  /** Position in the assistant's text where this interaction occurred. */
  contentOffset: number;
}

export function parseAssistantQuestions(value: unknown): AssistantQuestion[] {
  if (!Array.isArray(value) || !value.length || value.length > 8) throw new Error('一次可询问 1 至 8 个问题');
  const ids = new Set<string>();
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Object.keys(item).some(key => !['id', 'question', 'options', 'multiple'].includes(key)) ||
        (item.multiple !== undefined && typeof item.multiple !== 'boolean') ||
        typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(item.id) || ids.has(item.id) ||
        typeof item.question !== 'string' || !item.question.trim() || item.question.length > 1000 ||
        (item.options !== undefined && (!Array.isArray(item.options) || item.options.length > 8 ||
          item.options.some((option: unknown) => typeof option !== 'string' || !option.trim() || option.length > 200) ||
          new Set(item.options).size !== item.options.length))) throw new Error('询问用户的问题格式无效');
    ids.add(item.id);
    return { id: item.id, question: item.question, ...(item.multiple && { multiple: true }), ...(item.options?.length ? { options: [...item.options] } : {}) };
  });
}
export function parseAssistantAnswers(value: unknown, questions: readonly AssistantQuestion[]): AssistantQuestionAnswer[] {
  if (!Array.isArray(value) || value.length !== questions.length) throw new Error('请回答或跳过每个问题');
  return questions.map((question, index) => {
    const item = value[index];
    if (!item || item.questionId !== question.id || Object.keys(item).some(key => !['questionId', 'answer'].includes(key)) ||
        (item.answer !== null && (typeof item.answer !== 'string' || !item.answer.trim() || item.answer.length > 4000)))
      throw new Error('用户回答格式无效');
    return { questionId: question.id, answer: item.answer };
  });
}

export type AssistantMediaKind = 'image' | 'pdf' | 'file';

export interface AssistantAttachmentInfo {
  name: string;
  kind: 'text' | AssistantMediaKind;
}

export interface AssistantMediaAttachment {
  name: string;
  mime: string;
  data: string;
}

export type AssistantAgentSuiteEvent = { version: string; hash: string } & (
  | { kind: 'switched' }
  | { kind: 'discarded'; reason: string }
  | { kind: 'first-call-failed'; error: string }
);

export interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  sources?: AssistantSource[];
  /** Clipboard attachment names and types retained in the conversation. */
  attachments?: AssistantAttachmentInfo[];
  /** Initial source IDs attached to the preceding user message; later tool reads are excluded. */
  attachedSourceIds?: string[];
  proposals?: AssistantProposal[];
  toolResults?: AssistantToolResult[];
  activity?: AssistantActivity[];
  agentSuiteEvents?: AssistantAgentSuiteEvent[];
  userInputs?: AssistantUserInput[];
  usage?: { input: number; output: number };
  state?: 'running' | 'waiting' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
  /** Written only by the executor when the whole run ends, independently of text phase. */
  termination?: { reason: AssistantTerminationReason };
  error?: string;
  model?: string;
  /** Connection used for this reply; independent of the session's later selection. */
  connectionId?: string;
  connectionName?: string;
  rules?: string[];
  timing?: { firstContentMs?: number; totalMs: number };
}

export interface AssistantSession {
  version: 1;
  id: string;
  workspaceId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  messages: AssistantMessage[];
  connectionId?: string;
  model?: string;
  external?: boolean;
  reasoningEffort?: AssistantReasoningSelection;
}

export interface AssistantToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}
export interface AssistantWireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  /** Inline media on the current user turn, encoded as base64. */
  attachments?: AssistantMediaAttachment[];
  tool_calls?: AssistantToolCall[];
  tool_call_id?: string;
  /** Transient Responses output, including reasoning needed by the next tool round. */
  responseItems?: Record<string, unknown>[];
}
export interface AssistantRequest {
  model: string;
  reasoningEffort?: AssistantReasoningSelection;
  messages: AssistantWireMessage[];
  tools?: { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }[];
}
export interface AssistantImportCandidate {
  id: string;
  name: string;
  source: string;
  endpoint: string;
  reason: string | null;
}

export interface AssistantTranscriptionRequest {
  /** Base64-encoded audio payload (e.g. webm/opus, mp4, wav). */
  audioBase64: string;
  mimeType: string;
  fileName?: string;
  language?: string;
  model?: string;
}

export interface AssistantTransport {
  inbox?: import('./workspace/mentions').AgentInboxStorage;
  hostedInbox?: import('./workspace/mentions').HostedAgentInbox;
  readConnectionKey?(connectionId: string): Promise<string>;
  scanCcSwitch?(path?: string): Promise<AssistantImportCandidate[]>;
  importCcSwitch?(ids: string[], path?: string): Promise<void>;
  canConfigure?: boolean;
  supportsMediaAttachments?(connection: AssistantConnection, kind: AssistantMediaKind): boolean;
  connections(): Promise<AssistantConnection[]>;
  quota?(connectionId: string): Promise<AssistantQuotaResult>;
  saveQuota?(connectionId: string, config: AssistantQuotaConfig, key?: string): Promise<void>;
  models(connectionId: string, signal: AbortSignal): Promise<string[]>;
  saveConnection(connection: Omit<AssistantConnection, 'hasKey'>, key?: string): Promise<void>;
  removeConnection(id: string): Promise<void>;
  request(connectionId: string, request: AssistantRequest, signal: AbortSignal, chunk: (bytes: Uint8Array) => void): Promise<void>;
  transcribe?(connectionId: string, request: AssistantTranscriptionRequest, signal: AbortSignal): Promise<string>;
  loadSessions(workspaceId: string): Promise<AssistantSession[]>;
  saveSession(session: AssistantSession): Promise<number>;
  deleteSession(workspaceId: string, id: string, expectedRevision: number): Promise<void>;
  loadExternalSessions?(workspaceId: string): Promise<AssistantSession[]>;
  recordExternalResult?(session: AssistantSession): Promise<void>;
  readonly demo?: boolean;
}

export function isAssistantModelId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value);
}

/** Validate persisted data before allowing it back into execution or review. */
export function parseAssistantSession(value: unknown): AssistantSession {
  const session = value as AssistantSession;
  const text = (value: unknown, limit: number) => typeof value === 'string' && value.length <= limit;
  if (!session || session.version !== 1 || !text(session.id, 80) || !/^[a-z0-9-]{8,80}$/i.test(session.id) ||
      !text(session.workspaceId, 120) || !text(session.title, 200) ||
      !Number.isFinite(session.createdAt) || !Number.isFinite(session.updatedAt) ||
      !Number.isSafeInteger(session.revision) || session.revision < 0 ||
      (session.connectionId !== undefined && (!text(session.connectionId, 80) || !session.connectionId.trim())) ||
      (session.model !== undefined && !isAssistantModelId(session.model)) ||
      (session.reasoningEffort !== undefined && !isAssistantReasoningSelection(session.reasoningEffort)) ||
      !Array.isArray(session.messages) || session.messages.length > 300 || (session.external !== undefined && typeof session.external !== 'boolean'))
    throw new Error('助手会话格式无效，原记录已保留');
  const ids = new Set<string>();
  for (const message of session.messages) {
    if (!message || !text(message.id, 80) || ids.has(message.id) ||
        !['user', 'assistant'].includes(message.role) || !text(message.content, 1_000_000) ||
        !Number.isFinite(message.createdAt) ||
        (message.connectionId !== undefined && (!text(message.connectionId, 80) || !message.connectionId.trim())) ||
        (message.connectionName !== undefined && (!text(message.connectionName, 120) || !message.connectionId)) ||
        (message.state && !['running', 'waiting', 'completed', 'cancelled', 'failed', 'interrupted'].includes(message.state)) ||
        (message.termination !== undefined && (!message.termination || message.role !== 'assistant' ||
          !['completed', 'cancelled', 'interrupted', 'round_limit', 'no_progress', 'output_limit', 'incomplete', 'empty_response', 'error'].includes(message.termination.reason) ||
          !['completed', 'cancelled', 'failed', 'interrupted'].includes(message.state ?? '') ||
          (message.termination.reason === 'completed') !== (message.state === 'completed'))) ||
        (message.sources && (!Array.isArray(message.sources) || message.sources.length > 30)) ||
        (message.attachments !== undefined && (message.role !== 'user' || !Array.isArray(message.attachments) ||
          message.attachments.length > 10 || message.attachments.some(item => !item || !text(item.name, 255) ||
            !item.name.trim() || !['text', 'image', 'pdf', 'file'].includes(item.kind)))) ||
        (message.attachedSourceIds !== undefined && (message.role !== 'assistant' || !Array.isArray(message.attachedSourceIds) ||
          message.attachedSourceIds.length > 20 || new Set(message.attachedSourceIds).size !== message.attachedSourceIds.length ||
          message.attachedSourceIds.some(id => !text(id, 80) || !message.sources?.some(source => source?.id === id)))) ||
        (message.proposals && (!Array.isArray(message.proposals) || message.proposals.length > 30)) ||
        (message.timing !== undefined && (!message.timing || Array.isArray(message.timing) || !Number.isFinite(message.timing.totalMs) || message.timing.totalMs < 0 ||
          (message.timing.firstContentMs !== undefined && (!Number.isFinite(message.timing.firstContentMs) ||
            message.timing.firstContentMs < 0 || message.timing.firstContentMs > message.timing.totalMs)))) ||
        (message.rules && (!Array.isArray(message.rules) || message.rules.length > 2 || message.rules.some(path => !text(path, 220)))))
      throw new Error('助手消息格式无效，原记录已保留');
    ids.add(message.id);
    if (message.agentSuiteEvents !== undefined &&
      (message.role !== 'assistant' || !Array.isArray(message.agentSuiteEvents) || message.agentSuiteEvents.length > 16 ||
        message.agentSuiteEvents.some(event => !event || !text(event.version, 80) || !event.version.trim() ||
          typeof event.hash !== 'string' || !/^[0-9a-f]{64}$/.test(event.hash) ||
          (event.kind === 'discarded' ? !text(event.reason, 1000)
            : event.kind === 'first-call-failed' ? !text(event.error, 1000) : event.kind !== 'switched')))) {
      throw new Error('Agent 工具链切换记录格式无效');
    }
    if (message.userInputs !== undefined) {
      if (message.role !== 'assistant' || !Array.isArray(message.userInputs) || message.userInputs.length > 8)
        throw new Error('助手提问记录格式无效');
      const inputIds = new Set<string>();
      let offset = 0;
      for (const input of message.userInputs) {
        if (!input || !text(input.id, 80) || !input.id || inputIds.has(input.id) ||
            !['pending', 'answered', 'cancelled'].includes(input.status) ||
            !Number.isSafeInteger(input.contentOffset) || input.contentOffset < offset || input.contentOffset > message.content.length)
          throw new Error('助手提问记录格式无效');
        inputIds.add(input.id); offset = input.contentOffset;
        const questions = parseAssistantQuestions(input.questions);
        if (input.status === 'answered') parseAssistantAnswers(input.answers, questions);
        else if (input.answers !== undefined) throw new Error('未完成的提问不能记录为用户回答');
      }
    }
    if (message.toolResults !== undefined) {
      if (message.role !== 'assistant' || !Array.isArray(message.toolResults) || message.toolResults.length > 160 ||
          message.toolResults.some(result => !result || !text(result.name, 80) || !result.name ||
            !['succeeded', 'failed'].includes(result.status) ||
            (result.status === 'failed' ? !text(result.error, 2000) || !result.error : result.error !== undefined) ||
            (result.proposalId !== undefined && (!text(result.proposalId, 80) || !message.proposals?.some(proposal => proposal?.id === result.proposalId)))))
        throw new Error('助手工具回执格式无效，原记录已保留');
    }
    if (message.activity !== undefined) {
      if (message.role !== 'assistant' || !Array.isArray(message.activity) || message.activity.length > 200)
        throw new Error('助手执行过程格式无效');
      let end = 0;
      let answered = false;
      const receipts = new Set<number>();
      const inputs = new Set<string>();
      for (const item of message.activity) {
        if (!item) throw new Error('助手执行过程顺序无效');
        if (item.kind === 'text') {
          if (!Number.isSafeInteger(item.start) || !Number.isSafeInteger(item.end) || item.start < end ||
              item.end < item.start || item.end > message.content.length || !['pending', 'working', 'answer'].includes(item.phase))
            throw new Error('助手执行过程正文范围无效');
          if (answered && item.phase !== 'answer') throw new Error('助手执行过程顺序无效');
          end = item.end;
          answered = answered || item.phase === 'answer';
        } else if (item.kind === 'tool') {
          if (!text(item.name, 80) || !item.name || !['running', 'succeeded', 'failed', 'interrupted'].includes(item.status) ||
              (item.input !== undefined && !text(item.input, 8_000)) || (item.output !== undefined && !text(item.output, 8_000)))
            throw new Error('助手执行过程工具格式无效');
          if (item.status === 'succeeded' || item.status === 'failed') {
            const result = message.toolResults?.[item.resultIndex!];
            if (!Number.isSafeInteger(item.resultIndex) || item.resultIndex! < 0 || receipts.has(item.resultIndex!) ||
                !result || result.name !== item.name || result.status !== item.status)
              throw new Error('助手执行过程与工具回执不一致');
            receipts.add(item.resultIndex!);
          } else if (item.resultIndex !== undefined) throw new Error('未完成的工具不能记录成功回执');
        } else if (item.kind === 'input') {
          if (!text(item.inputId, 80) || inputs.has(item.inputId) || !message.userInputs?.some(input => input.id === item.inputId))
            throw new Error('助手执行过程提问记录无效');
          inputs.add(item.inputId);
        } else throw new Error('助手执行过程类型无效');
      }
      if (receipts.size !== (message.toolResults?.length ?? 0) || inputs.size !== (message.userInputs?.length ?? 0))
        throw new Error('助手执行过程缺少回执或提问记录');
    }
    for (const source of message.sources ?? []) {
      if (!source || source.workspaceId !== session.workspaceId || !text(source.id, 80) ||
          !text(source.fileId, 80) || !text(source.path, 220) || !text(source.content, 512_000) ||
          !text(source.hash, 128) || !['draft', 'disk'].includes(source.origin) ||
          (source.selection && (!text(source.selection.text, 100_000) ||
            (source.selection.from !== undefined && (!Number.isSafeInteger(source.selection.from) ||
              !Number.isSafeInteger(source.selection.to) || source.selection.from < 0 ||
              source.selection.to! <= source.selection.from || source.selection.to! > source.content.length)))))
        throw new Error('助手上下文格式无效，原记录已保留');
    }
    for (const proposal of message.proposals ?? []) {
      if (!proposal || proposal.workspaceId !== session.workspaceId || !text(proposal.id, 80) ||
          !text(proposal.runId, 80) || !['edit', 'create', 'delete', 'rename', 'move', 'object', 'relation', 'plugin', 'extension'].includes(proposal.kind) ||
          !['ready', 'applying', 'applied', 'rejected', 'conflicted', 'unknown'].includes(proposal.status) ||
          (proposal.execution !== undefined && proposal.execution !== 'direct') ||
          !text(proposal.path, 220) || !text(proposal.base, 512_000) || !text(proposal.content, 512_000) ||
          !text(proposal.reason, 4000) || (proposal.suggestionGroupId !== undefined && (proposal.kind !== 'edit' || !text(proposal.suggestionGroupId, 80))) || ((['edit', 'delete', 'rename', 'move'].includes(proposal.kind) || (proposal.kind === 'object' && proposal.base !== '')) && !text(proposal.fileId, 80)) ||
          (proposal.kind === 'plugin'
            ? (!proposal.pluginAction || !text(proposal.pluginAction.pluginId, 80) || !text(proposal.pluginAction.pluginName, 120) ||
                !text(proposal.pluginAction.toolName, 80) || !['write', 'external'].includes(proposal.pluginAction.effect) ||
                (proposal.pluginAction.label !== undefined && !text(proposal.pluginAction.label, 80)))
            : proposal.pluginAction !== undefined) ||
          (proposal.kind === 'extension'
            ? (!proposal.extensionAction || !text(proposal.extensionAction.namespace, 80) || !proposal.extensionAction.namespace.trim() ||
                !text(proposal.extensionAction.action, 80) || !proposal.extensionAction.action.trim() ||
                !['write', 'external'].includes(proposal.extensionAction.effect) ||
                (proposal.extensionAction.label !== undefined && !text(proposal.extensionAction.label, 80)) ||
                !proposal.extensionAction.payload || typeof proposal.extensionAction.payload !== 'object' || Array.isArray(proposal.extensionAction.payload))
            : proposal.extensionAction !== undefined) ||
          (['rename', 'move'].includes(proposal.kind) ? !text(proposal.destination, 220) || !proposal.destination : proposal.destination !== undefined) ||
          (proposal.preview && (!text(proposal.preview.before, 512_000) ||
            !text(proposal.preview.after, 512_000) || !text(proposal.preview.path, 220) ||
            (proposal.preview.destination !== undefined && (!['rename', 'move'].includes(proposal.kind) || !text(proposal.preview.destination, 220))) ||
            (proposal.preview.diskHash !== null && !text(proposal.preview.diskHash, 128)))) ||
          (proposal.undone !== undefined && typeof proposal.undone !== 'boolean') ||
          (proposal.applied && (!text(proposal.applied.before, 512_000) ||
            !text(proposal.applied.after, 512_000) || !text(proposal.applied.hash, 128) ||
            !text(proposal.applied.fileId, 80) ||
            (proposal.applied.undoSnapshot !== undefined && !text(proposal.applied.undoSnapshot, 512_000)))))
        throw new Error('助手修改记录格式无效，原记录已保留');
    }
  }
  const parsed = structuredClone(session) as AssistantSession & { executionMode?: unknown };
  // Old conversation mode choices must not override the user's current request.
  delete parsed.executionMode;
  return parsed;
}

/** Saved offsets disambiguate repeated text; relocated quotes must be unique. */
export function assistantSourceRange(content: string, selection: AssistantSource['selection']) {
  if (!selection?.text) return null;
  const { from, to, text } = selection;
  if (from !== undefined && to !== undefined && content.slice(from, to) === text) {
    return { from, to };
  }
  const start = content.indexOf(text);
  if (start < 0 || content.indexOf(text, start + 1) >= 0) return null;
  return { from: start, to: start + text.length };
}
