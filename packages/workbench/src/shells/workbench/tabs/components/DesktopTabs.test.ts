// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, markRaw, nextTick, reactive, ref } from 'vue';
import type { App } from 'vue';
import DesktopTabs from './DesktopTabs.vue';
import ResourceIcon from '@tano.page/workspace/files/components/ResourceIcon.vue';
import PluginIcon from '@tano.page/distro-docs/plugins/components/PluginIcon.vue';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';
import WorkspaceIcon from '@tano.page/workspace/workspace/components/WorkspaceIcon.vue';
import WorkspacePanes from '../../components/WorkspacePanes.vue';
import { dockLayout, layoutPanes, newPane } from '../../layout/pane-layout';
import { finishedTabDrag, tabDragMetaType } from '../tab-docking';
import { animate } from 'motion/mini';
import {
  workbenchPrefsKey,
  workbenchShellKey,
  type WorkbenchPrefsContext,
  type WorkbenchShellContext,
} from '../../../../shell/workbench-context';
import { windowContextKey, type WindowContext } from '../../windows/context';

vi.mock('motion/mini', () => ({
  animate: vi.fn(() => ({ finished: new Promise<void>(() => {}), cancel: vi.fn() })),
}));

const fixture = vi.hoisted(() => ({ store: null as any }));
const workbench = reactive({ developerMode: true });
const platform = vi.hoisted(() => ({ nativeOs: 'windows', mobile: false }));
const nativeWindow = vi.hoisted(() => ({
  label: 'main',
  listen: vi.fn(async (name: string, handler: (event: { payload: any }) => void) => {
    const handlers = nativeEvents.listeners.get(name) ?? new Set();
    handlers.add(handler); nativeEvents.listeners.set(name, handlers);
    return () => handlers.delete(handler);
  }),
  cursorPosition: vi.fn(async () => ({ x: 1200, y: 800 })),
  innerPosition: vi.fn(async () => ({ x: 0, y: 0 })),
  scaleFactor: vi.fn(async () => 1),
}));
const nativeCore = vi.hoisted(() => ({ invoke: vi.fn((): Promise<{ x: number; y: number }> => new Promise(() => {})) }));
const nativeEvents = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { payload: any }) => void>>(),
  emitTo: vi.fn(async (_label: string, _event: string, _payload: unknown) => {}),
}));
import { registerWorkbenchStoreFactory } from '../../../../shell/contracts/workbench-store';
vi.mock('@tano.page/workspace/stores/workspace', () => ({ useWorkspaceStore: () => fixture.store }));
registerWorkbenchStoreFactory(() => fixture.store);
vi.mock('../../../../platform/platform', () => platform);
vi.mock('@tauri-apps/api/core', () => ({ invoke: nativeCore.invoke, isTauri: () => !!platform.nativeOs }));
vi.mock('@tauri-apps/api/event', () => ({
  emitTo: nativeEvents.emitTo,
  emit: vi.fn(async () => {}),
  listen: vi.fn(async (name: string, handler: (event: { payload: any }) => void) => {
    const handlers = nativeEvents.listeners.get(name) ?? new Set();
    handlers.add(handler);
    nativeEvents.listeners.set(name, handlers);
    return () => handlers.delete(handler);
  }),
}));
vi.mock('@tauri-apps/api/window', () => ({
  cursorPosition: nativeWindow.cursorPosition,
  getCurrentWindow: () => nativeWindow,
}));
let app: App;
let root: HTMLDivElement;
let buttons: HTMLButtonElement[];
let releaseNative: (point: { x: number; y: number }) => void;
async function releaseNativeAtCursor() {
  releaseNative(await nativeWindow.cursorPosition());
  window.dispatchEvent(new MouseEvent("dragend", { bubbles: true }));
}

function pointer(target: HTMLElement, type: string, x: number, y = 18) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
  });
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
  target.dispatchEvent(event);
}

beforeEach(() => {
  const pinia = createPinia();
  setActivePinia(pinia);
  const contributions = useWorkbenchContributions(pinia);
  contributions.registerPoint('workspace', 'regions', [
    { id: 'workspace-icon', component: WorkspaceIcon },
    { id: 'resource-icon', component: ResourceIcon },
  ]);
  contributions.registerPoint('plugins', 'services', [
    { id: 'plugins', iconComponent: PluginIcon } as never,
  ]);
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  HTMLElement.prototype.scrollIntoView = vi.fn();
  platform.nativeOs = 'windows';
  platform.mobile = false;
  workbench.developerMode = true;
  nativeCore.invoke.mockReset().mockImplementation(() => new Promise(resolve => { releaseNative = resolve; }));
  nativeEvents.listeners.clear();
  nativeEvents.emitTo.mockClear();
  fixture.store = reactive({
    documents: ['a', 'b', 'c'].map((id) => ({ id, path: `${id}.md` })),
    tabs: ['a', 'b', 'c'].map((id) => ({
      id,
      path: `${id}.md`,
      blank: false,
      document: { id, path: `${id}.md` },
    })),
    activeId: 'b',
    workspace: { id: 'workspace-1' },
    dirty: () => false,
    canNavigateHistory: vi.fn(() => false),
    navigateHistory: vi.fn(),
    tabDetachBlockedMessage: vi.fn(),
    moveDocument: vi.fn(),
    close: vi.fn(),
    report: vi.fn(),
  });
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  root = document.createElement('div');
  root.innerHTML =
    '<header class="desktop-window-titlebar"><div class="desktop-window-tab-slot"></div><div class="desktop-window-drag"></div></header>';
  document.body.append(root);
  app = createApp(DesktopTabs);
  app.provide(workbenchPrefsKey, workbench as WorkbenchPrefsContext);
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 36 }) as DOMRect;
  root.querySelectorAll<HTMLElement>('.desktop-tab').forEach((tab, index) => {
    tab.getBoundingClientRect = () =>
      ({
        left: index * 200,
        right: (index + 1) * 200,
        top: 0,
        bottom: 36,
        width: 200,
        height: 36,
      }) as DOMRect;
  });
  buttons = [...root.querySelectorAll<HTMLButtonElement>('.desktop-tab-switch')];
  for (const button of buttons) {
    button.setPointerCapture = vi.fn();
    button.hasPointerCapture = () => true;
    button.releasePointerCapture = vi.fn();
  }
});

it('labels the fullscreen assistant tab and restores the document label when its mode changes', async () => {
  app.unmount();
  const assistantTab = ref<{ id: string; title: string } | undefined>({ id: 'b', title: 'Tano 助手' });
  app = createApp(() => h(DesktopTabs, { assistantTab: assistantTab.value }));
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const tab = root.querySelector<HTMLButtonElement>('[data-id="b"] [role="tab"]')!;
  expect(tab.dataset.tooltip).toBe('Tano 助手');
  expect(tab.querySelector('.lucide-bot-icon')).not.toBeNull();
  expect(root.querySelector('[aria-label="关闭 Tano 助手"]')).not.toBeNull();
  assistantTab.value = undefined; await nextTick();
  expect(tab.dataset.tooltip).toBe('b.md');
  expect(tab.querySelector('.desktop-tab-label')!.textContent).toBe('b');
  expect(tab.querySelector('[data-file-icon="markdown"]')).not.toBeNull();
});

it('shows each document icon from its current draft and restores the default when removed', async () => {
  fixture.store.tabs[0].document.content = '---\nicon: 🌿\n---\n第一篇\n';
  fixture.store.tabs[1].document.content = '---\nicon: icon:book\n---\n第二篇\n';
  await nextTick();
  expect(buttons[0].querySelector('.workspace-emoji-icon')?.getAttribute('data-emoji')).toBe('🌿');
  expect(buttons[1].querySelector('.lucide-book-open-icon')).not.toBeNull();
  expect(buttons[2].querySelector('[data-file-icon="markdown"]')).not.toBeNull();
  fixture.store.tabs[1].document.content = '---\nicon: 😗\n---\n第二篇\n';
  await nextTick();
  expect(buttons[1].querySelector('.workspace-emoji-icon')?.getAttribute('data-emoji')).toBe('😗');
  fixture.store.tabs[1].document.content = '---\nicon: data:image/png;base64,aGVsbG8=\n---\n第二篇\n';
  await nextTick();
  expect(buttons[1].querySelector('.desktop-tab-document-icon img')?.getAttribute('src')).toBe('data:image/png;base64,aGVsbG8=');
  fixture.store.tabs[1].document.content = '第二篇\n';
  await nextTick();
  expect(buttons[1].querySelector('.desktop-tab-document-icon')).toBeNull();
  expect(buttons[1].querySelector('[data-file-icon="markdown"]')).not.toBeNull();
  expect(buttons[0].querySelector('.workspace-emoji-icon')?.getAttribute('data-emoji')).toBe('🌿');
});

it('keeps tab and drag-preview icon sizes unified at 15px across directories, documents, custom icons, and views', async () => {
  fixture.store.tabs = [
    { id: 'dir', path: 'Desktop/deep-dives', blank: false, directory: { path: 'Desktop/deep-dives', name: 'deep-dives', missing: false } },
    { id: 'doc', path: 'note.md', blank: false, document: { id: 'doc', path: 'note.md', content: '---\nicon: icon:book\n---\n' } },
    { id: 'graph', path: '', blank: false, graph: true },
  ];
  await nextTick();
  const tabButtons = [...root.querySelectorAll<HTMLButtonElement>('.desktop-tab-switch')];
  for (const button of tabButtons) {
    const svg = button.querySelector('svg')!;
    expect(svg.getAttribute('width')).toBe('15');
    expect(svg.getAttribute('height')).toBe('15');
  }
  expect(tabButtons[1]!.querySelector<HTMLElement>('.desktop-tab-document-icon')?.style.width).toBe('15px');
  expect(tabButtons[1]!.querySelector('svg')?.getAttribute('stroke-width')).toBe('1.6');

  // Dragging a graph tab keeps the same 15px graph icon in its drag preview.
  tabButtons[2]!.setPointerCapture = vi.fn();
  tabButtons[2]!.hasPointerCapture = () => true;
  tabButtons[2]!.releasePointerCapture = vi.fn();
  pointer(tabButtons[2]!, 'pointerdown', 480);
  pointer(tabButtons[2]!, 'pointermove', 260, 20);
  await nextTick();
  const previewSvg = document.body.querySelector('.desktop-tab-drag-preview svg')!;
  expect(previewSvg.getAttribute('class')).toContain('lucide-git-fork');
  expect(previewSvg.getAttribute('width')).toBe('15');
  expect(previewSvg.getAttribute('height')).toBe('15');
  pointer(tabButtons[2]!, 'pointercancel', 260, 20);
});

