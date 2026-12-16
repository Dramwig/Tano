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
import { WORKSPACE_CAPABILITY_NAMES } from '@tano.page/workspace/workspace/distro/contribution';

if (!isCompatibleWorkbenchApi('^0.1.0', WORKBENCH_API_VERSION)) {
  throw new Error(`Unsupported @tano.page/workbench API version: ${WORKBENCH_API_VERSION}`);
}

export const csvViewerBaseManifest: DistroManifest = validateDistroManifest({
  manifestVersion: DISTRO_MANIFEST_VERSION,
  id: 'tano.csv-viewer',
  name: 'Tano CSV & Code Viewer',
  version: '0.1.0',
  shell: [...tanoBaseDistroManifest.shell],
  modules: [],
  product: {
    name: 'Tano CSV & Code Viewer',
    shortName: 'CSV Viewer',
    defaultLocale: 'zh-CN',
  },
  workbenchApi: '^0.1.0',
  rootView: 'view:csv-viewer',
  defaultLayout: {
    sidebarVisible: true,
    topbarVisible: true,
    tabsEnabled: true,
  },
  native: {
    hostOnly: false,
    features: ['storage'],
  },
});

export const csvViewerProductOverlay: DistroOverlay = {
  overlayVersion: DISTRO_OVERLAY_VERSION,
  id: 'tano.csv-viewer.product',
  layer: 'product',
  extends: csvViewerBaseManifest.id,
  name: 'CSV & Code Workspace Modules',
  version: '0.1.0',
  operations: [
    {
      op: 'add',
      entry: {
        id: 'tano.workspace',
        name: 'File Workspace',
        description: 'File workspace capability without Markdown editor or Objects',
        origin: 'factory',
        domain: 'trusted',
        enabledByDefault: true,
        provides: Object.values(WORKSPACE_CAPABILITY_NAMES),
      },
    },
    {
      op: 'add',
      entry: {
        id: 'csv.viewer',
        name: 'Read-only CSV & Code Viewer',
        description: 'Renders CSV tables and source code files from tano.workspace',
        origin: 'factory',
        domain: 'trusted',
        enabledByDefault: true,
        requires: [{ name: WORKSPACE_CAPABILITY_NAMES.session }],
        provides: ['csv.viewer'],
      },
    },
  ],
};

export const csvViewerComposedDistro = composeDistro(csvViewerBaseManifest, [
  csvViewerProductOverlay,
]);
