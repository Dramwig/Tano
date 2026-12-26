// SPDX-License-Identifier: Apache-2.0
import { resolveCompositionSession } from '@tano.page/workbench/distro/composition';
import { provide } from 'vue';
import { attachDocumentPorts } from './ports/document-ports';
import { attachRemoteMcp } from './ports/remote-mcp';
import { Bot } from 'lucide-vue-next';
import { defineAsyncComponent } from 'vue';
import { t } from '@tano.page/workbench/i18n';
import type { FactoryContributionDefinition } from '@tano.page/workbench/protocol-registry';
import { attachInbox, inboxView } from './inbox-view';
import { agentInboxKey } from '../agents/agent-controller';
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
  requires: ['assistant.session', 'assistant.conversation', 'agent.inbox', 'agent.tasks', 'ssh.hosts', 'models.catalog', 'models.providers', 'models.completion', 'attachments.text', 'suggestions.publish'].map(name => ({ name, optional: true })),
  create: ({ pinia, store }) => {
    const getAssistant = () => useAssistantStore(pinia);
    return {
      views: [{
        id: ASSISTANT_TAB_ID,
        home: true,
        component: AssistantPagePane,
        tab: { get label() { return t('助手'); }, icon: Bot },
        async refresh({ tabId }) {
          const assistant = getAssistant();
          await assistant.reloadConnections();
          if (assistant.isFullscreenTab(tabId)) return 'handled';
        },
      }],
      navigation: [{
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
          const agentInbox = inboxView(pinia);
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
        async askInNewSession(prompt) {
          const assistant = getAssistant();
          if (!store.workspace || !assistant.available || assistant.loading) return;
          openAssistantPage(store, assistant, undefined, true);
          assistant.prompt = prompt;
          await assistant.send();
        },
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
  activate: ({ pinia, store }, moduleCtx) => {
    if (moduleCtx) attachDocumentPorts(pinia, 'panel', moduleCtx);
    const untrack = resolveCompositionSession(pinia)?.trackWork('tano.assistant', () =>
      [useAssistantStore(pinia), useInlineAssistantStore(pinia)].some(runner => runner.busy || runner.applying));
    const detachInbox = attachInbox(pinia, moduleCtx);
    const detachMcp = attachRemoteMcp(pinia, moduleCtx);
    const detachBridge = store.attachAssistantBridge(createWorkspaceAssistantBridge);
    return () => {
      untrack?.();
      detachInbox();
      detachMcp();
      detachBridge();
      const assistant = useAssistantStore(pinia);
      assistant.stop();
      assistant.stopAll();
      assistant.opened = false;
      const inlineRunner = useInlineAssistantStore(pinia);
      inlineRunner.stopAll();
      inlineRunner.$dispose();
      delete pinia.state.value[inlineRunner.$id];
    };
  },
};
