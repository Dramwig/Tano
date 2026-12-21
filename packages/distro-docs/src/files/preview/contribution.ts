// SPDX-License-Identifier: Apache-2.0
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { defineAsyncComponent, defineComponent, h, type Component } from 'vue';
import PreviewSkeleton from '@tano.page/workspace/documents/components/PreviewSkeleton.vue';
import AttachmentPane from './AttachmentPane.vue';

export function createAttachmentsContribution(
  loadOffice: () => Promise<Component>,
  extract: (bytes: Uint8Array, filename: string) => Promise<string>,
): FactoryContributionDefinition {
  const officeRenderer = defineAsyncComponent({ loader: loadOffice, loadingComponent: PreviewSkeleton, delay: 0 });
  const pane = defineComponent({
    inheritAttrs: false,
    setup: (_, { attrs }) => () => h(AttachmentPane, { ...attrs, officeRenderer } as InstanceType<typeof AttachmentPane>['$props']),
  });
  return {
    provides: ['attachments.text'],
    activate(_, ctx) {
      ctx?.provide('attachments.text', {
        async extract(bytes: Uint8Array, filename: string) {
          ctx.signal.throwIfAborted();
          const text = await extract(bytes, filename);
          ctx.signal.throwIfAborted();
          return text;
        },
      }, { reads: ['extract'] });
    },
    id: 'attachments',
    create: () => ({
      fileHandlers: [{
        id: 'attachment-preview',
        component: pane,
        matches: ({ tab, tabId }) => !!tab?.attachmentPreview || tabId.startsWith('attachment:'),
      }],
    }),
  };
}
