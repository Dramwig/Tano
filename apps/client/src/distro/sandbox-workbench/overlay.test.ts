// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import { createOverlayLayout, createViewOverlay } from './overlay';

let app: ReturnType<typeof createApp> | undefined;
afterEach(() => {
  app?.unmount();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

it('parks an attached overlay back in .app-shell via moveBefore when tano:park-sandbox-overlays fires', async () => {
  const root = document.createElement('div');
  root.id = 'app';
  const shell = document.createElement('div');
  shell.className = 'app-shell';
  root.append(shell);
  const host = document.createElement('aside');
  document.body.append(root, host);

  const moves: Array<{ parent: Element; child: Node }> = [];
  const installMoveBefore = (parent: HTMLElement) => {
    (parent as HTMLElement & { moveBefore?: (node: Node, before: Node | null) => void }).moveBefore = (node, before) => {
      moves.push({ parent, child: node });
      parent.insertBefore(node, before);
    };
  };
  installMoveBefore(shell);

  const layout = createOverlayLayout(document);
  const overlay = createViewOverlay(document, 'agent.chat', 'agent.chat', () => '');
  const Anchor = layout.anchor('agent.chat');
  app = createApp(() => h(Anchor));
  app.mount(host);
  await nextTick();

  const anchorEl = host.querySelector<HTMLElement>('[data-sandbox-tab-anchor="agent.chat"]')!;
  installMoveBefore(anchorEl);
  vi.spyOn(anchorEl, 'getClientRects').mockReturnValue([new DOMRect(0, 0, 320, 480)] as unknown as DOMRectList);
  vi.spyOn(anchorEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 480));

  const tracked = layout.track('agent.chat', overlay);
  tracked.setActive(true);
  expect(overlay.element.parentElement).toBe(anchorEl);

  host.dispatchEvent(new CustomEvent('tano:park-sandbox-overlays', { bubbles: true }));
  expect(overlay.element.parentElement).toBe(shell);
  expect(moves.at(-1)).toEqual({ parent: shell, child: overlay.element });

  tracked.dispose();
});
