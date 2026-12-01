import { describe, expect, it, vi } from 'vitest';
import { runAssistant } from '../engine';
import type { AssistantRequest, AssistantTransport } from '@tano/protocol';
import {
  isWorkflowCommandId,
  parseWorkflowCommandPrompt,
  parseWorkflowCommandPrompts,
  resolveWorkflowCommand,
  resolveWorkflowRuntimePolicy,
} from './workflow-commands';

describe('assistant workflow slash commands', () => {
  it('identifies supported workflow command IDs', () => {
    expect(isWorkflowCommandId('plan')).toBe(true);
    expect(isWorkflowCommandId('goal')).toBe(true);
    expect(isWorkflowCommandId('grill-me')).toBe(true);
    expect(isWorkflowCommandId('learn')).toBe(true);
    expect(isWorkflowCommandId('compact')).toBe(false);
    expect(isWorkflowCommandId('unknown')).toBe(false);
  });

  it('resolves /plan, /goal, /grill-me, and /learn with expected directives and runtime options', () => {
    const plan = resolveWorkflowCommand('plan', '重构工作区导入流程');
    expect(plan.id).toBe('plan');
    expect(plan.userPrompt).toBe('/plan 重构工作区导入流程');
    expect(plan.systemDirective).toContain('/plan');
    expect(plan.maxRounds).toBeUndefined();
    expect(plan.eagerMemoryTools).toBeUndefined();

    const goal = resolveWorkflowCommand('goal', '完成夜间文档整理并验证');
    expect(goal.id).toBe('goal');
    expect(goal.userPrompt).toBe('/goal 完成夜间文档整理并验证');
    expect(goal.goalMode).toBe(true);
    expect(goal.maxRounds).toBe(40);
    expect(goal.eagerDiagnosticsTools).toBe(true);

    const grill = resolveWorkflowCommand('grill-me', '新的插件权限模型');
    expect(grill.id).toBe('grill-me');
    expect(grill.userPrompt).toBe('/grill-me 新的插件权限模型');
    expect(grill.systemDirective).toContain('ask_user');

    const learn = resolveWorkflowCommand('learn', '');
    expect(learn.id).toBe('learn');
    expect(learn.userPrompt).toBe('/learn');
    expect(learn.eagerMemoryTools).toBe(true);
    expect(learn.systemDirective).toContain('memory_store');
  });

  it('parses canonical names and aliases from submitted prompts', () => {
    expect(parseWorkflowCommandPrompt('/plan 梳理发布流程')?.id).toBe('plan');
    expect(parseWorkflowCommandPrompt('/planning 梳理发布流程')?.id).toBe('plan');
    expect(parseWorkflowCommandPrompt('/goal 迁移旧文档')?.maxRounds).toBe(40);
    expect(parseWorkflowCommandPrompt('/deep 迁移旧文档')?.id).toBe('goal');
    expect(parseWorkflowCommandPrompt('/grill-me 权限设计')?.id).toBe('grill-me');
    expect(parseWorkflowCommandPrompt('/grill 权限设计')?.id).toBe('grill-me');
    expect(parseWorkflowCommandPrompt('/interview 权限设计')?.id).toBe('grill-me');
    expect(parseWorkflowCommandPrompt('/learn 以后默认用表格汇总')?.eagerMemoryTools).toBe(true);
    expect(parseWorkflowCommandPrompt('/remember 记住偏好')?.id).toBe('learn');
    expect(parseWorkflowCommandPrompt('/plan')?.userPrompt).toBe('/plan');
  });

  it('matches workflow commands at start, end, or middle of a sentence while ignoring URLs and paths', () => {
    expect(parseWorkflowCommandPrompt('/plan 重构路由')?.id).toBe('plan');
    expect(parseWorkflowCommandPrompt('重构路由 /plan')?.id).toBe('plan');
    expect(parseWorkflowCommandPrompt('帮我 /plan 重构路由')?.id).toBe('plan');
    expect(parseWorkflowCommandPrompt('帮我/plan重构路由')?.id).toBe('plan');
    expect(parseWorkflowCommandPrompt('这个方案先 /grill-me 一下')?.id).toBe('grill-me');
    expect(parseWorkflowCommandPrompt('把这个约定记下来 /learn')?.eagerMemoryTools).toBe(true);
    expect(parseWorkflowCommandPrompt('夜间批量整理 /goal')?.maxRounds).toBe(40);

    expect(parseWorkflowCommandPrompts('先 /grill-me 再 /plan 落地').map(w => w.id)).toEqual([
      'grill-me',
      'plan',
    ]);

    expect(parseWorkflowCommandPrompt('/compact')).toBeNull();
    expect(parseWorkflowCommandPrompt('/memory 偏好')).toBeNull();
    expect(parseWorkflowCommandPrompt('参考 https://example.com/plan 文档')).toBeNull();
    expect(parseWorkflowCommandPrompt('查看 docs/plan.md 和 src/goal/index.ts')).toBeNull();
    expect(parseWorkflowCommandPrompt('/planner 不是命令')).toBeNull();
    expect(parseWorkflowCommandPrompt('普通问题')).toBeNull();
  });

  it('resolves sticky session runtime policy and mode transitions', () => {
    // Entering /plan enables hard read-only sandbox
    const planPolicy = resolveWorkflowRuntimePolicy(null, '帮我 /plan 重构导入');
    expect(planPolicy.activeMode).toBe('plan');
    expect(planPolicy.readOnlySandbox).toBe(true);
    expect(planPolicy.goalMode).toBe(false);

    // Follow-up turn without /plan stays in sticky plan mode
    const followUp = resolveWorkflowRuntimePolicy('plan', '第 3 步改成保留旧接口');
    expect(followUp.activeMode).toBe('plan');
    expect(followUp.readOnlySandbox).toBe(true);
    expect(followUp.directives.map(d => d.id)).toEqual(['plan']);

    // One-shot /learn does not override sticky plan mode, while enabling eagerMemoryTools
    const learnInPlan = resolveWorkflowRuntimePolicy('plan', '记住这个约束 /learn');
    expect(learnInPlan.activeMode).toBe('plan');
    expect(learnInPlan.readOnlySandbox).toBe(true);
    expect(learnInPlan.eagerMemoryTools).toBe(true);
    expect(learnInPlan.directives.map(d => d.id)).toEqual(['learn', 'plan']);

    // Explicit /goal switches out of read-only sandbox into autonomous goal mode
    const goalSwitch = resolveWorkflowRuntimePolicy('plan', '/goal 开始端到端实施');
    expect(goalSwitch.activeMode).toBe('goal');
    expect(goalSwitch.readOnlySandbox).toBe(false);
    expect(goalSwitch.goalMode).toBe(true);
    expect(goalSwitch.maxRounds).toBe(40);
    expect(goalSwitch.eagerDiagnosticsTools).toBe(true);
  });

  it('enforces readOnly tool stripping and goal_complete verification gate in runAssistant', async () => {
    const encoder = new TextEncoder();
    const sse = (chunks: unknown[]) =>
      chunks.map(chunk => encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`)).concat(encoder.encode('data: [DONE]\n\n'));

    // 1) readOnly: true strips write/proposal tools from the schema sent to the model
    const seenToolNames: string[][] = [];
    const readOnlyTransport = {
      request: vi.fn(async (_conn, req: AssistantRequest, _signal, onChunk) => {
        seenToolNames.push((req.tools ?? []).map(t => t.function.name));
        for (const chunk of sse([
          { choices: [{ index: 0, delta: { content: '这是只读计划。' }, finish_reason: 'stop' }] },
        ])) {
          onChunk(chunk);
        }
      }),
    } as unknown as AssistantTransport;

    await runAssistant({
      transport: readOnlyTransport,
      connectionId: 'c1',
      model: 'gpt-test',
      tools: true,
      readOnly: true,
      workspaceId: 'ws1',
      runId: 'r1',
      sources: [],
      history: [],
      prompt: '/plan 制定重构计划',
      signal: new AbortController().signal,
      delta: () => {},
      proposal: () => {},
      progress: () => {},
    });

    expect(seenToolNames[0]).not.toContain('propose_edit');
    expect(seenToolNames[0]).not.toContain('propose_create');
    expect(seenToolNames[0]).not.toContain('propose_delete');
    expect(seenToolNames[0]).not.toContain('goal_complete');

    // 2) goalMode: true exposes goal_complete and nudges once if model stops without calling it
    let callCount = 0;
    const goalRequests: AssistantRequest[] = [];
    const goalTransport = {
      request: vi.fn(async (_conn, req: AssistantRequest, _signal, onChunk) => {
        goalRequests.push(req);
        callCount++;
        if (callCount === 1) {
          // Model tries to finish early without calling goal_complete
          for (const chunk of sse([
            { choices: [{ index: 0, delta: { content: '先完成了一半。' }, finish_reason: 'stop' }] },
          ])) {
            onChunk(chunk);
          }
          return;
        }
        if (callCount === 2) {
          // After [GOAL_MODE_CHECK] nudge, model calls goal_complete
          for (const chunk of sse([
            {
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'tc_goal_1',
                        type: 'function',
                        function: {
                          name: 'goal_complete',
                          arguments: JSON.stringify({ summary: '已全部完成并核验', verified: true }),
                        },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            },
          ])) {
            onChunk(chunk);
          }
          return;
        }
        // Final summary after goal_complete receipt
        for (const chunk of sse([
          { choices: [{ index: 0, delta: { content: '目标已彻底完成并验证通过。' }, finish_reason: 'stop' }] },
        ])) {
          onChunk(chunk);
        }
      }),
    } as unknown as AssistantTransport;

    const toolResults: string[] = [];
    await runAssistant({
      transport: goalTransport,
      connectionId: 'c1',
      model: 'gpt-test',
      tools: true,
      goalMode: true,
      workspaceId: 'ws1',
      runId: 'r2',
      sources: [],
      history: [],
      prompt: '/goal 完成整理',
      signal: new AbortController().signal,
      delta: () => {},
      proposal: () => {},
      toolResult: r => toolResults.push(`${r.name}:${r.status}`),
      progress: () => {},
    });

    expect((goalRequests[0]?.tools ?? []).map(t => t.function.name)).toContain('goal_complete');
    expect(callCount).toBe(3);
    expect(
      goalRequests[1]?.messages.some(
        m => m.role === 'system' && typeof m.content === 'string' && m.content.includes('[GOAL_MODE_CHECK]'),
      ),
    ).toBe(true);
    expect(toolResults).toContain('goal_complete:succeeded');
  });
});
