// SPDX-License-Identifier: Apache-2.0
import {
  isTerminalExecutionState,
  type ExecutionInputRef,
  type ExecutionJobRequest,
  type ExecutionNetworkPolicy,
  type ExecutionWorkspaceAccess,
} from '@tano.page/protocol/execution';
import type { ExecutionController } from './controller';
import type { AdoptArtifactsResult, createExecutionArtifactBridge } from './proposal-bridge';

export const EXECUTION_AGENT_TOOL_NAMES = [
  'exec.backends',
  'exec.submit',
  'exec.status',
  'exec.logs',
  'exec.cancel',
  'exec.propose_artifacts',
] as const;

export type ExecutionAgentToolName = (typeof EXECUTION_AGENT_TOOL_NAMES)[number];

export interface ExecutionAgentToolSchema {
  readonly name: ExecutionAgentToolName;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

export interface ExecutionAgentToolsOptions {
  readonly controller: ExecutionController;
  readonly artifacts: ReturnType<typeof createExecutionArtifactBridge>;
  readonly agentId?: string;
  readonly isWorkspaceTrusted: () => boolean;
  /** Maximum time `exec.submit` waits inline for an auto-approved job before returning an async handle (default 15s). */
  readonly inlineWaitMs?: number;
  readonly defaultLogMaxBytes?: number;
  readonly hardLogMaxBytes?: number;
}

const DEFAULT_INLINE_WAIT_MS = 15_000;
const DEFAULT_LOG_MAX_BYTES = 16 * 1024;
const HARD_LOG_MAX_BYTES = 64 * 1024;

export const executionAgentToolSchemas: readonly ExecutionAgentToolSchema[] = [
  {
    name: 'exec.backends',
    description: '列出当前可用的执行后端及其能力（容器/进程/SSH/云端、GPU、网络策略）。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'exec.submit',
    description:
      '提交结构化执行任务。命中审批门槛时返回 pending_approval 等待人工确认；耗时超过阈值时返回异步 jobId 句柄不阻塞对话。',
    parameters: {
      type: 'object',
      required: ['backendId', 'command'],
      properties: {
        backendId: { type: 'string' },
        runtimeName: { type: 'string' },
        command: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } },
        workdir: { type: 'string' },
        inputs: { type: 'array', items: { type: 'object' } },
        workspaceAccess: { type: 'string', enum: ['none', 'read-only-snapshot', 'read-only-mount', 'direct-write'] },
        readOnlyIntent: { type: 'boolean' },
        timeoutMs: { type: 'number' },
        networkPolicy: { type: 'string', enum: ['none', 'restricted', 'full'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'exec.status',
    description: '查询指定执行任务的状态与回执摘要（含产物清单与退出码）。',
    parameters: {
      type: 'object',
      required: ['jobId'],
      properties: { jobId: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'exec.logs',
    description: '按 jobId 和 cursor 增量读取执行日志，受字节上限保护以防止上下文溢出。',
    parameters: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string' },
        afterCursor: { type: 'number' },
        maxBytes: { type: 'number' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'exec.cancel',
    description: '中止运行中或待审批的执行任务。',
    parameters: {
      type: 'object',
      required: ['jobId'],
      properties: {
        jobId: { type: 'string' },
        reason: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'exec.propose_artifacts',
    description: '将执行产物转为标准审阅提案并经条件写入落盘，可选记录 ExecutionRun 对象来源。',
    parameters: {
      type: 'object',
      required: ['jobId', 'selectedPaths'],
      properties: {
        jobId: { type: 'string' },
        selectedPaths: { type: 'array', items: { type: 'string' } },
        expectedHashes: { type: 'object' },
        recordProvenance: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
];

/**
 * ADR 0004 X4 / E6: Minimal orthogonal Agent/MCP toolset for `tano.execution`.
 */
export function createExecutionAgentTools(options: ExecutionAgentToolsOptions) {
  const inlineWaitMs = options.inlineWaitMs ?? DEFAULT_INLINE_WAIT_MS;
  const defaultLogMaxBytes = options.defaultLogMaxBytes ?? DEFAULT_LOG_MAX_BYTES;
  const hardLogMaxBytes = options.hardLogMaxBytes ?? HARD_LOG_MAX_BYTES;
  const agentId = options.agentId ?? 'assistant';

  async function waitBrieflyForCompletion(jobId: string) {
    const deadline = Date.now() + inlineWaitMs;
    while (Date.now() < deadline) {
      const current = await options.controller.refresh(jobId);
      if (isTerminalExecutionState(current.state)) {
        return { job: current, asyncHandle: false };
      }
      await new Promise((r) => setTimeout(r, Math.min(25, Math.max(5, deadline - Date.now()))));
    }
    const latest = await options.controller.refresh(jobId);
    return { job: latest, asyncHandle: !isTerminalExecutionState(latest.state) };
  }

  return {
    schemas: executionAgentToolSchemas,

    async executeTool(
      name: ExecutionAgentToolName,
      rawArgs: Readonly<Record<string, unknown>> = {},
    ): Promise<unknown> {
      switch (name) {
        case 'exec.backends': {
          return { backends: options.controller.listBackends() };
        }

        case 'exec.submit': {
          const backendId = String(rawArgs.backendId ?? '');
          const descriptor = options.controller.listBackends().find((b) => b.id === backendId);
          if (!descriptor) {
            throw new Error(`Unknown execution backend: ${backendId}`);
          }
          const request: ExecutionJobRequest = {
            backendId,
            backendKind: descriptor.kind,
            ...(typeof rawArgs.runtimeName === 'string' ? { runtimeName: rawArgs.runtimeName } : {}),
            command: String(rawArgs.command ?? ''),
            args: Array.isArray(rawArgs.args) ? rawArgs.args.map(String) : [],
            ...(typeof rawArgs.workdir === 'string' ? { workdir: rawArgs.workdir } : {}),
            inputs: Array.isArray(rawArgs.inputs) ? (rawArgs.inputs as ExecutionInputRef[]) : [],
            workspaceAccess: (rawArgs.workspaceAccess as ExecutionWorkspaceAccess) ?? 'read-only-mount',
            readOnlyIntent: rawArgs.readOnlyIntent === true,
            limits: {
              timeoutMs: typeof rawArgs.timeoutMs === 'number' ? rawArgs.timeoutMs : 60_000,
              maxMemoryMb: 1024,
              maxCpuCores: 2,
              networkPolicy: (rawArgs.networkPolicy as ExecutionNetworkPolicy) ?? 'none',
              maxArtifactBytes: 25 * 1024 * 1024,
              maxLogBytes: 256 * 1024,
            },
            workspaceTrusted: options.isWorkspaceTrusted(),
            requestedBy: 'agent',
            agentId,
          };

          const job = await options.controller.submit(request);
          if (job.state === 'pending_approval') {
            return {
              jobId: job.jobId,
              state: job.state,
              riskLevel: job.riskLevel,
              approvalPolicy: job.approvalPolicy,
              awaitingHumanApproval: true,
            };
          }
          const waited = await waitBrieflyForCompletion(job.jobId);
          return {
            jobId: waited.job.jobId,
            state: waited.job.state,
            riskLevel: waited.job.riskLevel,
            asyncHandle: waited.asyncHandle,
            ...(waited.job.receipt ? { receipt: waited.job.receipt } : {}),
          };
        }

        case 'exec.status': {
          const jobId = String(rawArgs.jobId ?? '');
          const job = await options.controller.refresh(jobId);
          return {
            jobId: job.jobId,
            state: job.state,
            riskLevel: job.riskLevel,
            cursor: job.cursor,
            ...(job.receipt ? { receipt: job.receipt } : {}),
          };
        }

        case 'exec.logs': {
          const jobId = String(rawArgs.jobId ?? '');
          const afterCursor = typeof rawArgs.afterCursor === 'number' ? rawArgs.afterCursor : 0;
          const requestedMax = typeof rawArgs.maxBytes === 'number' ? rawArgs.maxBytes : defaultLogMaxBytes;
          const clampedMax = Math.max(256, Math.min(requestedMax, hardLogMaxBytes));
          return options.controller.logs(jobId, afterCursor, clampedMax);
        }

        case 'exec.cancel': {
          const jobId = String(rawArgs.jobId ?? '');
          const reason = typeof rawArgs.reason === 'string' ? rawArgs.reason : 'Cancelled by agent';
          const existing = options.controller.getJob(jobId);
          if (!existing) throw new Error(`Unknown execution job: ${jobId}`);
          if (existing.request.requestedBy !== 'agent') {
            throw new Error('Agent cannot cancel a human-initiated execution job');
          }
          const cancelled = await options.controller.cancel(jobId, reason);
          return { jobId: cancelled.jobId, state: cancelled.state };
        }

        case 'exec.propose_artifacts': {
          const jobId = String(rawArgs.jobId ?? '');
          const job = await options.controller.refresh(jobId);
          if (!job.receipt) {
            throw new Error(`Job ${jobId} has no receipt yet (state: ${job.state})`);
          }
          const selectedPaths = Array.isArray(rawArgs.selectedPaths)
            ? rawArgs.selectedPaths.map(String)
            : [];
          const expectedHashes =
            rawArgs.expectedHashes && typeof rawArgs.expectedHashes === 'object'
              ? (rawArgs.expectedHashes as Record<string, string | undefined>)
              : undefined;
          const recordProvenance = rawArgs.recordProvenance === true;
          const result: AdoptArtifactsResult = await options.artifacts.adopt({
            receipt: job.receipt,
            selectedPaths,
            expectedHashes,
            recordProvenance,
            readArtifactBytes: (relPath) => options.controller.readArtifact(jobId, relPath),
          });
          return result;
        }
      }
    },
  };
}
