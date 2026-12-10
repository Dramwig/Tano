// SPDX-License-Identifier: Apache-2.0
import { t } from '../../i18n/i18n';
import type { FactoryContributionDefinition } from '../../shell/contributions/types';
import { createDocumentOutlineProvider } from '../../ui-tree/providers/document-provider';
import DocumentInspector from '../components/DocumentInspector.vue';
import { createMarkdownEditorCommands } from './commands';
import MarkdownEditorTopbarTools from './MarkdownEditorTopbarTools.vue';
import MarkdownPane from './MarkdownPane.vue';
import { createMarkdownSettingsContributions } from './settings';

export const markdownEditorContribution: FactoryContributionDefinition = {
  id: 'editor.markdown',
  create: ({ store }) => ({
    ...createMarkdownSettingsContributions(store),
    fileHandlers: [{
      id: 'editor.markdown',
      component: MarkdownPane,
      matches: ({ document }) => !!document,
    }],
    regions: [
      { id: 'document-inspector', component: DocumentInspector },
      { id: 'editor-tools', component: MarkdownEditorTopbarTools },
    ],
    documentToolItems: [
      { id: 'markdown-reveal', get label() { return t('光标展开源码'); } },
      { id: 'source-mode', get label() { return t('源码模式'); } },
    ],
    commandSources: [{ id: 'editor.markdown', setup: createMarkdownEditorCommands }],
    uiTreeProviders: [{
      id: 'document-outline',
      create: deps => createDocumentOutlineProvider({
        getDocumentContent: tabId => deps.store.tabs.find(tab => tab.id === tabId)?.document?.content,
        isActiveTab: tabId => deps.store.activeId === tabId,
        activateTab: tabId => { deps.store.activeId = tabId; },
        jumpToHeading: index => { deps.jumpToHeading?.(index); },
      }),
    }],
  }),
};
