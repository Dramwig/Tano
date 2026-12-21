// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { runSeedTurn, type TurnHost } from './turn';
import { OutputBudgetError } from './models/contract';
import { createSeedModelClient, type SeedCompletionResult } from './models';

const budget = { requests: 3, tools: 2, tokens: 8192, outputPerRequest: 500, timeoutMs: 3000 };
const response: SeedCompletionResult = {
  text: '', model: 'fixture', usage: { inputTokens: 70, outputTokens: 8 },
  toolCalls: [{ id: 'a', name: 'kernel_inspect', args: {} }],
};
function fixture() {
  const controller = new AbortController();
  const complete = vi.fn(async (_request: import('./models').SeedCompletionRequest) => response);
  const execute = vi.fn(async () => ({ ok: true }));
  const finish = vi.fn(async () => {});
  const record = vi.fn();
  const host: TurnHost = {
    harness: () => ({
      version: { version: 'v1', hash: 'fixture' },
      description: { contract: 1, version: 'v1', promptHints: [],
        tools: [{ name: 'kernel_inspect', description: '', parameters: { type: 'object' } }] },
      execute, finish, onSwitched: () => () => {},
      rollback: async () => ({ ok: false, phase: 'history', error: 'none' }),
    }),
    completion: () => ({ complete }), record,
  };
  const run = (limits = budget) => runSeedTurn(host, 'test', limits, controller.signal);
  return { controller, host, complete, execute, finish, record, run };
}

