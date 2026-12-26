// SPDX-License-Identifier: Apache-2.0
/**
 * Isolated ephemeral sandbox dry-run probe primitive (V1, ADR 0005 D3/Q7 & ADR 0008).
 *
 * Enforces all six Q7 security invariants:
 * 1. Target whitelist: ordinary non-privileged user sandboxed apps only (never agent.suite, no root surface, no provides).
 * 2. Ephemeral isolation: fresh in-memory storage Map + offscreen inert DOM container, destroyed in finally.
 * 3. Zero external network / zero production side effects.
 * 4. Hard quotas: <= 6 calls/turn, <= 12s timeout, <= 2s/step, serial execution (concurrency = 1), AbortSignal cascade.
 * 5. Never grants install, approval, or persistence authority.
 * 6. Untrusted diagnostic sanitization (control/bidi strip + length/node caps).
 */
import {
  createKernel,
  packageBytes,
  type SandboxExecutor,
  type SandboxedModulePackage,
  type StageReport,
} from '@tano.page/kernel';
import { createKernelRepository } from '@tano.page/kernel/dom';
import {
  KERNEL_MODULES_PROBE_CAPABILITY,
  SANDBOX_PROBE_ALLOWED_CAPABILITIES,
  SANDBOX_PROBE_LIMITS,
  sanitizeProbeText,
  validateProbePlanShape,
  type ProbeObservedNode,
  type ProbePlan,
  type ProbeResult,
} from '@tano.page/protocol/sandbox-probe';
import { sha256HexBytes } from '../kernel-host/factory/sandbox-loader';
import { clientSandboxExecutor } from '../kernel-host/kernel/sandbox-executor';
import { createSeedAutp, SEED_AUTP } from './autp';
import { createViewProbe } from './autp/view-probe';
import { createSeedSurface } from './surface';

const ALLOWED_SET = new Set<string>(SANDBOX_PROBE_ALLOWED_CAPABILITIES);
const AGENT_SUITE_ID = 'agent.suite';

export const KERNEL_MODULES_PROBE_DOC = Object.freeze({
  name: KERNEL_MODULES_PROBE_CAPABILITY,
  provider: 'seed.shell',
  reads: ['probe'],
  writes: [],
  description:
    '零副作用隔离试跑原语：调用 kernel.capability("kernel.modules").probe(draftId, plan) 在一次性离线内存沙箱中执行已暂存普通应用的语义 AUTP 与可见视图测试（支持 {"node":"host","action":"restart"} 重启持久验证及可选 seedData 迁移预演）。plan 为对象或 JSON 字符串 {"id":模块id,"steps":[{"node":"...","action":"press","value":"..."},{"node":"...","label":"..."}]}（最多 32 步）。每轮最多 6 次、单次限时 12 秒，返回脱敏的不受信任诊断 {ok,phase,passed,total,failedStep,node,expected,issue,detail,observedLabel,observedNodes,ms}。',
});

export function isProbeEligiblePackage(pkg: SandboxedModulePackage, expectedId?: string): boolean {
  const m = pkg.manifest;
  if (m.id === AGENT_SUITE_ID) return false;
  if (expectedId && m.id !== expectedId) return false;
  if (m.origin !== 'user' || m.domain !== 'sandboxed') return false;
  if (m.provides && m.provides.length > 0) return false;
  if (m.surfaces && m.surfaces.includes('root')) return false;
  if (m.requires?.some(r => !ALLOWED_SET.has(r.name))) return false;
  return true;
}

export interface IsolatedProbeOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  stepTimeoutMs?: number;
  executor?: SandboxExecutor;
}