it('uses Office file icons for attachment tabs and their drag previews', async () => {
  const formats = [['report.doc', 'word'], ['report.DOCX', 'word'], ['budget.xls', 'spreadsheet'],
    ['budget.XLSX', 'spreadsheet'], ['slides.ppt', 'slides'], ['slides.PPTX', 'slides']] as const;
  for (const [path, icon] of formats) {
    fixture.store.tabs[0] = { id: 'a', path, blank: false, attachmentPreview: true,
      attachment: { id: 'office', name: path, path, kind: 'file', size: 8000000, modified: 0 } };
    await nextTick();
    const svg = buttons[0].querySelector('[data-file-icon]')!;
    expect(svg.getAttribute('data-file-icon')).toBe(icon);
    expect(svg.getAttribute('width')).toBe('15');
    pointer(buttons[0], 'pointerdown', 80);
    pointer(buttons[0], 'pointermove', 260, 20);
    await nextTick();
    const preview = document.body.querySelector('.desktop-tab-drag-preview [data-file-icon]')!;
    expect(preview.getAttribute('data-file-icon')).toBe(icon);
    expect(preview.getAttribute('width')).toBe('15');
    pointer(buttons[0], 'pointercancel', 260, 20);
    await nextTick();
  }
});

it('updates data table tab and drag preview icons and restores the table fallback', async () => {
  fixture.store.tabs[0] = { id: 'a', path: '计划.table.json', blank: false, dataTable: { name: '计划', dirty: false } };
  await nextTick();
  expect(buttons[0].querySelector('[data-file-icon="table"]')).not.toBeNull();
  fixture.store.tabs[0].dataTable.icon = '😄'; await nextTick();
  expect(buttons[0].querySelector('.workspace-emoji-icon')?.getAttribute('data-emoji')).toBe('😄');
  pointer(buttons[0], 'pointerdown', 80);
  pointer(buttons[0], 'pointermove', 260, 20);
  await nextTick();
  const preview = document.body.querySelector('.desktop-tab-drag-preview')!;
  expect(preview.querySelector('.workspace-emoji-icon')?.getAttribute('data-emoji')).toBe('😄');
  fixture.store.tabs[0].dataTable.icon = 'icon:book'; await nextTick();
  expect(buttons[0].querySelector('[class*="lucide-book"]')).not.toBeNull();
  expect(preview.querySelector('[class*="lucide-book"]')).not.toBeNull();
  fixture.store.tabs[0].dataTable.icon = 'data:image/png;base64,aGVsbG8='; await nextTick();
  expect(buttons[0].querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,aGVsbG8=');
  delete fixture.store.tabs[0].dataTable.icon; await nextTick();
  expect(buttons[0].querySelector('[data-file-icon="table"]')).not.toBeNull();
  expect(preview.querySelector('[data-file-icon="table"]')).not.toBeNull();
  expect(buttons[0].querySelector('.desktop-tab-document-icon')).toBeNull();
  pointer(buttons[0], 'pointercancel', 260, 20);
});

it('renders extension labels and icons and allows shared extension views to move', async () => {
  app.unmount();
  fixture.store.tabs.push({
    id: 'view:sample', path: '', blank: false,
    view: { id: 'view:sample', label: '扩展页面', icon: markRaw({ render: () => h('svg', { 'data-extension-icon': '' }) }) },
  });
  fixture.store.activeId = 'view:sample';
  app = createApp(DesktopTabs, { detachable: true });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const tab = root.querySelector<HTMLElement>('[role="tab"][data-tooltip="扩展页面"]')!;
  expect(tab.getAttribute('aria-selected')).toBe('true');
  expect(tab.querySelector('[data-extension-icon]')).not.toBeNull();
  tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  const detach = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent?.includes('在新窗口中打开'))!;
  expect(detach.disabled).toBe(false);
  fixture.store.tabDetachBlockedMessage.mockReturnValue('暂不能移动到辅助窗口');
  tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  const blocked = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent?.includes('在新窗口中打开'))!;
  expect(blocked.disabled).toBe(true);
  expect(blocked.getAttribute('aria-description')).toBe('暂不能移动到辅助窗口');
  root.querySelector<HTMLButtonElement>('[aria-label="关闭 扩展页面"]')!.click();
  expect(fixture.store.close).toHaveBeenCalledWith('view:sample');
});

it('previews an incoming tab with a full-width slot and clears it when the shared drag finishes', async () => {
  app.unmount();
  app = createApp(DesktopTabs, { detachable: true });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 36 }) as DOMRect;
  root.querySelectorAll<HTMLElement>('.desktop-tab').forEach((tab, index) => {
    tab.getBoundingClientRect = () => ({
      left: index * 200, right: (index + 1) * 200, top: 0, bottom: 36,
      width: 200, height: 36,
    }) as DOMRect;
  });
  const type = tabDragMetaType({
    sourceLabel: 'aux-source', workspaceId: 'workspace-1', tabId: 'incoming',
    width: 180, centerOffset: 0,
  });
  const over = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 250, clientY: 18 });
  Object.defineProperty(over, 'dataTransfer', { value: { types: [type], dropEffect: '' } });
  list.dispatchEvent(over);
  await nextTick();
  expect(over.defaultPrevented).toBe(true);
  expect(list.querySelector<HTMLElement>('.desktop-tab-incoming-slot')?.style.width).toBe('180px');
  expect(list.querySelector<HTMLElement>('[data-id="b"]')?.style.transform).toBe('translateX(180px)');
  expect(list.querySelectorAll('.desktop-tab')).toHaveLength(3);
  expect(list.querySelector('.desktop-tab-dock-before')?.getAttribute('data-id')).toBe('b');
  expect(root.querySelector<HTMLElement>('.desktop-tab-strip')?.style.getPropertyValue('--desktop-tab-count')).toBe('3');
  expect(root.querySelector<HTMLElement>('.desktop-tab-strip')?.style.getPropertyValue('--desktop-tab-reserved-width')).toBe('180px');
  finishedTabDrag.value = { sourceLabel: 'aux-source', tabId: 'incoming' };
  await nextTick();
  expect(list.querySelector('.desktop-tab-dock-before, .desktop-tab-dock-after')).toBeNull();
  expect(root.querySelector<HTMLElement>('.desktop-tab-strip')?.style.getPropertyValue('--desktop-tab-reserved-width')).toBe('0px');

  const after = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 550, clientY: 18 });
  Object.defineProperty(after, 'dataTransfer', { value: { types: [type], dropEffect: '' } });
  list.dispatchEvent(after);
  await nextTick();
  expect(list.querySelector('.desktop-tab-dock-after')?.getAttribute('data-id')).toBe('c');
  fixture.store.tabs.splice(0);
  await nextTick();
  const empty = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 20, clientY: 18 });
  Object.defineProperty(empty, 'dataTransfer', { value: { types: [type], dropEffect: '' } });
  list.dispatchEvent(empty);
  await nextTick();
  expect(list.querySelector('.desktop-tab-dock-empty')).not.toBeNull();
});

it.each([false, true])('animates incoming slot return after leaving the strip (settled=%s)', async settled => {
  app.unmount();
  app = createApp(DesktopTabs, { detachable: true });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 36 }) as DOMRect;
  list.querySelectorAll<HTMLElement>('.desktop-tab').forEach((tab, index) => {
    tab.getBoundingClientRect = () => ({ left: index * 200, right: (index + 1) * 200, width: 200 }) as DOMRect;
  });
  const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: vi.fn() });
  const computedStyle = vi.spyOn(window, 'getComputedStyle').mockReturnValue({
    transform: 'matrix(1, 0, 0, 1, 90, 0)', opacity: '1',
  } as CSSStyleDeclaration);
  const type = tabDragMetaType({ sourceLabel: 'aux-source', workspaceId: 'workspace-1', tabId: 'incoming', width: 180, centerOffset: 0 });
  const hover = (y: number) => {
    const event = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 250, clientY: y });
    Object.defineProperty(event, 'dataTransfer', { value: { types: [type], dropEffect: '' } });
    list.dispatchEvent(event);
  };
  try {
    await vi.mocked(animate).withImplementation(() => ({
      finished: settled ? Promise.resolve() : new Promise<void>(() => {}), cancel: vi.fn(),
    }) as unknown as ReturnType<typeof animate>, async () => {
      hover(18);
      await nextTick();
      await nextTick();
      vi.mocked(animate).mockClear();
      hover(300);
      await nextTick();
      await nextTick();
      expect(list.querySelector('.desktop-tab-incoming-slot')).toBeNull();
      expect(animate).toHaveBeenCalledWith(
        list.querySelector('[data-id="c"]'),
        { transform: [`translateX(${settled ? 180 : 90}px)`, 'translateX(0px)'] },
        expect.objectContaining({ duration: 0.34 }),
      );
      vi.mocked(animate).mockClear();
      hover(18);
      await nextTick();
      expect(animate).toHaveBeenCalledWith(
        list.querySelector('[data-id="c"]'),
        { transform: [`translateX(${settled ? 0 : 90}px)`, 'translateX(180px)'] },
        expect.objectContaining({ duration: 0.34 }),
      );
      vi.mocked(animate).mockClear();
      fixture.store.tabs.splice(1, 0, { id: 'incoming', path: 'incoming.md', blank: false });
      finishedTabDrag.value = { sourceLabel: 'aux-source', tabId: 'incoming' };
      await nextTick();
      expect(vi.mocked(animate).mock.calls.some(([, frames]) => 'transform' in frames)).toBe(false);
    });
  } finally {
    computedStyle.mockRestore();
    if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
    else delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  }
});

afterEach(() => {
  app.unmount();
  root.remove();
  document.body.querySelectorAll('.desktop-tab-native-drag-image').forEach((image) => image.remove());
  vi.unstubAllGlobals();
  delete (document as Partial<Document>).elementFromPoint;
});

