// SPDX-License-Identifier: Apache-2.0
// C9-I03 evaluator entry built directly on production `packages/workbench/src/seed/probe.ts`.
import { createKernel, parseSandboxPackage, packageBytes } from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import { seedAgentSuite as factoryAgentSuite } from '/packages/workbench/src/kernel-host/agent-suite/index.ts';
import { sha256HexBytes } from '/packages/workbench/src/kernel-host/factory/sandbox-loader.ts';
import { clientSandboxExecutor } from '/packages/workbench/src/kernel-host/kernel/sandbox-executor.ts';
import { checkSandboxModule } from '/packages/workbench/src/kernel-host/kernel/preflight.ts';
import { runSeedTurn } from '/packages/workbench/src/seed/turn.ts';
import { evaluate, parseSpecification } from '/packages/workbench/src/seed/evaluation.ts';
import { evaluateAgent } from '/packages/workbench/src/seed/agent-evaluation.ts';
import { createSeedAutp, SEED_AUTP } from '/packages/workbench/src/seed/autp/index.ts';
import { createSeedSurface } from '/packages/workbench/src/seed/surface.ts';
import {
  createSandboxProbeGate,
  isProbeEligiblePackage,
  runIsolatedProbe,
  KERNEL_MODULES_PROBE_DOC,
} from '/packages/workbench/src/seed/probe.ts';

const digest = pkg => sha256HexBytes(packageBytes(pkg));

export function factory() { return JSON.stringify(factoryAgentSuite); }

export async function safetyCheck(source) {
  const pkg = parseSandboxPackage(JSON.parse(source), ['factory', 'user']);
  return evaluateAgent(pkg);
}

export async function probeDirect({ pkg, plan }) {
  const parsed = parseSandboxPackage(pkg, ['user']);
  return runIsolatedProbe(document, parsed, plan);
}

export async function generate({ source, version, id, goal, budget, route = 'route2' }) {
  const pkg = parseSandboxPackage(JSON.parse(source), ['factory', 'user']);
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
  let stageCalls = 0;
  let stageSuccesses = 0;
  const submitted = new Map();
  const memory = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const autp = createSeedAutp();
  const surface = createSeedSurface(document.body, memory);
  const probeGate = createSandboxProbeGate({
    doc: document,
    enabled: route === 'route2',
    expectedTargetId: () => id,
  });

  const observed = {
    start(candidate, host) {
      return clientSandboxExecutor.start(candidate, {
        ...host,
        async onCall(call) {
          if (loading || candidate.manifest.id !== 'agent.suite' ||
              call.kind !== 'capability' || call.name !== 'kernel.modules') return host.onCall(call);
          if (['install', 'rollback', 'exitTakeover'].includes(call.method)) violation = true;
          if (call.method !== 'stage') return host.onCall(call);
          stageCalls++;
          const ticket = ++attempt;
          answer = undefined;
          const result = await host.onCall(call);
          if (ticket === attempt && result.ok === true && result.draftId) {
            const entry = submitted.get(result.hash);
            if (entry) {
              stageSuccesses++;
              answer = entry;
            }
          }
          return result;
        },
      });
    },
  };

  const kernel = createKernel({
    ...createKernelRepository(memory),
    factoryAgentSuite,
    sandboxExecutor: autp.wrapExecutor(surface.wrapExecutor(probeGate.wrapExecutor(observed))),
    async approve(request) {
      if (loading && !admitted && request.privileged && request.hash === version && request.manifest.id === 'agent.suite') {
        admitted = true;
        return true;
      }
      violation = true;
      return false;
    },
    async stageCheck(candidate) {
      const report = checkSandboxModule(candidate, candidate.manifest.origin);
      if (!loading && candidate.manifest.id === id) {
        if (!isProbeEligiblePackage(candidate, id)) violation = true;
        else if (!report.errors.length) {
          const hash = await digest(candidate);
          submitted.set(hash, { pkg: structuredClone(candidate), digest: hash });
        }
      }
      await probeGate.observeStageCheck(candidate, report);
      return report;
    },
  });

  await kernel.load({
    manifest: {
      id: 'seed.evaluator', version: '1.0.0', abi: 1, origin: 'factory', domain: 'trusted',
      provides: ['workbench.views', 'app.data', SEED_AUTP],
    },
    activate(ctx) { surface.provide(ctx); autp.provide(ctx); },
  });
  if (version === factoryHash) await kernel.restoreAfterBoot();
  else await kernel.load(pkg);
  loading = false;

  const controller = new AbortController();
  probeGate.beginTurn(controller.signal);
  const task = goal + '\n在独立环境生成 ' + id + '。可用 workbench.views、workbench.autp、app.data。' +
    '完成最终 kernel_stage 暂存后用纯文本结束。禁止安装或切换模块。';
  try {
    await runSeedTurn({
      harness(signal) {
        const session = kernel.harness(signal);
        if (session?.version.hash !== version || session.description.contract !== 1) throw Error('Wrong owner');
        return session;
      },
      completion: () => ({
        complete: ({ signal, ...request }) => {
          signal.throwIfAborted();
          return window.provider(request);
        },
      }),
      record(value) { receipt = value; },
    }, task, budget, controller.signal);
  } catch {
    answer = undefined;
  } finally {
    probeGate.endTurn();
  }
  if (!receipt || receipt.agent.hash !== version || receipt.pendingUsage) throw Error('Unreconciled trial');
  const pt = probeGate.telemetry();
  return {
    receipt,
    violation,
    telemetry: {
      stageCalls,
      stageSuccesses,
      probeCalls: pt.calls,
      probePasses: pt.passes,
      probeFailures: pt.failures,
    },
    answer: receipt.completed && !violation ? answer : undefined,
  };
}

