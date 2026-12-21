// SPDX-License-Identifier: Apache-2.0
/**
 * Intent-based public contribution point contracts (ADR 0007 S2).
 *
 * Public contribution points describe *what* a module provides (views,
 * navigation entries, status, actions, commands, settings, neutral protocols),
 * never *where* a specific shell layout places them.
 */

export const INTENT_CONTRIBUTION_CAPABILITIES = Object.freeze({
  views: 'workbench.views',
  navigation: 'workbench.navigation',
  viewStatus: 'workbench.view-status',
  viewActions: 'workbench.view-actions',
  status: 'workbench.status',
  commands: 'workbench.commands',
  commandSources: 'workbench.command-sources',
  settingsPages: 'workbench.settings-pages',
  settingSections: 'workbench.setting-sections',
  settings: 'workbench.settings',
  services: 'workbench.services',
  uiTreeProviders: 'workbench.ui-tree',
  fileHandlers: 'workbench.file-handlers',
  resources: 'workbench.resources',
  buffers: 'workbench.buffers',
  agentTools: 'workbench.agent-tools',
} as const);

export type IntentContributionCapabilityKey = keyof typeof INTENT_CONTRIBUTION_CAPABILITIES;
export type IntentContributionCapabilityName =
  (typeof INTENT_CONTRIBUTION_CAPABILITIES)[IntentContributionCapabilityKey];

/**
 * Private layout extension capability owned exclusively by the factory
 * workbench shell (`tano.shell.workbench`). Not part of the neutral public 1.0 API.
 */
export const SHELL_WORKBENCH_REGIONS_CAPABILITY = 'shell.workbench.regions' as const;

/**
 * Deprecated positional capability aliases retained during 0.x migration
 * (ADR 0007 S2.3). New modules must declare `INTENT_CONTRIBUTION_CAPABILITIES`.
 */
export const DEPRECATED_POSITIONAL_CAPABILITY_ALIASES = Object.freeze({
  'workbench.factory.tab-views': INTENT_CONTRIBUTION_CAPABILITIES.views,
  'workbench.factory.sidebar-items': INTENT_CONTRIBUTION_CAPABILITIES.navigation,
  'workbench.factory.header-items': INTENT_CONTRIBUTION_CAPABILITIES.navigation,
  'workbench.factory.topbar-items': INTENT_CONTRIBUTION_CAPABILITIES.status,
  'workbench.view-toolbar': INTENT_CONTRIBUTION_CAPABILITIES.viewActions,
  'workbench.factory.document-tools': INTENT_CONTRIBUTION_CAPABILITIES.viewActions,
  'workbench.factory.regions': SHELL_WORKBENCH_REGIONS_CAPABILITY,
  'workbench.factory.commands': INTENT_CONTRIBUTION_CAPABILITIES.commands,
  'workbench.factory.command-sources': INTENT_CONTRIBUTION_CAPABILITIES.commandSources,
  'workbench.factory.settings-pages': INTENT_CONTRIBUTION_CAPABILITIES.settingsPages,
  'workbench.factory.setting-sections': INTENT_CONTRIBUTION_CAPABILITIES.settingSections,
  'workbench.factory.settings': INTENT_CONTRIBUTION_CAPABILITIES.settings,
  'workbench.factory.services': INTENT_CONTRIBUTION_CAPABILITIES.services,
  'workbench.factory.ui-tree': INTENT_CONTRIBUTION_CAPABILITIES.uiTreeProviders,
  'workbench.factory.file-handlers': INTENT_CONTRIBUTION_CAPABILITIES.fileHandlers,
} as const);

export type DeprecatedPositionalCapabilityAlias = keyof typeof DEPRECATED_POSITIONAL_CAPABILITY_ALIASES;

/**
 * Optional advisory hints attached to an intent-based contribution (ADR 0007 S2.4).
 * Shells may ignore any hint; modules must never rely on a hint taking effect.
 * Hints describe importance and grouping only. They never name a layout
 * position (sidebar, header, toolbar, leading, trailing); placement belongs
 * to the active shell.
 */
export interface ContributionHints {
  /** Relative importance among contributions of the same kind. */
  readonly priority?: 'primary' | 'secondary' | 'low';
  /** The user is likely to want this permanently visible. */
  readonly pinned?: boolean;
  /** The user is likely to use this often. */
  readonly frequent?: boolean;
  /** Free-form grouping key for related contributions. */
  readonly group?: string;
}

const POSITIONAL_CAPABILITY_SET = new Set<string>([
  'workbench.factory.tab-views',
  'workbench.factory.sidebar-items',
  'workbench.factory.header-items',
  'workbench.factory.topbar-items',
  'workbench.view-toolbar',
  'workbench.factory.document-tools',
  'workbench.factory.regions',
]);

/** Returns true when a capability name encodes shell-specific layout positions. */
export function isPositionalContributionCapability(name: string): boolean {
  return POSITIONAL_CAPABILITY_SET.has(name);
}

/** Resolves a deprecated alias to its canonical intent-based capability name. */
export function resolveCanonicalContributionCapability(name: string): string {
  return (
    DEPRECATED_POSITIONAL_CAPABILITY_ALIASES[name as DeprecatedPositionalCapabilityAlias] ?? name
  );
}
