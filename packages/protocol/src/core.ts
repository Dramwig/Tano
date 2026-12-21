// SPDX-License-Identifier: Apache-2.0
/**
 * Domain-agnostic core platform protocol contracts (`@tano.page/protocol/core`).
 *
 * Exposes stable platform primitives (distro metadata, intent-based contributions,
 * shell host, execution, feature gating, settings schema, AUTP UI tree, and
 * workspace module policies) without pulling business-domain schemas.
 */
export * from './modules/distro';
export * from './modules/contributions';
export * from './modules/shell-host';
export * from './modules/sdk-capabilities';
export * from './modules/workspace-module-policy';
export * from './modules/module-spec';
export * from './modules/q7-primitives';
export * from './execution/index';
export * from './features';
export * from './settings/index';
export * from './domain/ui-tree/index';
