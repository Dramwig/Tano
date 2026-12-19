// SPDX-License-Identifier: Apache-2.0
/**
 * Replaceable shell host capability contract (ADR 0007 S3).
 *
 * A shell module provides `shell.host` to present intent-based contributions
 * (views, navigation, status, view actions, commands) and neutral-protocol
 * prompts (unsaved confirmation, conflict notices, notifications).
 * Only one shell is active per window scope.
 */

export const SHELL_HOST_CAPABILITY = 'shell.host' as const;

export const FACTORY_SHELL_MODULE_ID = 'tano.shell.workbench' as const;

export interface ShellNotice {
  readonly id?: string;
  readonly level: 'info' | 'warning' | 'error';
  readonly message: string;
  readonly detail?: string;
}

export interface ShellHostCapability {
  readonly shellId: string;
  readonly label?: string;
  openView(viewId: string): void;
  closeView?(viewId: string): void;
  focusNavigation?(navigationId: string): void;
  notify?(notice: ShellNotice): void;
  confirmUnsaved?(dirtyCount: number): Promise<boolean>;
}

export type ShellRuntimeMode = 'factory' | 'alternative' | 'headless';

export interface ShellStatusSnapshot {
  readonly mode: ShellRuntimeMode;
  readonly activeShellId: string | null;
  readonly previousShellId: string | null;
  readonly factoryShellId: string;
  readonly lastError?: string;
}
