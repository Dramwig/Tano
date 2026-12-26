// SPDX-License-Identifier: Apache-2.0
/**
 * Factory workbench shell module boundary (`tano.shell.workbench`, ADR 0007 S3 / P3).
 *
 * Groups the default workbench UI paradigm (`components`, `layout`, `navigation`,
 * `tabs`, `windows`, and shell composables) behind a replaceable `shell.host`
 * module boundary separate from the neutral protocol (`protocol-registry`) and
 * the trusted minimal surface (`trusted-host`).
 */
export { FACTORY_SHELL_MODULE_ID, SHELL_HOST_CAPABILITY } from '@tano.page/protocol/shell-host';
export {
  createFactoryWorkbenchShell,
  type FactoryWorkbenchShellDeps,
} from './factory-shell';
export * from './layout/enter-stagger';
export * from './layout/pane-layout';
export * from './layout/scroll-fade';
export * from './layout/toolbar-preference';
export * from './layout/viewport';
export * from './navigation/breadcrumb-context';
export * from './navigation/command-palette';
export * from './navigation/page-context-menu';
export * from './navigation/page-title-source';
export * from './navigation/use-workbench-commands';
export * from './navigation/view-tabs';
export * from './tabs/tab-drag-image';
export * from './tabs/tab-label';
export * from './tabs/tab-navigation';
export * from './windows/layout';
export * from './windows/manager';
export * from './windows/position';
export * from '../../composables/use-workbench-calendar';
export * from '../../composables/use-workbench-help';
export * from '../../composables/use-workbench-history';
export * from '../../composables/use-workbench-preferences';
export * from '../../composables/use-workbench-shortcuts';
export * from '../../composables/use-workbench-views';
export * from '../../shell/background-refresh';
export * from '../../shell/error-text';
export * from '../../shell/session-journal';
export * from '../../shell/sync-backend';
export * from '../../shell/user-activity';
export * from '../../shell/workbench-async-components';
export * from '../../shell/workbench-session';
