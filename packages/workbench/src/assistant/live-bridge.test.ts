// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { AssistantProposal } from '@tano/protocol';
import { dispatchLiveBridgeRequest, updateTrackedLiveProposalStatus } from './live-bridge';

function createDeps(overrides?: { readOnly?: boolean; safeMode?: boolean }) {
  const sampleProposal: AssistantProposal = {
    id: 'prop-ext-1',
    runId: 'live:req-1',
    workspaceId: 'ws-live',
    kind: 'extension',
    path: '工作台微调 · 全局个人设置',
    base: '',
    content: '{}',
    reason: '调整配色',
    status: 'ready',
  };

  const assistantExtension = {
    listTools: () => [
      { type: 'function' as const, function: { name: 'propose_workbench_overlay', description: '', parameters: {} } },
      { type: 'function' as const, function: { name: 'capture_workbench_snapshot', description: '', parameters: {} } },
    ],
    executeTool: vi.fn(async (name: string) => {
      if (name === 'propose_workbench_overlay') {
        return { kind: 'proposal' as const, proposal: { ...sampleProposal } };
      }
      if (name === 'capture_workbench_snapshot') {
        return {
          kind: 'result' as const,
          data: { granularity: 'workspace', imageAttached: true },
          attachments: [{ name: 'tano-workspace.png', mime: 'image/png', data: 'AAAA' }],
        };
      }
      return undefined;
    }),
  };

  const runtime = {
    native: true,
    mobile: false,
    overlay: { snapshot: { safeMode: Boolean(overrides?.safeMode) }, setSafeMode() {} },
    assistantExtension,
  } as unknown as Parameters<typeof dispatchLiveBridgeRequest>[1]['runtime'];

  const workspace = {
    workspace: { id: 'ws-live', path: '/ws', readOnly: Boolean(overrides?.readOnly) },
    active: { id: 'abc123', path: 'note.md' },
    installedPlugins: [],
    pluginRuntime: [],
    openFile: vi.fn(async () => {}),
    openPluginView: vi.fn(),
  } as unknown as Parameters<typeof dispatchLiveBridgeRequest>[1]['workspace'];

  return { runtime, workspace, assistantExtension };
}

describe('Workbench Unified Capability Bus (dispatchLiveBridgeRequest)', () => {
  it('enforces workspace match, read-only access boundaries, proposal tracking, and visual attachment relay', async () => {
    const deps = createDeps();

    // 1. live.status works
    const status = await dispatchLiveBridgeRequest(
      { requestId: 'r1', method: 'live.status', params: {}, workspaceId: 'ws-live', clientName: 'codex', access: 'read' },
      deps,
    );
    expect(status.ok).toBe(true);
    expect((status.data as { extensionTools: string[] }).extensionTools).toContain('capture_workbench_snapshot');

    // 2. workspace mismatch rejected
    const mismatch = await dispatchLiveBridgeRequest(
      { requestId: 'r2', method: 'visual.capture', params: { target: { granularity: 'workspace' } }, workspaceId: 'other-ws', clientName: 'codex', access: 'read' },
      deps,
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.code).toBe('workspace_mismatch');

    // 3. read-only access blocks overlay.propose
    const blocked = await dispatchLiveBridgeRequest(
      { requestId: 'r3', method: 'overlay.propose', params: { scope: 'user', patch: {}, reason: 'x' }, workspaceId: 'ws-live', clientName: 'codex', access: 'read' },
      deps,
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toContain('只读模式');

    // 4. review access stages overlay proposal and tracks status
    const proposed = await dispatchLiveBridgeRequest(
      { requestId: 'r4', method: 'overlay.propose', params: { scope: 'user', patch: {}, reason: 'x' }, workspaceId: 'ws-live', clientName: 'claude-code', access: 'review' },
      deps,
    );
    expect(proposed.ok).toBe(true);
    expect((proposed.data as { proposalId: string; status: string }).proposalId).toBe('prop-ext-1');
    expect((proposed.data as { status: string }).status).toBe('awaiting_review');

    updateTrackedLiveProposalStatus('prop-ext-1', 'applied');
    const tracked = await dispatchLiveBridgeRequest(
      { requestId: 'r5', method: 'live.proposal_status', params: { proposalId: 'prop-ext-1' }, workspaceId: 'ws-live', clientName: 'claude-code', access: 'read' },
      deps,
    );
    expect(tracked.ok).toBe(true);
    expect((tracked.data as { written: boolean }).written).toBe(true);

    // 5. visual.capture relays image attachment
    const cap = await dispatchLiveBridgeRequest(
      { requestId: 'r6', method: 'visual.capture', params: { target: { granularity: 'workspace' } }, workspaceId: 'ws-live', clientName: 'codex', access: 'read' },
      deps,
    );
    expect(cap.ok).toBe(true);
    expect(cap.attachments).toHaveLength(1);
    expect(cap.attachments?.[0]?.mime).toBe('image/png');
  });
});
