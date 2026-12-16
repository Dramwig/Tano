// @vitest-environment jsdom
// Drag, track, wheel and keyboard behaviour is covered by
// packages/editor/src/primitives/overlay-scrollbar.test.ts; this suite covers
// how page scroll elements are adopted.
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, shallowRef } from 'vue';
import type { App } from 'vue';
import DocumentScrollbar from '@tano.page/workbench/documents/components/DocumentScrollbar.vue';

let app: App | undefined;
let root: HTMLElement;
afterEach(() => { app?.unmount(); app = undefined; root?.remove(); vi.unstubAllGlobals(); });

async function mountScrollbar() {
  const observed = new Set<Element>();
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    observe(element: Element) { observed.add(element); }
    disconnect = disconnect;
  });
  root = document.createElement('div');
  document.body.append(root);
  const shell = document.createElement('div');
  const scroll = document.createElement('div');
  scroll.id = 'document-scroll-test';
  const main = document.createElement('main');
  scroll.append(main);
  const mountPoint = document.createElement('div');
  shell.append(scroll, mountPoint);
  root.append(shell);
  Object.defineProperties(scroll, {
    clientHeight: { get: () => 400 },
    scrollHeight: { get: () => 2000 },
  });
  const element = shallowRef<HTMLElement | undefined>(scroll);
  app = createApp({ render: () => h(DocumentScrollbar, { scrollElement: element.value }) });
  app.mount(mountPoint);
  await nextTick();
  return { shell, scroll, main, element, observed, disconnect };
}

it('draws overlay bars inside the scroll element without taking layout space', async () => {
  const { shell, scroll, main, observed } = await mountScrollbar();
  const layer = scroll.querySelector<HTMLElement>(':scope > .tano-scrollbars')!;
  expect(layer).not.toBeNull();
  expect(shell.querySelector(':scope > .tano-scrollbars')).toBeNull();
  expect(scroll.classList.contains('tano-scroll-viewport')).toBe(true);
  expect(observed.has(scroll) && observed.has(main)).toBe(true);
  const track = layer.querySelector<HTMLElement>('[role="scrollbar"][aria-orientation="vertical"]')!;
  expect(track.getAttribute('aria-controls')).toBe(scroll.id);
  expect(track.tabIndex).toBe(0);
  expect(track.getAttribute('aria-label')).toBeTruthy();
  expect(layer.hasAttribute('data-visible')).toBe(false);
});

it('detaches when the document is replaced or unmounted', async () => {
  const { shell, scroll, element, disconnect } = await mountScrollbar();
  element.value = undefined;
  await nextTick();
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(shell.querySelector('.tano-scrollbars')).toBeNull();
  expect(scroll.classList.contains('tano-scroll-viewport')).toBe(false);
  expect(scroll.style.position).toBe('');
  element.value = scroll;
  await nextTick();
  expect(scroll.querySelectorAll('.tano-scrollbars')).toHaveLength(1);
  app!.unmount(); app = undefined;
  expect(disconnect).toHaveBeenCalledTimes(2);
  expect(shell.querySelector('.tano-scrollbars')).toBeNull();
});
