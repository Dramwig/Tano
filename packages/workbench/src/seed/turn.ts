// SPDX-License-Identifier: Apache-2.0
import { sha256HexBytes } from '../kernel-host/factory/sandbox-loader';
import { hasHardcodedSecret } from '../kernel-host/kernel/preflight';
import type { AgentHarnessSession } from '@tano.page/kernel';
import { pendingInstall } from './models/inspection';
import { MeteredRejection, OutputBudgetError } from './models/contract';
import type { SeedCompletion, SeedMessage } from './models';
import { parseSpecification, planPrompt, type Specification } from './evaluation';

export interface TurnBudget {
  requests: number;
  tools: number;
  tokens: number;
  outputPerRequest: number;
  timeoutMs: number;
}

export interface RequestUsage {
  inputTokens: number;
  outputTokens: number;
  responseDigest?: string;
  /** Preserve the actual upstream identity when it differs from the turn. */
  unexpectedModel?: string;
}

export interface TurnReceipt {
  /** Settled requests only. Pending dispatches never acquire invented counters. */
  requestUsage?: RequestUsage[];
  /** A fully metered truncated response never authorizes tool execution. */
  outputLimitAtRequest?: number;
  forbiddenToolAtRequest?: number;
  switchResult?: 'switched' | 'discarded' | 'first-call-failed';
  recovery?: 'factory' | 'previous' | 'failed';
  turnId?: string;
  startedAt?: number;
  elapsedMs?: number;
  /** Separate planning turn, when imported. Legacy counters alone are not sufficient for C9. */
  planningUsage?: { inputTokens: number; outputTokens: number; turnId?: string; startedAt?: number; elapsedMs?: number; proposalDigest?: string };
  proposalDigest?: string;
  agent: AgentHarnessSession['version'];
  model?: string;
  requests: number;
  tools: string[];
  inputTokens: number;
  outputTokens: number;
  completed: boolean;
  pendingUsage: boolean;
}

export interface TurnHost {
  recoverFirstCall?(session: AgentHarnessSession): Promise<'factory' | 'previous' | 'failed'>;
  resumed?: { document: string; model: string };
  harness(signal: AbortSignal): AgentHarnessSession | undefined;
  completion(): SeedCompletion | undefined;
  requestCapacity?(): number | undefined;
  verifyAnswer?(answer: string): void;
  checkpoint?(receipt: TurnReceipt): void;
  record(receipt: TurnReceipt): void;
  deferPlan?(plan: Specification, model: string, receipt: TurnReceipt): void;
  confirmPlan?(plan: Specification, model: string, receipt: TurnReceipt): string | Promise<string>;
}

// No goal or private document text is copied into the handoff. The reviewer
// recomputes this binding against the original planning request and response.
function proposalDigest(goal: string, plan: Specification, receipt: TurnReceipt) {
  const steps = plan.steps.map(step => [step.node, step.action, step.value, step.label]);
  return sha256HexBytes(new TextEncoder().encode(JSON.stringify(['seed-plan/1', receipt.turnId, receipt.startedAt,
    receipt.agent.hash, receipt.agent.version, receipt.model, goal, plan.id, plan.profile, steps])));
}

