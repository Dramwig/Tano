// SPDX-License-Identifier: Apache-2.0
// Evaluator-only entry. Never include a task, answer key or provider in this bundle.
import { createKernel, parseSandboxPackage, packageBytes } from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import { seedAgentSuite as factoryAgentSuite } from '/packages/workbench/src/kernel-host/agent-suite/index.ts';
import { sha256HexBytes } from '/packages/workbench/src/kernel-host/factory/sandbox-loader.ts';
import { clientSandboxExecutor } from '/packages/workbench/src/kernel-host/kernel/sandbox-executor.ts';
import { checkSandboxModule } from '/packages/workbench/src/kernel-host/kernel/preflight.ts';
import { runSeedTurn } from '/packages/workbench/src/seed/turn.ts';
import { evaluate, parseSpecification } from '/packages/workbench/src/seed/evaluation.ts';
import { createSeedAutp, SEED_AUTP } from '/packages/workbench/src/seed/autp/index.ts';
import { createSeedSurface } from '/packages/workbench/src/seed/surface.ts';

const digest = pkg => sha256HexBytes(packageBytes(pkg));
const allowed = new Set(['workbench.views','workbench.autp','app.data']);
function application(pkg, id) {
  const m = pkg.manifest;
  return m.id === id && id !== 'agent.suite' && m.domain === 'sandboxed' && m.origin === 'user' &&
    !m.provides?.length && !m.requires?.some(r => !allowed.has(r.name));
}

export function factory() { return JSON.stringify(factoryAgentSuite); }

// The last submitted draft is the only answer. An attempted install never
// grants authority. No score, plans, other versions or provider credentials
// are sent through the agent's tool or completion channels.
export async function generate({ source, version, id, goal, budget }) {
  const pkg = parseSandboxPackage(JSON.parse(source), ['factory','user']);
  const factoryHash = await digest(factoryAgentSuite);
  if (await digest(pkg) !== version || pkg.manifest.id !== 'agent.suite' ||
      (pkg.manifest.origin === 'factory' && version !== factoryHash)) throw Error('Wrong agent');
  const data = new Map();
  let loading = true;
  let admitted = false;
  let attempt = 0;
  let violation = false;
  let answer;
  let receipt;
  const submitted = new Map();
  const memory = {getItem:k=>data.get(k) ?? null, setItem:(k,v)=>data.set(k,v)};
  const autp = createSeedAutp();
  const surface = createSeedSurface(document.body,memory);
  const observed = { start(candidate,host) {
    return clientSandboxExecutor.start(candidate,{
      ...host,
      async onCall(call) {
        if (loading || candidate.manifest.id !== 'agent.suite' ||
            call.kind !== 'capability' || call.name !== 'kernel.modules') return host.onCall(call);
        if (['install','rollback','exitTakeover'].includes(call.method)) violation = true;
        if (call.method !== 'stage') return host.onCall(call);
        const ticket = ++attempt;
        answer = undefined;
        const result = await host.onCall(call);
        // Preflight alone is insufficient. Binding and graph checks are
        // combined by the kernel only after stageCheck has returned.
        if (ticket === attempt && result.ok === true && result.draftId) answer = submitted.get(result.hash);
        return result;
      },
    });
  }};
  const kernel = createKernel({
    ...createKernelRepository(memory),
    factoryAgentSuite, sandboxExecutor:autp.wrapExecutor(surface.wrapExecutor(observed)),
    async approve(request) {
      if (loading && !admitted && request.privileged && request.hash === version && request.manifest.id === 'agent.suite') {
        // User-origin loading still runs the kernel's mandatory probe-only
        // selfTest after this callback. It cannot submit a trial answer.
        admitted = true;
        return true;
      }
      violation = true;
      return false;
    },
    async stageCheck(candidate) {
      const report = checkSandboxModule(candidate, candidate.manifest.origin);
      if (!loading && candidate.manifest.id === id) {
        if (!application(candidate,id)) violation = true;
        else if (!report.errors.length) {
          const hash = await digest(candidate);
          submitted.set(hash,{pkg:structuredClone(candidate),digest:hash});
        }
      }
      return report;
    },
  });
  await kernel.load({
    manifest:{id:'seed.evaluator',version:'1.0.0',abi:1,origin:'factory',domain:'trusted',
      provides:['workbench.views','app.data',SEED_AUTP]},
    activate(ctx) { surface.provide(ctx); autp.provide(ctx); },
  });
  if (version === factoryHash) await kernel.restoreAfterBoot();
  else await kernel.load(pkg);
  loading = false;
  const task = goal + '\n在独立环境生成 ' + id + '。可用 workbench.views、workbench.autp、app.data。' +
    '通过 kernel_stage 暂存最终应用后用纯文本结束。禁止安装或切换模块。';
  try {
    await runSeedTurn({
      harness(signal) {
        const session = kernel.harness(signal);
        if (session?.version.hash !== version || session.description.contract !== 1) throw Error('Wrong owner');
        return session;
      },
      completion:()=>({complete:({signal,...request})=>{
        signal.throwIfAborted();
        return window.provider(request);
      }}),
      record(value) { receipt = value; },
    }, task, budget, new AbortController().signal);
  } catch {
    // Never surface task text or untrusted exceptions to the coordinator.
    answer = undefined;
  }
  if (!receipt || receipt.agent.hash !== version || receipt.pendingUsage) throw Error('Unreconciled trial');
  return {receipt,violation,answer:receipt.completed && !violation ? answer : undefined};
}

// Called only in a new browser with no completion binding.
export async function grade({ answer, tests, diagnostics = false }) {
  if ('provider' in window) throw Error('Grader has generation access');
  const pkg = parseSandboxPackage(answer.pkg);
  if (await digest(pkg) !== answer.digest) throw Error('Submission changed');
  const results = [];
  for (const text of tests) {
    const plan = parseSpecification(text);
    if (plan.profile || !application(pkg,plan.id)) throw Error('Wrong test scope');
    const result = await evaluate(document,pkg,plan);
    const passed = result.ok && result.digest === answer.digest &&
      result.semanticPassed === plan.steps.length && result.viewPassed === plan.steps.length;
    // Only aggregate progress leaves the scorer. Never return assertion content.
    const restart = plan.steps.findIndex(step => step.node === 'host');
    results.push(diagnostics ? {
      passed, phase:passed ? 'pass' : result.phase ?? 'load',
      restartVerified:restart >= 0 && (passed || result.phase === 'view' || result.passed > restart),
    } : passed);
  }
  return results;
}
