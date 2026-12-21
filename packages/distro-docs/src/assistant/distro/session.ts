// SPDX-License-Identifier: Apache-2.0
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';

/** The host owns the stable conversation binding when the assistant UI is absent. */
export const sessionContribution: FactoryContributionDefinition = {
  id: 'session',
  provides: ['assistant.session', 'assistant.conversation'],
  requires: [{ name: 'models.completion', optional: true }, { name: 'agent.harness', optional: true }],
  create: () => ({}),
  activate({ pinia, conversation }, ctx) {
    if (ctx && conversation) conversation.provide(ctx, pinia);
  },
};