/** A model call and all resulting tools belong to a single pinned contract-1 session. */
export async function runSeedTurn(host: TurnHost, goal: string, limits: Readonly<TurnBudget>, cancel: AbortSignal) {
  if (hasHardcodedSecret(goal) || /\bak-[a-z\d_-]{16,}/i.test(goal)) throw new Error('请从目标中移除凭据');
  const budget = { ...limits };
  if (!goal.trim() || ![budget.requests, budget.tools, budget.tokens, budget.outputPerRequest, budget.timeoutMs]
    .every(n => Number.isSafeInteger(n) && n > 0) || budget.timeoutMs > 600_000) throw new Error('无效目标或预算');
  const resumedDeadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(budget.timeoutMs), resumedDeadline.signal]);
  signal.throwIfAborted();
  const client = host.completion();
  if (!client) throw new Error('请先授权模型连接');
  if ((host.confirmPlan || host.verifyAnswer) && (host.requestCapacity?.() ?? Infinity) < 2) {
    throw new Error('本次模型授权不足以完成工具续轮，请重新授权');
  }
  const session = host.harness(signal);
  if (!session) throw new Error('自举工具链不可用，请检查当前任务或恢复出厂 Agent');
  const start = performance.now();
  const requestUsage: RequestUsage[] = [];
  const receipt: TurnReceipt = {
    requestUsage,
    turnId: crypto.randomUUID(), startedAt: Date.now(),
    agent: { ...session.version }, requests: 0, tools: [], inputTokens: 0, outputTokens: 0,
    completed: false, pendingUsage: false,
  };
  const stop = (): never => { throw new Error('已达到生成预算'); };
  const remaining = () => {
    const ms = Math.floor(budget.timeoutMs - (receipt.planningUsage?.elapsedMs ?? 0) - (performance.now() - start));
    if (ms < 1) stop();
    return ms;
  };
  let success = false;
  // A tool reply may narrow the next request. Only the kernel event proves a switch.
  let awaitingSwitch = false;
  try {
    session.onSwitched(event => { receipt.switchResult = event.kind; });
    const { tools, promptHints } = session.description;
    let selfGeneration = false;
    let planning = !!host.confirmPlan || !!host.deferPlan;
    const messages: SeedMessage[] = [
      { role: 'system', text: planning ? planPrompt : promptHints.join('\n') },
      { role: 'user', text: goal },
    ];
    const implementation: SeedMessage[] = [
      { role: 'system', text: promptHints.join('\n') },
      { role: 'user', text: goal },
    ];
    if (host.resumed) {
      const { document, model } = host.resumed;
      if (document.length > 65536 || !host.confirmPlan || host.deferPlan) throw new Error('无法恢复规格');
      const { proposal, receipts } = JSON.parse(document);
      const prior = receipts?.[0];
      const matches = (item: TurnReceipt['agent']) => item?.hash === session.version.hash && item.version === session.version.version;
      if (!model || proposal?.model !== model || proposal.goal !== goal || !matches(proposal.agent) ||
          !Array.isArray(receipts) || receipts.length !== 1 || prior?.model !== model || !matches(prior.agent) ||
          prior.completed !== true || prior.pendingUsage !== false || prior.outputLimitAtRequest !== undefined ||
          prior.forbiddenToolAtRequest !== undefined || prior.requests !== 1 ||
          prior.planningUsage !== undefined || prior.switchResult !== undefined || prior.recovery !== undefined ||
          !Array.isArray(prior.tools) || prior.tools.length ||
          ![prior.inputTokens, prior.outputTokens].every(n => Number.isSafeInteger(n) && n > 0)) {
        throw new Error('规格、工具链、模型或用量记录不匹配');
      }
      if (prior.inputTokens + prior.outputTokens >= budget.tokens || prior.outputTokens > budget.outputPerRequest ||
          budget.requests < 2) stop();
      const plan = parseSpecification(JSON.stringify(proposal.plan));
      selfGeneration = plan.id === 'agent.suite';
      const measured = prior.requestUsage?.[0];
      if (prior.requestUsage !== undefined && (!Array.isArray(prior.requestUsage) || prior.requestUsage.length !== 1 ||
          measured?.unexpectedModel !== undefined || measured?.inputTokens !== prior.inputTokens || measured?.outputTokens !== prior.outputTokens ||
          (measured.responseDigest !== undefined && (typeof measured.responseDigest !== 'string' ||
           !/^[a-f0-9]{64}$/.test(measured.responseDigest))))) throw new Error('规划请求用量不匹配');
      const counters = { inputTokens: prior.inputTokens, outputTokens: prior.outputTokens };
      const { turnId, startedAt, elapsedMs } = prior;
      if (turnId !== undefined || startedAt !== undefined || elapsedMs !== undefined) {
        if (typeof turnId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(turnId) ||
            turnId === receipt.turnId || !Number.isSafeInteger(startedAt) || startedAt <= 0 ||
            !Number.isSafeInteger(elapsedMs) || elapsedMs <= 0 || startedAt + elapsedMs > receipt.startedAt!) {
          throw new Error('规划回合编号或用时不匹配');
        }
        const digest = await proposalDigest(goal, plan, prior);
        signal.throwIfAborted();
        if (prior.proposalDigest !== undefined && prior.proposalDigest !== digest) throw new Error('规划内容与回执不匹配');
        receipt.planningUsage = { ...counters, turnId, startedAt, elapsedMs, proposalDigest: digest };
      } else {
        if (prior.proposalDigest !== undefined) throw new Error('规划内容缺少回合信息');
        receipt.planningUsage = counters;
      }
      receipt.model = model;
      receipt.requests = 1;
      requestUsage.push({ ...counters, ...(measured?.responseDigest && { responseDigest: measured.responseDigest }) });
      Object.assign(receipt, counters);
      timer = setTimeout(() => resumedDeadline.abort(), remaining());
      const instruction = await host.confirmPlan(plan, model, receipt);
      messages.splice(0, messages.length, ...implementation, { role: 'user', text: instruction });
      planning = false;
    }
    const seen = new Set<string>();
    for (;;) {
      signal.throwIfAborted();
      if (receipt.requests >= budget.requests) stop();
      const count = Math.min(budget.requests - receipt.requests, host.requestCapacity?.() ?? Infinity);
      if (count < 1) throw new Error('本次模型授权已过期或请求次数已用尽，请重新授权');
      if (selfGeneration) {
        messages[0] = { role: 'system', text: promptHints.join('\n') +
          '\n宿主预算（含本次）剩余 ' + count + ' 次模型请求。' +
          (awaitingSwitch ? '安装结果待内核提交。现在只用纯文本结束，不得再调用工具或宣称已经切换。'
            : count === 1 ? '只能用纯文本结束，不得调用工具。'
            : '最后一次必须在安装后用纯文本结束。倒数第二次最迟调用 kernel_install，倒数第三次最迟调用 kernel_stage。') };
      }
      // On the final self-generation request only a metered answer can
      // finish the pending switch. Do not advertise tools we cannot execute.
      const finalAnswer = selfGeneration && (awaitingSwitch || count === 1);
      const offeredTools = planning || finalAnswer ? [] : tools;
      // Reserve a byte per token plus framing before dispatch. Reject unmetered responses.
      const reserve = new TextEncoder().encode(JSON.stringify({ messages, tools: offeredTools })).length
        + 256 + 64 * (messages.length + offeredTools.length);
      const left = budget.tokens - receipt.inputTokens - receipt.outputTokens;
      const maxOutputTokens = Math.min(budget.outputPerRequest, left - reserve);
      if (maxOutputTokens < 1) stop();
      // Fail closed when the intent cannot be persisted before dispatch.
      const timeoutMs = remaining();
      const intent = structuredClone({ ...receipt, requests: receipt.requests + 1, pendingUsage: true });
      host.checkpoint?.(intent);
      receipt.requests++;
      receipt.pendingUsage = true;
      const reply = await client.complete({ messages: [...messages], tools: offeredTools, signal, maxOutputTokens, timeoutMs })
        .catch((error: unknown) => {
          if (error instanceof MeteredRejection) return error;
          throw error;
        });
      const meter = reply instanceof MeteredRejection ? reply.meter : reply;
      const { inputTokens, outputTokens } = meter.usage;
      if (![inputTokens, outputTokens].every(n => Number.isSafeInteger(n) && n >= 0)) stop();
      const digest = meter.responseDigest;
      if (digest !== undefined && (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) stop();
      const changed = receipt.model && receipt.model !== meter.model;
      receipt.model ??= meter.model;
      requestUsage.push({ inputTokens, outputTokens, ...(digest && { responseDigest: digest }),
        ...(changed && { unexpectedModel: meter.model }) });
      receipt.inputTokens += inputTokens;
      receipt.outputTokens += outputTokens;
      if (reply instanceof OutputBudgetError) receipt.outputLimitAtRequest = receipt.requests;
      else if (reply instanceof MeteredRejection) receipt.forbiddenToolAtRequest = receipt.requests;
      receipt.pendingUsage = false;
      host.checkpoint?.(structuredClone(receipt));
      signal.throwIfAborted();
      remaining();
      if (changed) throw new Error('本轮模型版本发生变化');
      if (reply instanceof MeteredRejection) throw reply;
      if (inputTokens + outputTokens > left || outputTokens > maxOutputTokens ||
          reply.toolCalls.length + receipt.tools.length > budget.tools) stop();
      if (planning) {
        if (reply.toolCalls.length) throw new Error('规格阶段不可执行工具');
        const plan = parseSpecification(reply.text);
        if (host.deferPlan) {
          receipt.proposalDigest = await proposalDigest(goal, plan, receipt);
          signal.throwIfAborted();
          remaining();
          host.deferPlan(plan, reply.model, structuredClone(receipt));
          success = true;
          return '验收规格待确认';
        }
        selfGeneration = plan.id === 'agent.suite';
        const instruction = await host.confirmPlan!(plan, reply.model, receipt);
        signal.throwIfAborted();
        messages.splice(0, messages.length, ...implementation, { role: 'user', text: instruction });
        planning = false;
        continue;
      }
      if (!reply.toolCalls.length) {
        host.verifyAnswer?.(reply.text);
        success = true;
        return reply.text;
      }
      // Agent admission requires a separate, metered response after approval.
      if (finalAnswer) stop();
      // Validate the entire batch before opening a privileged approval.
      if (selfGeneration && reply.toolCalls.slice(0, -1).some(call => call.name === 'kernel_install')) {
        throw new Error('自举安装必须是同批最后一个工具调用');
      }
      for (const call of reply.toolCalls) {
        if (seen.has(call.id) || !tools.some(t => t.name === call.name)) throw new Error('重复调用或未知工具');
        seen.add(call.id);
      }
      messages.push({ role: 'assistant', text: reply.text, toolCalls: reply.toolCalls });
      for (const call of reply.toolCalls) {
        signal.throwIfAborted();
        remaining();
        receipt.tools.push(call.name);
        let result: unknown;
        try {
          result = await session.execute(call.name, call.args);
        } catch (error) {
          // A failed first installation leaves no active package to check out.
          // Return only the known lookup error. Never forward arbitrary host errors.
          if (call.name !== 'kernel_checkout' || !(error instanceof Error) ||
              !/^(?:Error: )*Active sandbox module not found$/.test(error.message)) throw error;
          result = { ok: false, phase: 'checkout', error: '模块未安装，不能 checkout。新模块请修订后重新 stage 完整包。' };
        }
        signal.throwIfAborted();
        if (selfGeneration && call.name === 'kernel_install' && pendingInstall(result)) awaitingSwitch = true;
        messages.push({ role: 'tool', callId: call.id, text: JSON.stringify(result ?? null) });
      }
    }
  } finally {
    try {
      await session.finish(success && !signal.aborted);
      if (receipt.switchResult === 'first-call-failed' && host.recoverFirstCall) {
        receipt.recovery = await host.recoverFirstCall(session);
      }
      if (receipt.switchResult === 'discarded' && success) throw new Error('工具链未提交，已保留原版本');
      if (awaitingSwitch && success && receipt.switchResult !== 'switched') {
        throw new Error('未收到内核切换确认，请核对当前工具链版本');
      }
      signal.throwIfAborted();
      receipt.completed = success;
    } finally {
      clearTimeout(timer);
      receipt.elapsedMs = Math.ceil(performance.now() - start);
      host.record(structuredClone(receipt));
    }
  }
}
