// SPDX-License-Identifier: Apache-2.0
import { Bot } from 'lucide-vue-next';
import { t } from '../../i18n/i18n';
import type { FactoryContributionDefinition } from '../../shell/contributions/types';
import { InlineAssistantInput } from '../../shell/workbench-async-components';
import AssistantButterflyLayer from '../components/AssistantButterflyLayer.vue';
import { ASSISTANT_TAB_ID } from '../context/navigation';
import { useAssistantStore } from '../store';
import AssistantPagePane from './AssistantPagePane.vue';
import AssistantPaneLauncher from './AssistantPaneLauncher.vue';
import AssistantPanelHost from './AssistantPanelHost.vue';
import AssistantSidebar from './AssistantSidebar.vue';

export const assistantContribution: FactoryContributionDefinition = {
  id: 'assistant',
  create: ({ pinia }) => {
    const assistant = useAssistantStore(pinia);
    return {
      tabViews: [{
        id: ASSISTANT_TAB_ID,
        component: AssistantPagePane,
        tab: { get label() { return t('助手'); }, icon: Bot },
      }],
      sidebarItems: [{
        id: 'assistant',
        sidebar: AssistantSidebar,
        workspaceIcon: Bot,
        get available() { return assistant.available; },
        get label() { return t('助手'); },
      }],
      regions: [
        { id: 'assistant-panel', component: AssistantPanelHost },
        { id: 'assistant-launcher', component: AssistantPaneLauncher },
        { id: 'assistant-inline', component: InlineAssistantInput },
        { id: 'assistant-butterfly', component: AssistantButterflyLayer },
      ],
      commands: [{
        id: 'workbench.assistant',
        placement: 'editor',
        resolve: ({ store, shortcuts, toggleAssistant }) => ({
          id: 'workbench.assistant',
          category: t('视图'),
          label: t('打开或关闭同页助手'),
          shortcut: shortcuts.value.toggleAssistant,
          available: !!store.workspace && assistant.available,
          run: toggleAssistant,
        }),
      }],
    };
  },
};