export async function runIsolatedProbe(
  doc: Document,
  pkg: SandboxedModulePackage,
  plan: ProbePlan,
  options: IsolatedProbeOptions = {},
): Promise<ProbeResult> {
  const start = performance.now();
  const timeoutMs = Math.min(options.timeoutMs ?? SANDBOX_PROBE_LIMITS.timeoutMs, SANDBOX_PROBE_LIMITS.timeoutMs);
  const stepTimeoutMs = Math.min(options.stepTimeoutMs ?? SANDBOX_PROBE_LIMITS.stepTimeoutMs, SANDBOX_PROBE_LIMITS.stepTimeoutMs);
  const baseExecutor = options.executor ?? clientSandboxExecutor;

  if (!isProbeEligiblePackage(pkg, plan.id)) {
    return {
      ok: false,
      phase: 'security',
      passed: 0,
      total: plan.steps.length,
      issue: 'forbidden_target',
      detail: '仅允许试跑当前目标的普通无特权用户沙箱应用',
      ms: Math.ceil(performance.now() - start),
    };
  }

  const deadline = AbortSignal.any([
    AbortSignal.timeout(timeoutMs),
    ...(options.signal ? [options.signal] : []),
  ]);
  const pkgDigest = await sha256HexBytes(packageBytes(pkg));

  async function runPhase(visible: boolean): Promise<Omit<ProbeResult, 'ms'>> {
    const container = doc.createElement('div');
    container.style.cssText = 'position:fixed;left:-200vw;visibility:hidden;pointer-events:none;width:800px;height:600px';
    container.inert = true;
    const data = new Map<string, string>();
    if (plan.seedData !== undefined) {
      data.set('tano.seed.v1.data.' + plan.id, plan.seedData);
    }
    const memory = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem(k: string, v: string) { data.set(k, v); },
    };
    const allowList = ['workbench.views', 'app.data', SEED_AUTP];

    function makeSession() {
      const viewProbe = visible ? createViewProbe() : undefined;
      const surface = createSeedSurface(container, memory);
      const autp = createSeedAutp();
      const kernel = createKernel({
        ...createKernelRepository(memory),
        sandboxExecutor: autp.wrapExecutor(surface.wrapExecutor(viewProbe?.executor ?? baseExecutor)),
        approve: async req =>
          req.hash === pkgDigest &&
          req.manifest.id === plan.id &&
          req.manifest.origin === 'user' &&
          !req.takesRoot &&
          !req.privileged &&
          !req.manifest.requires?.some(r => !allowList.includes(r.name)),
      });
      async function startMod(restore: boolean) {
        await kernel.load({
          manifest: {
            id: 'seed.probe-host',
            version: '1.0.0',
            abi: 1,
            origin: 'factory',
            domain: 'trusted',
            provides: allowList,
          },
          activate(ctx) {
            surface.provide(ctx);
            autp.provide(ctx);
          },
        });
        if (restore) await kernel.restoreAfterBoot();
        else await kernel.load(pkg);
        if (!kernel.inspect().modules.some(m => m.manifest.id === plan.id && m.state === 'active')) {
          throw new Error('模块未成功激活');
        }
      }
      async function close() {
        for (const mid of [pkg.manifest.id, 'seed.probe-host']) {
          if (kernel.inspect().modules.some(m => m.manifest.id === mid && m.state === 'active')) {
            await kernel.unload(mid, { reason: 'recovery' });
          }
        }
      }
      return { start: startMod, close, autp, viewProbe };
    }

    let current = makeSession();
    let passed = 0;
    let issue = 'load';
    let observedLabel: string | null = null;
    let observedNodes: ProbeObservedNode[] = [];
    doc.body.append(container);
    try {
      deadline.throwIfAborted();
      await current.start(false);
      for (const step of plan.steps) {
        issue = 'persistence/restart';
        if (step.node === 'host') {
          deadline.throwIfAborted();
          const saved = data.get('tano.seed.v1.data.' + plan.id);
          if (!saved) throw new Error('重启前未观测到 app.data 持久写入');
          await current.close();
          container.replaceChildren();
          current = makeSession();
          await current.start(true);
          passed++;
          continue;
        }
        const { autp } = current;
        const prefix = 'seed:' + plan.id + ':';
        const nodeId = prefix + step.node;
        const until = performance.now() + stepTimeoutMs;
        for (;;) {
          deadline.throwIfAborted();
          const tree = await autp.host.inspect({ format: 'json', depth: 10 });
          const flat = [...(tree.root?.children ?? [])];
          for (const n of flat) if (n.children) flat.push(...n.children);
          observedNodes = flat
            .filter(n => typeof n.id === 'string' && n.id.startsWith(prefix))
            .slice(0, SANDBOX_PROBE_LIMITS.maxObservedNodes)
            .map(n => ({
              id: sanitizeProbeText(n.id.slice(prefix.length), 64),
              ...(n.label !== undefined && { label: sanitizeProbeText(n.label, SANDBOX_PROBE_LIMITS.maxLabelChars) }),
              actions: (n.actions ?? []).slice(0, 8).map(a => sanitizeProbeText(a.name, 64)),
            }));
          const target = flat.find(n => n.id === nodeId);
          observedLabel = target?.label !== undefined
            ? sanitizeProbeText(target.label, SANDBOX_PROBE_LIMITS.maxLabelChars)
            : null;
          if (current.viewProbe?.issue() === 'disconnected') {
            issue = 'view disconnected';
            throw new Error('隔离界面已断开');
          }
          issue = target ? 'semantic label' : 'semantic node missing';
          if (target && (step.action || target.label === step.label)) {
            if (current.viewProbe) {
              issue = 'view response';
              try {
                if (await current.viewProbe.check(step)) break;
              } catch (err) {
                if (current.viewProbe.issue() === 'disconnected') issue = 'view disconnected';
                throw err;
              }
              issue = 'view ' + current.viewProbe.issue();
              if (performance.now() >= until) throw new Error('界面交互或可见文本未匹配');
              await new Promise(r => setTimeout(r, 50));
              continue;
            }
            if (step.action) {
              issue = 'semantic action';
              const response = await autp.host.act(
                {
                  nodeId,
                  action: step.action,
                  expectedRevision: tree.revision,
                  args: step.value === undefined ? {} : { value: step.value },
                },
                { access: 'write', allowConfirmed: true },
              );
              if (!response.ok) {
                throw new Error('AUTP 动作未通过: ' + sanitizeProbeText(response.message || response.code, 160));
              }
            }
            break;
          }
          if (performance.now() >= until) throw new Error('AUTP 断言超时未匹配');
          await new Promise(r => setTimeout(r, 40));
        }
        passed++;
      }
      deadline.throwIfAborted();
      return { ok: true, phase: visible ? 'view' : 'semantic', passed, total: plan.steps.length };
    } catch (err) {
      const step = plan.steps[passed];
      const expected = step?.label !== undefined
        ? sanitizeProbeText(step.label, SANDBOX_PROBE_LIMITS.maxLabelChars)
        : step?.action
          ? sanitizeProbeText(`${step.action}(${step.value ?? ''})`, SANDBOX_PROBE_LIMITS.maxLabelChars)
          : undefined;
      return {
        ok: false,
        phase: visible ? 'view' : 'semantic',
        passed,
        total: plan.steps.length,
        failedStep: passed,
        node: step ? sanitizeProbeText(step.node, 64) : undefined,
        expected,
        issue: deadline.aborted ? 'deadline' : sanitizeProbeText(issue, 64),
        detail: sanitizeProbeText(err instanceof Error ? err.message : String(err), SANDBOX_PROBE_LIMITS.maxDetailChars),
        observedLabel,
        observedNodes,
      };
    } finally {
      container.remove();
      await current.close();
    }
  }

  const semantic = await runPhase(false);
  if (!semantic.ok) return { ...semantic, ms: Math.ceil(performance.now() - start) };
  const view = await runPhase(true);
  return {
    ...view,
    semanticPassed: semantic.passed,
    viewPassed: view.passed,
    ms: Math.ceil(performance.now() - start),
  };
}

