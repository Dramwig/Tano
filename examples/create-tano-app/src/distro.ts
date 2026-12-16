// SPDX-License-Identifier: Apache-2.0
import {
  DISTRO_MANIFEST_VERSION,
  DISTRO_OVERLAY_VERSION,
  WORKBENCH_API_VERSION,
  isCompatibleWorkbenchApi,
} from '@tano.page/protocol/distro';
import {
  composeDistro,
  tanoBaseDistroManifest,
  validateDistroManifest,
  type DistroManifest,
  type DistroOverlay,
} from '@tano.page/workbench/distro';

if (!isCompatibleWorkbenchApi('^0.1.0', WORKBENCH_API_VERSION)) {
  throw new Error(`Unsupported @tano.page/workbench API version: ${WORKBENCH_API_VERSION}`);
}

export const acmeBaseManifest: DistroManifest = validateDistroManifest({
  manifestVersion: DISTRO_MANIFEST_VERSION,
  id: 'acme.workbench',
  name: 'Acme Workbench',
  version: '0.1.0',
  shell: [...tanoBaseDistroManifest.shell],
  modules: [],
  product: {
    name: 'Acme Workbench',
    shortName: 'Acme',
    defaultLocale: 'zh-CN',
  },
  workbenchApi: '^0.1.0',
  rootView: 'view:hello',
  defaultLayout: {
    sidebarVisible: true,
    topbarVisible: true,
    tabsEnabled: true,
  },
  native: {
    hostOnly: true,
  },
});

export const acmeProductOverlay: DistroOverlay = {
  overlayVersion: DISTRO_OVERLAY_VERSION,
  id: 'acme.product-overlay',
  layer: 'product',
  extends: acmeBaseManifest.id,
  name: 'Acme Product Modules',
  version: '0.1.0',
  operations: [
    {
      op: 'add',
      entry: {
        id: 'acme.hello',
        name: 'Hello Module',
        description: 'Workspace-less starter module built on @tano.page/workbench',
        domain: 'trusted',
        origin: 'factory',
        provides: ['acme.hello'],
        enabledByDefault: true,
      },
    },
  ],
};

export const acmeComposedDistro = composeDistro(acmeBaseManifest, [acmeProductOverlay]);
