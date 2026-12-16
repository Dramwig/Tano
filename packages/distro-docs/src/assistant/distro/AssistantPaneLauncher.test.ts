// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, reactive } from 'vue';
import type { App } from 'vue';
import { workbenchDocumentsKey, workbenchPrefsKey, workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { ASSISTANT_TAB_ID } from '../context/navigation';
import AssistantPaneLauncher from './AssistantPaneLauncher.vue';

let app: App | undefined;
let root: HTMLElement;

afterEach(() => {
  app?.unmount();
  root?.remove();
  vi.restoreAllMocks();
});

it('tracks the active pane and tab from a single top-level launcher without remounting', async () => {
  const openAssistant = vi.fn();
  const shell = reactive({
    workspace: { id: 'ws-1', name: 'Demo', path: '/demo', files: [] },
    switchingWorkspace: false,
    assistant: reactive({ available: true, opened: false, busy: false, applying: false }),
    store: reactive({
      activePaneId: 'pane-1',
      activeId: 'doc-1',
      active: { id: 'doc-1', path: 'doc-1.md', content: '' } as { id: string; path: string; content: string } | undefined,
    }),
    paneButterflyScope: (paneId: string, fileId: string) => `${paneId}:${fileId}`,
  });
  const prefs = reactive({ shortcuts: { toggleAssistant: '' } });
  const documents = { openAssistant };

  root = document.createElement('div');
  document.body.append(root);
  app = createApp(AssistantPaneLauncher);
  app.provide(workbenchShellKey, shell as any);
  app.provide(workbenchPrefsKey, prefs as any);
  app.provide(workbenchDocumentsKey, documents as any);
  app.mount(root);
  await nextTick();

  const button = root.querySelector<HTMLButtonElement>('.assistant-launcher')!;
  expect(button).not.toBeNull();
  expect(button.textContent).toContain('聊聊这篇文档');

  // Switching active pane/tab updates label and target without replacing the launcher node.
  shell.store.activePaneId = 'pane-2';
  shell.store.activeId = 'table:abcdef';
  shell.store.active = undefined;
  await nextTick();
  expect(root.querySelector('.assistant-launcher')).toBe(button);
  expect(button.textContent).toContain('聊聊这张数据表');

  // Switching to another non-document page keeps the same top-level launcher mounted.
  shell.store.activeId = 'attachment:sheet.xls';
  await nextTick();
  expect(root.querySelector('.assistant-launcher')).toBe(button);
  expect(button.textContent).toContain('聊聊当前工作区');

  button.click();
  expect(openAssistant).toHaveBeenCalledWith('pane-2', 'attachment:sheet.xls', { forcePanel: true });

  // Hides when assistant is opened or viewing the dedicated assistant tab.
  shell.assistant.opened = true;
  await nextTick();
  expect(root.querySelector('.assistant-launcher')).toBeNull();

  shell.assistant.opened = false;
  shell.store.activeId = ASSISTANT_TAB_ID;
  await nextTick();
  expect(root.querySelector('.assistant-launcher')).toBeNull();

  shell.store.activeId = 'doc-1';
  await nextTick();
  expect(root.querySelector('.assistant-launcher')).not.toBeNull();
});
