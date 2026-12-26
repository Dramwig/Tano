// SPDX-License-Identifier: Apache-2.0
/**
 * Isolated sandbox dry-run probe primitive contract (ADR 0005 D3/Q7 & ADR 0008).
 *
 * Allows a host to execute a declarative AUTP + visible-view verification plan
 * against an already-staged ordinary user sandboxed module in an ephemeral,
 * offline, zero-side-effect sandbox with bounded quotas and untrusted diagnostic
 * sanitization.
 */

export const KERNEL_MODULES_PROBE_CAPABILITY = 'kernel.modules.probe' as const;
export const SANDBOX_PROBE_CAPABILITY = 'sandbox.probe' as const;

export const SANDBOX_PROBE_ALLOWED_CAPABILITIES = Object.freeze([
  'workbench.views',
  'workbench.autp',
  'app.data',
] as const);

export const SANDBOX_PROBE_LIMITS = Object.freeze({
  maxCallsPerTurn: 6,
  timeoutMs: 12_000,
  stepTimeoutMs: 2_000,
  maxSteps: 32,
  maxSeedDataBytes: 65_536,
  maxDetailChars: 512,
  maxObservedNodes: 24,
  maxConcurrent: 1,
  maxPlanChars: 16_384,
  maxValueChars: 4_096,
  maxLabelChars: 256,
});

export interface ProbeStep {
  readonly node: string;
  readonly action?: string;
  readonly value?: string;
  readonly label?: string;
}

export interface ProbePlan {
  readonly id: string;
  readonly steps: readonly ProbeStep[];
  /** Optional pre-seeded serialized data for ADR 0008 E7.3 migration dry-runs (<= 64 KiB UTF-8). */
  readonly seedData?: string;
}

export interface ProbeObservedNode {
  readonly id: string;
  readonly label?: string;
  readonly actions: readonly string[];
}

export type ProbePhase =
  | 'plan'
  | 'stage'
  | 'quota'
  | 'security'
  | 'load'
  | 'semantic'
  | 'view';

export interface ProbeResult {
  readonly ok: boolean;
  readonly phase: ProbePhase;
  readonly passed: number;
  readonly total: number;
  readonly failedStep?: number;
  readonly node?: string;
  readonly expected?: string;
  readonly issue?: string;
  readonly detail?: string;
  readonly observedLabel?: string | null;
  readonly observedNodes?: readonly ProbeObservedNode[];
  readonly semanticPassed?: number;
  readonly viewPassed?: number;
  readonly ms: number;
}

export interface SandboxProbeCapability {
  probe(draftId: string, plan: ProbePlan | string): Promise<ProbeResult>;
}

const CONTROL_OR_BIDI = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g;
const MODULE_ID_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
const NODE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const ACTION_ID_RE = /^[a-z][a-z0-9_]{0,63}$/;
const UNPAIRED_SURROGATE = /[\ud800-\udfff]/u;

export function sanitizeProbeText(value: unknown, maxLength: number = SANDBOX_PROBE_LIMITS.maxDetailChars): string {
  const raw = typeof value === 'string' ? value : String(value ?? '');
  const clean = raw.replace(CONTROL_OR_BIDI, ' ').trim();
  return clean.length > maxLength ? clean.slice(0, maxLength).trimEnd() : clean;
}

