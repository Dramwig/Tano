// SPDX-License-Identifier: Apache-2.0
import { provide } from 'vue';
import { Bot } from 'lucide-vue-next';
import { defineAsyncComponent } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { agentInboxKey, useAgentInboxController } from '../agents/agent-controller';
import { butterflyScope } from '../butterfly/butterfly';
import {
  butterflyPerchDirective,
  provideButterflyController,
  useButterflyController,
} from '../butterfly/butterfly-vue';
import AssistantButterflyLayer from '../components/AssistantButterflyLayer.vue';
import { ASSISTANT_TAB_ID, openAssistantPage } from '../context/navigation';
import { createWorkspaceAssistantBridge } from '../context/workspace-bridge';
import { useAssistantStore, useInlineAssistantStore } from '../store';
import {
  AgentPanel,
  AssistantPanel,
  InlineAssistantInput,
  preloadAssistantPanel,
} from './async-components';
import AssistantPagePane from './AssistantPagePane.vue';
import AssistantPaneLauncher from './AssistantPaneLauncher.vue';
import AssistantPanelHost from './AssistantPanelHost.vue';
import AssistantSidebar from './AssistantSidebar.vue';
import { useInlineAssistant, type InlineAssistantDeps } from './use-inline-assistant';

const AssistantSettings = defineAsyncComponent(() => import('../components/settings/AssistantSettings.vue'));

export const assistantContribution: FactoryContributionDefinition = {
  id: 'assistant',
  provides: ['assistant.session', 'assistant.conversation'],
  create: ({ pinia, store }) => {
    const getAssistant = () => useAssistantStore(pinia);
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
        get available() { return getAssistant().available; },
        get label() { return t('助手'); },
      }],
      regions: [
        { id: 'assistant-panel', component: AssistantPanelHost },
        { id: 'assistant-window', component: AssistantPanel },
        { id: 'assistant-launcher', component: AssistantPaneLauncher },
        { id: 'assistant-inline', component: InlineAssistantInput },
        { id: 'assistant-butterfly', component: AssistantButterflyLayer },
        { id: 'agent-panel', component: AgentPanel },
        { id: 'settings-page-assistant', component: AssistantSettings },
      ],
      services: [{
        id: 'assistant',
        get assistant() { return getAssistant(); },
        setupShellControllers(storeArg) {
          const targetStore = (storeArg ?? store) as typeof store;
          const assistant = getAssistant();
          const inlineRunner = useInlineAssistantStore(pinia);
          const agentInbox = useAgentInboxController();
          provide(agentInboxKey, agentInbox);
          const butterfly = provideButterflyController();
          const vButterflyPerch = butterflyPerchDirective(butterfly);
          const paneButterflyScope = (paneId: string, fileId: string) =>
            butterflyScope(targetStore.workspace?.id ?? '', paneId, fileId);
          return {
            assistant,
            inlineRunner,
            agentInbox,
            butterfly,
            vButterflyPerch,
            paneButterflyScope,
          };
        },
        createInlineController: (deps) => useInlineAssistant(deps as unknown as InlineAssistantDeps),
        createPerchDirective: () => butterflyPerchDirective(useButterflyController()),
        openPage: (storeArg, id, create) => openAssistantPage((storeArg ?? store) as typeof store, getAssistant(), id, create),
        openForDocument(documentId, prompt) {
          const assistant = getAssistant();
          if (!documentId || !assistant.available || assistant.busy || assistant.applying || assistant.loading) return false;
          assistant.open(documentId);
          if (prompt !== undefined) assistant.prompt = prompt;
          return true;
        },
        preloadPanel: preloadAssistantPanel,
      }],
      commands: [{
        id: 'workbench.assistant',
        placement: 'editor',
        resolve: ({ store, shortcuts, toggleAssistant }) => ({
          id: 'workbench.assistant',
          category: t('视图'),
          label: t('打开或关闭同页助手'),
          shortcut: shortcuts.value.toggleAssistant,
          available: !!store.workspace && getAssistant().available,
          run: toggleAssistant,
        }),
      }],
    };
  },
  activate: ({ pinia, store, native, mobile, conversation }, moduleCtx) => {
    if (conversation && moduleCtx) {
      conversation.provide(moduleCtx, pinia);
    }
    let disposed = false;
    let stopLiveBridge: (() => void) | undefined;
    if (native && !mobile) {
      void import('../agents/live-bridge')
        .then((mod) => {
          if (disposed) return;
          stopLiveBridge = mod.startDesktopLiveBridge(pinia);
        })
        .catch(() => {});
    }
    const detachBridge = store.attachAssistantBridge(createWorkspaceAssistantBridge);
    return () => {
      disposed = true;
      stopLiveBridge?.();
      stopLiveBridge = undefined;
      detachBridge();
      const assistant = useAssistantStore(pinia);
      assistant.stop();
      assistant.opened = false;
      const inlineRunner = useInlineAssistantStore(pinia);
      inlineRunner.stop();
    };
  },
};
