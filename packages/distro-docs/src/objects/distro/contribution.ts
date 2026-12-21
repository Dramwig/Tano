// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import ReferenceGraphPopover from '../components/ReferenceGraphPopover.vue';
import { createWorkspaceObjectsRuntime } from '../runtime';

const ObjectDetailModal = defineAsyncComponent(
  () => import('../components/ObjectDetailModal.vue'),
);

export const objectsContribution: FactoryContributionDefinition = {
  id: 'objects',
  provides: ['objects.store'],
  create: () => ({
    regions: [
      { id: 'object-detail', component: ObjectDetailModal },
      { id: 'reference-connections', component: defineAsyncComponent(() => import('../components/ReferenceConnections.vue')) },
      { id: 'reference-graph', component: ReferenceGraphPopover },
    ],
  }),
  activate: ({ store }, moduleCtx) => {
    const runtime = createWorkspaceObjectsRuntime();
    moduleCtx?.provide('objects.store', runtime);
    return store.attachObjectsRuntime(runtime);
  },
};
