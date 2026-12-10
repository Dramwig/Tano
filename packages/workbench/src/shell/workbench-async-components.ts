// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import { preloadableAsyncComponent, preloadSettingsPage } from '../settings/settings-pages';
import { readSettingsPage } from '../settings/settings-preference';
import { loadingComponent } from './loading-component';

export type { MarkdownEditor, SourceEditor } from '../documents/editor/async-components';

export const ImportPanel = defineAsyncComponent(() => import('../workspace/components/ImportPanel.vue'));
export const TemplateLibrary = loadingComponent(
  () => import('../workspace/components/TemplateLibrary.vue'),
  'document',
);
// Discussion and annotation surfaces decide their own visibility and loading state.
export const DocumentComments = defineAsyncComponent(
  () => import('../documents/components/review/DocumentComments.vue'),
);
export const DocumentHistoryPanel = loadingComponent(
  () => import('../documents/components/review/DocumentHistoryPanel.vue'),
  'document',
);
export const DiffDialog = defineAsyncComponent(() => import('../documents/components/review/DiffDialog.vue'));
export const MobileRecycle = defineAsyncComponent(() => import('./components/MobileRecycle.vue'));
const settingsPanelEntry = preloadableAsyncComponent(
  () => import('../settings/components/SettingsPanel.vue'),
);
export const SettingsPanel = settingsPanelEntry.component;
export function preloadSettingsPanel(pageId?: string): Promise<void> {
  return Promise.all([
    settingsPanelEntry.preload().then(
      () => undefined,
      () => undefined,
    ),
    preloadSettingsPage(pageId ?? readSettingsPage()),
  ]).then(() => undefined);
}