it.each(['right', 'bottom'] as const)('shares history controls with the focused page in a %s split', async side => {
  app.unmount();
  const first = newPane(['a', 'b', 'c']);
  const layout = dockLayout(first, 'c', { paneId: first.id, side });
  fixture.store.layout = layout;
  fixture.store.panes = layoutPanes(layout);
  fixture.store.focusPane = vi.fn((id: string) => {
    fixture.store.activePaneId = id;
    fixture.store.activeId = fixture.store.panes.find((pane: { id: string }) => pane.id === id).activeId;
  });
  fixture.store.canNavigateHistory.mockImplementation((direction: number) =>
    direction === (fixture.store.activeId === 'c' ? -1 : 1));
  const navigatedPages: string[] = [];
  fixture.store.navigateHistory.mockImplementation(() => navigatedPages.push(fixture.store.activeId));
  app = createApp({ render: () => h(WorkspacePanes, {}, {
    tabs: ({ pane, rect }: any) => h(DesktopTabs, {
      paneId: pane.id, showNavigation: rect.top === 0 && rect.left === 0,
    }),
    default: () => h('textarea'),
  }) });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const editors = root.querySelectorAll<HTMLTextAreaElement>('.workspace-pane textarea');
  editors[1].focus();
  await nextTick();
  const focusedPane = fixture.store.activePaneId;
  expect(fixture.store.activeId).toBe('c');
  expect(root.querySelectorAll('.desktop-tab-navigation')).toHaveLength(1);
  const back = root.querySelector<HTMLButtonElement>('[aria-label="后退"]')!;
  const forward = root.querySelector<HTMLButtonElement>('[aria-label="前进"]')!;
  expect(back.disabled).toBe(false);
  expect(forward.disabled).toBe(true);
  fixture.store.focusPane.mockClear();
  pointer(back, 'pointerdown', 15);
  back.focus();
  back.click();
  expect(fixture.store.focusPane).not.toHaveBeenCalled();
  expect(fixture.store.activePaneId).toBe(focusedPane);
  expect(fixture.store.navigateHistory).toHaveBeenLastCalledWith(-1);
  expect(navigatedPages).toEqual(['c']);

  editors[0].focus();
  await nextTick();
  const leftPage = fixture.store.activeId;
  expect(back.disabled).toBe(true);
  expect(forward.disabled).toBe(false);
  forward.focus();
  forward.click();
  expect(fixture.store.navigateHistory).toHaveBeenLastCalledWith(1);
  expect(navigatedPages).toEqual(['c', leftPage]);
});

it('previews foreign tabs in the hovered pane only and moves directly into the released destination', async () => {
  app.unmount();
  fixture.store.panes = [
    { id: 'left', tabs: ['a', 'b'], activeId: 'a' },
    { id: 'right', tabs: ['c'], activeId: 'c' },
  ];
  fixture.store.focusPane = vi.fn();
  fixture.store.moveTabToWindow = vi.fn();
  app = createApp({ render: () => h('div', fixture.store.panes.map((pane: { id: string }) =>
    h('section', { class: 'workspace-pane', 'data-pane-id': pane.id }, [h(DesktopTabs, { paneId: pane.id, detachable: true })]))) });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const left = root.querySelector<HTMLElement>('[data-pane-id="left"]')!;
  const right = root.querySelector<HTMLElement>('[data-pane-id="right"]')!;
  for (const [i, pane] of [left, right].entries()) pane.getBoundingClientRect = () =>
    ({ left: i * 500, top: 0, right: (i + 1) * 500, bottom: 600, width: 500, height: 600 }) as DOMRect;
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: (x: number, y: number) => {
    const pane = x < 500 ? left : right;
    return y < 36 ? pane.querySelector('.desktop-tab-strip') : pane;
  } });
  const meta = { sourceLabel: 'other-window', workspaceId: 'workspace-1', tabId: 'foreign', width: 200, centerOffset: 0 };
  const drag = (type: string, x: number, y: number, workspaceId = meta.workspaceId) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(event, 'dataTransfer', { value: { types: [tabDragMetaType({ ...meta, workspaceId })], dropEffect: '' } });
    window.dispatchEvent(event);
    return event;
  };
  expect(drag('dragover', 490, 300).defaultPrevented).toBe(true);
  expect(fixture.store.paneDrop).toEqual({ paneId: 'left', side: 'right' });
  drag('dragover', 980, 300);
  expect(fixture.store.paneDrop).toEqual({ paneId: 'right', side: 'right' });
  drag('dragover', 750, 300);
  expect(fixture.store.paneDrop).toBeUndefined();
  drag('dragover', 980, 300, 'different-workspace');
  expect(fixture.store.paneDrop).toBeUndefined();
  drag('dragover', 750, 590);
  expect(fixture.store.paneDrop).toEqual({ paneId: 'right', side: 'bottom' });
  drag('drop', 750, 590);
  expect(fixture.store.moveTabToWindow).toHaveBeenCalledWith('foreign', 'main', { paneId: 'right', side: 'bottom' });
  await nextTick();
  expect(fixture.store.paneDrop).toBeUndefined();
  drag('dragover', 750, 18);
  expect(fixture.store.paneDrop).toEqual({ paneId: 'right', side: 'center', index: 1 });
  drag('dragleave', -1, -1);
  await vi.waitFor(() => expect(fixture.store.paneDrop).toBeUndefined());
});

function mountFileDrag(detachable = false) {
  app.unmount();
  fixture.store.workspace.files = [
    { id: 'file-1', path: '项目/拖入文档.md', kind: 'file' },
    { id: 'folder', path: '项目', kind: 'directory' },
    { id: 'image', path: 'image.png', kind: 'file' },
  ];
  fixture.store.openFilesInNewTabsAt = vi.fn(async () => {});
  const state = reactive({ fileDrag: { workspaceId: 'workspace-1', ids: ['file-1'] } });
  const dropped = vi.fn();
  app = createApp({ render: () => h(DesktopTabs, { detachable, fileDrag: state.fileDrag, onFilesDropped: dropped }) });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 36 }) as DOMRect;
  root.querySelectorAll<HTMLElement>('.desktop-tab').forEach((tab, index) => {
    tab.getBoundingClientRect = () => ({ left: index * 200, right: (index + 1) * 200, width: 200 }) as DOMRect;
  });
  return { state, dropped, list };
}

function fileDragEvent(target: Element | Window, type: string, x = 250, types = ['application/x-tano-entry'], relatedTarget?: Element) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 18, relatedTarget });
  const dataTransfer = { types, dropEffect: '' };
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  target.dispatchEvent(event);
  return { event, dataTransfer };
}

it.each([false, true])('accepts file-tree drops between tabs (native=%s)', async (native) => {
  const { dropped, list } = mountFileDrag(native);
  const { event, dataTransfer } = fileDragEvent(list, 'dragover');
  await nextTick();
  expect(event.defaultPrevented).toBe(true);
  expect(dataTransfer.dropEffect).toBe('copy');
  expect(list.querySelector('.desktop-tab-dock-before')?.getAttribute('data-id')).toBe('b');
  expect(document.querySelector('.desktop-tab-file-drop-hint')?.textContent).toContain('拖入文档');
  expect(list.querySelectorAll('.desktop-tab')).toHaveLength(3);
  expect(fixture.store.openFilesInNewTabsAt).not.toHaveBeenCalled();
  fileDragEvent(list, 'drop');
  await nextTick();
  expect(fixture.store.openFilesInNewTabsAt).toHaveBeenCalledExactlyOnceWith(['file-1'], 1, 'workspace-1');
  expect(dropped).toHaveBeenCalledOnce();
  expect(document.querySelector('.desktop-tab-file-drop-hint')).toBeNull();
  expect(list.querySelector('.desktop-tab-dock-before')).toBeNull();
});

it('accepts the first slot, add button, blank titlebar and empty strip', async () => {
  const { list } = mountFileDrag();
  fileDragEvent(list, 'drop', 20);
  expect(fixture.store.openFilesInNewTabsAt).toHaveBeenLastCalledWith(['file-1'], 0, 'workspace-1');
  fileDragEvent(root.querySelector('.desktop-tab-add')!, 'drop', 610);
  expect(fixture.store.openFilesInNewTabsAt).toHaveBeenLastCalledWith(['file-1'], 3, 'workspace-1');
  const blank = root.querySelector('.desktop-window-drag')!;
  fileDragEvent(blank, 'dragover', 750);
  await nextTick();
  expect(list.querySelector('.desktop-tab-dock-after')?.getAttribute('data-id')).toBe('c');
  fileDragEvent(blank, 'drop', 750);
  expect(fixture.store.openFilesInNewTabsAt).toHaveBeenLastCalledWith(['file-1'], 3, 'workspace-1');
  fixture.store.tabs = [];
  await nextTick();
  fileDragEvent(root.querySelector('.desktop-tab-add')!, 'dragover', 10);
  await nextTick();
  expect(list.querySelector('.desktop-tab-dock-empty')).not.toBeNull();
  fileDragEvent(root.querySelector('.desktop-tab-add')!, 'drop', 10);
  expect(fixture.store.openFilesInNewTabsAt).toHaveBeenLastCalledWith(['file-1'], 0, 'workspace-1');
});

it('clears the file insertion hint on leave, escape, dragend and workspace changes', async () => {
  const { state, list } = mountFileDrag();
  for (const cancel of [
    () => fileDragEvent(list, 'dragleave'),
    () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
    () => fileDragEvent(window, 'dragend'),
    () => { state.fileDrag.workspaceId = 'other'; },
  ]) {
    fileDragEvent(list, 'dragover');
    await nextTick();
    expect(document.querySelector('.desktop-tab-file-drop-hint')).not.toBeNull();
    cancel();
    await nextTick();
    expect(document.querySelector('.desktop-tab-file-drop-hint')).toBeNull();
  }
  expect(fixture.store.openFilesInNewTabsAt).not.toHaveBeenCalled();
});

it('scrolls at the strip edge and appends from the add button even when tabs overflow', async () => {
  const { list } = mountFileDrag();
  list.getBoundingClientRect = () => ({ left: 0, right: 320, top: 0, bottom: 36 }) as DOMRect;
  fileDragEvent(list, 'dragover', 315);
  const frame = vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0];
  frame(0);
  expect(list.scrollLeft).toBe(10);
  fileDragEvent(root.querySelector('.desktop-tab-add')!, 'drop', 340);
  expect(fixture.store.openFilesInNewTabsAt).toHaveBeenCalledExactlyOnceWith(['file-1'], 3, 'workspace-1');
});

it('keeps the slot across tab child transitions and ignores invalid drops', async () => {
  const { state, list } = mountFileDrag();
  fileDragEvent(list, 'dragover');
  fileDragEvent(list, 'dragleave', 250, undefined, list.querySelector('.desktop-tab-switch')!);
  await nextTick();
  expect(list.querySelector('.desktop-tab-dock-before')).not.toBeNull();
  for (const ids of [['folder'], ['image'], ['file-1', 'folder'], ['missing'], []]) {
    state.fileDrag.ids = ids;
    await nextTick();
    expect(fileDragEvent(list, 'dragover').event.defaultPrevented).toBe(false);
    fileDragEvent(list, 'drop');
  }
  state.fileDrag.ids = ['file-1'];
  await nextTick();
  fileDragEvent(list, 'drop', 250, ['Files']);
  fileDragEvent(document.body, 'drop');
  expect(fixture.store.openFilesInNewTabsAt).not.toHaveBeenCalled();
});

