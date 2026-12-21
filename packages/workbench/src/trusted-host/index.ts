// SPDX-License-Identifier: Apache-2.0
/**
 * Trusted Host Layer (`@tano.page/workbench/trusted-host`, ADR 0006 E2 / ADR 0007 S1).
 *
 * Strictly zero Vue, zero Pinia, zero CSS, and zero shell-paradigm imports.
 * Houses auditable trust mechanisms: decision approval dialogs, sandbox preflight,
 * recovery surface, shell lifecycle manager, and installation locking.
 */
export {
  createTrustedApprovalHost,
  createTrustedMinimalSurface,
  createTrustedRecoveryDock,
  presentTrustedDecision,
  type TrustedApprovalHost,
  type TrustedDecisionCollapsible,
  type TrustedDecisionKind,
  type TrustedDecisionList,
  type TrustedDecisionOptions,
  type TrustedDecisionRequest,
  type TrustedMinimalSurface,
  type TrustedRecoveryAction,
  type TrustedRecoveryDock,
  type TrustedRecoveryDockOptions,
  type TrustedSurfaceTrigger,
} from '../kernel-host/trust-surface';
export {
  createShellManager,
  type MountedShellInstance,
  type ShellManager,
  type ShellManagerOptions,
  type ShellModuleDefinition,
  type ShellMountContext,
  type ShellSwitchResult,
} from '../kernel-host/shell-manager';
export {
  activateInstalledGeneratedShell,
  createKernelShellDefinition,
  reportGeneratedShellFault,
  stageAndActivateGeneratedShell,
  type GeneratedShellCandidate,
  type ShellSwapOutcome,
} from '../kernel-host/shell-bootstrap';
export {
  checkSandboxModule,
  hasHardcodedSecret,
  hasLocalFilesystemPath,
  hasPrivateNetworkAddress,
  scanSandboxScriptSafety,
  scanSandboxTextSafety,
} from '../kernel-host/kernel/preflight';
export {
  buildModuleApprovalDecision,
  createApprovalPresenter,
} from '../kernel-host/kernel/approval';
export {
  confirmProfileChange,
} from '../composition/approval';
export {
  INSTALL_LOCK,
} from '../composition/install-lock';
