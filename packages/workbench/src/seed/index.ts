// SPDX-License-Identifier: Apache-2.0
import { createKernel, packageBytes, type ModuleContext } from '@tano.page/kernel';
import { exclusiveSeed, openSeedRepository, type SeedProfile } from './repository';
export { resetSeed, readSeedInstallations, type SeedReview, type SeedInstallation } from './repository';
export { mountSeed } from './mount';
import { seedAgentSuite as factoryAgentSuite } from '../kernel-host/agent-suite';
import { sha256HexBytes } from '../kernel-host/factory/sandbox-loader';
import { createApprovalPresenter } from '../kernel-host/kernel/approval';
import { parseSpecification, type Specification } from './evaluation';
import { createLineage } from './lineage';
import { clientSandboxExecutor } from '../kernel-host/kernel/sandbox-executor';
import { createSeedChat, factoryAgentChat } from './chat';
import { createInspectionGate } from './models/inspection';
import { createSeedModelClient, provideModels, type SeedCompletion } from './models';
import { createReadOnlyTransport } from './transport';
import { isPrivate, privateNames, privateProvider, privateControls } from './transport/private';
import { createSeedSurface } from './surface';
import { createSeedAutp, SEED_AUTP } from './autp';
import { runSeedTurn, type TurnBudget, type TurnHost, type TurnReceipt } from './turn';
import { createSandboxProbeGate } from './probe';
import { isFeatureEnabled } from '../features';

import { pins } from './image';

const providers = {
  'agent.harness': 'agent.suite',
  'models.completion': 'tano.models',
  'models.providers': 'tano.models',
  'assistant.session': 'seed.session',
  'assistant.conversation': 'seed.session',
  'workbench.views': 'seed.shell',
  [SEED_AUTP]: 'seed.shell',
  'app.data': 'seed.shell',
};
const trusted = (id: string, provides: string[]) => ({
  id, version: '1.0.0', abi: 1, origin: 'factory', domain: 'trusted', provides,
} as const);

interface SeedOptions {
  profile?: SeedProfile;
  enableProbe?: boolean;
  chat: HTMLElement; views: HTMLElement; storage: Storage; limits: TurnBudget;
  record(receipt: TurnReceipt): void;
  notice(message: string): void;
}

async function checkProfile(profile?: SeedProfile) {
  if (profile && (!profile.current() || !await profile.verify())) throw new Error('组合档案已改变，请重新加载并预览');
}

export async function bootSeed(options: SeedOptions) {
  return exclusiveSeed(async () => {
    await checkProfile(options.profile);
    return startSeed(options);
  });
}