it('shows the insertion side and commits only on release, suppressing the trailing click', async () => {
  pointer(buttons[0], 'pointerdown', 80);
  expect(fixture.store.activeId).toBe('b');
  pointer(buttons[0], 'pointermove', 570);
  await nextTick();
  expect(root.querySelector('.desktop-tab-drop-after')?.getAttribute('data-id')).toBe('c');
  expect(fixture.store.moveDocument).not.toHaveBeenCalled();
  expect(root.querySelector<HTMLElement>('[data-id="a"]')?.style.transform).toBe('translateX(400px)');
  expect(root.querySelector<HTMLElement>('[data-id="b"]')?.style.transform).toBe('translateX(-200px)');
  pointer(buttons[0], 'pointerup', 570);
  buttons[0].click();
  expect(fixture.store.moveDocument).toHaveBeenCalledExactlyOnceWith('a', 'c', 'after');
  expect(fixture.store.activeId).toBe('b');
  await nextTick();
  expect(root.querySelector('.desktop-tab-dragging')).toBeNull();
});

it.each([
  { x: 290, index: 2 },
  { x: 310, index: 2 },
  { x: 390, index: 3 },
  { x: 410, index: 3 },
])('shows one pane insertion marker and card-centered slot at x=$x', async ({ x, index }) => {
  app.unmount();
  fixture.store.panes = [{ id: 'pane', tabs: ['a', 'b', 'c'], activeId: 'b' }];
  fixture.store.focusPane = vi.fn();
  fixture.store.dockTab = vi.fn();
  app = createApp(DesktopTabs, { paneId: 'pane' });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 36 }) as DOMRect;
  root.querySelectorAll<HTMLElement>('.desktop-tab').forEach((tab, idx) => {
    tab.getBoundingClientRect = () => ({ left: idx * 200, right: (idx + 1) * 200, top: 0, bottom: 36, width: 200, height: 36 }) as DOMRect;
  });
  const button = root.querySelector<HTMLButtonElement>('.desktop-tab-switch')!;
  button.setPointerCapture = vi.fn();
  button.hasPointerCapture = () => true;
  button.releasePointerCapture = vi.fn();
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => list) });
  try {
    pointer(button, 'pointerdown', 80);
    pointer(button, 'pointermove', x);
    await nextTick();
    const markers = root.querySelectorAll('.desktop-tab-drop-before, .desktop-tab-drop-after, .desktop-tab-dock-before, .desktop-tab-dock-after');
    expect(markers).toHaveLength(1);
    expect(markers[0]?.getAttribute('data-id')).toBe('c');
    expect(root.querySelector('.desktop-tab-drop-before, .desktop-tab-drop-after')).toBeNull();
    pointer(button, 'pointerup', x);
    expect(fixture.store.dockTab).toHaveBeenCalledExactlyOnceWith('a', { paneId: 'pane', side: 'center', index });
    expect(fixture.store.moveDocument).not.toHaveBeenCalled();
  } finally {
    delete (document as Partial<Document>).elementFromPoint;
  }
});

it('snaps to the second slot when grabbed near the left edge or slightly below the tab strip', async () => {
  app.unmount();
  fixture.store.tabs = fixture.store.tabs.slice(0, 2);
  fixture.store.panes = [{ id: 'pane', tabs: ['a', 'b'], activeId: 'a' }];
  fixture.store.focusPane = vi.fn();
  fixture.store.dockTab = vi.fn();
  root.innerHTML =
    '<div class="workspace-layout"><div class="workspace-pane-tabbars"><div class="workspace-pane-tabbar"><div class="workspace-tabbar" data-tab-pane-id="pane"><div class="desktop-window-tab-slot"></div></div></div></div><section class="workspace-pane" data-pane-id="pane"><header class="topbar"></header></section></div>';
  app = createApp(DesktopTabs, { paneId: 'pane' });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const tabbar = root.querySelector<HTMLElement>('.workspace-tabbar')!;
  tabbar.getBoundingClientRect = () =>
    ({ left: 0, right: 900, top: 0, bottom: 36, width: 900, height: 36 }) as DOMRect;
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.getBoundingClientRect = () => ({ left: 0, right: 400, top: 0, bottom: 36 }) as DOMRect;
  root.querySelectorAll<HTMLElement>('.desktop-tab').forEach((tab, index) => {
    tab.getBoundingClientRect = () =>
      ({ left: index * 200, right: (index + 1) * 200, top: 0, bottom: 36, width: 200, height: 36 }) as DOMRect;
  });
  const topbar = root.querySelector<HTMLElement>('.topbar')!;
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: vi.fn((_x: number, y: number) => (y <= 36 ? tabbar : topbar)),
  });
  const button = root.querySelector<HTMLButtonElement>('.desktop-tab-switch')!;
  button.setPointerCapture = vi.fn();
  button.hasPointerCapture = () => true;
  button.releasePointerCapture = vi.fn();
  try {
    // Image 2 case: grabbed near the left icon (x=35 -> grabX=35) and dragged so the card
    // [120..320] visually covers >50% of tab 'b' [200..400], even though cursor x=155 < 200.
    pointer(button, 'pointerdown', 35, 18);
    pointer(button, 'pointermove', 155, 18);
    await nextTick();
    expect(root.querySelector<HTMLElement>('[data-id="b"]')?.style.transform).toBe('translateX(-200px)');
    expect(root.querySelector('[data-id="a"]')?.classList.contains('desktop-tab-away')).toBe(false);

    // Image 1 case: dragged to the right of 'b' (x=430, over '+'/blank tabbar) with cursor y=48
    // drifting 12px below the 36px tabbar onto `.topbar` — keeps slot 2 open and docks at index 2.
    pointer(button, 'pointermove', 430, 48);
    await nextTick();
    expect(root.querySelector('[data-id="a"]')?.classList.contains('desktop-tab-away')).toBe(false);
    expect(root.querySelector<HTMLElement>('[data-id="b"]')?.style.transform).toBe('translateX(-200px)');
    pointer(button, 'pointerup', 430, 48);
    expect(fixture.store.dockTab).toHaveBeenCalledExactlyOnceWith('a', {
      paneId: 'pane',
      side: 'center',
      index: 2,
    });
  } finally {
    delete (document as Partial<Document>).elementFromPoint;
  }
});

it('shows the dragged tab under the pointer, including outside the strip, and removes it on cancel', async () => {
  fixture.store.tabs[0].document.content = '---\nicon: 🌿\n---\n第一篇\n';
  await nextTick();
  pointer(buttons[0], 'pointerdown', 80);
  pointer(buttons[0], 'pointermove', 82);
  await nextTick();
  expect(document.body.querySelector('.desktop-tab-drag-preview')).toBeNull();

  pointer(buttons[0], 'pointermove', 260, 20);
  await nextTick();
  const preview = document.body.querySelector<HTMLElement>('.desktop-tab-drag-preview')!;
  expect(preview.querySelector('.workspace-emoji-icon')?.getAttribute('data-emoji')).toBe('🌿');
  expect(preview.textContent).toContain('a');
  // Not pulled into the track: it follows the pointer; only the slot moves.
  expect(preview.style.translate).toBe('180px 2px');
  expect(root.querySelector<HTMLElement>('.desktop-tab-dragging')?.style.transform).toMatch(/translateX/);
  expect(preview.style.width).toBe('200px');

  pointer(buttons[0], 'pointermove', 300, 80);
  await nextTick();
  expect(preview.style.translate).toBe('220px 62px');
  expect(root.querySelector('.desktop-tab-drop-before, .desktop-tab-drop-after')).toBeNull();

  pointer(buttons[0], 'pointercancel', 300, 80);
  await nextTick();
  expect(document.body.querySelector('.desktop-tab-drag-preview')).toBeNull();
  expect(fixture.store.moveDocument).not.toHaveBeenCalled();
});

it('keeps the slide transition when the pointer leaves a slot, so shifted tabs glide back', async () => {
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  pointer(buttons[0], 'pointerdown', 80);
  pointer(buttons[0], 'pointermove', 450, 18);
  await nextTick();
  expect(root.querySelector<HTMLElement>('[data-id="b"]')!.style.transform).toBe('translateX(-200px)');
  expect(list.classList.contains('desktop-tab-list-slotting')).toBe(true);
  pointer(buttons[0], 'pointermove', 450, 300);
  await nextTick();
  // The offsets reset while the transition is still in place.
  expect(root.querySelector<HTMLElement>('[data-id="b"]')!.style.transform).toBe('');
  expect(list.classList.contains('desktop-tab-list-slotting')).toBe(true);
  pointer(buttons[0], 'pointerup', 450, 18);
  await nextTick();
  // A committed reorder must not slide a second time.
  expect(fixture.store.moveDocument).toHaveBeenCalled();
  expect(list.classList.contains('desktop-tab-list-slotting')).toBe(false);
});

it('supports dragging to the start and ignores small pointer movements', () => {
  pointer(buttons[2], 'pointerdown', 460);
  pointer(buttons[2], 'pointermove', 20);
  pointer(buttons[2], 'pointerup', 20);
  expect(fixture.store.moveDocument).toHaveBeenCalledWith('c', 'a', 'before');
  fixture.store.moveDocument.mockClear();
  pointer(buttons[1], 'pointerdown', 280);
  pointer(buttons[1], 'pointermove', 282);
  pointer(buttons[1], 'pointerup', 282);
  expect(fixture.store.moveDocument).not.toHaveBeenCalled();
});

it.each(['escape', 'pointercancel', 'lostpointercapture', 'outside'])(
  'cancels a drag on %s without reordering',
  async (reason) => {
    pointer(buttons[0], 'pointerdown', 80);
    pointer(buttons[0], 'pointermove', 570);
    if (reason === 'escape') {
      buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } else if (reason !== 'outside') {
      pointer(buttons[0], reason, 570);
    }
    pointer(buttons[0], 'pointerup', 570, reason === 'outside' ? 80 : 18);
    await nextTick();
    expect(fixture.store.moveDocument).not.toHaveBeenCalled();
    expect(root.querySelector('.desktop-tab-list-dragging')).toBeNull();
  },
);

it('scrolls overflow tabs when the pointer stays near the edge and stops on cancellation', () => {
  pointer(buttons[0], 'pointerdown', 80);
  pointer(buttons[0], 'pointermove', 590);
  const frame = vi.mocked(requestAnimationFrame).mock.calls[0][0];
  frame(0);
  expect(root.querySelector('.desktop-tab-list')!.scrollLeft).toBe(10);
  pointer(buttons[0], 'pointercancel', 590);
  expect(cancelAnimationFrame).toHaveBeenCalled();
});

