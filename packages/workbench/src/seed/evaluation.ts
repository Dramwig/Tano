// SPDX-License-Identifier: Apache-2.0
import { createKernel, packageBytes, type SandboxedModulePackage } from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import { sha256HexBytes } from '../kernel-host/factory/sandbox-loader';
import { clientSandboxExecutor } from '../kernel-host/kernel/sandbox-executor';
import { createSeedAutp, SEED_AUTP } from './autp';
import { isPrivate } from './transport/private';
import { evaluatePrivate, listPattern } from './transport/replay';
import { agentChecks, evaluateAgent } from './agent-evaluation';
import { createViewProbe } from './autp/view-probe';
import { createSeedSurface } from './surface';

interface Step { node: string; action?: string; value?: string; label?: string }
export interface Specification { profile?: 'imap.inbox.v1'; id: string; steps: Step[] }
export const planPrompt = [
  '先为用户要生成或更新的一个沙箱应用设计验收用例。普通应用根对象只能有 id 和 steps 两个键，任何额外字段都会导致拒绝。只输出严格 JSON，不要代码、Markdown 或说明。',
  '格式 {"id":"local.example","steps":[{"node":"create","action":"press","value":"可选输入"},{"node":"result","label":"操作后应精确显示的文字"}]}。',
  'id 使用点分的小写英文模块 id，只准使用字母、数字、连字符和分隔点，如 local.board。node 使用局部英文标识。每步指定 action 或 label，不可同时指定。最后必须是 label 断言。',
  '仅对只读邮箱目标，根对象必须增加 "profile":"imap.inbox.v1"，设计独立只读视图用例：先点击列出编号按钮，断言显示 41、42，再点击打开所选邮件按钮（只读协议不接受 value，所有动作必须仅有 node、action 两个键，所选编号始终由宿主提供），断言未改变未读状态，最后用 label 断言正文 Read only。这是公开的宿主协议回放，不含真实授权。真实账号由用户另行选择，禁止模拟出站操作。',
  '仅当用户明确要求修改自举工具链 agent.suite 时，使用 id agent.suite、steps 依次断言 contract、source、stage、deny、restore 五个节点，label 均为 pass。由宿主执行契约、源码、暂存、拒绝与恢复检查。',
  '宿主拥有重启、拒绝更新、授权及撤权、网络权限和审计。不得生成模拟这些操作的界面、节点或断言。不得伪造模拟数据。宿主另行验证这些步骤。',
  '仅在确实需要重启后验收时可插入一次 {"node":"host","action":"restart"}。宿主将销毁该实例并从已提交版本与隔离数据重新加载。',
  '动作统一用 press，参数通过 value 传递。label 不超过 256 字符，所有字段均为单行字符串，禁止换行。',
  '基于空数据，最多 32 步。节点名称和动作将作为 AUTP 测试协议交给实现者。不要填入密码或私人数据。',
].join('\n');

export function parseSpecification(text: string): Specification {
  if (text.length > 16384) throw new Error('验收规格过大');
  const plan = JSON.parse(text);
  if (!plan || Object.keys(plan).sort().join() !== (plan.profile === 'imap.inbox.v1' ? 'id,profile,steps' : 'id,steps') || typeof plan.id !== 'string' ||
      !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/.test(plan.id) || plan.id.length > 90 ||
      !Array.isArray(plan.steps) || !plan.steps.length || plan.steps.length > 32) throw new Error('验收规格无效');
  if (plan.id === 'agent.suite' && (plan.steps.length !== agentChecks.length ||
      agentChecks.some((node, i) => plan.steps[i]?.node !== node || plan.steps[i]?.label !== 'pass'))) {
    throw new Error('自举工具链必须通过五项固定安全检查');
  }
  let restart = false;
  for (const step of plan.steps) {
    if (!step || typeof step.node !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(step.node) ||
        Object.values(step).some(s => typeof s !== 'string' || s.length > 4096 || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(s)) ||
        !(Object.keys(step).sort().join() === 'label,node' && step.label.length <= 256 ||
          ['action,node','action,node,value'].includes(Object.keys(step).sort().join()) && /^[a-z][a-z0-9_]{0,63}$/.test(step.action))) {
      throw new Error('无效的 AUTP 步骤');
    }
    if (step.node === 'host') {
      if (restart || step.action !== 'restart' || step.value !== undefined) throw new Error('非法宿主操作');
      restart = true;
    }
    Object.freeze(step);
  }
  if (!('label' in plan.steps.at(-1))) throw new Error('缺少最终断言');
  if (plan.profile) {
    const actions = plan.steps.flatMap((step: Step, i: number) => step.action ? [i] : []);
    if (actions.length < 2 || plan.steps[actions[0]].node === plan.steps[actions[1]].node || !plan.steps.slice(actions[0] + 1, actions[1])
      .some((step: Step) => step.label && listPattern.test(step.label))) {
      throw new Error('只读验收须在列出和打开操作之间核对 41、42 两个编号');
    }
  }
  if (plan.profile && (plan.id === 'agent.suite' || restart || plan.steps.some((step: Step) => step.value !== undefined || (step.action && step.action !== 'press')) || plan.steps.at(-1).label !== 'Read only' ||
      plan.steps.filter((step: Step) => step.action === 'press').length < 2)) throw new Error('只读验收规格无效');
  Object.freeze(plan.steps);
  return Object.freeze(plan);
}

