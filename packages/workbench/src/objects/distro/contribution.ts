// SPDX-License-Identifier: Apache-2.0
import type { FactoryContributionDefinition } from '../../shell/contributions/types';
import { ObjectDetailModal } from '../../shell/workbench-async-components';
import ReferenceGraphPopover from '../components/ReferenceGraphPopover.vue';

export const objectsContribution: FactoryContributionDefinition = {
  id: 'objects',
  create: () => ({
    regions: [
      { id: 'object-detail', component: ObjectDetailModal },
      { id: 'reference-graph', component: ReferenceGraphPopover },
    ],
  }),
};
