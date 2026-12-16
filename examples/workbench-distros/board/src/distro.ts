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
import { createDashboardPackage, createKanbanPackage } from './sandbox-packages';

if (!isCompatibleWorkbenchApi('^0.1.0', WORKBENCH_API_VERSION)) {
  throw new Error(`Unsupported @tano.page/workbench API version: ${WORKBENCH_API_VERSION}`);
}

export const boardBaseManifest: DistroManifest = validateDistroManifest({
  manifestVersion: DISTRO_MANIFEST_VERSION,
  id: 'tano.board',
  name: 'Tano Board',
  version: '0.1.0',
  shell: [...tanoBaseDistroManifest.shell],
  modules: [],
  product: {
    name: 'Tano Board',
    shortName: 'Board',
    defaultLocale: 'zh-CN',
  },
  workbenchApi: '^0.1.0',
  rootView: 'view:board-kanban',
  defaultLayout: {
    sidebarVisible: true,
    topbarVisible: true,
    tabsEnabled: true,
  },
  features: {
    autoRefreshDashboard: {
      enabled: true,
      userConfigurable: true,
      note: '自动刷新仪表盘',
    },
  },
  native: {
    hostOnly: true,
  },
});

export const boardProductOverlay: DistroOverlay = {
  overlayVersion: DISTRO_OVERLAY_VERSION,
  id: 'tano.board.product',
  layer: 'product',
  extends: boardBaseManifest.id,
  name: 'Tano Board Modules',
  version: '0.1.0',
  operations: [
    {
      op: 'add',
      entry: {
        id: 'board.kanban',
        name: 'Kanban Board',
        description: 'Sandboxed Kanban board backed by module-scoped conditional app storage',
        origin: 'factory',
        domain: 'sandboxed',
        enabledByDefault: true,
        requires: [{ name: 'kernel.storage' }],
        provides: ['board.kanban'],
        sandboxLoader: {
          format: 'kernel-sandbox',
          load: async () => {
            const pkg = createKanbanPackage('0.1.0');
            return {
              format: 'kernel-sandbox',
              id: pkg.manifest.id,
              version: pkg.manifest.version,
              digest: '0'.repeat(64),
              kernelPackage: pkg,
            };
          },
          lockedDigest: () => undefined,
        },
      },
    },
    {
      op: 'add',
      entry: {
        id: 'board.dashboard',
        name: 'Board Dashboard',
        description: 'Sandboxed dashboard computing metrics from board.kanban',
        origin: 'factory',
        domain: 'sandboxed',
        enabledByDefault: true,
        requires: [{ name: 'board.kanban' }],
        provides: ['board.dashboard'],
        sandboxLoader: {
          format: 'kernel-sandbox',
          load: async () => {
            const pkg = createDashboardPackage('0.1.0');
            return {
              format: 'kernel-sandbox',
              id: pkg.manifest.id,
              version: pkg.manifest.version,
              digest: '0'.repeat(64),
              kernelPackage: pkg,
            };
          },
          lockedDigest: () => undefined,
        },
      },
    },
  ],
};

export const boardComposedDistro = composeDistro(boardBaseManifest, [boardProductOverlay]);
