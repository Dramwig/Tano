// SPDX-License-Identifier: Apache-2.0
/**
 * Factory workbench shell module boundary (`tano.shell.workbench`, ADR 0007 S3 / P3).
 *
 * Groups the default workbench UI paradigm (`components`, `layout`, `navigation`,
 * `tabs`, `windows`) behind a replaceable `shell.host` module boundary separate
 * from the neutral protocol (`shell/contracts`, `shell/contributions`) and the
 * trusted minimal surface (`kernel-host/trust-surface`).
 */
export { FACTORY_SHELL_MODULE_ID, SHELL_HOST_CAPABILITY } from '@tano.page/protocol/shell-host';
export {
  createFactoryWorkbenchShell,
  type FactoryWorkbenchShellDeps,
} from '../../kernel-host/factory-shell';