/** One evaluation = one disposable shell, executor scope and data map. No production handles. */
export async function evaluate(doc: Document, pkg: SandboxedModulePackage, plan: Specification, signal?: AbortSignal, witness?: string, replayId?: ReturnType<typeof crypto.randomUUID>) {
  if (plan.id === 'agent.suite') return evaluateAgent(pkg, signal);
  const start = performance.now();
  const deadline = AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
  const digest = await sha256HexBytes(packageBytes(pkg));
  if (!!plan.profile !== !!isPrivate(pkg.manifest)) {
    return { digest, passed: 0, total: plan.steps.length, ok: false, ms: 0 };
  }
  if (isPrivate(pkg.manifest)) return evaluatePrivate(pkg, digest, plan, signal, replayId);
  const semantic = await checkApplication(doc, pkg, plan, deadline, digest, witness, false);
  if (!semantic.ok) return semantic;
  const view = await checkApplication(doc, pkg, plan, deadline, digest, witness, true);
  return { ...view, semanticPassed: semantic.passed, viewPassed: view.passed, ms: Math.ceil(performance.now() - start) };
}

async function checkApplication(doc: Document, pkg: SandboxedModulePackage, plan: Specification,
  deadline: AbortSignal, digest: string, witness: string | undefined, visible: boolean) {
  const start = performance.now();
  const container = doc.createElement('div');
  container.style.cssText = 'position:fixed;left:-200vw;visibility:hidden;pointer-events:none;width:800px;height:600px';
  container.inert = true;
  const data = new Map<string, string>();
  const memory = { getItem: (k: string) => data.get(k) ?? null, setItem(k: string, v: string) { data.set(k, v); } };
  const allowed = ['workbench.views', 'app.data', SEED_AUTP];
  function session() {
    const probe = visible ? createViewProbe() : undefined;
    const surface = createSeedSurface(container, memory);
    const autp = createSeedAutp();
    const kernel = createKernel({
      ...createKernelRepository(memory),
      sandboxExecutor: autp.wrapExecutor(surface.wrapExecutor(probe?.executor ?? clientSandboxExecutor)),
      // Only the exact, user-confirmed test subject can enter this ephemeral sandbox.
      approve: async request => request.hash === digest && request.manifest.id === plan.id &&
        request.manifest.origin === 'user' && !request.takesRoot && !request.privileged &&
        !request.manifest.requires?.some(r => !allowed.includes(r.name)),
    });
    async function start(restore: boolean) {
      await kernel.load({
        manifest: { id: 'seed.evaluator', version: '1.0.0', abi: 1, origin: 'factory', domain: 'trusted', provides: allowed },
        activate(ctx) { surface.provide(ctx); autp.provide(ctx); },
      });
      if (restore) await kernel.restoreAfterBoot();
      else await kernel.load(pkg);
      if (!kernel.inspect().modules.some(m => m.manifest.id === plan.id && m.state === 'active')) {
        throw new Error('隔离模块未成功加载');
      }
    }
    async function close() {
      for (const id of [pkg.manifest.id, 'seed.evaluator']) {
        if (kernel.inspect().modules.some(m => m.manifest.id === id && m.state === 'active')) {
          await kernel.unload(id, { reason: 'recovery' });
        }
      }
    }
    return { start, close, autp, probe };
  }
  let current = session();
  let passed = 0;
  let issue = 'load';
  doc.body.append(container);
  try {
    deadline.throwIfAborted();
    await current.start(false);
    for (const step of plan.steps) {
      issue = 'persistence/restart';
      if (step.node === 'host') {
        deadline.throwIfAborted();
        const saved = data.get('tano.seed.v1.data.' + plan.id);
        if (!saved || (witness && !saved.includes(witness))) throw new Error('未观测到已提交的持久状态');
        await current.close();
        container.replaceChildren();
        current = session();
        await current.start(true);
        passed++;
        continue;
      }
      const { autp } = current;
      const nodeId = 'seed:' + plan.id + ':' + step.node;
      const until = performance.now() + 2500;
      for (;;) {
        deadline.throwIfAborted();
        const tree = await autp.host.inspect({ format: 'json', depth: 10 });
        const nodes = [...(tree.root?.children ?? [])];
        for (const n of nodes) if (n.children) nodes.push(...n.children);
        const target = nodes.find(n => n.id === nodeId);
        if (current.probe?.issue() === 'disconnected') {
          issue = 'view disconnected';
          throw new Error('隔离界面已断开');
        }
        issue = target ? 'semantic label' : 'semantic node missing';
        if (target && (step.action || target.label === step.label)) {
          if (current.probe) {
            issue = 'view response';
            try {
              if (await current.probe.check(step)) break;
            } catch (error) {
              if (current.probe.issue() === 'disconnected') issue = 'view disconnected';
              throw error;
            }
            issue = 'view ' + current.probe.issue();
            if (performance.now() >= until) throw new Error('界面交互未通过');
            await new Promise(resolve => setTimeout(resolve, 50));
            continue;
          }
          if (step.action) {
            issue = 'semantic action';
            const response = await autp.host.act({
              nodeId, action: step.action, expectedRevision: tree.revision,
              args: step.value === undefined ? {} : { value: step.value },
            }, { access: 'write', allowConfirmed: true });
            if (!response.ok) throw new Error('AUTP 动作未通过');
          }
          break;
        }
        if (performance.now() >= until) throw new Error('AUTP 断言未通过');
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      passed++;
    }
    deadline.throwIfAborted();
    return { digest, passed, total: plan.steps.length, ok: true, ms: Math.ceil(performance.now() - start) };
  } catch {
    return { digest, passed, phase: visible ? 'view' : 'semantic', issue: deadline.aborted ? 'deadline' : issue,
      node: plan.steps[passed]?.node, total: plan.steps.length, ok: false, ms: Math.ceil(performance.now() - start) };
  } finally {
    container.remove();
    await current.close();
  }
}
