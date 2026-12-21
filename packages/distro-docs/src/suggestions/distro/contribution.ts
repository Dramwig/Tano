// SPDX-License-Identifier: Apache-2.0
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { provideSuggestionReview } from '@tano.page/workspace/workspace/suggestions/review';
import { useSuggestionStore } from '../store';
import SuggestionModeTopbarItem from './SuggestionModeTopbarItem.vue';

export const suggestionsContribution: FactoryContributionDefinition = {
  id: 'suggestions',
  provides: ['suggestions.publish'],
  create: ({ pinia }) => {
    const suggestions = useSuggestionStore(pinia);
    return {
      services: [{
        id: 'suggestions',
        get: (fileId) => suggestions.get(fileId),
        toggle: (fileId) => suggestions.toggle(fileId),
      }],
      viewActionItems: [{
        id: 'suggestion-mode',
        component: SuggestionModeTopbarItem,
        matches: ({ document }) => Boolean(document && document.format !== 'code'),
      }],
    };
  },
  activate: ({ pinia }, ctx) => {
    const suggestions = useSuggestionStore(pinia);
    ctx?.provide('suggestions.publish', {
      publish(proposal: Parameters<typeof suggestions.publish>[0]) {
        ctx.signal.throwIfAborted();
        return suggestions.publish(proposal);
      },
    }, { writes: ['publish'] });
    suggestions.bindPersistence();
    const detach = provideSuggestionReview(pinia, suggestions);
    return () => { detach(); return suggestions.dispose(); };
  },
};
