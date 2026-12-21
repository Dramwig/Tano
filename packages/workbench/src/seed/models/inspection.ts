// SPDX-License-Identifier: Apache-2.0
import type { AgentHarnessSession, SandboxCall, SandboxExecutor } from '@tano.page/kernel';

const id = 'agent.suite';

export function pendingInstall(value: unknown) {
  return !!value && typeof value === 'object' && 'ok' in value && value.ok === true &&
    'id' in value && value.id === id && 'pending' in value && value.pending === 'turn-end';
}

function matches(snapshot: unknown, version: string) {
  const rows = (snapshot as { modules?: { manifest?: { id?: string; version?: string }; state?: string }[] })?.modules;
  return Array.isArray(rows) && rows.length === 1 && rows[0]?.manifest?.id === id &&
    rows[0].manifest.version === version && rows[0].state === 'active';
}

// A replaceable Worker may fabricate its return value or try a different RPC.
// During verification only the observed host-side inspection is authoritative.
export function createInspectionGate() {
  type Dispatch = (call: SandboxCall) => Promise<unknown>;
  let intercept: ((call: SandboxCall, forward: Dispatch) => Promise<unknown>) | undefined;
  function wrap(executor: SandboxExecutor): SandboxExecutor {
    return {
      start(pkg, host) {
        if (pkg.manifest.id !== id) return executor.start(pkg, host);
        return executor.start(pkg, {
          ...host,
          onCall(call) {
            if (intercept && call.kind === 'capability') return intercept(call, next => host.onCall(next));
            return host.onCall(call);
          },
        });
      },
    };
  }
  // Capture the kernel's install response before handing it to a replaceable
  // Worker. A Worker can omit or invent fields in its own tool reply.
  function observeGeneration() {
    if (intercept) throw new Error('已有工具验证正在进行');
    let waiting = false;
    let inFlight = 0;
    let armed = false;
    const observe = async (call: SandboxCall, forward: Dispatch) => {
      if (waiting) throw new Error('等待内核提交期间不能继续使用工具');
      if (call.kind !== 'capability' || call.name !== 'kernel.modules' ||
          (call.method !== 'install' && call.method !== 'rollback')) return forward(call);
      if (!armed) throw new Error('当前没有安装或回滚请求');
      inFlight++;
      try {
        const value = await forward(call);
        if (call.method === 'install' && pendingInstall(value)) waiting = true;
        return value;
      } finally {
        inFlight--;
      }
    };
    intercept = observe;
    return {
      bind(session: AgentHarnessSession): AgentHarnessSession {
        return {
          ...session,
          finish(success) {
            // The kernel may run its own probes during commit or restoration.
            if (intercept === observe) intercept = undefined;
            return session.finish(success);
          },
          async execute(name, args) {
            if (waiting || armed || inFlight || intercept !== observe) throw new Error('工具调用已失效');
            armed = name === 'kernel_install' || name === 'kernel_rollback';
            try {
              const result = await session.execute(name, args);
              if (inFlight || intercept !== observe) throw new Error('工具链未等待内核返回');
              if (waiting) {
                if (name !== 'kernel_install') throw new Error('工具链切换与请求不符');
                return { ok: true, id, pending: 'turn-end' };
              }
              if (name === 'kernel_install' && pendingInstall(result)) throw new Error('内核未确认待提交的安装');
              return result;
            } finally {
              armed = false;
            }
          },
        };
      },
      close() { if (intercept === observe) intercept = undefined; },
    };
  }
  function begin(active: { version: string; digest: string }) {
    if (intercept) throw new Error('已有工具验证正在进行');
    let armed = false, called = false, observed = false, failed = false;
    let expected: string | undefined;
    const reject = (): never => {
      failed = true;
      throw new Error('只允许检查当前 agent.suite 一次');
    };
    const check = async (call: SandboxCall, forward: Dispatch) => {
      if (call.kind !== 'capability' || call.name !== 'kernel.modules' || call.method !== 'inspectSummary' ||
          call.args.length !== 1 || call.args[0] !== id || failed || !armed || called) return reject();
      called = true;
      const result = await forward(call);
      if (intercept !== check || failed || !armed || !matches(result, active.version)) return reject();
      observed = true;
      return result;
    };
    intercept = check;
    return {
      bind(turn: AgentHarnessSession, signal: AbortSignal): AgentHarnessSession {
        return {
          ...turn,
          description: {
            contract: 1, version: active.version,
            promptHints: ['Use the single read-only inspection tool exactly once.'],
            tools: [{ name: 'kernel_inspect', description: 'Inspect the current agent.suite version.',
              parameters: { type: 'object', additionalProperties: false, required: ['id'],
                properties: { id: { type: 'string', enum: [id] } } } }],
          },
          async execute(name, args) {
            if (signal.aborted || intercept !== check || failed || called || armed || name !== 'kernel_inspect' ||
                !args || typeof args !== 'object' || Object.keys(args).length !== 1 ||
                !('id' in args) || args.id !== id) return reject();
            armed = true;
            try {
              const result = await turn.execute(name, args);
              signal.throwIfAborted();
              if (!observed || failed || !matches(result, active.version)) return reject();
              expected = active.version + ' ' + crypto.randomUUID();
              return { reply: expected };
            } finally { armed = false; }
          },
        };
      },
      verify(answer: string, current?: string) {
        if (failed || intercept !== check || !expected || answer.trim() !== expected || current !== active.digest) {
          throw new Error('模型未正确回传本次工具验证结果');
        }
      },
      close() { if (intercept === check) intercept = undefined; },
    };
  }
  return { wrap, begin, observeGeneration };
}