describe('seed contract-1 turns', () => {
  it('does not spend the last desktop request starting another generation', async () => {
    const t = fixture();
    t.host.requestCapacity = () => 1;
    t.host.confirmPlan = vi.fn(() => 'approved');
    await expect(t.run()).rejects.toThrow('重新授权');
    expect(t.complete).not.toHaveBeenCalled();
    expect(t.record).not.toHaveBeenCalled();
  });
  it('stops before writing a new usage intent when a session expires between calls', async () => {
    const t = fixture();
    t.host.requestCapacity = () => t.complete.mock.calls.length ? 0 : 2;
    t.host.checkpoint = vi.fn();
    await expect(t.run()).rejects.toThrow('重新授权');
    expect(t.complete).toHaveBeenCalledTimes(1);
    expect(t.host.checkpoint).toHaveBeenCalledTimes(2);
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({requests:1, pendingUsage:false}));
  });
  it('charges an entire mixed batch once without running even its allowed first call', async () => {
    const t = fixture();
    const client = createSeedModelClient();
    const send = vi.fn(async () => Response.json({
      model: 'fixture', id: 'private-id', usage: { prompt_tokens: 70, completion_tokens: 8 },
      choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
        tool_calls: ['kernel_inspect', 'kernel_install'].map((name, i) => ({
          type: 'function', id: String(i), function: { name, arguments: '{"marker":"private-arg"}' },
        })) } }],
    }));
    client.authorizeDesktop({ protocol: 'openai', model: 'fixture', baseUrl: 'https://example.invalid' },
      { send, revoke() {} });
    t.host.completion = () => client.completion;
    await expect(t.run()).rejects.toThrow('models.completion: protocol');
    expect(send).toHaveBeenCalledTimes(1);
    expect(t.execute).not.toHaveBeenCalled();
    expect(t.finish).toHaveBeenCalledWith(false);
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({
      completed: false, pendingUsage: false, forbiddenToolAtRequest: 1, requests: 1, inputTokens: 70, outputTokens: 8,
    }));
    expect(JSON.stringify(t.record.mock.calls)).not.toMatch(/private-id|private-arg|kernel_install/);
  });
  it('records a metered output rejection without executing or retrying it', async () => {
    const t = fixture();
    const responseDigest = 'a'.repeat(64);
    t.complete.mockRejectedValueOnce(new OutputBudgetError({ model: 'fixture', responseDigest,
      usage: { inputTokens: 71, outputTokens: 500 } }));
    await expect(t.run()).rejects.toThrow('output limit');
    expect(t.complete).toHaveBeenCalledTimes(1);
    expect(t.execute).not.toHaveBeenCalled();
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({
      model: 'fixture', requests: 1, completed: false, pendingUsage: false, inputTokens: 71, outputTokens: 500, outputLimitAtRequest: 1,
      requestUsage: [{ inputTokens: 71, outputTokens: 500, responseDigest }],
    }));
  });
  it('attributes truncated usage to a changed upstream without dispatching another tool', async () => {
    const t = fixture();
    t.complete.mockResolvedValueOnce(response).mockRejectedValueOnce(new OutputBudgetError({
      model: 'changed', usage: { inputTokens: 71, outputTokens: 500 },
    }));
    await expect(t.run()).rejects.toThrow('版本发生变化');
    expect(t.execute).toHaveBeenCalledTimes(1);
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({
      model: 'fixture', completed: false, pendingUsage: false,
      requestUsage: [response.usage, { inputTokens: 71, outputTokens: 500, unexpectedModel: 'changed' }],
    }));
  });
  it('lets a failed first install recover from a missing checkout without exposing host errors', async () => {
    const t = fixture();
    const session = t.host.harness(t.controller.signal)!;
    t.host.harness = () => ({ ...session, description: { ...session.description, tools: [
      { name: 'kernel_checkout', description: '', parameters: { type: 'object' } },
    ] } });
    const checkout = { ...response, toolCalls: [{ id: 'a', name: 'kernel_checkout', args: {} }] };
    t.complete.mockResolvedValueOnce(checkout).mockResolvedValueOnce({ ...response, toolCalls: [] });
    t.execute.mockRejectedValueOnce(new Error('Error: Active sandbox module not found'));
    await t.run();
    expect(JSON.stringify(t.complete.mock.calls.at(1))).toContain('不能 checkout');
    t.complete.mockResolvedValueOnce(checkout);
    t.execute.mockRejectedValueOnce(new Error('unknown'));
    await expect(t.run()).rejects.toThrow('unknown');
    expect(t.complete).toHaveBeenCalledTimes(3);
  });
  it('journals intent and metered usage separately and blocks dispatch on storage failure', async () => {
    const t = fixture();
    const save = vi.fn();
    t.host.checkpoint = save;
    t.complete.mockResolvedValueOnce({ ...response, toolCalls: [] });
    await t.run();
    expect(save.mock.invocationCallOrder[0]).toBeLessThan(t.complete.mock.invocationCallOrder[0]!);
    expect(save.mock.calls.map(([row]) => [row.requests, row.pendingUsage, row.outputTokens]))
      .toEqual([[1, true, 0], [1, false, 8]]);
    expect(save.mock.calls[0][0].requestUsage).toEqual([]);
    expect(save.mock.calls[1][0].requestUsage).toEqual([response.usage]);
    save.mockImplementation(() => { throw new Error('quota'); });
    await expect(t.run()).rejects.toThrow('quota');
    expect(t.complete).toHaveBeenCalledTimes(1);
    expect(t.record).toHaveBeenLastCalledWith(expect.objectContaining({ requests: 0, pendingUsage: false }));
  });
  it('never forwards a key pasted in a goal, including during planning', async () => {
    const t = fixture();
    await expect(runSeedTurn(t.host, 'ak-' + 'x'.repeat(28), budget, t.controller.signal)).rejects.toThrow('凭据');
    expect(t.complete).not.toHaveBeenCalled();
  });
  it('stops before any traffic when a provider is absent', async () => {
    const t = fixture();
    t.host.harness = () => undefined;
    await expect(t.run()).rejects.toThrow('工具链');
    t.host.completion = () => undefined;
    await expect(t.run()).rejects.toThrow('授权');
    expect(t.complete).not.toHaveBeenCalled();
  });
  it('reserves input before dispatch and rejects exhausted cumulative budgets', async () => {
    const t = fixture();
    await expect(t.run({ ...budget, tokens: 1 })).rejects.toThrow('预算');
    expect(t.complete).not.toHaveBeenCalled();
    await expect(t.run({ ...budget, requests: 1 })).rejects.toThrow('预算');
    expect(t.complete).toHaveBeenCalledTimes(1);
    expect(t.finish).toHaveBeenCalledWith(false);
  });
  it('rejects duplicate or over-budget batches before the first tool', async () => {
    const t = fixture();
    t.complete.mockResolvedValue({ ...response, toolCalls: [...response.toolCalls, ...response.toolCalls] });
    await expect(t.run()).rejects.toThrow('重复');
    await expect(t.run({ ...budget, tools: 1 })).rejects.toThrow('预算');
    expect(t.execute).not.toHaveBeenCalled();
  });
  it('does not resume a cancelled tool result or commit a pending replacement', async () => {
    const t = fixture();
    t.execute.mockImplementation(async () => { t.controller.abort(); return { ok: true }; });
    await expect(t.run()).rejects.toThrow();
    expect(t.finish).toHaveBeenCalledWith(false);
    expect(t.complete).toHaveBeenCalledTimes(1);
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({ completed: false, tools: ['kernel_inspect'] }));
  });
  it('closes the failed generation before recovery and records the fallback', async () => {
    const t = fixture();
    const harness = t.host.harness;
    t.host.harness = signal => ({
      ...harness(signal)!,
      onSwitched(listener) {
        t.execute.mockImplementation(async () => {
          listener({ kind: 'first-call-failed', hash: 'fixture', version: 'v1', error: 'failed' });
          throw new Error('failed');
        });
        return () => {};
      },
    });
    t.host.recoverFirstCall = async () => {
      expect(t.finish).toHaveBeenCalledWith(false);
      return 'factory';
    };
    await expect(t.run()).rejects.toThrow('failed');
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({ completed: false, recovery: 'factory' }));
  });
  it('records missing usage and never retries an indeterminate call', async () => {
    const t = fixture();
    t.complete.mockRejectedValue(new Error('disconnect'));
    await expect(t.run()).rejects.toThrow('disconnect');
    expect(t.complete).toHaveBeenCalledTimes(1);
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({ pendingUsage: true, completed: false }));
  });
});

