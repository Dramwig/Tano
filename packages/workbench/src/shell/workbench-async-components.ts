// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import type { CommentKind } from '@tano.page/protocol';
import { preloadableAsyncComponent, preloadSettingsPage } from '../settings/settings-pages';
import { readSettingsPage } from '../settings/settings-preference';

export interface WorkbenchEditorHandle {
  blockShortcut(action: string): unknown;
  command(name: string, argument?: string): unknown;
}

export declare const MarkdownEditor: abstract new () => WorkbenchEditorHandle;
export declare const DocumentComments: abstract new () => {
  beginAnnotation(): Promise<void>;
  showDiscussion(): Promise<void>;
  assistantReply(kind: CommentKind, threadId: string, body: string): Promise<void>;
};

export const MobileRecycle = defineAsyncComponent(() => import('../shells/workbench/components/MobileRecycle.vue'));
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
