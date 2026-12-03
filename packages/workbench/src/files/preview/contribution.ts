// SPDX-License-Identifier: MIT
import type { FactoryContributionDefinition } from '../../shell/contributions/types';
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