it('uses a native drag image and reorders a tab at the release point', async () => {
  const onDetachTab = vi.fn();
  app.unmount();
  app = createApp(DesktopTabs, { detachable: true, onDetachTab });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 36 }) as DOMRect;
  root.querySelectorAll<HTMLElement>('.desktop-tab').forEach((tab, index) => {
    tab.getBoundingClientRect = () => ({
      left: index * 200, right: (index + 1) * 200, top: 0, bottom: 36,
      width: 200, height: 36,
    }) as DOMRect;
  });
  const button = root.querySelector<HTMLButtonElement>('.desktop-tab-switch')!;
  expect(button.draggable).toBe(true);
  const transfer = {
    effectAllowed: '', dropEffect: '', setData: vi.fn(), setDragImage: vi.fn(),
  };
  const start = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 80, clientY: 18 });
  Object.defineProperty(start, 'dataTransfer', { value: transfer });
  button.dispatchEvent(start);
  expect(start.defaultPrevented).toBe(false);
  expect(transfer.setData).toHaveBeenCalledWith('application/x-tano-tab', 'a');
  expect(transfer.setDragImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 0, 0);
  expect(nativeCore.invoke).toHaveBeenCalledWith('tab_drag_release', { preview: undefined, dragId: expect.any(String), windowLabel: 'main' });
  expect(document.body.querySelector('.desktop-tab-drag-preview')).toBeNull();
  await vi.waitFor(() => expect(nativeEvents.listeners.get('tano-tab-drag-position')?.size).toBe(1));
  const args = (nativeCore.invoke.mock.calls as unknown as [string, { dragId: string }][]) .find(call => call[0] === 'tab_drag_release')![1];
  // Crossing an iframe stops DOM dragover, but OS coordinates must keep moving.
  const position = [...(nativeEvents.listeners.get('tano-tab-drag-position') ?? [])][0]!;
  position({ payload: { dragId: args.dragId, x: 250, y: 400 } });
  position({ payload: { dragId: args.dragId, x: 300, y: 500 } });
  window.dispatchEvent(new MouseEvent('dragover', { clientX: 275, clientY: 450, cancelable: true }));
  await nextTick();
  expect(document.body.querySelector('.desktop-tab-drag-preview')).toBeNull();
  vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](performance.now());
  await nextTick();
  expect(document.body.querySelector<HTMLElement>('.desktop-tab-drag-preview')?.style.translate).toBe('220px 482px');
  position({ payload: { dragId: args.dragId, x: 300, y: 650 } });
  vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](performance.now());
  await nextTick();
  expect(document.body.querySelector<HTMLElement>('.desktop-tab-drag-preview')?.style.translate).toBe('220px 632px');
  pointer(button, 'pointercancel', 80);
  pointer(button, 'lostpointercapture', 80);
  await nextTick();
  expect(root.querySelector('.desktop-tab-list-dragging')).not.toBeNull();
  // A renderer dragend before OS button release must not consume the gesture.
  window.dispatchEvent(new MouseEvent('dragend', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(root.querySelector('.desktop-tab-list-dragging')).not.toBeNull();
  expect(fixture.store.moveDocument).not.toHaveBeenCalled();
  expect(onDetachTab).not.toHaveBeenCalled();
  // The OS release point wins even when a different drag sample is queued.
  position({ payload: { dragId: args.dragId, x: 300, y: 18 } });
  const released = { x: 440, y: 18, localX: 440, localY: 18, overSource: true };
  releaseNative(released);
  await vi.waitFor(() => expect(fixture.store.moveDocument).toHaveBeenCalledWith('a', 'c', 'after'));
  expect(fixture.store.moveDocument).toHaveBeenCalledWith('a', 'c', 'after');
  expect(onDetachTab).not.toHaveBeenCalled();

  fixture.store.moveDocument.mockClear();
  const second = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 80, clientY: 18 });
  Object.defineProperty(second, 'dataTransfer', { value: transfer });
  nativeCore.invoke.mockResolvedValueOnce({ x: 300, y: -2 });
  button.dispatchEvent(second);
  pointer(button, 'pointercancel', 80);
  await nextTick();
  expect(root.querySelector('.desktop-tab-list-dragging')).not.toBeNull();
  // Just above the window, close to the strip, the tab still docks into it.
  await vi.waitFor(() => expect(fixture.store.moveDocument).toHaveBeenCalledWith('a', 'b', 'after'));
  expect(onDetachTab).not.toHaveBeenCalled();
  fixture.store.moveDocument.mockClear();

  // Further away it leaves the window.
  const third = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 80, clientY: 18 });
  Object.defineProperty(third, 'dataTransfer', { value: transfer });
  nativeCore.invoke.mockResolvedValueOnce({ x: 300, y: -120 });
  button.dispatchEvent(third);
  pointer(button, 'pointercancel', 80);
  await vi.waitFor(() => expect(onDetachTab).toHaveBeenCalledWith('a', {
    x: 300, y: -120, grabX: 80, grabY: 18, width: 200, insideSourceWindow: false,
  }, expect.any(Function)));
  expect(root.querySelector('.desktop-tab-outgoing')).not.toBeNull();
  onDetachTab.mock.calls[0][2]();
  await nextTick();
  expect(root.querySelector('.desktop-tab-outgoing')).toBeNull();
  expect(fixture.store.moveDocument).not.toHaveBeenCalled();
});

it('returns a tab released over its own window content instead of detaching it', async () => {
  const onDetachTab = vi.fn();
  app.unmount();
  app = createApp(DesktopTabs, { detachable: true, onDetachTab });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 36 }) as DOMRect;
  const button = root.querySelector<HTMLButtonElement>('.desktop-tab-switch')!;
  const start = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 80, clientY: 18 });
  Object.defineProperty(start, 'dataTransfer', { value: { setData: vi.fn(), setDragImage: vi.fn() } });
  button.dispatchEvent(start);
  window.dispatchEvent(new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 300, clientY: 400 }));
  nativeWindow.cursorPosition.mockResolvedValueOnce({ x: 300, y: 400 });
  await releaseNativeAtCursor();
  await vi.waitFor(() => expect(root.querySelector('.desktop-tab-list-dragging')).toBeNull());
  expect(onDetachTab).not.toHaveBeenCalled();
  expect(fixture.store.moveDocument).not.toHaveBeenCalled();
  expect(root.querySelector('.desktop-tab-outgoing')).toBeNull();
});

it('trusts the host over a stray dragleave and returns an invalid drop instead of detaching', async () => {
  const onDetachTab = vi.fn();
  app.unmount();
  app = createApp(DesktopTabs, { detachable: true, onDetachTab });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 36 }) as DOMRect;
  const button = root.querySelector<HTMLButtonElement>('.desktop-tab-switch')!;
  const start = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 80, clientY: 18 });
  Object.defineProperty(start, 'dataTransfer', { value: { setData: vi.fn(), setDragImage: vi.fn() } });
  button.dispatchEvent(start);
  window.dispatchEvent(new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 300, clientY: 400 }));
  // Renderers emit dragleave without relatedTarget while crossing elements.
  window.dispatchEvent(new MouseEvent('dragleave', { bubbles: true, clientX: 300, clientY: 400 }));
  releaseNative({ x: 300, y: 400, overSource: true } as { x: number; y: number });
  await vi.waitFor(() => expect(root.querySelector('.desktop-tab-list-dragging')).toBeNull());
  expect(onDetachTab).not.toHaveBeenCalled();
  expect(root.querySelector('.desktop-tab-outgoing')).toBeNull();
});

it('slides the source pane neighbours when a dragged tab transfers to a new window', async () => {
  app.unmount();
  fixture.store.panes = [{ id: 'source', tabs: ['a', 'b', 'c'], activeId: 'b' }];
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => null) });
  const onDetachTab = vi.fn();
  app = createApp(DesktopTabs, { paneId: 'source', detachable: true, onDetachTab });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.getBoundingClientRect = () => ({ left: 0, right: 600, top: 0, bottom: 36 }) as DOMRect;
  for (const tab of list.querySelectorAll<HTMLElement>('.desktop-tab')) {
    tab.getBoundingClientRect = () => {
      const index = [...list.querySelectorAll('.desktop-tab')].indexOf(tab);
      return { left: index * 200, right: (index + 1) * 200, top: 0, bottom: 36, width: 200, height: 36 } as DOMRect;
    };
  }
  const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: vi.fn() });
  vi.mocked(animate).mockClear();
  try {
    const button = list.querySelector<HTMLButtonElement>('[data-id="b"] .desktop-tab-switch')!;
    const start = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 280, clientY: 18 });
    Object.defineProperty(start, 'dataTransfer', { value: { setData: vi.fn(), setDragImage: vi.fn() } });
    button.dispatchEvent(start);
    window.dispatchEvent(new MouseEvent('dragleave', { bubbles: true, clientX: 300, clientY: -120 }));
    releaseNative({ x: 300, y: -120 });
    await vi.waitFor(() => expect(onDetachTab).toHaveBeenCalledOnce());
    expect(list.querySelector('[data-id="b"]')?.classList.contains('desktop-tab-outgoing')).toBe(true);
    expect(animate).not.toHaveBeenCalled();

    // The shared store retains the document when its pane moves to another window.
    fixture.store.panes[0].tabs = ['a', 'c'];
    fixture.store.panes[0].activeId = 'c';
    fixture.store.panes.push({ id: 'destination', tabs: ['b'], activeId: 'b' });
    onDetachTab.mock.calls[0][2]();
    await nextTick();
    await nextTick();
    expect(fixture.store.tabs.map((tab: { id: string }) => tab.id)).toEqual(['a', 'b', 'c']);
    expect(list.querySelector('[data-id="b"]')).toBeNull();
    expect(animate).toHaveBeenCalledExactlyOnceWith(
      list.querySelector('[data-id="c"]'),
      { transform: ['translateX(200px)', 'translateX(0px)'] },
      expect.objectContaining({ duration: 0.32 }),
    );
  } finally {
    if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
    else delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
  }
});

it('does not replay tab expansion when navigation replaces the file in a tab', async () => {
  const replacement = { id: 'd', path: 'd.md', blank: false, document: { id: 'd', path: 'd.md' } };
  fixture.store.tabs.splice(1, 1, replacement);
  fixture.store.activeId = 'd';
  await nextTick();
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  expect(list.classList.contains('desktop-tab-list-animating')).toBe(false);
  expect(list.classList.contains('desktop-tab-list-frozen')).toBe(false);
  expect(list.querySelectorAll('.desktop-tab')).toHaveLength(3);
  expect(list.querySelector('[data-id="d"]')).not.toBeNull();
});