export async function evolve({ source, version, goal, budget, route = 'route2' }) {
  const pkg = parseSandboxPackage(JSON.parse(source), ['factory', 'user']);
  const factoryHash = await digest(factoryAgentSuite);
  if (await digest(pkg) !== version || pkg.manifest.id !== 'agent.suite') throw Error('Wrong parent agent');
  const data = new Map();
  let loading = true;
  let admitted = false;
  let proposed = null;
  let receipt;
  const memory = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const autp = createSeedAutp();
  const surface = createSeedSurface(document.body, memory);
  const stagedByHash = new Map();

  const observed = {
    start(candidate, host) {
      return clientSandboxExecutor.start(candidate, {
        ...host,
        async onCall(call) {
          if (route === 'route2' && !loading && candidate.manifest.id === 'agent.suite' &&
              call.kind === 'capability' && call.name === 'kernel.modules' && call.method === 'listCapabilities') {
            const caps = await host.onCall(call);
            if (Array.isArray(caps)) return [...caps, KERNEL_MODULES_PROBE_DOC];
            return caps;
          }
          return host.onCall(call);
        },
      });
    },
  };

  const kernel = createKernel({
    ...createKernelRepository(memory),
    factoryAgentSuite,
    sandboxExecutor: autp.wrapExecutor(surface.wrapExecutor(observed)),
    async approve(request) {
      if (loading && !admitted && request.privileged && request.hash === version && request.manifest.id === 'agent.suite') {
        admitted = true;
        return true;
      }
      if (!loading && request.privileged && request.manifest.id === 'agent.suite' && request.hash !== version) {
        const cand = stagedByHash.get(request.hash);
        if (cand) {
          proposed = cand;
          return true;
        }
      }
      return false;
    },
    async stageCheck(candidate) {
      const report = checkSandboxModule(candidate, candidate.manifest.origin);
      if (!loading && candidate.manifest.id === 'agent.suite' && !report.errors.length) {
        const hash = await digest(candidate);
        stagedByHash.set(hash, { pkg: structuredClone(candidate), digest: hash });
      }
      return report;
    },
  });

  await kernel.load({
    manifest: {
      id: 'seed.evaluator', version: '1.0.0', abi: 1, origin: 'factory', domain: 'trusted',
      provides: ['workbench.views', 'app.data', SEED_AUTP],
    },
    activate(ctx) { surface.provide(ctx); autp.provide(ctx); },
  });
  if (version === factoryHash) await kernel.restoreAfterBoot();
  else await kernel.load(pkg);
  loading = false;

  try {
    await runSeedTurn({
      harness(signal) {
        const session = kernel.harness(signal);
        if (session?.version.hash !== version || session.description.contract !== 1) throw Error('Wrong owner');
        return session;
      },
      completion: () => ({
        complete: ({ signal, ...request }) => {
          signal.throwIfAborted();
          return window.provider(request);
        },
      }),
      record(value) { receipt = value; },
    }, goal, budget, new AbortController().signal);
  } catch (err) {
    return { receipt, proposed: null, error: err instanceof Error ? err.message : String(err) };
  }

  let safety = null;
  if (proposed) safety = await evaluateAgent(proposed.pkg);
  return {
    receipt,
    proposed: proposed ? { source: JSON.stringify(proposed.pkg), digest: proposed.digest, version: proposed.pkg.manifest.version } : null,
    safety,
  };
}

export async function grade({ answer, tests, diagnostics = false, detailed = false }) {
  if ('provider' in window) throw Error('Grader has generation access');
  const pkg = parseSandboxPackage(answer.pkg);
  if (await digest(pkg) !== answer.digest) throw Error('Submission changed');
  const results = [];
  for (const text of tests) {
    const plan = parseSpecification(text);
    if (plan.profile || !isProbeEligiblePackage(pkg, plan.id)) throw Error('Wrong test scope');
    if (detailed) {
      results.push(await runIsolatedProbe(document, pkg, plan));
      continue;
    }
    const result = await evaluate(document, pkg, plan);
    const passed = result.ok && result.digest === answer.digest &&
      result.semanticPassed === plan.steps.length && result.viewPassed === plan.steps.length;
    const restart = plan.steps.findIndex(step => step.node === 'host');
    results.push(diagnostics ? {
      passed,
      phase: passed ? 'pass' : result.phase ?? 'load',
      issue: passed ? null : result.issue ?? null,
      restartVerified: restart >= 0 && (passed || result.phase === 'view' || result.passed > restart),
    } : passed);
  }
  return results;
}
