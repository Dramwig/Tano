// SPDX-License-Identifier: Apache-2.0
/**
 * Trusted Minimal Surface (ADR 0007 S4).
 *
 * Aggregates shell-independent approval dialogs and recovery controls.
 * Shells receive only a read-only `TrustedSurfaceTrigger` so they can open
 * recovery without rendering, clipping, or pre-filling trusted decisions.
 */
import type { ShellStatusSnapshot } from '@tano.page/protocol/shell-host';
import {
  createTrustedApprovalHost,
  presentTrustedDecision,
  type TrustedApprovalHost,
  type TrustedDecisionCollapsible,
  type TrustedDecisionKind,
  type TrustedDecisionList,
  type TrustedDecisionOptions,
  type TrustedDecisionRequest,
} from './approval-host';
import {
  createTrustedRecoveryDock,
  type TrustedRecoveryAction,
  type TrustedRecoveryDock,
  type TrustedRecoveryDockOptions,
} from './recovery-dock';

export {
  createTrustedApprovalHost,
  presentTrustedDecision,
  createTrustedRecoveryDock,
  type TrustedApprovalHost,
  type TrustedDecisionCollapsible,
  type TrustedDecisionKind,
  type TrustedDecisionList,
  type TrustedDecisionOptions,
  type TrustedDecisionRequest,
  type TrustedRecoveryAction,
  type TrustedRecoveryDock,
  type TrustedRecoveryDockOptions,
};

/** Read-only trigger exposed to shells; cannot alter or prefill trusted UI content. */
export interface TrustedSurfaceTrigger {
  openRecovery(): void;
}

export interface TrustedMinimalSurface {
  readonly approval: TrustedApprovalHost;
  readonly recovery: TrustedRecoveryDock;
  readonly shellTrigger: TrustedSurfaceTrigger;
  setShellStatus(status: ShellStatusSnapshot): void;
  dispose(): void;
}

export function createTrustedMinimalSurface(
  options: TrustedRecoveryDockOptions = {},
): TrustedMinimalSurface {
  const doc = options.document ?? document;
  const approval = createTrustedApprovalHost(doc, {
    allowUntrustedForTest: options.allowUntrustedForTest,
  });
  const recovery = createTrustedRecoveryDock({ ...options, document: doc });
  const shellTrigger: TrustedSurfaceTrigger = Object.freeze({
    openRecovery() {
      recovery.openRecoveryDialog();
    },
  });
  return {
    approval,
    recovery,
    shellTrigger,
    setShellStatus(status) {
      recovery.setShellStatus(status);
    },
    dispose() {
      recovery.dispose();
    },
  };
}