export interface SandboxProbeGateOptions {
  doc: Document;
  enabled: boolean;
  maxCallsPerTurn?: number;
  timeoutMs?: number;
  stepTimeoutMs?: number;
  expectedTargetId?: () => string | undefined;
  probeExecutor?: SandboxExecutor;
}

export interface SandboxProbeTelemetry {
  readonly calls: number;
  readonly passes: number;
  readonly failures: number;
}

export function createSandboxProbeGate(options: SandboxProbeGateOptions) {
  const maxCalls = Math.min(options.maxCallsPerTurn ?? SANDBOX_PROBE_LIMITS.maxCallsPerTurn, SANDBOX_PROBE_LIMITS.maxCallsPerTurn);
  const candidatesByHash = new Map<string, SandboxedModulePackage>();
  const draftsById = new Map<string, SandboxedModulePackage>();
  let calls = 0;
  let passes = 0;
  let failures = 0;
  let active = false;
  let running = false;
  let turnSignal: AbortSignal | undefined;

  function beginTurn(signal?: AbortSignal) {
    active = true;
    calls = 0;
    passes = 0;
    failures = 0;
    turnSignal = signal;
    candidatesByHash.clear();
    draftsById.clear();
  }

  function endTurn() {
    active = false;
    turnSignal = undefined;
    candidatesByHash.clear();
    draftsById.clear();
  }

  function telemetry(): SandboxProbeTelemetry {
    return { calls, passes, failures };
  }

  async function observeStageCheck(candidate: SandboxedModulePackage, report: StageReport): Promise<void> {
    if (!options.enabled || !active || report.errors.length > 0) return;
    if (!isProbeEligiblePackage(candidate, options.expectedTargetId?.())) return;
    const hash = await sha256HexBytes(packageBytes(candidate));
    candidatesByHash.set(hash, structuredClone(candidate));
    if (candidatesByHash.size > 32) {
      const oldest = candidatesByHash.keys().next().value;
      if (oldest) candidatesByHash.delete(oldest);
    }
  }

  async function handleProbe(args: readonly unknown[], hostSignal: AbortSignal): Promise<ProbeResult> {
    const start = performance.now();
    if (!options.enabled) {
      return {
        ok: false, phase: 'security', passed: 0, total: 0,
        issue: 'disabled', detail: '当前宿主未启用隔离试跑原语', ms: 0,
      };
    }
    if (!active) {
      return {
        ok: false, phase: 'security', passed: 0, total: 0,
        issue: 'no_active_turn', detail: '仅允许在受控生成回合内调用隔离试跑原语', ms: 0,
      };
    }
    if (running) {
      return {
        ok: false, phase: 'quota', passed: 0, total: 0,
        issue: 'concurrent_probe_denied', detail: '同一会话内仅允许串行执行试跑（并发度 1）', ms: 0,
      };
    }
    if (calls >= maxCalls) {
      return {
        ok: false, phase: 'quota', passed: 0, total: 0,
        issue: 'probe_quota_exceeded', detail: `每轮最多调用 ${maxCalls} 次隔离试跑`, ms: 0,
      };
    }

    const [draftId, rawPlan] = args;
    if (typeof draftId !== 'string' || !draftsById.has(draftId)) {
      calls++;
      failures++;
      return {
        ok: false, phase: 'stage', passed: 0, total: 0,
        issue: 'unknown_draft', detail: '未找到对应的已暂存普通应用 draftId', ms: Math.ceil(performance.now() - start),
      };
    }
    const pkg = draftsById.get(draftId)!;
    const expectedId = options.expectedTargetId?.();
    if (!isProbeEligiblePackage(pkg, expectedId)) {
      calls++;
      failures++;
      return {
        ok: false, phase: 'security', passed: 0, total: 0,
        issue: 'forbidden_target', detail: '仅允许试跑当前目标的普通无特权用户沙箱应用', ms: Math.ceil(performance.now() - start),
      };
    }

    const checked = validateProbePlanShape(rawPlan);
    if (!checked.ok) {
      calls++;
      failures++;
      return {
        ok: false, phase: 'plan', passed: 0, total: 0,
        issue: 'invalid_plan', detail: checked.error, ms: Math.ceil(performance.now() - start),
      };
    }
    if (checked.plan.id !== pkg.manifest.id) {
      calls++;
      failures++;
      return {
        ok: false, phase: 'plan', passed: 0, total: checked.plan.steps.length,
        issue: 'id_mismatch', detail: 'plan.id 必须与草稿 manifest.id 一致', ms: Math.ceil(performance.now() - start),
      };
    }

    calls++;
    running = true;
    const combinedSignal = turnSignal ? AbortSignal.any([hostSignal, turnSignal]) : hostSignal;
    try {
      const report = await runIsolatedProbe(options.doc, pkg, checked.plan, {
        signal: combinedSignal,
        timeoutMs: options.timeoutMs,
        stepTimeoutMs: options.stepTimeoutMs,
        executor: options.probeExecutor,
      });
      if (report.ok) passes++;
      else failures++;
      return report;
    } finally {
      running = false;
    }
  }

  function wrapExecutor(executor: SandboxExecutor): SandboxExecutor {
    return {
      start(pkg, host) {
        if (pkg.manifest.id !== AGENT_SUITE_ID) return executor.start(pkg, host);
        const interactive = options.enabled
          ? {
              ...(host.interactive ?? {}),
              'kernel.modules': [...new Set([...(host.interactive?.['kernel.modules'] ?? []), 'probe'])],
            }
          : host.interactive;
        return executor.start(pkg, {
          ...host,
          ...(interactive && { interactive }),
          async onCall(call) {
            if (call.kind !== 'capability' || call.name !== 'kernel.modules') {
              return host.onCall(call);
            }
            if (call.method === 'listCapabilities') {
              const caps = await host.onCall(call);
              if (options.enabled && Array.isArray(caps)) {
                return [...caps, KERNEL_MODULES_PROBE_DOC];
              }
              return caps;
            }
            if (call.method === 'probe') {
              return handleProbe(call.args, host.signal);
            }
            if (call.method === 'stage') {
              const result = await host.onCall(call);
              if (
                options.enabled &&
                active &&
                result &&
                typeof result === 'object' &&
                (result as { ok?: unknown }).ok === true &&
                typeof (result as { draftId?: unknown }).draftId === 'string' &&
                typeof (result as { hash?: unknown }).hash === 'string'
              ) {
                const { draftId, hash } = result as { draftId: string; hash: string };
                const staged = candidatesByHash.get(hash);
                if (staged && isProbeEligiblePackage(staged, options.expectedTargetId?.())) {
                  draftsById.set(draftId, staged);
                  if (draftsById.size > 32) {
                    const oldest = draftsById.keys().next().value;
                    if (oldest) draftsById.delete(oldest);
                  }
                }
              }
              return result;
            }
            return host.onCall(call);
          },
        });
      },
    };
  }

  return {
    beginTurn,
    endTurn,
    observeStageCheck,
    wrapExecutor,
    telemetry,
  };
}