describe('deferred specification review', () => {
  const agent = { version: 'v1', hash: 'fixture' };
  const proposal = { agent, model: 'fixture', goal: 'test', plan: { id: 'example', steps: [{ node: 'status', label: 'ok' }] } };
  const prior = { agent, model: 'fixture', requests: 1, inputTokens: 99, outputTokens: 22, pendingUsage: false,
    completed: true, tools: [] };
  const resume = (changes = {}) => ({ model: 'fixture', document: JSON.stringify({ proposal, receipts: [{ ...prior, ...changes }] }) });
  it.each(['pending', 'failed', 'mixed', 'forged', 'extra'])('checks the post-install boundary for %s', async mode => {
    const t = fixture();
    const harness = t.host.harness;
    let switched = () => {};
    t.host.harness = signal => {
      const session = harness(signal)!;
      return {
        ...session,
        onSwitched(listener) {
          switched = () => listener({ kind: 'switched', version: 'v2', hash: 'new' });
          return () => {};
        },
        async finish(success) {
          await session.finish(success);
          if (success && mode === 'pending') switched();
        },
        description: { ...session.description, tools: [
          ...session.description.tools, { name: 'kernel_install', description: '', parameters: { type: 'object' } },
        ] },
      };
    };
    const doc = JSON.parse(resume().document);
    doc.proposal.plan = { id: 'agent.suite', steps: ['contract', 'source', 'stage', 'deny', 'restore']
      .map(node => ({ node, label: 'pass' })) };
    t.host.resumed = { model: 'fixture', document: JSON.stringify(doc) };
    t.host.confirmPlan = () => 'approved';
    const install = { id:'install', name:'kernel_install', args:{} };
    t.complete.mockResolvedValueOnce({ ...response, toolCalls: mode === 'mixed' ? [install, ...response.toolCalls] : [install] })
      .mockResolvedValueOnce(mode === 'extra' ? response : { ...response, text:'done', toolCalls:[] });
    t.execute.mockResolvedValueOnce(mode === 'failed' ? {ok:false} : {ok:true, ...{id:'agent.suite', pending:'turn-end'}});
    const run = t.run({ ...budget, requests: 6 });
    const completed = mode === 'pending' || mode === 'failed';
    if (completed) await expect(run).resolves.toBe('done');
    else await expect(run).rejects.toThrow();
    expect(t.execute).toHaveBeenCalledTimes(mode === 'mixed' ? 0 : 1);
    if (mode !== 'mixed') {
      const next = t.complete.mock.calls[1][0];
      if (mode === 'failed') expect(next.tools.length).toBeGreaterThan(0);
      else expect(next.tools).toEqual([]);
    }
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({ completed, pendingUsage:false }));
  });

  it.each(['turn','grant'])('reserves a real final response at the %s limit without opening an unusable approval', async limit => {
    for (const finish of [true, false]) {
      const t = fixture();
      const harness = t.host.harness;
      t.host.harness = signal => {
        const session = harness(signal)!;
        return { ...session, description: { ...session.description, tools: [
          ...session.description.tools, { name: 'kernel_install', description: '', parameters: { type: 'object' } },
        ] } };
      };
      const doc = JSON.parse(resume().document);
      doc.proposal.plan = { id: 'agent.suite', steps: ['contract', 'source', 'stage', 'deny', 'restore']
        .map(node => ({ node, label: 'pass' })) };
      t.host.resumed = { model: 'fixture', document: JSON.stringify(doc) };
      t.host.confirmPlan = () => 'approved';
      t.complete.mockResolvedValueOnce(response).mockResolvedValueOnce(finish
        ? { ...response, text: 'done', toolCalls: [] }
        : { ...response, toolCalls: [{ id: 'b', name: 'kernel_install', args: {} }] });
      if (limit === 'grant') t.host.requestCapacity = () => 2 - t.complete.mock.calls.length;
      const result = t.run(limit === 'grant' ? {...budget,requests:12} : budget);
      if (finish) await expect(result).resolves.toBe('done');
      else await expect(result).rejects.toThrow('已达到生成预算');
      expect(t.execute).toHaveBeenCalledTimes(1);
      expect(t.complete.mock.calls.map(([req]) => req.messages[0].text)).toEqual([
        expect.stringContaining('剩余 2 次'), expect.stringContaining('剩余 1 次'),
      ]);
      expect(t.complete.mock.calls[0][0].tools.map(tool => tool.name)).toContain('kernel_install');
      expect(t.complete.mock.calls[1][0].tools).toEqual([]);
      expect(t.finish).toHaveBeenCalledWith(finish);
      expect(t.record).toHaveBeenCalledWith(expect.objectContaining({ requests: 3, completed: finish }));
    }
  });
  it('charges planning once and requires review before the first implementation request', async () => {
    const t = fixture();
    t.host.resumed = resume();
    t.host.confirmPlan = vi.fn(() => { expect(t.complete).not.toHaveBeenCalled(); return 'approved'; });
    t.complete.mockResolvedValue({ ...response, text: 'done', toolCalls: [] });
    await expect(t.run()).resolves.toBe('done');
    expect(t.host.confirmPlan).toHaveBeenCalledOnce();
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({ requests: 2, inputTokens: 169, outputTokens: 30 }));
  });
  it('charges elapsed planning time before approval and preserves its original turn in the meter', async () => {
    const t = fixture();
    const timing = { turnId: '70d8d227-e0ee-46d4-a253-fbb441d37451', startedAt: 1000, elapsedMs: 1200 };
    t.host.confirmPlan = vi.fn(() => 'implement');
    t.complete.mockResolvedValue({ ...response, toolCalls: [], text: 'done' });
    for (const invalid of [{ elapsedMs: 3000 }, { elapsedMs: -1 }, { turnId: 'secret' }, { startedAt: Date.now()+10000 }]) {
      t.host.resumed = resume({ ...timing, ...invalid });
      await expect(t.run()).rejects.toThrow();
    }
    expect(t.host.confirmPlan).not.toHaveBeenCalled();
    expect(t.complete).not.toHaveBeenCalled();
    t.host.resumed = resume(timing);
    await t.run();
    expect(t.complete.mock.calls[0][0].timeoutMs).toBeLessThanOrEqual(1800);
    const saved = t.record.mock.calls.at(-1)![0];
    expect(saved.planningUsage).toEqual({ inputTokens: 99, outputTokens: 22, ...timing,
      proposalDigest: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(saved.turnId).not.toBe(timing.turnId);
    expect(saved.requestUsage[0]).toEqual({ inputTokens: 99, outputTokens: 22 });
  });
  it('checks an exported plan against the original goal, steps, and generating turn', async () => {
    const t = fixture();
    t.host.deferPlan = vi.fn();
    t.complete.mockResolvedValue({ ...response, toolCalls: [], text: JSON.stringify(proposal.plan) });
    // The exported plan predates the later review. Keep the rounded-up
    // monotonic duration distinct from two Date.now() calls in one tick.
    const earlier = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 1000);
    try { await t.run(); } finally { earlier.mockRestore(); }
    const planning = t.record.mock.calls[0][0];
    expect(planning.proposalDigest).toMatch(/^[0-9a-f]{64}$/);
    delete t.host.deferPlan;
    t.host.confirmPlan = vi.fn(() => 'implement');
    t.complete.mockResolvedValue({ ...response, toolCalls: [], text: 'done' });
    const imported = (goal: string, label: string) => ({ model:'fixture', document:JSON.stringify({
      proposal:{ ...proposal, goal, plan:{ ...proposal.plan, steps:[{ node:'status', label }] } }, receipts:[planning],
    }) });
    for (const [goal, label] of [['changed','ok'], ['test','changed']]) {
      t.host.resumed = imported(goal, label);
      await expect(runSeedTurn(t.host, goal, budget, t.controller.signal)).rejects.toThrow('规划内容');
      expect(t.record.mock.calls.at(-1)![0].requests).toBe(0);
    }
    expect(t.host.confirmPlan).not.toHaveBeenCalled();
    t.host.resumed = imported('test', 'ok');
    await t.run();
    expect(t.record.mock.calls.at(-1)![0].planningUsage.proposalDigest).toBe(planning.proposalDigest);
  });
  it.each([{planningUsage:{inputTokens:1, outputTokens:1}}, {switchResult:'switched'}, {recovery:'factory'}])(
    'rejects implementation state in a planning receipt %j', async extra => {
      const t = fixture();
      t.host.confirmPlan = vi.fn(() => 'approved');
      t.host.resumed = resume(extra);
      await expect(t.run()).rejects.toThrow('规格、工具链、模型或用量记录不匹配');
      expect(t.host.confirmPlan).not.toHaveBeenCalled();
      expect(t.complete).not.toHaveBeenCalled();
    });
  it('projects only the settled planning sample and rejects a conflicting one before accounting', async () => {
    const t = fixture();
    const sample = { inputTokens:99, outputTokens:22, responseDigest:'f'.repeat(64) };
    t.host.confirmPlan = vi.fn(() => 'approved');
    for (const requestUsage of [[], [sample,sample], [{...sample, inputTokens:0}], [{...sample,responseDigest:'raw-id'}],
      [{...sample,unexpectedModel:'other'}]]) {
      t.host.resumed = resume({requestUsage});
      await expect(t.run()).rejects.toThrow('规划请求用量不匹配');
      expect(t.record).toHaveBeenLastCalledWith(expect.objectContaining({requests:0,requestUsage:[]}));
    }
    expect(t.host.confirmPlan).not.toHaveBeenCalled();
    expect(t.complete).not.toHaveBeenCalled();
    t.host.resumed = resume({requestUsage:[{...sample, extra:'untrusted'}]});
    t.complete.mockResolvedValue({...response, toolCalls:[], text:'done'});
    await t.run();
    expect(t.record).toHaveBeenLastCalledWith(expect.objectContaining({requests:2,requestUsage:[sample,response.usage]}));
  });
  it('never sends after a cancellation or if the receipt, model or budget is inconsistent', async () => {
    const t = fixture();
    t.host.confirmPlan = vi.fn(() => { throw new Error('cancelled'); });
    for (const changes of [{ model: 'new' }, { agent: { ...agent, hash: 'new' } }, { pendingUsage: true },
      { outputLimitAtRequest: 1 }, { forbiddenToolAtRequest: 1 }, { inputTokens: -1 }, { outputTokens: 8192 }, { requests: 0 }, { tools: ['kernel_install'] }]) {
      t.host.resumed = resume(changes);
      await expect(t.run()).rejects.toThrow();
    }
    expect(t.host.confirmPlan).not.toHaveBeenCalled();
    t.host.resumed = resume();
    await expect(t.run()).rejects.toThrow('cancelled');
    expect(t.complete).not.toHaveBeenCalled();
    expect(t.execute).not.toHaveBeenCalled();
  });
});