it('still animates expansion when another tab is opened', async () => {
  fixture.store.tabs.push({ id: 'd', path: 'd.md', blank: false, document: { id: 'd', path: 'd.md' } });
  await nextTick();
  expect(root.querySelector('.desktop-tab-list')!.classList.contains('desktop-tab-list-animating')).toBe(true);
});

it('reserves a default width for each open tab', async () => {
  const strip = root.querySelector<HTMLElement>('.desktop-tab-strip')!;
  expect(strip.style.getPropertyValue('--desktop-tab-count')).toBe('3');
  fixture.store.tabs.push({
    id: 'd',
    path: 'd.md',
    blank: false,
    document: { id: 'd', path: 'd.md' },
  });
  await nextTick();
  expect(strip.style.getPropertyValue('--desktop-tab-count')).toBe('4');
});

it('renders and closes an empty tab without treating it as a document', async () => {
  fixture.store.tabs.push({ id: 'blank:test', path: '', blank: true });
  await nextTick();
  const tab = root.querySelector<HTMLElement>('[data-id="blank:test"]')!;
  tab.scrollIntoView = vi.fn();
  expect(tab.textContent).toContain('新标签页');
  expect(tab.querySelector('.lucide-file-plus2-icon')).not.toBeNull();
  // Vue ignores synthetic events stamped in the same tick as a new listener.
  await new Promise(resolve => setTimeout(resolve, 1));
  tab.querySelector<HTMLButtonElement>('.desktop-tab-switch')!.click();
  expect(fixture.store.activeId).toBe('blank:test');
  tab.querySelector<HTMLButtonElement>('.desktop-tab-close')!.click();
  expect(fixture.store.close).toHaveBeenCalledWith('blank:test');
});

it('hides the close button and disables close actions on the sole main-window new tab', async () => {
  fixture.store.tabs.splice(0, fixture.store.tabs.length, { id: 'blank:sole', path: '', blank: true });
  fixture.store.layout = { kind: 'pane', id: 'pane-1', tabs: ['blank:sole'], activeId: 'blank:sole' };
  fixture.store.panes = [fixture.store.layout];
  fixture.store.activeId = 'blank:sole';
  await nextTick();
  const tab = root.querySelector<HTMLElement>('[data-id="blank:sole"]')!;
  expect(tab.querySelector('.desktop-tab-close')).toBeNull();

  tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
  await nextTick();
  const closeMenuItem = [...document.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu [role="menuitem"]')]
    .find((btn) => btn.textContent?.includes('关闭标签页'));
  expect(closeMenuItem?.disabled).toBe(true);

  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  list.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 20 }));
  await nextTick();
  const closeAllItem = [...document.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu [role="menuitem"]')]
    .find((btn) => btn.textContent?.includes('关闭全部标签页'));
  expect(closeAllItem?.disabled).toBe(true);
});

it('uses the wheel to scroll only when tabs overflow', () => {
  const strip = root.querySelector<HTMLElement>('.desktop-tab-strip')!;
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  let scrollWidth = 300;
  let scrollLeft = 0;
  Object.defineProperties(list, {
    clientWidth: { get: () => 300 },
    scrollWidth: { get: () => scrollWidth },
    scrollLeft: {
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = Math.max(0, Math.min(value, scrollWidth - 300));
      },
    },
  });

  const noOverflow = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 80 });
  strip.dispatchEvent(noOverflow);
  expect(scrollLeft).toBe(0);
  expect(noOverflow.defaultPrevented).toBe(false);

  scrollWidth = 480;
  const forward = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 80 });
  strip.dispatchEvent(forward);
  expect(scrollLeft).toBe(80);
  expect(forward.defaultPrevented).toBe(true);

  const backward = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -40 });
  strip.dispatchEvent(backward);
  expect(scrollLeft).toBe(40);
  expect(backward.defaultPrevented).toBe(true);
});

it.each(['关闭其他标签页', '关闭右侧标签页'])('releases compressed widths after %s when the pointer already left for the menu', async (label) => {
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  for (const tab of list.querySelectorAll<HTMLElement>('.desktop-tab')) {
    tab.getBoundingClientRect = () => ({ width: 80, left: 0 }) as DOMRect;
  }
  pointer(list, 'pointerenter', 20);
  root.querySelector<HTMLElement>('[data-id="a"]')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  pointer(list, 'pointerleave', 20, 60);
  fixture.store.close = vi.fn(async (id: string) => {
    fixture.store.tabs = fixture.store.tabs.filter((tab: { id: string }) => tab.id !== id);
    await nextTick();
  });
  [...document.body.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu button')]
    .find(button => button.textContent?.includes(label))!.click();
  await vi.waitFor(() => {
    expect(fixture.store.tabs).toHaveLength(1);
    expect(list.classList.contains('desktop-tab-list-animating')).toBe(false);
    expect(list.classList.contains('desktop-tab-list-frozen')).toBe(false);
    expect(list.querySelector<HTMLElement>('.desktop-tab')!.style.flex).toBe('');
  });
});

it('keeps close widths only until the pointer leaves, including across consecutive closes', async () => {
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  pointer(list, 'pointerenter', 20);
  fixture.store.tabs.splice(2, 1);
  await nextTick();
  expect(list.classList.contains('desktop-tab-list-frozen')).toBe(true);
  pointer(list, 'pointerleave', 20, 60);
  fixture.store.tabs.splice(1, 1);
  await vi.waitFor(() => {
    expect(list.classList.contains('desktop-tab-list-animating')).toBe(false);
    expect(list.classList.contains('desktop-tab-list-frozen')).toBe(false);
  });
});

it.each([false, true])('animates frozen widths back to responsive widths (leave after close: %s)', async (leaveAfterClose) => {
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
  const previousImplementation = vi.mocked(animate).getMockImplementation();
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: vi.fn() });
  vi.mocked(animate).mockImplementation(() => ({ finished: Promise.resolve(), cancel: vi.fn() }) as any);
  vi.mocked(animate).mockClear();
  for (const tab of list.querySelectorAll<HTMLElement>('.desktop-tab')) {
    tab.getBoundingClientRect = () => ({
      width: list.classList.contains('desktop-tab-list-frozen') || fixture.store.tabs.length === 3 ? 80 : 200,
      left: 0,
    }) as DOMRect;
  }
  try {
    if (leaveAfterClose) pointer(list, 'pointerenter', 20);
    fixture.store.tabs.splice(2, 1);
    if (leaveAfterClose) {
      await vi.waitFor(() => expect(list.classList.contains('desktop-tab-list-animating')).toBe(false));
      expect(list.classList.contains('desktop-tab-list-frozen')).toBe(true);
      pointer(list, 'pointerleave', 20, 60);
    }
    await vi.waitFor(() => {
      expect(animate).toHaveBeenCalledWith(expect.any(HTMLElement),
        { flexBasis: ['80px', '200px'], opacity: [1, 1] }, expect.any(Object));
      expect(list.classList.contains('desktop-tab-list-frozen')).toBe(false);
    });
  } finally {
    if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate);
    else delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
    vi.mocked(animate).mockImplementation(previousImplementation!);
  }
});

it('opens tab actions by mouse or keyboard and closes other tabs in order', async () => {
  fixture.store.close = vi.fn(async (id: string) => {
    fixture.store.tabs = fixture.store.tabs.filter((tab: { id: string }) => tab.id !== id);
  });
  const tab = root.querySelector<HTMLElement>('[data-id="b"]')!;
  const rightClick = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: 245,
    clientY: 20,
  });
  tab.dispatchEvent(rightClick);
  await nextTick();
  expect(rightClick.defaultPrevented).toBe(true);
  const menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  expect(menu.getAttribute('aria-label')).toBe('标签页操作');
  expect(menu.textContent).toContain('关闭其他标签页');
  [...menu.querySelectorAll('button')]
    .find((button) => button.textContent?.includes('关闭其他标签页'))!
    .click();
  await vi.waitFor(() => expect(fixture.store.close).toHaveBeenCalledTimes(2));
  expect(vi.mocked(fixture.store.close).mock.calls.map((call: [string]) => call[0])).toEqual([
    'a',
    'c',
  ]);
  expect(fixture.store.activeId).toBe('b');

  buttons[1].dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }),
  );
  await nextTick();
  expect(document.body.querySelector('.desktop-tab-context-menu')?.textContent).toContain(
    '关闭标签页',
  );
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );
  await nextTick();
  expect(document.body.querySelector('.desktop-tab-context-menu')).toBeNull();
});

it('keeps right-edge context menus below window controls after viewport clamping', async () => {
  const controls = document.createElement('div');
  controls.className = 'desktop-window-actions';
  controls.getBoundingClientRect = () => ({
    left: window.innerWidth - 112, right: window.innerWidth,
    top: 0, bottom: 36, width: 112, height: 36,
  }) as DOMRect;
  document.body.append(controls);
  const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(180);
  const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(160);
  try {
    root.querySelector<HTMLElement>('.desktop-window-drag')!.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, clientX: window.innerWidth - 20, clientY: 20,
    }));
    await nextTick();
    await nextTick();
    const menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
    expect(menu.style.left).toBe(`${window.innerWidth - 188}px`);
    expect(menu.style.top).toBe('44px');
    expect(menu.style.maxHeight).toBe(`${window.innerHeight - 52}px`);
  } finally {
    controls.remove();
    width.mockRestore();
    height.mockRestore();
  }
});

it('opens blank-track actions without starting window drag', async () => {
  const newTab = vi.fn();
  const newDocument = vi.fn();
  app.unmount();
  app = createApp(DesktopTabs, { onNewTab: newTab, onNewDocument: newDocument });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const track = root.querySelector<HTMLElement>('.desktop-window-drag')!;
  const rightClick = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: 640,
    clientY: 20,
  });
  track.dispatchEvent(rightClick);
  await nextTick();
  expect(rightClick.defaultPrevented).toBe(true);
  const menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  expect(menu.getAttribute('aria-label')).toBe('标签栏操作');
  expect(menu.textContent).not.toContain('新建文档');
  [...document.body.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu button')]
    .find((button) => button.textContent?.includes('新建标签页'))!
    .click();
  expect(newTab).toHaveBeenCalledOnce();
  expect(newDocument).not.toHaveBeenCalled();
});

it('opens devtools from the blank track without changing tabs and dismisses the menu', async () => {
  root.querySelector<HTMLElement>('.desktop-window-drag')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  const menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  [...menu.querySelectorAll('button')].find(button => button.textContent?.includes('打开调试窗口'))!.click();
  expect(nativeCore.invoke).toHaveBeenCalledExactlyOnceWith('open_devtools', { windowLabel: 'main' });
  await nextTick();
  expect(document.body.querySelector('.desktop-tab-context-menu')).toBeNull();
  expect(fixture.store.tabs.map((tab: { id: string }) => tab.id)).toEqual(['a', 'b', 'c']);
  expect(fixture.store.activeId).toBe('b');
  expect(fixture.store.close).not.toHaveBeenCalled();
});