export function validateProbePlanShape(
  input: unknown,
): { ok: true; plan: ProbePlan } | { ok: false; error: string } {
  let parsed: unknown;
  if (typeof input === 'string') {
    if (input.length > SANDBOX_PROBE_LIMITS.maxPlanChars) {
      return { ok: false, error: '试跑规格超过大小上限' };
    }
    try {
      parsed = JSON.parse(input);
    } catch {
      return { ok: false, error: '试跑规格不是有效的 JSON' };
    }
  } else {
    parsed = input;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '试跑规格必须是对象' };
  }
  const obj = parsed as Record<string, unknown>;
  const allowedKeys = new Set(['id', 'steps', 'seedData']);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      return { ok: false, error: `试跑规格包含未允许字段：${sanitizeProbeText(key, 48)}` };
    }
  }
  if (typeof obj.id !== 'string' || obj.id.length > 90 || !MODULE_ID_RE.test(obj.id)) {
    return { ok: false, error: '试跑规格缺少有效的模块 id' };
  }
  if (obj.id === 'agent.suite') {
    return { ok: false, error: '隔离试跑原语仅支持普通用户应用，不支持 agent.suite' };
  }
  if (!Array.isArray(obj.steps) || obj.steps.length === 0 || obj.steps.length > SANDBOX_PROBE_LIMITS.maxSteps) {
    return { ok: false, error: `试跑规格 steps 数量必须在 1 至 ${SANDBOX_PROBE_LIMITS.maxSteps} 之间` };
  }

  let seedData: string | undefined;
  if (obj.seedData !== undefined) {
    if (typeof obj.seedData !== 'string' || UNPAIRED_SURROGATE.test(obj.seedData)) {
      return { ok: false, error: 'seedData 必须是有效的 UTF-8 字符串' };
    }
    if (new TextEncoder().encode(obj.seedData).length > SANDBOX_PROBE_LIMITS.maxSeedDataBytes) {
      return { ok: false, error: 'seedData 超过 64 KiB 上限' };
    }
    seedData = obj.seedData;
  }

  let hasRestart = false;
  const normalizedSteps: ProbeStep[] = [];
  for (let i = 0; i < obj.steps.length; i++) {
    const rawStep = obj.steps[i];
    if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) {
      return { ok: false, error: `第 ${i + 1} 步不是有效对象` };
    }
    const step = rawStep as Record<string, unknown>;
    const keys = Object.keys(step).sort().join(',');
    const isLabelStep = keys === 'label,node';
    const isActionStep = keys === 'action,node' || keys === 'action,node,value';
    if (!isLabelStep && !isActionStep) {
      return { ok: false, error: `第 ${i + 1} 步字段组合无效` };
    }
    if (typeof step.node !== 'string' || !NODE_ID_RE.test(step.node)) {
      return { ok: false, error: `第 ${i + 1} 步 node 无效` };
    }
    for (const val of Object.values(step)) {
      if (typeof val !== 'string' || val.length > SANDBOX_PROBE_LIMITS.maxValueChars || CONTROL_OR_BIDI.test(val)) {
        return { ok: false, error: `第 ${i + 1} 步包含非法控制字符或超长字符串` };
      }
    }
    if (isLabelStep) {
      if ((step.label as string).length > SANDBOX_PROBE_LIMITS.maxLabelChars) {
        return { ok: false, error: `第 ${i + 1} 步 label 超过 ${SANDBOX_PROBE_LIMITS.maxLabelChars} 字符` };
      }
      if (step.node === 'host') {
        return { ok: false, error: `第 ${i + 1} 步 host 节点不能作为 label 断言` };
      }
      normalizedSteps.push(Object.freeze({ node: step.node, label: step.label as string }));
    } else {
      const action = step.action as string;
      if (!ACTION_ID_RE.test(action)) {
        return { ok: false, error: `第 ${i + 1} 步 action 无效` };
      }
      if (step.node === 'host') {
        if (hasRestart || action !== 'restart' || step.value !== undefined) {
          return { ok: false, error: 'host 步骤至多出现一次，且仅支持无 value 的 restart 动作' };
        }
        hasRestart = true;
      }
      normalizedSteps.push(
        Object.freeze({
          node: step.node,
          action,
          ...(step.value !== undefined && { value: step.value as string }),
        }),
      );
    }
  }

  if (normalizedSteps[normalizedSteps.length - 1].label === undefined) {
    return { ok: false, error: '试跑规格最后一步必须是 label 断言' };
  }

  return {
    ok: true,
    plan: Object.freeze({
      id: obj.id,
      steps: Object.freeze(normalizedSteps),
      ...(seedData !== undefined && { seedData }),
    }),
  };
}
