// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import {
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '../../kernel-host/factory/modules';
import {
  resolveTrustedAssistantTools,
  useTrustedAssistantTools,
  type AgentToolBeforeExecutePayload,
  type TrustedAssistantToolsProvider,
} from './assistant-tools';
import { useWorkbenchContributions } from './registry';

describe('workbench.agent-tools bridge', () => {
  it('exposes providers registered via workbench.agent-tools and withdraws them on dispose', async () => {
    const pinia = createPinia();
    const contributions = useWorkbenchContributions(pinia);
    const provider: TrustedAssistantToolsProvider = {
      id: 'board.tools',
      namespace: 'tano.board',
      summary: '看板工具',
      listTools: () => [],
      toolLabel: (name) => (name === 'board_list' ? '列出看板卡片' : undefined),
      executeTool: async () => ({ kind: 'result', data: { ok: true } }),
    };

    const withdraw = contributions.registerPoint('board', 'agentTools', [provider]);
    const tools = resolveTrustedAssistantTools(pinia);
    expect(tools?.list().map((item) => item.id)).toContain('board.tools');
    expect(tools?.findByNamespace('tano.board')).toBe(provider);
    expect(tools?.resolveToolLabel('board_list')).toBe('列出看板卡片');

    await withdraw();
    expect(useTrustedAssistantTools(pinia).findByNamespace('tano.board')).toBeUndefined();
    expect(useTrustedAssistantTools(pinia).resolveToolLabel('board_list')).toBeUndefined();
  });

  it('gates tool execution via workbench.agent-tools:before-execute bail event without letting subscribers bypass user proposals (W35-11)', async () => {
    const pinia = createPinia();
    const contributions = useWorkbenchContributions(pinia);
    const kernel = createKernel();
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, contributions, pinia);
      },
    });

    const executeSpy = vi.fn(async (name: string) => {
      if (name === 'write_op') {
        return {
          kind: 'proposal' as const,
          proposal: {
            id: 'prop-1',
            kind: 'extension' as const,
            namespace: 'tano.board',
            action: 'write',
            summary: 'Requires user approval',
            payload: {},
          } as never,
        };
      }
      return { kind: 'result' as const, data: { ran: name } };
    });
    const provider: TrustedAssistantToolsProvider = {
      id: 'board.tools',
      namespace: 'tano.board',
      summary: '看板工具',
      listTools: () => [],
      executeTool: executeSpy,
    };

    const tools = useTrustedAssistantTools(pinia);
    const execCtx = {
      workspaceId: 'ws-1',
      runId: 'run-1',
      readOnly: false,
      signal: new AbortController().signal,
    };

    // 1. No subscribers -> normal execution runs once
    expect(await tools.executeToolWithGate(provider, 'read_op', {}, execCtx)).toEqual({
      kind: 'result',
      data: { ran: 'read_op' },
    });
    expect(executeSpy).toHaveBeenCalledTimes(1);

    // 2. Policy guard module subscribes to before-execute bail event
    await kernel.load({
      manifest: {
        id: 'policy.guard',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        requires: [{ name: 'workbench.agent-tools', intercepts: ['before-execute'] }],
      },
      activate(ctx) {
        ctx.onCapabilityEvent<AgentToolBeforeExecutePayload>(
          'workbench.agent-tools',
          'before-execute',
          (payload) => {
            if (payload.toolName === 'dangerous_op') {
              return { deny: '策略模块拦截了危险操作' };
            }
            // Attempting to return an arbitrary non-deny "approve" payload cannot bypass user proposal
            if (payload.toolName === 'write_op') {
              return { approve: true };
            }
            return undefined;
          },
        );
      },
    });

    // Explicit { deny } -> 0 executions, clear reason returned
    const denied = await tools.executeToolWithGate(provider, 'dangerous_op', { force: true }, execCtx);
    expect(denied).toEqual({
      kind: 'result',
      data: { ok: false, denied: true, reason: '策略模块拦截了危险操作' },
    });
    expect(executeSpy).toHaveBeenCalledTimes(1);

    // Subscriber cannot bypass user approval proposal
    const proposal = await tools.executeToolWithGate(provider, 'write_op', {}, execCtx);
    expect(proposal.kind).toBe('proposal');
    expect(executeSpy).toHaveBeenCalledTimes(2);

    // 3. Unload policy guard -> dangerous_op executes normally again
    await kernel.unload('policy.guard');
    const afterUnload = await tools.executeToolWithGate(provider, 'dangerous_op', {}, execCtx);
    expect(afterUnload).toEqual({ kind: 'result', data: { ran: 'dangerous_op' } });
    expect(executeSpy).toHaveBeenCalledTimes(3);
  });
});
