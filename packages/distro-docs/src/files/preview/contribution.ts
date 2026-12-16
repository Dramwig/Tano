// SPDX-License-Identifier: Apache-2.0
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import AttachmentPane from './AttachmentPane.vue';

export const attachmentsContribution: FactoryContributionDefinition = {
  id: 'attachments',
  create: () => ({
    fileHandlers: [{
      id: 'attachment-preview',
      component: AttachmentPane,
      matches: ({ tab, tabId }) => !!tab?.attachmentPreview || tabId.startsWith('attachment:'),
    }],
  }),
};
