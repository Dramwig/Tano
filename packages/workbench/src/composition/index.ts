// SPDX-License-Identifier: Apache-2.0
export type { DistroActivationHints, DistroSuite } from '@tano.page/protocol/distro';
export type { DistroModuleEntry } from '../kernel-host/factory/distro-manifest-schema';
export type { DistroOverlay, DistroSuiteOperation } from '../kernel-host/factory/distro-overlay';
export * from '../kernel-host/factory/composition';
export * from './profiles';
export { createBrowserProfileBackend, type BrowserProfileServices, type ProfileBackend } from './backend';
export * from './upgrade';
export { createDesktopProfileBackend } from './desktop-backend';
export * from './session';
export { sandboxViewId } from '../kernel-host/sandbox-workbench/config';
export { suggestResource, suggestMarketplaceResource, suggestModules } from './discovery';
