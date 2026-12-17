// SPDX-License-Identifier: Apache-2.0
import type { ExecutionJob } from '@tano.page/protocol/execution';

export type ExecutionAutpActionRisk = 'safe' | 'confirm';

export interface ExecutionAutpNode {
  readonly id: string;
  readonly role: 'panel' | 'list' | 'item' | 'button' | 'checkbox';
  readonly label: string;
  readonly state?: Record<string, string | number | boolean>;
  readonly action?: {
    readonly id: string;
    readonly risk: ExecutionAutpActionRisk;
    readonly agentAllowed: boolean;
  };
  readonly children?: readonly ExecutionAutpNode[];
}

/**
 * Projects execution jobs into AUTP-aligned semantic nodes (ADR 0004 E7).
 * Approval confirmation actions are always marked `risk: 'confirm'` and
 * `agentAllowed: false` so agents cannot self-approve execution requests.
 */
export function buildExecutionAutpNodes(jobs: readonly ExecutionJob[]): ExecutionAutpNode {
  return {
    id: 'execution.panel',
    role: 'panel',
    label: '执行任务',
    state: {
      totalJobs: jobs.length,
      runningJobs: jobs.filter((j) => j.state === 'running' || j.state === 'queued').length,
      pendingApprovals: jobs.filter((j) => j.state === 'pending_approval').length,
    },
    children: jobs.map((job): ExecutionAutpNode => {
      const children: ExecutionAutpNode[] = [];
      if (job.state === 'pending_approval') {
        children.push(
          {
            id: `execution.job.${job.jobId}.approve`,
            role: 'button',
            label: `批准执行 (${job.riskLevel})`,
            action: {
              id: 'execution.approve',
              risk: 'confirm',
              agentAllowed: false,
            },
          },
          {
            id: `execution.job.${job.jobId}.reject`,
            role: 'button',
            label: '拒绝执行',
            action: {
              id: 'execution.reject',
              risk: 'safe',
              agentAllowed: true,
            },
          },
        );
      } else if (job.state === 'running' || job.state === 'queued') {
        children.push({
          id: `execution.job.${job.jobId}.cancel`,
          role: 'button',
          label: '取消任务',
          action: {
            id: 'execution.cancel',
            risk: 'safe',
            agentAllowed: job.request.requestedBy === 'agent',
          },
        });
      }
      if (job.receipt?.artifacts.length) {
        children.push({
          id: `execution.job.${job.jobId}.artifacts`,
          role: 'list',
          label: '输出产物',
          children: job.receipt.artifacts.map((artifact) => ({
            id: `execution.job.${job.jobId}.artifact.${artifact.relativePath}`,
            role: 'checkbox',
            label: artifact.relativePath,
            state: {
              bytes: artifact.bytes,
              previewKind: artifact.previewKind,
              oversized: Boolean(artifact.oversized),
            },
          })),
        });
      }
      return {
        id: `execution.job.${job.jobId}`,
        role: 'item',
        label: `${job.request.command} ${job.request.args.join(' ')}`.trim(),
        state: {
          jobId: job.jobId,
          status: job.state,
          riskLevel: job.riskLevel,
          backendId: job.request.backendId,
          requestedBy: job.request.requestedBy,
        },
        children,
      };
    }),
  };
}
