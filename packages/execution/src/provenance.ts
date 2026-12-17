// SPDX-License-Identifier: Apache-2.0
import type { ExecutionReceipt } from '@tano.page/protocol/execution';
import type { ExecutionProvenanceRecorder } from './proposal-bridge';

export interface ExecutionObjectsPort {
  createExecutionRunObject(input: {
    readonly title: string;
    readonly properties: Readonly<Record<string, unknown>>;
  }): Promise<{ readonly id: string }>;
  createRelation(input: {
    readonly fromId: string;
    readonly toId: string;
    readonly type: 'input_of' | 'produced_by';
    readonly label?: string;
  }): Promise<void>;
}

/**
 * ADR 0004 X4 / E5 / Q4: Bridges adopted execution artifacts to `tano.objects`
 * (or standalone object storage) by creating an `ExecutionRun` object and
 * linking input documents and output artifacts for full provenance.
 */
export function createExecutionObjectRecorder(
  port: ExecutionObjectsPort,
): ExecutionProvenanceRecorder {
  return {
    async recordRun({ receipt, adoptedPaths }) {
      const cmdSummary = `${receipt.command} ${receipt.args.join(' ')}`.trim();
      const created = await port.createExecutionRunObject({
        title: `ExecutionRun: ${cmdSummary}`,
        properties: {
          objectKind: 'ExecutionRun',
          jobId: receipt.jobId,
          backendId: receipt.backendId,
          backendKind: receipt.backendKind,
          command: receipt.command,
          args: [...receipt.args],
          exitCode: receipt.exitCode,
          startedAt: receipt.startedAt,
          finishedAt: receipt.finishedAt,
          runtimeDigest: receipt.runtimeDigest ?? null,
          inputs: receipt.inputs.map((i) => ({
            fileId: i.fileId,
            path: i.path,
            baseHash: i.baseHash,
          })),
          inputHashDrifted: receipt.inputHashDrifted ? [...receipt.inputHashDrifted] : [],
          adoptedArtifacts: [...adoptedPaths],
          usage: receipt.usage,
        },
      });

      for (const input of receipt.inputs) {
        await port.createRelation({
          fromId: input.fileId,
          toId: created.id,
          type: 'input_of',
          label: input.path,
        });
      }
      for (const outputPath of adoptedPaths) {
        await port.createRelation({
          fromId: created.id,
          toId: outputPath,
          type: 'produced_by',
          label: outputPath,
        });
      }

      return { objectId: created.id };
    },
  };
}

export function formatReceiptMarkdownCitation(
  receipt: ExecutionReceipt,
  provenanceObjectId?: string,
): string {
  const artifacts = receipt.artifacts.map((a) => `\`${a.relativePath}\``).join(', ') || '无';
  const ref = provenanceObjectId ? ` · 来源对象 \`${provenanceObjectId}\`` : '';
  return `> 执行记录 \`${receipt.jobId}\`（\`${receipt.backendId}\`，exit=${receipt.exitCode ?? 'null'}，产物：${artifacts}${ref}）`;
}