it('distinguishes ordinary labels from an explicit, bounded private replay', async () => {
  const { parseSpecification } = await import('./evaluation');
  const steps = [{ node: 'list', action: 'press' }, { node: 'ids', label: '41、42' }, { node: 'open', action: 'press' }, { node: 'body', label: 'Read only' }];
  const plan = { id: 'local.reader', steps };
  expect(parseSpecification(JSON.stringify(plan)).profile).toBeUndefined();
  expect(parseSpecification(JSON.stringify({ ...plan, profile: 'imap.inbox.v1' })).profile).toBe('imap.inbox.v1');
  for (const bad of [steps.filter(s => s.node !== 'ids'), [steps[1], steps[0], ...steps.slice(2)]]) {
    expect(() => parseSpecification(JSON.stringify({ ...plan, profile: 'imap.inbox.v1', steps: bad }))).toThrow(/编号/);
  }
  for (const invalid of [{ value: '41' }, { action: 'open' }]) {
    const bad = [{ ...steps[0], ...invalid }, ...steps.slice(1)];
    expect(() => parseSpecification(JSON.stringify({ ...plan, profile: 'imap.inbox.v1', steps: bad }))).toThrow();
  }
  expect(() => parseSpecification(JSON.stringify({ ...plan, profile: 'other' }))).toThrow();
  expect(() => parseSpecification(JSON.stringify({ ...plan, profile: 'imap.inbox.v1', steps: steps.slice(1) }))).toThrow();
});
