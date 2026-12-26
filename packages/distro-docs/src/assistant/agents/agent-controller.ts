import { onScopeDispose, ref, watch } from 'vue';
import { commentMentionEvents, isAgentPerson, parseCommentFile, isAssistantModelId } from '@tano.page/protocol';
import type { AgentBinding, AgentInbox, AgentTask, AssistantSession } from '@tano.page/protocol';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { PERSONAL_SPACE_ID } from '@tano.page/workspace/adapter';
import { nativeAssistantTransport, demoAssistantTransport } from '../transport';
import { captureCatalog } from '../distro/native';
import { AgentTaskQueue } from './inbox';
import { ensureAgentIdentities } from './agent-identities';
import { createAgentTaskRunner } from './agent-runner';
import { documentMentionEvents } from '../context/document-mentions';

export const agentInboxKey = Symbol('agent-inbox');

/** Application lifetime owns the runner. Document tabs and assistant panels are independent. */
export function useAgentInboxController(pinia?: import('pinia').Pinia) {
  const workspace = useWorkspaceStore(pinia);
  const runtime = useWorkbenchRuntime(pinia);
  const nativeInbox = !runtime.assistant && runtime.native && !runtime.mobile && runtime.adapter.mode === 'desktop';
  const transport = runtime.assistant ?? (nativeInbox
    ? nativeAssistantTransport(pinia) : runtime.adapter.mode === 'demo' ? demoAssistantTransport() : undefined);
  const error = ref('');
  const tasks = ref<import('@tano.page/protocol').AgentTask[]>([]);
  const bindings = ref<AgentBinding[]>([]);
  let disposed = false;
  let hostedState: AgentInbox | undefined;
  const cancelTask = async (id: string) => {
    if (!transport?.inbox || !workspace.workspace) return;
    if (hostedState?.tasks.some(task => task.id === id)) return transport.hostedInbox!.cancel(workspace.workspace.id, id);
    await new AgentTaskQueue(transport.inbox).cancel(workspace.workspace.id, id);
  };
  const configure = async (personId: string, model: string, enabled: boolean) => {
    if (!transport?.inbox || !workspace.workspace) return;
    if (!isAssistantModelId(model)) throw new Error('请选择有效的模型');
    if (hostedState?.bindings.some(binding => binding.personId === personId))
      return transport.hostedInbox!.configure(workspace.workspace.id, personId, model, enabled);
    await new AgentTaskQueue(transport.inbox).update(workspace.workspace.id, inbox => {
      const binding = inbox.bindings.find(item => item.personId === personId);
      if (!binding) throw new Error('机器人连接已移除');
      binding.model = model; binding.enabled = enabled;
      for (const task of inbox.tasks) if (task.binding.personId === personId && task.status === 'queued') task.binding = { ...binding };
    });
  };
  const session = async (taskId: string) => {
    const task = tasks.value.find(task => task.id === taskId);
    if (!transport || !task || workspace.workspace?.id !== task.event.workspaceId) throw new Error('任务不存在');
    if (hostedState?.tasks.some(task => task.id === taskId)) return transport.hostedInbox!.session(task.event.workspaceId, taskId);
    return (await transport.loadSessions(task.event.workspaceId)).find(session => session.id === task.sessionId);
  };
  const retryTask = async (taskId: string) => {
    const task = tasks.value.find(task => task.id === taskId);
    if (!transport?.inbox || !task || workspace.workspace?.id !== task.event.workspaceId) throw new Error('任务不存在');
    if (hostedState?.tasks.some(task => task.id === taskId)) return transport.hostedInbox!.retry(task.event.workspaceId, taskId, task.updatedAt);
    const previous = await session(taskId);
    if (disposed) return;
    if (!task.result && previous?.messages.some(message => message.proposals?.some(proposal => ['unknown', 'applying'].includes(proposal.status))))
      throw new Error('请先核对已有操作回执，当前任务不会自动重做');
    await new AgentTaskQueue(transport.inbox).retry(task.event.workspaceId, taskId, task.updatedAt);
  };
  const state = { error, tasks, bindings, cancelTask, configure, session, retryTask,
    hasRunning: (): boolean => false, settle: async () => {}, resume: () => {} };
  if (!transport?.inbox) return state;
  const inbox = transport.inbox;
  const queue = new AgentTaskQueue(inbox);
  let lifecycle = new AbortController();
  const owner = crypto.randomUUID();
  const running = new Set<string>();
  const active = new Set<Promise<void>>();
  let claiming = false;
  state.hasRunning = () => claiming || active.size > 0 || running.size > 0;
  const documentRevisions = new Map<string, { hash: string; since: number; reconciledBindings?: string }>();
  let scanning = false, suspended = false, identitiesAt = 0, previousWorkspace = '';
  let scanPromise: Promise<void> | undefined;
  state.settle = async () => {
    suspended = true; lifecycle.abort();
    await scanPromise;
    await Promise.allSettled([...active]);
  };
  state.resume = () => {
    if (disposed) return;
    if (lifecycle.signal.aborted) lifecycle = new AbortController();
    suspended = false;
  };
  watch(() => JSON.stringify([workspace.workspace?.id, workspace.workspace?.path]), () => {
    tasks.value = []; bindings.value = []; hostedState = undefined;
    previousWorkspace = ''; identitiesAt = 0; documentRevisions.clear();
    state.resume();
  });
  watch(() => workspace.openingWorkspace, opening => { if (!opening) state.resume(); });
  async function tick() {
    const current = workspace.workspace;
    if (disposed || suspended || scanning || workspace.openingWorkspace || !current || !workspace.capabilities.features.objectReferences) return;
    if (current.id === PERSONAL_SPACE_ID && !current.path) {
      tasks.value = [...hostedState?.tasks ?? []];
      bindings.value = [...hostedState?.bindings ?? []];
      return;
    }
    scanning = true;
    const signal = lifecycle.signal;
    const valid = () => !signal.aborted && !disposed && !suspended && !workspace.openingWorkspace &&
      workspace.workspace?.id === current.id && workspace.workspace.path === current.path;
    try {
      if (previousWorkspace !== current.id) { identitiesAt = 0; hostedState = undefined; documentRevisions.clear(); previousWorkspace = current.id; }
      if (transport!.hostedInbox) {
        try {
          if (!current.readOnly && Date.now() - identitiesAt > 30_000) await transport!.hostedInbox.connect(current.id);
          if (!valid()) return;
          const snapshot = await transport!.hostedInbox.list(current.id);
          if (!valid()) return;
          hostedState = snapshot;
        } catch (reason) { if (valid()) error.value = String(reason); }
        if (!valid()) return;
      }
      if (current.readOnly) {
        tasks.value = hostedState?.tasks ?? []; bindings.value = hostedState?.bindings ?? [];
        return;
      }
      const catalogCurrent = nativeInbox ? captureCatalog(pinia) : () => true;
      const catalog = nativeInbox ? { ...nativeAssistantTransport(pinia), inbox } : transport!;
      const readOnlySnapshot = async () => {
        const local = await inbox.load(current.id);
        if (!valid()) return;
        tasks.value = [...local.tasks, ...hostedState?.tasks ?? []];
        bindings.value = [...local.bindings, ...hostedState?.bindings ?? []];
      };
      if (!catalogCurrent()) return await readOnlySnapshot();
      const checkingIdentities = Date.now() - identitiesAt > 30_000;
      if (checkingIdentities) {
        // A catalog can restart independently. Pin each identity scan to its
        // starting owners while retaining the original inbox for this runner.
        try {
          const identityErrors = await ensureAgentIdentities(current.id, runtime.adapter, catalog, signal);
          if (!valid()) return;
          if (identityErrors.length) error.value = identityErrors.join('\n');
          identitiesAt = Date.now();
        } catch (reason) {
          if (!valid()) return;
          if (!String(reason).includes('[tano-host:capability-absent]') ||
              !String(reason).includes('tano.models-extensions')) throw reason;
          return await readOnlySnapshot();
        }
      }
      const localInbox = await inbox.load(current.id);
      if (!valid()) return;
      // A local workspace with no robots has no mention work. In particular,
      // do not read/parse every Markdown document just to discover no binding.
      if (!localInbox.bindings.length && !localInbox.tasks.length) {
        documentRevisions.clear();
        tasks.value = [...hostedState?.tasks ?? []];
        bindings.value = [...hostedState?.bindings ?? []];
        return;
      }
      if (checkingIdentities) {
        await workspace.refresh();
        if (!valid()) return;
      }
      // The desktop lifecycle already owns filesystem watches and their polling
      // fallback. Share its committed snapshot instead of starting a competing
      // full scan every two seconds while opening/saving files needs that lock.
      const snapshot = checkingIdentities || runtime.adapter.mode === 'desktop' && !runtime.mobile
        ? workspace.workspace! : await runtime.adapter.refresh();
      if (!valid() || snapshot.id !== current.id) return;
      const bindingRevision = JSON.stringify(localInbox.bindings);
      const sources = new Set<string>();
      for (const file of snapshot.files) {
        if (!valid()) return;
        if (file.kind === 'file' && !file.path.startsWith('.tano/') && /\.(md|markdown)$/i.test(file.path)) {
          sources.add(`document:${file.id}`);
          const previous = documentRevisions.get(file.id);
          // Native scans supply a verified content hash. Observe the debounce
          // from that snapshot, and read only a changed, settled document.
          if (file.contentHash) {
            if (!previous || previous.hash !== file.contentHash) {
              documentRevisions.set(file.id, { hash: file.contentHash, since: Date.now() });
              continue;
            }
            if (Date.now() - previous.since < 2000 || previous.reconciledBindings === bindingRevision) continue;
          }
          const content = await runtime.adapter.read(file.path);
          if (!valid()) return;
          if (!previous || previous.hash !== content.hash) {
            documentRevisions.set(file.id, { hash: content.hash, since: Date.now() });
            continue;
          }
          if (Date.now() - previous.since < 2000 || previous.reconciledBindings === bindingRevision) continue;
          const actorId = runtime.extensions?.().commentAuthor?.().id ?? 'local';
          await queue.reconcile(current.id, { kind: 'document', fileId: file.id },
            documentMentionEvents(current.id, file.id, content.content, content.hash, actorId, file.modified), undefined, signal);
          previous.reconciledBindings = bindingRevision;
          continue;
        }
        const match = /^\.tano\/(annotations|discussions)\/([0-9a-f]{6})\.tano\.json$/.exec(file.path);
        if (!match) continue;
        const kind = match[1] === 'annotations' ? 'annotation' : 'discussion';
        const content = await runtime.adapter.read(file.path);
        if (!valid()) return;
        const comments = parseCommentFile(content.content, kind, match[2]);
        sources.add(`${kind}:${match[2]}`);
        await queue.reconcile(current.id, { kind, fileId: match[2] }, commentMentionEvents(current.id, comments, content.hash), undefined, signal);
        if (!valid()) return;
        const waiting = (await inbox.load(current.id)).tasks.filter(task => task.status === 'waiting' &&
          task.event.source.fileId === match[2] && task.result &&
          (task.event.source.kind === kind || task.event.source.kind === 'document' && kind === 'annotation'));
        for (const task of waiting) {
          if (!valid()) return;
          const thread = comments.threads.find(thread => thread.messages.some(message => message.id === task.result!.messageId));
          const index = thread?.messages.findIndex(message => message.id === task.result!.messageId) ?? -1;
          const answer = thread?.messages.slice(index + 1).find(message => !message.agentTaskId &&
            message.authorId === task.event.actorId && message.replyTo === task.result!.messageId);
          if (answer) await queue.resume(current.id, task.id, { messageId: answer.id, body: answer.body, threadId: thread!.id }, task.result!.messageId, signal);
        }
      }
      for (const id of documentRevisions.keys()) {
        if (!sources.has(`document:${id}`)) documentRevisions.delete(id);
      }
      if (!valid()) return;
      const state = await inbox.load(current.id);
      for (const task of state.tasks) {
        if (!valid()) return;
        const source = task.event.source;
        if (!sources.has(`${source.kind}:${source.fileId}`))
          await queue.reconcile(current.id, source, [], undefined, signal);
      }
      if (!valid()) return;
      // Bound concurrency also protects transports with a shared connection limit.
      const run = createAgentTaskRunner(queue, runtime.adapter,
        { workspace, runtime: { ...runtime, assistant: catalog } }, signal, catalogCurrent);
      while (running.size < 4 && valid() && catalogCurrent()) {
        claiming = true;
        let claimed: AgentTask | undefined;
        let name: string;
        try {
          const candidate = await queue.reserve(current.id, owner, undefined, signal);
          if (!candidate) break;
          if (!valid() || !catalogCurrent()) {
            await queue.releaseUnstarted(current.id, candidate.id, candidate.claim!.token);
            return;
          }
          const person = workspace.objects.find(item => item.object.id === candidate.binding.personId)?.object;
          if (!person || person.archived || !isAgentPerson(person)) {
            await queue.cancel(current.id, candidate.id); continue;
          }
          name = person.name;
          claimed = candidate;
          running.add(candidate.id);
        } finally {
          claiming = false;
        }
        const task = claimed;
        const execute = async () => {
          let restored: AssistantSession | undefined;
          try {
            if (task.attempts > 1 && !task.result)
              restored = (await transport!.loadSessions(current.id)).find(session => session.id === task.sessionId);
          } catch (reason) {
            if (valid()) throw reason;
          }
          if (!valid() || !catalogCurrent()) {
            await queue.releaseUnstarted(current.id, task.id, task.claim!.token);
            return;
          }
          if (task.continuation && !restored) throw new Error('任务会话记录缺失，请核对后重新派发');
          await run(task, name, restored);
        };
        const work = execute().catch(async reason => {
          if (valid()) error.value = String(reason);
          if (disposed) return;
          try { await queue.settle(current.id, task.id, task.claim!.token, 'uncertain', String(reason)); }
          catch { /* A revoked lease belongs to the next reconciliation. */ }
        }).finally(() => { running.delete(task.id); active.delete(work); });
        active.add(work);
      }
      if (!valid()) return;
      await readOnlySnapshot();
    } catch (reason) { if (valid()) error.value = String(reason); }
    finally { scanning = false; }
  }
  const timer = setInterval(() => {
    if (!scanPromise) scanPromise = tick().finally(() => { scanPromise = undefined; });
  }, 2000);
  onScopeDispose(() => { disposed = true; lifecycle.abort(); clearInterval(timer); });
  return state;
}
