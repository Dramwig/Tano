// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import { preloadableAsyncComponent } from '@tano.page/workbench/settings/settings-pages';
import { loadingComponent } from '@tano.page/workbench/shell/loading-component';

export const AgentPanel = loadingComponent(() => import('../components/AgentPanel.vue'));

const assistantMarkdownEditorEntry = preloadableAsyncComponent(() => import('@tano.page/editor'));
export const AssistantMarkdownEditor = assistantMarkdownEditorEntry.component;
export function preloadAssistantMarkdownEditor(): Promise<void> {
  return assistantMarkdownEditorEntry.preload().then(
    () => undefined,
    () => undefined,
  );
}

const assistantPanelEntry = preloadableAsyncComponent(
  () => import('../components/AssistantPanel.vue'),
);
export const AssistantPanel = assistantPanelEntry.component;
export function preloadAssistantPanel(): Promise<void> {
  return Promise.all([
    assistantPanelEntry.preload().then(
      () => undefined,
      () => undefined,
    ),
    preloadAssistantMarkdownEditor(),
  ]).then(() => undefined);
}

export const SidebarAssistant = loadingComponent(
  () => import('../components/SidebarAssistant.vue'),
);
export const InlineAssistantInput = defineAsyncComponent(
  () => import('../components/InlineAssistantInput.vue'),
);
