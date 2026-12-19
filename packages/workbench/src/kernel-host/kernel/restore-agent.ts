// SPDX-License-Identifier: Apache-2.0
import type { InstallResult } from '@tano.page/kernel';
import {
  presentTrustedDecision,
  type TrustedDecisionOptions,
} from '../trust-surface/decision-dialog';

export function createFactoryAgentRestore(
  restore: () => Promise<InstallResult>,
  report: (message: string, succeeded: boolean) => void,
  doc: Document = document,
  options?: TrustedDecisionOptions,
): () => void {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    void (async () => {
      try {
        const accepted = await presentTrustedDecision(
          doc,
          {
            title: '恢复出厂 Agent',
            ariaLabel: '恢复出厂 Agent',
            summary: '切回出厂 Agent 工具链？已保存的用户版本会保留。',
            rejectLabel: '取消',
            approveLabel: '确认恢复',
            kind: 'factory-restore',
            chromeTag: 'restore-agent',
          },
          undefined,
          options,
        );
        if (!accepted) return;
        const outcome = await restore();
        report(
          outcome.ok
            ? `已恢复出厂 Agent ${outcome.version}。`
            : `恢复出厂 Agent 失败：${outcome.error}`,
          outcome.ok,
        );
      } catch (error) {
        report(`恢复出厂 Agent 失败：${String(error)}`, false);
      } finally {
        pending = false;
      }
    })();
  };
}
