// SPDX-License-Identifier: Apache-2.0
import { createPinia } from 'pinia';
import { describe, expect, it } from 'vitest';
import { resolveTrustedAssistantTools, useTrustedAssistantTools, type TrustedAssistantToolsProvider } from './assistant-tools';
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
});
