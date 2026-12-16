// SPDX-License-Identifier: Apache-2.0
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { useSuggestionStore } from '../store';
import SuggestionModeTopbarItem from './SuggestionModeTopbarItem.vue';

export const suggestionsContribution: FactoryContributionDefinition = {
  id: 'suggestions',
  create: ({ pinia }) => {
    const suggestions = useSuggestionStore(pinia);
    return {
      services: [{
        id: 'suggestions',
        get: (fileId) => suggestions.get(fileId),
        toggle: (fileId) => suggestions.toggle(fileId),
      }],
      topbarItems: [{
        id: 'suggestion-mode',
        section: 'trailing',
        component: SuggestionModeTopbarItem,
        matches: ({ document }) => Boolean(document && document.format !== 'code'),
      }],
    };
  },
  activate: ({ pinia }) => {
    const suggestions = useSuggestionStore(pinia);
    suggestions.bindPersistence();
    return () => suggestions.dispose();
  },
};