async function startSeed(options: SeedOptions) {
  const { storage, notice } = options;
  const doc = options.chat.ownerDocument;
  for (const pkg of [factoryAgentSuite, factoryAgentChat]) {
    if (await sha256HexBytes(packageBytes(pkg)) !== pins.get(pkg.manifest.id)) {
      throw new Error('出厂摘要不匹配：' + pkg.manifest.id);
    }
  }
  let readOnly = false;
  const repository = await openSeedRepository(storage, notice, options.profile).catch(async () => {
    // Never overwrite the broken profile, even when the disk quota prevents a backup.
    readOnly = true;
    notice('安装记录或存储不可用，已启动只读出厂镜像。原记录保留，请备份后恢复。');
    const values = new Map<string, string>();
    return openSeedRepository({
      getItem: key => values.get(key) ?? null,
      setItem(key, value) { values.set(key, value); },
      removeItem(key) { values.delete(key); },
      key: index => [...values.keys()][index] ?? null,
      get length() { return values.size; },
      clear() { values.clear(); },
    }, notice);
  });
  const available = () => createReadOnlyTransport().available().catch(() => false);
  const canRead = !readOnly && await available();
  let reviewing = false;
  const lineage = createLineage(doc, storage, repository, async (request, signal) => {
    if (reviewing) throw new Error('另一项审批正在进行');
    reviewing = true;
    try {
      let reason: string | undefined;
      const show = createApprovalPresenter(doc, { feedback: {
        label: '审批反馈（可选，最多 512 字）。会保存到本地谱系，并提供给后续生成模型。请勿填写凭据或私人信息。',
        submit(value) { reason = value; },
      } });
      const accepted = await show(request, signal);
      signal?.throwIfAborted();
      // Escape, navigation and timeouts must not become a rejection from the user.
      if (reason === undefined) return undefined;
      return { accepted, reason };
    } finally { reviewing = false; }
  }, async () => canRead && await available());
  const models = createSeedModelClient();
  const surface = createSeedSurface(options.views, storage, repository.assertCurrent);
  const autp = createSeedAutp();
  let pending: AbortController | undefined;
  let completion: (() => SeedCompletion | undefined) | undefined;
  function stop() { pending?.abort(); }
  function revoke() { chat.clearQueue(); stop(); models.revoke(); }
  let paused = false;
  const chat = createSeedChat(doc, options.chat, { send, stop });
  const inspection = createInspectionGate();
  const probeGate = createSandboxProbeGate({
    doc,
    enabled: options.enableProbe ?? isFeatureEnabled('sandboxProbe'),
  });
  const kernel = createKernel({
    ...repository, factoryAgentSuite, factorySeeds: [factoryAgentChat],
    protectedModuleIds: ['seed.shell', 'seed.session', 'tano.models'],
    sandboxExecutor: chat.wrapExecutor(autp.wrapExecutor(surface.wrapExecutor(probeGate.wrapExecutor(inspection.wrap(clientSandboxExecutor))))),
    async approve(request, signal) {
      repository.assertCurrent();
      if (options.profile && (!await options.profile.verify() || options.profile.excluded.includes(request.manifest.id))) return false;
      const approved = await lineage.approve(request, signal);
      if (options.profile && !await options.profile.verify()) return false;
      repository.assertCurrent();
      return approved;
    },
    async stageCheck(candidate) {
      const report = await lineage.stageCheck(candidate);
      await probeGate.observeStageCheck(candidate, report);
      return report;
    },
    onNotice: event => notice(event.message),
  });
  function inspect() {
    const { modules, capabilities } = kernel.inspect();
    const missing = Object.entries(providers).filter(([name, id]) => capabilities[name] !== id ||
      modules.filter(m => m.state === 'active' && m.manifest.provides?.includes(name)).length !== 1)
      .map(([name]) => name);
    for (const id of pins.keys()) if (!modules.some(m => m.state === 'active' && m.manifest.id === id)) missing.push(id);
    return {
      distro: 'tano.seed', readOnly, privateTransport: canRead, ready: !readOnly && !missing.length && !paused, paused, authorized: models.enabled,
      remainingRequests: models.remainingRequests, missing, capabilities,
      modules: modules.map(({ manifest: m, state, missing, lastError }) => ({
        id: m.id, version: m.version, domain: m.domain, origin: m.origin, state,
        digest: m.origin === 'factory' ? pins.get(m.id) : repository.moduleStore.history(m.id)[0]?.hash,
        privateView: !!isPrivate(m),
        canRollback: m.origin === 'user' && repository.moduleStore.history(m.id).length > 1,
        missing, lastError,
      })),
    };
  }
  function exclusiveCurrent<T>(action: () => Promise<T>) {
    return exclusiveSeed(async () => {
      await checkProfile(options.profile);
      ensureWritable();
      return action();
    });
  }
  // Host-only local export. No conversation, unrelated module, connection or audit claims.
  function generationEvidence() {
    return exclusiveCurrent(async () => {
      const id = 'agent.suite';
      const active = inspect().modules.find(m => m.id === id && m.state === 'active');
      const versions = repository.moduleStore.history(id).slice(0, 2).reverse();
      const frozen = await lineage.freezeRegressions(id);
      const events = frozen.approvals;
      const invalid = () => new Error('需要连续两代已审批、已切换且用量完整的 Agent 版本');
      if (versions.length !== 2 || active?.digest !== versions[1].hash || events.length !== 2 || frozen.hashes.length !== 2) throw invalid();
      // A readable legacy receipt cannot establish approval for a study.
      const recovery = await repository.recoveryApproval(id, active.digest);
      if (!frozen.allPinned || !recovery ||
          await sha256HexBytes(new TextEncoder().encode(recovery.receipt)) !== frozen.hashes[1]) throw invalid();
      const packages = [JSON.stringify(factoryAgentSuite)];
      let parent = pins.get(id)!;
      const transitions = [];
      for (const [i, version] of versions.entries()) {
        const e = events[i];
        const history = JSON.stringify(frozen.hashes.slice(0, i));
        if (e.regressionDigest !== await sha256HexBytes(new TextEncoder().encode(history))) throw invalid();
        if (!version.privileged || version.pkg.manifest.id !== id || e.decision !== 'approved' ||
            e.parent !== parent || e.generator.hash !== parent || e.digest !== version.hash ||
            !e.turnId || !e.approvalUsage || !e.meterDigest || e.evaluator !== 'seed-agent/3' ||
            await sha256HexBytes(packageBytes(version.pkg)) !== version.hash) throw invalid();
        const r: TurnReceipt = JSON.parse(storage.getItem('tano.seed.v1.turn.' + e.turnId) ?? 'null');
        if (r?.turnId !== e.turnId || r.agent.hash !== parent || r.model !== e.model || r.recovery !== undefined || r.outputLimitAtRequest !== undefined ||
            r.forbiddenToolAtRequest !== undefined ||
            r.switchResult !== 'switched' || r.completed !== true || r.pendingUsage !== false ||
            r.requests !== e.approvalUsage.requests + 1 || r.tools.at(-1) !== 'kernel_install') throw invalid();
        const event = {
          id, decision: e.decision, committed: true, approvalDigest: frozen.hashes[i],
          regressionDigest: e.regressionDigest, evaluator: e.evaluator, parent,
          digest: e.digest, time: e.time, turnId: e.turnId, model: e.model,
          generator: { hash: e.generator.hash, version: e.generator.version },
          plan: { id: e.plan.id, steps: e.plan.steps.map(({ node, label }) => ({ node, label })) },
          firstCallFallback: e.firstCallFallback, meterDigest: e.meterDigest,
        };
        // Project nested records too, including historical counters and test observations.
        const select = (value: object, fields: string[]) => Object.fromEntries(
          fields.filter(k => Object.hasOwn(value, k)).map(k => {
            const item = Reflect.get(value, k);
            if (!['number', 'boolean', 'string'].includes(typeof item)) throw invalid();
            return [k, item];
          }));
        const observation = (v: object) => select(v, ['digest','passed','total','ok','ms']);
        const counters = ['inputTokens','outputTokens'];
        const { turnId, startedAt, elapsedMs, planningUsage, agent, model, requests, tools,
          inputTokens, outputTokens, completed, pendingUsage, switchResult } = r;
        if (e.model !== events[0].model || (i && e.firstCallFallback !== parent) ||
            !tools.every(name => typeof name === 'string')) throw invalid();
        if (!Array.isArray(r.requestUsage) || r.requestUsage.length !== requests) throw invalid();
        const requestUsage = r.requestUsage.map(item => {
          const { inputTokens, outputTokens, responseDigest } = item;
          if (item.unexpectedModel !== undefined || ![inputTokens, outputTokens].every(n => Number.isSafeInteger(n) && n > 0) ||
              (responseDigest !== undefined && (typeof responseDigest !== 'string' || !/^[a-f0-9]{64}$/.test(responseDigest)))) throw invalid();
          return { inputTokens, outputTokens, ...(responseDigest && { responseDigest }) };
        });
        transitions.push({
          event: { ...event, baseline: e.baseline?.map(observation), candidate: e.candidate.map(observation),
            limits: select(e.limits, ['requests','tokens','outputPerRequest','tools','timeoutMs']),
            approvalUsage: select(e.approvalUsage, ['requests', ...counters]) },
          receipt: { turnId, startedAt, elapsedMs, requestUsage, planningUsage: planningUsage && select(planningUsage, [...counters, 'turnId','startedAt','elapsedMs','proposalDigest']),
            agent: select(agent, ['hash','version']), model, requests, tools, inputTokens, outputTokens,
            completed, pendingUsage, switchResult },
        });
        packages.push(JSON.stringify(version.pkg));
        parent = version.hash;
      }
      repository.assertCurrent();
      if (!frozen.guard() || !recovery.guard()) throw invalid();
      return { packages, transitions };
    });
  }
  function checkpoint(receipt: TurnReceipt) {
    storage.setItem('tano.seed.v1.turn.' + receipt.turnId, JSON.stringify(receipt));
  }
  function record(receipt: TurnReceipt) {
    try { checkpoint(receipt); }
    catch { notice('无法保存本轮用量记录，请导出运行清单'); }
    options.record(receipt);
  }
  const recoverFirstCall: NonNullable<TurnHost['recoverFirstCall']> = async session => {
    revoke();
    repository.assertCurrent();
    if (await lineage.recover(session.version.hash, () => session.rollback())) return 'previous';
    const result = await kernel.restoreFactoryAgent();
    if (!result.ok) { paused = true; return 'failed'; }
    return 'factory';
  };
  function send(goal: string) {
    return exclusiveCurrent(() => generate(goal));
  }
  async function generate(goal: string, document?: string): Promise<string> {
    if (!inspect().ready) throw new Error('种子已暂停或缺少提供方，请检查加载清单');
    if (pending) throw new Error('上一轮尚未结束');
    const controller = new AbortController();
    const generation = inspection.observeGeneration();
    probeGate.beginTurn(controller.signal);
    pending = controller;
    let decision: Error | undefined;
    function endGeneration(message: string) {
      if (controller.signal.aborted) return;
      decision = new Error(message);
      controller.abort(decision);
    }
    try {
      return await runSeedTurn({
        requestCapacity: () => models.remainingRequests,
        completion: () => models.enabled ? completion?.() : undefined,
        recoverFirstCall,
        resumed: document ? { document, model: models.model ?? '' } : undefined,
        harness(signal) {
          const session = kernel.harness(signal);
          return session && generation.bind(session);
        },
        checkpoint, record,
        confirmPlan: (plan, model, receipt) => lineage.confirm(goal, options.limits, plan, model, receipt, canRead, endGeneration),
      }, goal, options.limits, controller.signal);
    } catch (error) {
      if (decision && error === decision) return decision.message;
      throw error;
    } finally { probeGate.endTurn(); generation.close(); pending = undefined; lineage.close(); }
  }
  await kernel.load({
    manifest: trusted('seed.shell', ['workbench.views', 'app.data', SEED_AUTP, ...(canRead ? privateNames : [])]),
    activate(ctx: ModuleContext) { surface.provide(ctx); autp.provide(ctx); if (canRead) privateProvider(ctx); },
  });
  await kernel.load({
    manifest: trusted('tano.models', ['models.completion', 'models.providers']),
    activate(ctx: ModuleContext) {
      ctx.onDispose(revoke);
      provideModels(ctx, models, ['seed.session']);
    },
  });
  await kernel.load({
    manifest: { ...trusted('seed.session', ['assistant.session', 'assistant.conversation']),
      requires: [{ name: 'models.completion', optional: true }, { name: 'agent.harness', optional: true }] },
    activate(ctx: ModuleContext) {
      completion = () => ctx.optionalCapability<SeedCompletion>('models.completion');
      ctx.onDispose(stop);
      chat.provide(ctx);
    },
  });
  await kernel.restoreAfterBoot();
  if (!repository.moduleStore.isDisabled?.('agent.chat') &&
      !kernel.inspect().modules.some(m => m.manifest.id === 'agent.chat' && m.state === 'active')) {
    await kernel.load(factoryAgentChat);
  }
  function ensureWritable() {
    if (readOnly) throw new Error('只读恢复模式');
    repository.assertCurrent();
  }
  return { inspect, ensureWritable, send, exclusiveCurrent, generationEvidence,
    privatePackage(id: string, digest: string) {
      ensureWritable();
      const head = repository.moduleStore.history(id)[0];
      const source = lineage.list().reverse().find(item => item.id === id && item.digest === digest &&
        item.committed && (item.decision === 'approved' || item.decision === 'rollback'));
      if (!canRead || pending || !head || head.hash !== digest || head.privileged || !isPrivate(head.pkg.manifest) ||
          !inspect().modules.some(m => m.id === id && m.state === 'active' && m.digest === digest) ||
          !source || source.plan?.id !== id) {
        throw new Error('此只读模块未获得安装审批或版本已变更');
      }
      revoke();
      paused = true;
      return { pkg: head.pkg, controls: privateControls(parseSpecification(JSON.stringify(source.plan))) };
    }, stop, revoke, autp: autp.host, lineage: lineage.list,
    pendingReview: lineage.pendingReview,
    async reviewDraft(proof: string) {
      if (pending || !inspect().ready) throw new Error('种子未就绪或已有任务');
      return exclusiveCurrent(async () => {
        revoke();
        pending = new AbortController();
        const signal = AbortSignal.any([pending.signal, AbortSignal.timeout(options.limits.timeoutMs)]);
        try {
          const agent = inspect().modules.find(m => m.id === 'agent.suite' && m.state === 'active');
          const { pkg, digest } = await lineage.restoreReview(proof, options.limits, agent?.digest ?? '', canRead);
          signal.throwIfAborted();
          const draft = await kernel.stage(pkg);
          if (!draft.ok) throw new Error(draft.error);
          signal.throwIfAborted();
          if (draft.hash !== digest) throw new Error('暂存摘要已改变');
          return await kernel.install(draft.draftId, signal);
        } finally { pending = undefined; lineage.close(); }
      });
    },
    async resume(document: string) {
      if (pending) throw new Error('本窗口上一轮尚未结束，请等待本轮结果');
      if (document.length > 65536) throw new Error('规格过大');
      const goal = JSON.parse(document)?.proposal?.goal;
      if (typeof goal !== 'string' || goal.length > 4096) throw new Error('无效目标');
      return exclusiveCurrent(() => generate(goal, document));
    },
    /** Produce a reviewable test plan without ever entering implementation or installing code. */
    async proposeTests(goal: string) {
      if (!inspect().ready || pending) throw new Error('自举工具链不可用');
      pending = new AbortController();
      try {
        let proposal: { goal: string; model: string; plan: Specification; agent: TurnReceipt['agent'] } | undefined;
        await runSeedTurn({
          requestCapacity: () => models.remainingRequests,
          completion: () => models.enabled ? completion?.() : undefined,
          harness: kernel.harness, checkpoint, record,
          deferPlan(plan, model, receipt) {
            proposal = { goal, model, plan, agent: receipt.agent };
          },
        }, goal, { ...options.limits, requests: 1 }, pending.signal);
        if (!proposal) throw new Error('未生成可审查的验收用例');
        return proposal;
      } finally { pending = undefined; }
    },
    /** The connectivity check permits one inspection, never installation or writes. */
    async checkConnection() {
      if (!inspect().ready || pending) throw new Error('自举工具链不可用');
      const active = inspect().modules.find(m => m.id === 'agent.suite' && m.state === 'active');
      if (!active?.digest) throw new Error('未找到活动工具链');
      const probe = inspection.begin({ version: active.version, digest: active.digest });
      pending = new AbortController();
      try {
        await runSeedTurn({
          requestCapacity: () => models.remainingRequests,
          verifyAnswer(answer) {
            probe.verify(answer, inspect().modules.find(m => m.id === active.id && m.state === 'active')?.digest);
          },
          completion: () => models.enabled ? completion?.() : undefined,
          checkpoint, record,
          recoverFirstCall(session) {
            // The failed harness turn has finished. Recovery revalidates
            // another Worker, whose self-test needs its normal kernel calls.
            probe.close();
            return recoverFirstCall(session);
          },
          harness(signal) {
            const turn = kernel.harness(signal);
            return turn && probe.bind(turn, signal);
          },
        }, 'Call kernel_inspect with id agent.suite. Then copy the exact value of the tool result field reply, including the version and random identifier. No quotes or commentary.',
        { requests: 2, tokens: 16384, outputPerRequest: 512, tools: 1, timeoutMs: 120000 }, pending.signal);
        return active.version;
      } finally { probe.close(); pending = undefined; }
    },
    async dispose() {
      paused = true;
      revoke();
      chat.dispose();
      for (const { manifest } of [...kernel.inspect().modules].reverse()) {
        await kernel.unload(manifest.id, { reason: 'recovery' });
      }
    },
    async toggle(id: string, digest: string) {
      if (pending) throw new Error('请先停止当前生成任务');
      return exclusiveCurrent(async () => {
        const changed = await repository.toggle(id, digest, enabled => !!doc.defaultView?.confirm(
          (enabled ? '启用' : '停用') + '已批准的本地版本？不会恢复授权。\n' + id + '\n' + digest));
        if (changed) { paused = true; revoke(); }
        return changed;
      });
    },
    async rollback(id: string) {
      if (pending) throw new Error('请先停止当前生成任务');
      return exclusiveCurrent(() => kernel.rollback(id));
    },
    pause(value: boolean) { paused = value; if (paused) { chat.clearQueue(); stop(); } },
    authorizeBrowser(...args: Parameters<typeof models.authorizeBrowser>) { ensureWritable(); revoke(); models.authorizeBrowser(...args); },
    authorizeDesktop(...args: Parameters<typeof models.authorizeDesktop>) { ensureWritable(); revoke(); models.authorizeDesktop(...args); },
    async restoreAgent() { revoke(); return exclusiveCurrent(() => kernel.restoreFactoryAgent()); },
  };
}
