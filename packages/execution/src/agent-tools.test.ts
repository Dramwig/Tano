// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import {
  createExecutionAgentTools,
  createExecutionArtifactBridge,
  createExecutionController,
  createExecutionObjectRecorder,
  createMockExecutionBackend,
  formatReceiptMarkdownCitation,
} from './index';

describe('ADR 0004 X4: Agent tools (exec.*) and ExecutionRun object provenance', () => {
  it('completes end-to-end agent workflow: discover -> submit -> human approve -> logs -> adopt + ExecutionRun provenance', async () => {
    const encoder = new TextEncoder();
    const backend = createMockExecutionBackend({
      id: 'docker-py',
      kind: 'local-container',
      async handler(ctx) {
        ctx.log('stdout', 'loaded data/sales.csv (100 rows)\n');
        ctx.addArtifact(
          {
            relativePath: 'reports/chart.svg',
            mimeType: 'image/svg+xml',
            bytes: 17,
            sha256: 'svg-sha',
            previewKind: 'image',
          },
          encoder.encode('<svg>chart</svg>'),
        );
        return { exitCode: 0 };
      },
    });

    const controller = createExecutionController({ platform: 'desktop' });
    controller.registerBackend(backend);

    const createdObjects: Array<{ id: string; title: string; properties: Readonly<Record<string, unknown>> }> = [];
    const createdRelations: Array<{ fromId: string; toId: string; type: string }> = [];

    const recorder = createExecutionObjectRecorder({
      async createExecutionRunObject(input) {
        const id = `run-obj-${createdObjects.length + 1}`;
        createdObjects.push({ id, ...input });
        return { id };
      },
      async createRelation(input) {
        createdRelations.push({ fromId: input.fromId, toId: input.toId, type: input.type });
      },
    });

    const writtenFiles = new Map<string, string>();
    const artifacts = createExecutionArtifactBridge({
      workspaceWriter: {
        async writeIfMatch(relativePath, bytes) {
          writtenFiles.set(relativePath, new TextDecoder().decode(bytes));
          return { status: 'written', newHash: 'hash-chart-1' };
        },
      },
      provenanceRecorder: recorder,
    });

    const tools = createExecutionAgentTools({
      controller,
      artifacts,
      isWorkspaceTrusted: () => true,
      inlineWaitMs: 50,
    });

    // 1. Discover backends
    const backendsRes = (await tools.executeTool('exec.backends')) as { backends: Array<{ id: string }> };
    expect(backendsRes.backends.map((b) => b.id)).toEqual(['docker-py']);

    // 2. Agent submits analysis script -> pauses at pending_approval
    const submitRes = (await tools.executeTool('exec.submit', {
      backendId: 'docker-py',
      command: 'python3',
      args: ['analyze.py'],
      inputs: [{ fileId: 'file-sales', path: 'data/sales.csv', baseHash: 'h-sales-1' }],
    })) as { jobId: string; state: string; awaitingHumanApproval: boolean };
    expect(submitRes.state).toBe('pending_approval');
    expect(submitRes.awaitingHumanApproval).toBe(true);

    // 3. Human approves
    await controller.approve(submitRes.jobId, 'human');
    await new Promise((r) => setTimeout(r, 25));

    // 4. Agent checks status & logs
    const statusRes = (await tools.executeTool('exec.status', { jobId: submitRes.jobId })) as {
      state: string;
      receipt?: { jobId: string; exitCode: number };
    };
    expect(statusRes.state).toBe('succeeded');
    expect(statusRes.receipt?.exitCode).toBe(0);

    const logsRes = (await tools.executeTool('exec.logs', {
      jobId: submitRes.jobId,
      afterCursor: 0,
      maxBytes: 1024,
    })) as { chunks: Array<{ text: string }> };
    expect(logsRes.chunks[0].text).toContain('loaded data/sales.csv');

    // 5. Agent proposes artifacts with provenance recording
    const proposeRes = (await tools.executeTool('exec.propose_artifacts', {
      jobId: submitRes.jobId,
      selectedPaths: ['reports/chart.svg'],
      recordProvenance: true,
    })) as { outcomes: Array<{ status: string; path: string }>; provenanceObjectId?: string };

    expect(proposeRes.outcomes).toEqual([{ status: 'written', path: 'reports/chart.svg', newHash: 'hash-chart-1' }]);
    expect(proposeRes.provenanceObjectId).toBe('run-obj-1');
    expect(writtenFiles.get('reports/chart.svg')).toBe('<svg>chart</svg>');
    expect(createdRelations).toEqual([
      { fromId: 'file-sales', toId: 'run-obj-1', type: 'input_of' },
      { fromId: 'run-obj-1', toId: 'reports/chart.svg', type: 'produced_by' },
    ]);

    const job = controller.getJob(submitRes.jobId)!;
    expect(formatReceiptMarkdownCitation(job.receipt!, proposeRes.provenanceObjectId)).toContain(
      'run-obj-1',
    );
  });

  it('returns an async handle without blocking when an auto-approved job exceeds inlineWaitMs, and prevents agent cancelling human jobs', async () => {
    const backend = createMockExecutionBackend({
      id: 'fast-ro',
      kind: 'local-container',
      async handler(ctx) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 150);
          ctx.signal.addEventListener('abort', () => {
            clearTimeout(t);
            resolve();
          });
        });
        return { exitCode: 0 };
      },
    });

    const controller = createExecutionController({
      platform: 'desktop',
      isReadOnlySessionAutoApproved: () => true,
    });
    controller.registerBackend(backend);

    const tools = createExecutionAgentTools({
      controller,
      artifacts: createExecutionArtifactBridge(),
      isWorkspaceTrusted: () => true,
      inlineWaitMs: 30,
    });

    const submitRes = (await tools.executeTool('exec.submit', {
      backendId: 'fast-ro',
      command: 'python3',
      args: ['probe.py'],
      readOnlyIntent: true,
      networkPolicy: 'none',
    })) as { jobId: string; state: string; asyncHandle: boolean };
    expect(submitRes.state).toBe('running');
    expect(submitRes.asyncHandle).toBe(true);

    // Agent can cancel its own job
    const cancelRes = (await tools.executeTool('exec.cancel', { jobId: submitRes.jobId })) as { state: string };
    expect(cancelRes.state).toBe('cancelled');

    // Human-initiated job cannot be cancelled by agent
    const humanJob = await controller.submit({
      backendId: 'fast-ro',
      backendKind: 'local-container',
      command: 'python3',
      args: ['human.py'],
      inputs: [],
      workspaceAccess: 'none',
      readOnlyIntent: true,
      limits: {
        timeoutMs: 5_000,
        maxMemoryMb: 256,
        maxCpuCores: 1,
        networkPolicy: 'none',
        maxArtifactBytes: 1024,
        maxLogBytes: 1024,
      },
      workspaceTrusted: true,
      requestedBy: 'human',
    });
    await expect(tools.executeTool('exec.cancel', { jobId: humanJob.jobId })).rejects.toThrow(
      /cannot cancel a human-initiated/,
    );
    await controller.cancel(humanJob.jobId, 'cleanup');
  });
});