it('reports a devtools invocation failure', async () => {
  nativeCore.invoke.mockRejectedValueOnce(new Error('调试窗口无法打开'));
  root.querySelector<HTMLElement>('.desktop-window-drag')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  [...document.body.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu button')]
    .find(button => button.textContent?.includes('打开调试窗口'))!.click();
  await vi.waitFor(() => expect(fixture.store.report).toHaveBeenCalledWith(new Error('调试窗口无法打开')));
});

it('updates the blank-track menu when developer mode changes', async () => {
  root.querySelector<HTMLElement>('.desktop-window-drag')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  const menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  workbench.developerMode = false;
  await nextTick();
  expect(menu.textContent).toContain('全局刷新');
  expect(menu.textContent).not.toContain('打开调试窗口');
  workbench.developerMode = true;
  await nextTick();
  expect(menu.textContent).toContain('全局刷新');
  expect(menu.textContent).toContain('打开调试窗口');
});

it.each([
  { nativeOs: '', mobile: false },
  { nativeOs: 'android', mobile: true },
  { nativeOs: 'ios', mobile: true },
])('hides devtools outside desktop ($nativeOs)', async values => {
  Object.assign(platform, values);
  root.querySelector<HTMLElement>('.desktop-window-drag')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  const menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  expect(menu.textContent).toContain('新建标签页');
  expect(menu.textContent).toContain('全局刷新');
  expect(menu.textContent).not.toContain('打开调试窗口');
  expect(nativeCore.invoke).not.toHaveBeenCalled();
});

it('keeps devtools and global refresh out of individual tab menus', async () => {
  root.querySelector<HTMLElement>('[data-id="a"]')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  const menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  expect(menu.textContent).toContain('关闭标签页');
  expect(menu.textContent).not.toContain('刷新标签页');
  expect(menu.textContent).not.toContain('全局刷新');
  expect(menu.textContent).not.toContain('打开调试窗口');
});

it('shows single-tab refresh only on the currently displayed tab and refreshes only that tab', async () => {
  const refreshTab = vi.fn(async () => {});
  const reloadWorkbench = vi.fn(async () => {});
  fixture.store.panes = [{ id: 'pane-1', tabs: ['a', 'b', 'c'], activeId: 'b' }];
  fixture.store.focusPane = vi.fn();
  app.unmount();
  app = createApp(DesktopTabs, { paneId: 'pane-1' });
  app.provide(workbenchPrefsKey, workbench as WorkbenchPrefsContext);
  app.provide(workbenchShellKey, {
    store: fixture.store,
    workspace: fixture.store.workspace,
    documentToolItems: [],
    refreshTab,
    reloadWorkbench,
  } as WorkbenchShellContext);
  app.mount(root.querySelector('.desktop-window-tab-slot')!);

  // Inactive tab should not show single-tab refresh.
  root.querySelector<HTMLElement>('[data-id="a"]')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  let menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  expect(menu.textContent).not.toContain('刷新标签页');

  // Blank track should show global refresh, not single-tab refresh.
  root.querySelector<HTMLElement>('.desktop-window-drag')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  expect(menu.textContent).toContain('全局刷新');
  expect(menu.textContent).not.toContain('刷新标签页');

  // Currently displayed tab shows single-tab refresh and invokes refreshTab(tabId, paneId).
  root.querySelector<HTMLElement>('[data-id="b"]')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  expect(menu.textContent).toContain('刷新标签页');
  expect(menu.textContent).not.toContain('全局刷新');
  [...menu.querySelectorAll('button')].find(button => button.textContent?.includes('刷新标签页'))!.click();
  await vi.waitFor(() => expect(refreshTab).toHaveBeenCalledExactlyOnceWith('b', 'pane-1'));
  expect(reloadWorkbench).not.toHaveBeenCalled();
  expect(fixture.store.focusPane).toHaveBeenCalledWith('pane-1');
  expect(document.body.querySelector('.desktop-tab-context-menu')).toBeNull();
  expect(fixture.store.tabs.map((tab: { id: string }) => tab.id)).toEqual(['a', 'b', 'c']);
  expect(fixture.store.activeId).toBe('b');
});

it('runs workbench reload from the blank track without mutating tabs and dismisses the menu', async () => {
  const reloadWorkbench = vi.fn(async () => {});
  app.unmount();
  app = createApp(DesktopTabs);
  app.provide(workbenchPrefsKey, workbench as WorkbenchPrefsContext);
  app.provide(workbenchShellKey, {
    store: fixture.store,
    workspace: fixture.store.workspace,
    documentToolItems: [],
    reloadWorkbench,
  } as WorkbenchShellContext);
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  root.querySelector<HTMLElement>('.desktop-window-drag')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  const menu = document.body.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  [...menu.querySelectorAll('button')].find(button => button.textContent?.includes('全局刷新'))!.click();
  await vi.waitFor(() => expect(reloadWorkbench).toHaveBeenCalledOnce());
  expect(document.body.querySelector('.desktop-tab-context-menu')).toBeNull();
  expect(fixture.store.tabs.map((tab: { id: string }) => tab.id)).toEqual(['a', 'b', 'c']);
  expect(fixture.store.activeId).toBe('b');
  expect(fixture.store.close).not.toHaveBeenCalled();
});

it('flushes before reloading in fallback mode and aborts reload if flush fails', async () => {
  const reload = vi.fn();
  const fakeWindow = new Proxy(window, {
    get(target, prop, receiver) {
      if (prop === 'location') return { reload };
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const fakeContext: WindowContext = {
    id: 'main',
    label: 'main',
    window: fakeWindow,
    document,
    overlays: document.body,
    native: undefined,
  };
  fixture.store.flush = vi.fn(async () => false);
  app.unmount();
  app = createApp(DesktopTabs);
  app.provide(workbenchPrefsKey, workbench as WorkbenchPrefsContext);
  app.provide(windowContextKey, fakeContext);
  app.mount(root.querySelector('.desktop-window-tab-slot')!);

  root.querySelector<HTMLElement>('.desktop-window-drag')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  [...document.body.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu button')]
    .find(button => button.textContent?.includes('全局刷新'))!.click();
  await vi.waitFor(() => expect(fixture.store.flush).toHaveBeenCalledOnce());
  expect(reload).not.toHaveBeenCalled();
  expect(fixture.store.report).toHaveBeenCalledWith('还有未保存的内容，刷新已取消。请先保存或另存副本。');

  fixture.store.flush = vi.fn(async () => true);
  root.querySelector<HTMLElement>('.desktop-window-drag')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  [...document.body.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu button')]
    .find(button => button.textContent?.includes('全局刷新'))!.click();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(fixture.store.flush).toHaveBeenCalledOnce();
});

it('reloads opener window instead of about:blank when triggered from an auxiliary window fallback', async () => {
  const popupReload = vi.fn();
  const openerReload = vi.fn();
  const fakeAuxWindow = new Proxy(window, {
    get(target, prop, receiver) {
      if (prop === 'location') return { reload: popupReload };
      if (prop === 'opener') return { closed: false, location: { reload: openerReload } };
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const fakeContext: WindowContext = {
    id: 'aux-1',
    label: 'aux-aux-1',
    window: fakeAuxWindow,
    document,
    overlays: document.body,
    native: undefined,
  };
  fixture.store.flush = vi.fn(async () => true);
  app.unmount();
  app = createApp(DesktopTabs);
  app.provide(workbenchPrefsKey, workbench as WorkbenchPrefsContext);
  app.provide(windowContextKey, fakeContext);
  app.mount(root.querySelector('.desktop-window-tab-slot')!);

  root.querySelector<HTMLElement>('.desktop-window-drag')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  [...document.body.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu button')]
    .find(button => button.textContent?.includes('全局刷新'))!.click();
  await vi.waitFor(() => expect(openerReload).toHaveBeenCalledOnce());
  expect(popupReload).not.toHaveBeenCalled();
});

it('closes only tabs to the right of the clicked tab', async () => {
  fixture.store.close = vi.fn(async (id: string) => {
    fixture.store.tabs = fixture.store.tabs.filter((tab: { id: string }) => tab.id !== id);
  });
  root
    .querySelector<HTMLElement>('[data-id="a"]')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  [...document.body.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu button')]
    .find((button) => button.textContent?.includes('关闭右侧标签页'))!
    .click();
  await vi.waitFor(() => expect(fixture.store.close).toHaveBeenCalledTimes(2));
  expect(vi.mocked(fixture.store.close).mock.calls.map((call: [string]) => call[0])).toEqual([
    'b',
    'c',
  ]);
});

it('stops closing tabs when one tab remains open', async () => {
  fixture.store.close = vi.fn(async () => {});
  root
    .querySelector<HTMLElement>('.desktop-window-drag')!
    .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  [...document.body.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu button')]
    .find((button) => button.textContent?.includes('关闭全部标签页'))!
    .click();
  await vi.waitFor(() => expect(fixture.store.close).toHaveBeenCalledOnce());
  expect(fixture.store.close).toHaveBeenCalledWith('a');
});

it.each([false, true])('previews a pane edge and docks on release without detaching (native=%s)', async native => {
  app.unmount();
  fixture.store.panes = [{ id: 'pane', tabs: ['a', 'b', 'c'], activeId: 'b' }];
  fixture.store.focusPane = vi.fn();
  fixture.store.dockTab = vi.fn();
  const onDetachTab = vi.fn();
  app = createApp(DesktopTabs, { paneId: 'pane', detachable: native, onDetachTab });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  const pane = document.createElement('section');
  pane.className = 'workspace-pane';
  pane.dataset.paneId = 'pane';
  root.append(pane);
  pane.getBoundingClientRect = () => ({ left: 0, top: 36, width: 600, height: 500, right: 600, bottom: 536 }) as DOMRect;
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => pane) });
  const button = root.querySelector<HTMLButtonElement>('.desktop-tab-switch')!;
  const tab = button.closest<HTMLElement>('.desktop-tab')!;
  tab.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 36, right: 200, bottom: 36 }) as DOMRect;
  button.setPointerCapture = vi.fn();
  button.hasPointerCapture = () => true;
  button.releasePointerCapture = vi.fn();
  if (native) {
    const start = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 80, clientY: 18 });
    Object.defineProperty(start, 'dataTransfer', { value: { setData: vi.fn(), setDragImage: vi.fn() } });
    button.dispatchEvent(start);
    window.dispatchEvent(new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 590, clientY: 250 }));
    vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](performance.now());
  } else {
    pointer(button, 'pointerdown', 80);
    pointer(button, 'pointermove', 590, 250);
  }
  expect(fixture.store.paneDrop).toEqual({ paneId: 'pane', side: 'right' });
  expect(fixture.store.dockTab).not.toHaveBeenCalled();
  if (native) {
    window.dispatchEvent(new MouseEvent('dragleave', { bubbles: true, clientX: -1, clientY: 250 }));
    expect(fixture.store.paneDrop).toBeUndefined();
    window.dispatchEvent(new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 590, clientY: 250 }));
    vi.mocked(requestAnimationFrame).mock.calls.at(-1)![0](performance.now());
    expect(fixture.store.paneDrop).toEqual({ paneId: 'pane', side: 'right' });
    nativeWindow.cursorPosition.mockResolvedValueOnce({ x: 590, y: 250 });
    await releaseNativeAtCursor();
    await vi.waitFor(() => expect(fixture.store.dockTab).toHaveBeenCalledOnce());
  } else pointer(button, 'pointerup', 590, 250);
  expect(fixture.store.dockTab).toHaveBeenCalledExactlyOnceWith('a', { paneId: 'pane', side: 'right' });
  expect(fixture.store.paneDrop).toBeUndefined();
  expect(onDetachTab).not.toHaveBeenCalled();
  if (native) {
    // The foreground destination can overlap the source's docking edge. After
    // leaving the native WebView, do not commit a hit in the background source.
    fixture.store.dockTab.mockClear();
    const start = new MouseEvent('dragstart', { bubbles: true, cancelable: true, clientX: 80, clientY: 18 });
    Object.defineProperty(start, 'dataTransfer', { value: { setData: vi.fn(), setDragImage: vi.fn() } });
    button.dispatchEvent(start);
    window.dispatchEvent(new MouseEvent('dragleave', { bubbles: true, clientX: 590, clientY: 250 }));
    nativeWindow.cursorPosition.mockResolvedValueOnce({ x: 590, y: 250 });
    await releaseNativeAtCursor();
    await vi.waitFor(() => expect(onDetachTab).toHaveBeenCalledOnce());
    expect(fixture.store.dockTab).not.toHaveBeenCalled();
    expect(onDetachTab.mock.calls[0].slice(0, 2)).toEqual(['a', expect.objectContaining({ x: 590, y: 250, insideSourceWindow: true })]);
    onDetachTab.mock.calls[0][2]();
  }
  delete (document as Partial<Document>).elementFromPoint;
});

