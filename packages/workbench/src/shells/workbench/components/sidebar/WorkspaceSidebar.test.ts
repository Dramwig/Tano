// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import type { App } from 'vue';
import type { FileEntry } from '@tano.page/protocol';
import WorkspaceSidebar from './WorkspaceSidebar.vue';
import FileTree from '@tano.page/workspace/files/components/FileTree.vue';

let app: App | undefined;
let root: HTMLElement;
afterEach(() => {
  app?.unmount();
  root?.remove();
  delete document.documentElement.dataset.motion;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountSidebar(compact = false) {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const open = ref(true);
  const isCompact = ref(compact);
  const entries = ref<FileEntry[]>([
    { id: 'folder', path: '项目', name: '项目', kind: 'directory', size: 0, modified: 0 },
    { id: 'file', path: '项目/计划.md', name: '计划.md', kind: 'file', size: 0, modified: 0 },
  ]);
  const content = document.createElement('main');
  const animations: { cancel: ReturnType<typeof vi.fn>; onfinish?: () => void }[] = [];
  const animate = vi.fn<typeof content.animate>(() => {
    const animation = { cancel: vi.fn() };
    animations.push(animation);
    return animation as unknown as Animation;
  });
  root = document.createElement('div');
  document.body.append(root);
  root.append(content);
  app = createApp(() => h(WorkspaceSidebar, {
    open: open.value, compact: isCompact.value, contentElement: content,
  }, () => h('div', { class: 'sidebar-content' }, [h(FileTree, { entries: entries.value })])));
  app.mount(root);
  await nextTick();
  const drawer = root.querySelector<HTMLElement>('aside')!;
  const rect = vi.spyOn(drawer, 'getBoundingClientRect').mockReturnValue({ width: 230 } as DOMRect);
  drawer.animate = animate;
  return { open, isCompact, entries, drawer, rect, animate, animations };
}

it('retains the tree, collapsed folders and scroll position and accepts updates while hidden', async () => {
  const { open, entries } = await mountSidebar();
  const aside = root.querySelector<HTMLElement>('aside')!;
  const tree = root.querySelector('[role="tree"]');
  const folder = root.querySelector<HTMLButtonElement>('[title="项目"]')!;
  folder.click();
  await nextTick();
  const scroll = root.querySelector<HTMLElement>('.sidebar-content')!;
  scroll.scrollTop = 180;
  open.value = false;
  await nextTick();
  expect(aside.hasAttribute('inert')).toBe(true);
  expect(aside.getAttribute('aria-hidden')).toBe('true');
  entries.value.push({ id: 'new', path: '新文档.md', name: '新文档.md', kind: 'file', size: 0, modified: 0 });
  await nextTick();
  open.value = true;
  await nextTick();
  expect(root.querySelector('aside')).toBe(aside);
  expect(root.querySelector('[role="tree"]')).toBe(tree);
  expect(root.querySelector('[title="项目"]')).toBe(folder);
  expect(folder.getAttribute('aria-expanded')).toBe('false');
  expect(root.querySelector('[title="项目/计划.md"]')).toBeNull();
  expect(root.querySelector('[title="新文档.md"]')).not.toBeNull();
  expect(scroll.scrollTop).toBe(180);
  expect(aside.hasAttribute('inert')).toBe(false);
});

it('keeps the visible edge when reversing to a different width and cancels motion on unmount', async () => {
  const { open, drawer, rect, animate, animations } = await mountSidebar();
  open.value = false;
  await nextTick();
  expect(animate.mock.calls[0][0]).toEqual([
    { marginLeft: '0px' }, { marginLeft: '-230px' },
  ]);
  // 95px of the 230px drawer is still visible when it reopens to 300px.
  drawer.style.marginLeft = '-135px';
  rect.mockReturnValue({ width: 300 } as DOMRect);
  open.value = true;
  await nextTick();
  expect(animations[0].cancel).toHaveBeenCalledOnce();
  expect(animate.mock.calls[1][0]).toEqual([
    { marginLeft: '-205px' }, { marginLeft: '0px' },
  ]);
  app?.unmount();
  app = undefined;
  expect(animations[1].cancel).toHaveBeenCalledOnce();
});

it.each(['compact', 'reduced-motion'] as const)('does not move the document in %s mode', async mode => {
  if (mode === 'reduced-motion') document.documentElement.dataset.motion = 'reduced';
  const { open, animate } = await mountSidebar(mode === 'compact');
  open.value = false;
  await nextTick();
  open.value = true;
  await nextTick();
  expect(animate).not.toHaveBeenCalled();
});

it('cancels a desktop slide when switching to the compact layout', async () => {
  const { open, isCompact, animations } = await mountSidebar();
  open.value = false;
  await nextTick();
  await nextTick();
  isCompact.value = true;
  await nextTick();
  expect(animations[0].cancel).toHaveBeenCalledOnce();
});
