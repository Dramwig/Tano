// SPDX-License-Identifier: Apache-2.0
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import FolderPane from './FolderPane.vue';

export const folderHomeContribution: FactoryContributionDefinition = {
  id: 'folder-home',
  create: () => ({
    fileHandlers: [{
      id: 'folder-home',
      component: FolderPane,
      renderWhileLoading: true,
      matches: ({ tab, tabId }) => !!tab?.directory || tabId.startsWith('directory:'),
    }],
  }),
};