it('cleans up input ownership before reporting a failed release operation', async () => {
  const failure = new Error('move failed');
  fixture.store.moveDocument.mockImplementation(() => { throw failure; });
  pointer(buttons[0], 'pointerdown', 80);
  pointer(buttons[0], 'pointermove', 570);
  pointer(buttons[0], 'pointerup', 570);
  await nextTick();
  expect(fixture.store.report).toHaveBeenCalledWith(failure);
  expect(buttons[0].releasePointerCapture).toHaveBeenCalledWith(1);
  expect(root.querySelector('.desktop-tab-dragging')).toBeNull();
  // The next gesture must be usable after an operation fails.
  pointer(buttons[1], 'pointerdown', 280);
  pointer(buttons[1], 'pointermove', 570);
  await nextTick();
  expect(root.querySelector('.desktop-tab-dragging')?.getAttribute('data-id')).toBe('b');
});

it('activates a tab only after pointer release completes a click', async () => {
  buttons[0].getBoundingClientRect = () => ({ left: 0, right: 180, top: 0, bottom: 36 }) as DOMRect;
  pointer(buttons[0], 'pointerdown', 80);
  expect(fixture.store.activeId).toBe('b');
  pointer(buttons[0], 'pointerup', 80);
  expect(fixture.store.activeId).toBe('b');
  buttons[0].click();
  expect(fixture.store.activeId).toBe('a');
});

it('ignores the captured click when releasing outside the pressed tab', () => {
  buttons[0].getBoundingClientRect = () => ({ left: 0, right: 180, top: 0, bottom: 36 }) as DOMRect;
  pointer(buttons[0], 'pointerdown', 80);
  pointer(buttons[0], 'pointerup', 185);
  buttons[0].click();
  expect(fixture.store.activeId).toBe('b');
});

it('constrains plugin detail icons to the tab icon size', async () => {
  fixture.store.tabs[0].pluginDetail = { id: 'research', name: '研究工作台' };
  await nextTick();
  const icon = root.querySelector<HTMLElement>('.desktop-tab .plugin-icon')!;
  expect(icon).not.toBeNull();
  expect(icon.style.width).toBe('15px');
  expect(icon.style.height).toBe('15px');
});

it('releases frozen tab widths automatically when a tab moves into a split pane without requiring pointerleave', async () => {
  app.unmount();
  fixture.store.panes = [{ id: 'left', tabs: ['a', 'b', 'c'], activeId: 'b' }];
  app = createApp(DesktopTabs, { paneId: 'left', detachable: true });
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  await nextTick();
  const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
  const strip = root.querySelector<HTMLElement>('.desktop-tab-strip')!;
  pointer(list, 'pointerenter', 40);

  // Move tab 'c' into a newly split right pane while store.tabs still contains it.
  fixture.store.panes = [
    { id: 'left', tabs: ['a', 'b'], activeId: 'b' },
    { id: 'right', tabs: ['c'], activeId: 'c' },
  ];
  await vi.waitFor(() => {
    expect(list.classList.contains('desktop-tab-list-frozen')).toBe(false);
    expect(strip.style.width).toBe('');
    for (const tab of list.querySelectorAll<HTMLElement>('.desktop-tab')) {
      expect(tab.style.flex).toBe('');
    }
  });
});

it('releases frozen tab widths immediately when the pane tabbar container resizes', async () => {
  let resizeCallback: ResizeObserverCallback | undefined;
  const originalResizeObserver = window.ResizeObserver;
  window.ResizeObserver = class {
    constructor(cb: ResizeObserverCallback) {
      resizeCallback = cb;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  try {
    app.unmount();
    app = createApp(DesktopTabs, { detachable: true });
    app.mount(root.querySelector('.desktop-window-tab-slot')!);
    await nextTick();
    const list = root.querySelector<HTMLElement>('.desktop-tab-list')!;
    const strip = root.querySelector<HTMLElement>('.desktop-tab-strip')!;
    const host = strip.parentElement!;
    resizeCallback?.([{ contentRect: { width: 1000 } } as ResizeObserverEntry], {} as ResizeObserver);

    pointer(list, 'pointerenter', 20);
    fixture.store.tabs.splice(2, 1);
    await nextTick();
    expect(list.classList.contains('desktop-tab-list-frozen')).toBe(true);

    // Pane shrinks on split: frozen pixel widths must clear immediately.
    resizeCallback?.([{ contentRect: { width: 500 } } as ResizeObserverEntry], {} as ResizeObserver);
    await nextTick();
    expect(host).not.toBeNull();
    expect(list.classList.contains('desktop-tab-list-frozen')).toBe(false);
    expect(strip.style.width).toBe('');
  } finally {
    window.ResizeObserver = originalResizeObserver;
  }
});

it('opens a new-page dropdown menu when right-clicking the + button and self-guards open tab menus', async () => {
  app.unmount();
  const contributions = useWorkbenchContributions();
  const runTerminal = vi.fn();
  const runGraph = vi.fn();
  const createNewEntry = vi.fn();
  const onNewDocument = vi.fn();
  const onNewTab = vi.fn();
  contributions.registerPoint('data-tables', 'fileHandlers', [
    { id: 'data-tables', component: WorkspaceIcon, matches: () => false } as never,
  ]);
  contributions.registerPoint('terminal', 'commands', [
    {
      id: 'terminal.new',
      label: '新建终端',
      placement: 'new-tab',
      available: true,
      run: runTerminal,
    } as never,
  ]);
  contributions.registerPoint('graph', 'commands', [
    {
      id: 'workbench.graph',
      label: '打开关系图谱',
      available: true,
      run: runGraph,
    } as never,
  ]);
  app = createApp(() =>
    h(DesktopTabs, {
      'onNew-document': onNewDocument,
      'onNew-tab': onNewTab,
    }),
  );
  app.provide(workbenchPrefsKey, workbench as WorkbenchPrefsContext);
  app.provide(workbenchShellKey, {
    store: fixture.store,
    workspace: fixture.store.workspace,
    documentToolItems: [],
    createNewEntry,
  } as unknown as WorkbenchShellContext);
  app.mount(root.querySelector('.desktop-window-tab-slot')!);
  await nextTick();

  const addButton = root.querySelector<HTMLButtonElement>('.desktop-tab-add')!;
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 260, clientY: 16 });
  addButton.dispatchEvent(event);
  await nextTick();
  expect(event.defaultPrevented).toBe(true);
  const menuEl = document.querySelector<HTMLElement>('.desktop-tab-context-menu')!;
  expect(menuEl).not.toBeNull();
  expect(menuEl.getAttribute('aria-label')).toBe('新建页面');
  const labels = [...menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].map((b) => b.textContent?.trim());
  expect(labels).toEqual(['新建文档', '新建数据表', '新建空白标签页', '新建终端', '打开关系图谱']);

  // Self-guard: right-clicking inside the open menu does not bubble or dismiss it.
  const bodySpy = vi.fn();
  document.body.addEventListener('contextmenu', bodySpy);
  const inner = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  menuEl.dispatchEvent(inner);
  document.body.removeEventListener('contextmenu', bodySpy);
  expect(inner.defaultPrevented).toBe(true);
  expect(bodySpy).not.toHaveBeenCalled();
  expect(document.querySelector('.desktop-tab-context-menu')).not.toBeNull();

  // Trigger contributed new-tab command
  [...menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent?.includes('新建终端'))!.click();
  await nextTick();
  expect(runTerminal).toHaveBeenCalledTimes(1);
  expect(document.querySelector('.desktop-tab-context-menu')).toBeNull();

  // Trigger data table creation
  addButton.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  await nextTick();
  [...document.querySelectorAll<HTMLButtonElement>('.desktop-tab-context-menu [role="menuitem"]')].find((b) => b.textContent?.includes('新建数据表'))!.click();
  await nextTick();
  expect(createNewEntry).toHaveBeenCalledWith('table');

  // Blank strip gap opens the tab-bar menu
  const strip = root.querySelector<HTMLElement>('.desktop-tab-strip')!;
  const stripEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  strip.dispatchEvent(stripEvent);
  await nextTick();
  expect(stripEvent.defaultPrevented).toBe(true);
  expect(document.querySelector('.desktop-tab-context-menu')?.getAttribute('aria-label')).toBe('标签栏操作');
});
