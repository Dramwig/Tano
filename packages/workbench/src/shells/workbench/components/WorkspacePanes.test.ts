// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, reactive } from 'vue';
import type { App } from 'vue';
import WorkspacePanes from './WorkspacePanes.vue';
import { dockLayout, layoutPanes, mapLayout, newPane } from '../layout/pane-layout';
import { paneDropAt } from '../layout/pane-docking';
import { windowContextKey } from '../windows/context';

const fixture = vi.hoisted(() => ({ store: null as any }));
import { registerWorkbenchStoreFactory } from '../../../shell/contracts/workbench-store';
vi.mock('@tano.page/workspace/stores/workspace', () => ({ useWorkspaceStore: () => fixture.store }));
registerWorkbenchStoreFactory(() => fixture.store);
let app: App | undefined;
let root: HTMLElement;
afterEach(() => { app?.unmount(); root?.remove(); vi.restoreAllMocks(); });

it('keeps an auxiliary window empty before registration and after its layout is removed', async () => {
  const main = newPane(['a']);
  fixture.store = reactive({
    layout: main, activePaneId: main.id, windowLayouts: {},
    documents: [{ id: 'a' }, { id: 'b' }], tabs: [{ id: 'a' }, { id: 'b' }],
    focusPane: vi.fn(),
  });
  root = document.createElement('div');
  document.body.append(root);
  app = createApp({ render: () => h(WorkspacePanes, {}, {
    default: ({ document: doc }: any) => doc ? h('textarea', { value: doc.id }) : null,
  }) });
  app.provide(windowContextKey, {
    id: 'aux-test', label: 'aux-aux-test', window, document,
    overlays: document.body, native: undefined,
  });
  app.mount(root);
  await nextTick();
  expect(root.querySelector('textarea')).toBeNull();
  expect(root.querySelector(`[data-pane-id="${main.id}"]`)).toBeNull();

  const auxiliary = newPane(['b']);
  fixture.store.windowLayouts['aux-test'] = { layout: auxiliary, activePaneId: auxiliary.id };
  await nextTick();
  expect(root.querySelector('textarea')!.value).toBe('b');
  expect(root.querySelector(`[data-pane-id="${main.id}"]`)).toBeNull();

  delete fixture.store.windowLayouts['aux-test'];
  await nextTick();
  expect(root.querySelector('textarea')).toBeNull();
  expect(root.querySelector(`[data-pane-id="${main.id}"]`)).toBeNull();
});

async function mountPanes(side: 'right' | 'bottom' = 'right', sharedTabs = false) {
  const layout = newPane(['a', 'b', 'c']);
  fixture.store = reactive({
    layout: dockLayout(layout, 'c', { paneId: layout.id, side }),
    get panes() { return layoutPanes(this.layout); },
    activePaneId: layout.id, paneDrop: undefined, assistantOpened: false,
    documents: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], focusPane: vi.fn(),
    tabs: [{ id: 'a', path: 'a.md' }, { id: 'b', path: 'b.md' }, { id: 'c', path: 'c.md' }],
  });
  const mounted = vi.fn();
  const editor = defineComponent({ setup() { mounted(); return () => h('textarea', { value: 'unsaved draft' }); } });
  root = document.createElement('div');
  document.body.append(root);
  app = createApp({ render: () => h(WorkspacePanes, { loading: fixture.store.loading }, {
    ...(sharedTabs ? {
      tabs: ({ pane }: any) => h('div', { class: 'workspace-tabbar', 'data-tab-pane-id': pane.id }),
      sidebar: () => fixture.store.assistantOpened ? h('aside', { class: 'assistant-panel' }) : null,
    } : {}),
    default: () => [!sharedTabs && h('div', { class: 'workspace-tabbar' }), h('header', { class: 'topbar' }), h(editor)],
  }) });
  app.mount(root);
  await nextTick();
  return { id: layout.id, mounted };
}

it('reserves a loading pane while retaining the old editors for flush and cancellation', async () => {
  await mountPanes('right', true);
  const previous = [...root.querySelectorAll<HTMLElement>('.workspace-pane')];
  const editors = previous.map(pane => pane.querySelector('textarea')!);
  editors[0].value = '尚未保存的输入';
  fixture.store.loading = true;
  await nextTick();
  expect(previous.every(pane => pane.style.display === 'none')).toBe(true);
  expect(editors.every(editor => editor.isConnected)).toBe(true);
  expect([...root.querySelectorAll<HTMLElement>('.workspace-pane')].filter(pane => pane.style.display !== 'none')).toHaveLength(1);
  fixture.store.loading = false;
  await nextTick();
  expect([...root.querySelectorAll('.workspace-pane textarea')]).toEqual(editors);
  expect(editors[0].value).toBe('尚未保存的输入');
});

it('shows only the active page without tabs or split controls while retaining saved drafts and layout', async () => {
  await mountPanes('right', true);
  app?.unmount();
  root.innerHTML = '';
  app = createApp({ render: () => h(WorkspacePanes, { tabsEnabled: false }, {
    tabs: ({ pane }: any) => h('div', { class: 'workspace-tabbar', 'data-tab-pane-id': pane.id }),
    default: ({ pane }: any) => h('textarea', { value: pane.activeId }),
  }) });
  app.mount(root);
  await nextTick();
  expect(root.querySelector('.workspace-pane-tabbars')).toBeNull();
  expect(root.querySelectorAll('.workspace-tabbar')).toHaveLength(0);
  expect(root.querySelectorAll('.workspace-pane-external-tabs')).toHaveLength(0);
  expect(root.querySelectorAll('.workspace-pane')).toHaveLength(1);
  expect(root.querySelector('.pane-divider, .pane-dock-preview, .workspace-panes-multiple')).toBeNull();
  expect(root.querySelector<HTMLElement>('.workspace-pane')!.style.width).toBe('100%');
  const savedLayout = JSON.stringify(fixture.store.layout);
  const documents = fixture.store.documents;
  const next = fixture.store.panes.find((pane: any) => pane.id !== fixture.store.activePaneId);
  fixture.store.activePaneId = next.id;
  fixture.store.paneDrop = { paneId: next.id, side: 'right' };
  await nextTick();
  expect(root.querySelectorAll('.workspace-pane')).toHaveLength(1);
  expect(root.querySelector('textarea')!.value).toBe(next.activeId);
  expect(root.querySelector('.pane-dock-preview')).toBeNull();
  expect(JSON.stringify(fixture.store.layout)).toBe(savedLayout);
  expect(fixture.store.documents).toBe(documents);
});

it.each(['right', 'bottom'] as const)('keeps top tabs above the assistant in a %s split without remounting editors', async side => {
  const { mounted } = await mountPanes(side, true);
  const tabs = [...root.querySelectorAll<HTMLElement>('.workspace-tabbar')];
  const panes = [...root.querySelectorAll<HTMLElement>('.workspace-pane')];
  const editors = panes.map(pane => pane.querySelector('textarea'));
  const header = root.querySelector('.workspace-pane-tabbars')!;
  expect(header.querySelectorAll('.workspace-tabbar')).toHaveLength(side === 'right' ? 2 : 1);
  expect(panes[0].querySelector('.workspace-tabbar')).toBeNull();
  expect(panes[1].querySelector('.workspace-tabbar') !== null).toBe(side === 'bottom');
  const initialLayout = JSON.stringify(fixture.store.layout);
  const initialWidths = [...header.children].map(element => (element as HTMLElement).style.width);
  fixture.store.assistantOpened = true;
  await nextTick();
  const assistant = root.querySelector('.assistant-panel')!;
  expect(assistant.parentElement).toBe(root.querySelector('.workspace-body'));
  expect(header.parentElement).toBe(assistant.parentElement!.parentElement);
  expect([...header.children].map(element => (element as HTMLElement).style.width)).toEqual(initialWidths);
  expect([...root.querySelectorAll('.workspace-tabbar')]).toEqual(tabs);
  expect(panes.map(pane => pane.querySelector('textarea'))).toEqual(editors);
  expect(JSON.stringify(fixture.store.layout)).toBe(initialLayout);
  fixture.store.assistantOpened = false;
  await nextTick();
  expect(root.querySelector('.assistant-panel')).toBeNull();
  expect(mounted).toHaveBeenCalledTimes(2);
});

it('retains top tab targets during split preview and a failed window transfer', async () => {
  const { id } = await mountPanes('right', true);
  const tabs = [...root.querySelectorAll<HTMLElement>('.workspace-pane-tabbars .workspace-tabbar')];
  fixture.store.paneDrop = { paneId: id, side: 'top' };
  await nextTick();
  expect([...root.querySelectorAll('.workspace-pane-tabbars .workspace-tabbar')]).toEqual(tabs);
  fixture.store.paneDrop = undefined;
  fixture.store.detachingTabId = 'c';
  await nextTick();
  expect(tabs[0].parentElement!.style.left).toBe('0%');
  expect(tabs[0].parentElement!.style.right).toBe('0px');
  expect(tabs[1].parentElement!.style.display).toBe('none');
  expect(tabs[1].parentElement!.hasAttribute('inert')).toBe(true);
  fixture.store.detachingTabId = '';
  await nextTick();
  expect(tabs[0].parentElement!.style.width).toBe('50%');
  expect(tabs[1].parentElement!.style.display).toBe('');
  expect([...root.querySelectorAll('.workspace-pane-tabbars .workspace-tabbar')]).toEqual(tabs);
});

it('makes room for a preview without remounting editors or persisting a split, and restores on cancel', async () => {
  const { id, mounted } = await mountPanes();
  const before = JSON.stringify(fixture.store.layout);
  const pane = root.querySelector<HTMLElement>(`[data-pane-id="${id}"]`)!;
  const editor = pane.querySelector('textarea');
  const neighbor = root.querySelectorAll<HTMLElement>('.workspace-pane')[1];
  const neighborStyle = neighbor.style.cssText;
  fixture.store.paneDrop = { paneId: id, side: 'right' };
  await nextTick();
  expect(pane.style.width).toBe('25%');
  const preview = root.querySelector<HTMLElement>('.pane-dock-preview')!;
  expect(preview.parentElement).toBe(pane.parentElement);
  expect(preview.style.left).toBe('25%');
  expect(preview.style.width).toBe('25%');
  expect(neighbor.style.cssText).toBe(neighborStyle);
  expect(JSON.stringify(fixture.store.layout)).toBe(before);
  fixture.store.paneDrop = { paneId: id, side: 'top' };
  await nextTick();
  expect(pane.style.top).toBe('50%');
  expect(pane.style.height).toBe('50%');
  fixture.store.paneDrop = undefined;
  await nextTick();
  expect(pane.style.top).toBe('0%');
  expect(pane.style.width).toBe('50%');
  expect(pane.style.height).toBe('100%');
  expect(pane.querySelector('textarea')).toBe(editor);
  expect(mounted).toHaveBeenCalledTimes(2);
  expect(root.querySelector('.pane-dock-preview')).toBeNull();
});

it('exposes each pane’s current tab path for document and attachment breadcrumbs', async () => {
  const layout = newPane(['attachment:image', 'note']);
  fixture.store = reactive({
    layout: dockLayout(layout, 'note', { paneId: layout.id, side: 'right' }),
    activePaneId: layout.id, focusPane: vi.fn(), documents: [{ id: 'note', path: 'notes/note.md' }],
    tabs: [{ id: 'attachment:image', path: 'assets/image.png' }, { id: 'note', path: 'notes/note.md' }],
  });
  root = document.createElement('div'); document.body.append(root);
  app = createApp({ render: () => h(WorkspacePanes, {}, {
    default: ({ tab, document }: any) => h('nav', { 'data-document': document?.id ?? '' }, tab?.path),
  }) });
  app.mount(root);
  await nextTick();
  expect([...root.querySelectorAll('nav')].map(nav => nav.textContent)).toEqual(['assets/image.png', 'notes/note.md']);
  expect(root.querySelector('nav')!.dataset.document).toBe('');
  fixture.store.tabs[0].path = 'images/renamed.png';
  await nextTick();
  expect(root.querySelector('nav')!.textContent).toBe('images/renamed.png');
});

it('does not refocus a pane when its native document scrollbar starts a drag', async () => {
  await mountPanes();
  const pane = root.querySelector<HTMLElement>('.workspace-pane')!;
  const scroll = document.createElement('div');
  scroll.className = 'document-layout';
  Object.defineProperties(scroll, {
    clientWidth: { value: 300 },
    offsetWidth: { value: 315 },
  });
  scroll.getBoundingClientRect = () => ({ left: 0, right: 315, top: 0, bottom: 400, width: 315, height: 400 } as DOMRect);
  pane.append(scroll);

  scroll.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 310, button: 0 }));
  expect(fixture.store.focusPane).not.toHaveBeenCalled();
  scroll.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 200, button: 0 }));
  expect(fixture.store.focusPane).toHaveBeenCalledTimes(1);
});

it('keeps the pane stable when dragging its custom document scrollbar', async () => {
  await mountPanes();
  const scrollbar = document.createElement('div');
  scrollbar.className = 'tano-scrollbar';
  const thumb = document.createElement('div');
  scrollbar.append(thumb);
  root.querySelector('.workspace-pane')!.append(scrollbar);
  thumb.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  expect(fixture.store.focusPane).not.toHaveBeenCalled();
});

it.each(['right', 'bottom'] as const)('fills a departing %s pane immediately, retaining editors until acknowledgement or rollback', async side => {
  const { mounted } = await mountPanes(side);
  const original = JSON.stringify(fixture.store.layout);
  const [kept, outgoing] = [...root.querySelectorAll<HTMLElement>('.workspace-pane')];
  const originalStyle = kept.style.cssText;
  const keptEditor = kept.querySelector('textarea'), outgoingEditor = outgoing.querySelector('textarea');
  fixture.store.activePaneId = outgoing.dataset.paneId;
  fixture.store.detachingTabId = 'c';
  await nextTick();
  expect(kept.style.width).toBe('100%');
  expect(kept.style.height).toBe('100%');
  expect(outgoing.style.display).toBe('none');
  expect(outgoing.hasAttribute('inert')).toBe(true);
  expect(kept.classList.contains('workspace-pane-active')).toBe(true);
  expect(root.querySelector('.workspace-panes-multiple, .pane-divider')).toBeNull();
  expect(root.querySelectorAll('.pane-dock-region')).toHaveLength(1);
  expect(JSON.stringify(fixture.store.layout)).toBe(original);
  expect(outgoingEditor?.isConnected).toBe(true);
  fixture.store.detachingTabId = ''; // Opening the new window failed.
  await nextTick();
  expect(kept.style.cssText).toBe(originalStyle);
  expect(outgoing.style.display).toBe('');
  expect(outgoing.querySelector('textarea')).toBe(outgoingEditor);
  fixture.store.detachingTabId = 'c';
  await nextTick();
  const expandedStyle = kept.style.cssText;
  fixture.store.layout = mapLayout(fixture.store.layout, pane => pane.tabs.includes('c') ? null : pane);
  fixture.store.detachingTabId = ''; // Successful acknowledgement closes the original tab.
  await nextTick();
  expect(kept.style.cssText).toBe(expandedStyle);
  expect(kept.querySelector('textarea')).toBe(keptEditor);
  expect(root.querySelectorAll('.workspace-pane')).toHaveLength(1);
  expect(mounted).toHaveBeenCalledTimes(2);
});

it('collapses only an emptied branch and leaves populated panes and the final pane intact', async () => {
  const { id } = await mountPanes();
  fixture.store.detachingTabId = 'a';
  await nextTick();
  expect(root.querySelectorAll('.pane-dock-region')).toHaveLength(2); // a still shares its group with b.
  fixture.store.detachingTabId = '';
  fixture.store.layout = dockLayout(fixture.store.layout, 'b', { paneId: id, side: 'bottom' });
  await nextTick();
  const neighbor = root.querySelectorAll<HTMLElement>('.workspace-pane')[2];
  const neighborStyle = neighbor.style.cssText;
  fixture.store.detachingTabId = 'b';
  await nextTick();
  expect(root.querySelector<HTMLElement>(`[data-pane-id="${id}"]`)!.style.height).toBe('100%');
  expect(neighbor.style.cssText).toBe(neighborStyle);
  expect(root.querySelectorAll('.pane-divider')).toHaveLength(1);
  fixture.store.layout = newPane(['b']);
  await nextTick();
  expect(root.querySelector<HTMLElement>('.workspace-pane')!.style.display).toBe('');
  expect(root.querySelectorAll('.pane-dock-region')).toHaveLength(1);
});

it('keeps the original narrow edge active while its visible pane is squeezed away from the pointer', async () => {
  const { id } = await mountPanes();
  const bounds = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  const region = root.querySelector<HTMLElement>(`[data-dock-pane-id="${id}"]`)!;
  region.getBoundingClientRect = () => bounds(100, 0, 800, 600);
  const pane = root.querySelector<HTMLElement>(`[data-pane-id="${id}"]`)!;
  pane.querySelector<HTMLElement>('.workspace-tabbar')!.getBoundingClientRect = () => bounds(100, 0, 400, 36);
  const hit = vi.fn((): Element => root.querySelector('.workspace-panes')!);
  // jsdom has no hit-testing implementation.
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: hit });
  try {
    fixture.store.paneDrop = { paneId: id, side: 'right' };
    await nextTick();
    pane.getBoundingClientRect = () => bounds(100, 0, 400, 600);
    for (let i = 0; i < 5; i++) expect(paneDropAt(890, 300)).toEqual({ paneId: id, side: 'right' });
    expect(paneDropAt(850, 300)).toBeUndefined(); // Interior of the green preview.
    hit.mockReturnValue(pane);
    expect(paneDropAt(495, 300)).toBeUndefined(); // The temporarily resized edge is not a new target.
    expect(paneDropAt(500, 45)).toBeUndefined(); // No upward split under the tab strip.
    expect(paneDropAt(500, 80)).toBeUndefined();
    expect(paneDropAt(110, 300)).toEqual({ paneId: id, side: 'left' });
    const strip = pane.querySelector<HTMLElement>('.workspace-tabbar')!;
    strip.dataset.tabPaneId = id;
    hit.mockReturnValue(strip);
    expect(paneDropAt(300, 18)).toEqual({ paneId: id, side: 'center', index: 0 });
  } finally {
    delete (document as Partial<Document>).elementFromPoint;
  }
});

it('animates split layout changes smoothly, skips during pointer resize, and respects reduced motion', async () => {
  const originalMatchMedia = window.matchMedia;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  });
  try {
    const { id } = await mountPanes('right', true);
    const layoutEl = root.querySelector<HTMLElement>('.workspace-layout')!;
    expect(layoutEl.classList.contains('workspace-layout-animating')).toBe(false);

    // Splitting adds a new pane with entering class and activates layout transition.
    fixture.store.layout = dockLayout(fixture.store.layout, 'b', { paneId: id, side: 'bottom' });
    await nextTick();
    expect(layoutEl.classList.contains('workspace-layout-animating')).toBe(true);
    const panes = [...root.querySelectorAll<HTMLElement>('.workspace-pane')];
    expect(panes.some((pane) => pane.classList.contains('workspace-pane-entering'))).toBe(true);

    // Starting a pointer resize cancels transitions immediately for 1:1 tracking.
    const divider = root.querySelector<HTMLElement>('.pane-divider')!;
    divider.setPointerCapture = vi.fn();
    divider.hasPointerCapture = vi.fn(() => false);
    divider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 }));
    await nextTick();
    expect(layoutEl.classList.contains('workspace-layout-resizing')).toBe(true);
    expect(layoutEl.classList.contains('workspace-layout-animating')).toBe(false);
    expect(divider.classList.contains('pane-divider-resizing')).toBe(true);
    divider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1 }));
    await nextTick();
    expect(divider.classList.contains('pane-divider-resizing')).toBe(false);

    // Reduced interface motion suppresses split layout animations.
    document.documentElement.dataset.motion = 'reduced';
    fixture.store.paneDrop = { paneId: id, side: 'left' };
    await nextTick();
    expect(layoutEl.classList.contains('workspace-layout-animating')).toBe(false);
  } finally {
    delete document.documentElement.dataset.motion;
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
  }
});

it('previews post-release pages on both sides and splits the top tabbar during drag-to-split', async () => {
  const layout = newPane(['a', 'b']);
  layout.activeId = 'b';
  fixture.store = reactive({
    layout,
    get panes() { return layoutPanes(this.layout); },
    activePaneId: layout.id,
    paneDrop: undefined as any,
    paneDropTabId: '',
    documents: [{ id: 'a', path: 'plan.md' }, { id: 'b', path: 'draft.md' }],
    tabs: [
      { id: 'a', path: 'plan.md', blank: false, document: { id: 'a', path: 'plan.md' } },
      { id: 'b', path: 'draft.md', blank: false, document: { id: 'b', path: 'draft.md' } },
    ],
    focusPane: vi.fn(),
  });
  root = document.createElement('div');
  document.body.append(root);
  app = createApp({
    render: () =>
      h(WorkspacePanes, {}, {
        tabs: ({ pane }: any) => h('div', { class: 'workspace-tabbar', 'data-tab-pane-id': pane.id }),
        default: ({ pane, document: doc, preview }: any) =>
          h('div', { class: 'pane-body', 'data-pane-body': pane.id, 'data-preview': String(!!preview) }, doc?.path ?? pane.activeId),
      }),
  });
  app.mount(root);
  await nextTick();

  expect(root.querySelector('.pane-body')?.textContent).toBe('draft.md');
  expect(root.querySelector('.workspace-pane-tabbar-preview')).toBeNull();

  // Drag active tab 'b' to the right edge to preview splitting right.
  fixture.store.paneDrop = { paneId: layout.id, side: 'right' };
  fixture.store.paneDropTabId = 'b';
  await nextTick();

  // Left pane shows post-release remaining page 'a', right preview shows dragged page 'b'.
  const leftBody = root.querySelector<HTMLElement>(`[data-pane-id="${layout.id}"] .pane-body`)!;
  const previewBody = root.querySelector<HTMLElement>('.pane-dock-preview .pane-body')!;
  expect(leftBody.textContent).toBe('plan.md');
  expect(leftBody.dataset.preview).toBe('false');
  expect(previewBody.textContent).toBe('draft.md');
  expect(previewBody.dataset.preview).toBe('true');

  // Top tabbar splits into 50% left tabbar + 50% right preview tabbar with real desktop-tab chrome.
  const sourceTabbar = root.querySelector<HTMLElement>('.workspace-pane-tabbars > .workspace-pane-tabbar:not(.workspace-pane-tabbar-preview)')!;
  const previewTabbar = root.querySelector<HTMLElement>('.workspace-pane-tabbar-preview')!;
  expect(sourceTabbar.style.width).toBe('50%');
  expect(previewTabbar.style.left).toBe('50%');
  expect(previewTabbar.querySelector('.desktop-tab.desktop-tab-active .desktop-tab-corners')).not.toBeNull();
  expect(previewTabbar.querySelector('.desktop-tab-navigation')).toBeNull();
  expect(previewTabbar.querySelector('.desktop-tab-strip')?.classList.contains('desktop-tab-strip-inset')).toBe(true);
  expect(previewTabbar.textContent).toContain('draft');
  expect(root.querySelector('.pane-dock-preview-scrim')).toBeNull();

  // Dragging to the left edge places the preview at top-left, including back/forward navigation.
  fixture.store.paneDrop = { paneId: layout.id, side: 'left' };
  await nextTick();
  const leftPreviewTabbar = root.querySelector<HTMLElement>('.workspace-pane-tabbar-preview')!;
  expect(leftPreviewTabbar.style.left).toBe('0%');
  expect(leftPreviewTabbar.querySelectorAll('.desktop-tab-navigation .icon-button')).toHaveLength(2);
  expect(leftPreviewTabbar.querySelector('.desktop-tab-strip')?.classList.contains('desktop-tab-strip-inset')).toBe(false);

  // Cancelling preview restores the single pane and removes the preview tabbar.
  fixture.store.paneDrop = undefined;
  fixture.store.paneDropTabId = '';
  await nextTick();
  expect(root.querySelector(`[data-pane-id="${layout.id}"] .pane-body`)?.textContent).toBe('draft.md');
  expect(root.querySelector('.workspace-pane-tabbar-preview')).toBeNull();
});

it('collapses a sole-tab source pane during drag preview onto another pane, while keeping multi-tab sources open', async () => {
  const initial = newPane(['a', 'b', 'c']);
  const layout = dockLayout(initial, 'c', { paneId: initial.id, side: 'right' });
  const panes = layoutPanes(layout);
  const leftPane = panes[0];
  const rightPane = panes[1];
  fixture.store = reactive({
    layout,
    get panes() { return layoutPanes(this.layout); },
    activePaneId: rightPane.id,
    paneDrop: undefined as any,
    paneDropTabId: '',
    documents: [
      { id: 'a', path: 'alpha.md' },
      { id: 'b', path: 'beta.md' },
      { id: 'c', path: 'gamma.md' },
      { id: 'd', path: 'delta.md' },
    ],
    tabs: [
      { id: 'a', path: 'alpha.md', blank: false, document: { id: 'a', path: 'alpha.md' } },
      { id: 'b', path: 'beta.md', blank: false, document: { id: 'b', path: 'beta.md' } },
      { id: 'c', path: 'gamma.md', blank: false, document: { id: 'c', path: 'gamma.md' } },
      { id: 'd', path: 'delta.md', blank: false, document: { id: 'd', path: 'delta.md' } },
    ],
    focusPane: vi.fn(),
  });
  root = document.createElement('div');
  document.body.append(root);
  app = createApp({
    render: () =>
      h(WorkspacePanes, {}, {
        tabs: ({ pane }: any) => h('div', { class: 'workspace-tabbar', 'data-tab-pane-id': pane.id }),
        default: ({ pane, document: doc }: any) =>
          h('div', { class: 'pane-body', 'data-pane-body': pane.id }, doc?.path ?? pane.activeId),
      }),
  });
  app.mount(root);
  await nextTick();

  const leftEl = () => root.querySelector<HTMLElement>(`[data-pane-id="${leftPane.id}"]`)!;
  const rightEl = () => root.querySelector<HTMLElement>(`[data-pane-id="${rightPane.id}"]`)!;

  // 1. Dragging the sole tab 'c' from right pane onto left pane's tabbar collapses the split preview to 100%.
  fixture.store.paneDrop = { paneId: leftPane.id, side: 'center', index: 2 };
  fixture.store.paneDropTabId = 'c';
  await nextTick();

  expect(leftEl().style.width).toBe('100%');
  expect(rightEl().classList.contains('workspace-pane-preview-collapsed')).toBe(true);
  expect(rightEl().style.display).not.toBe('none'); // stays mounted for WebView2 native drag lifecycle
  expect(root.querySelectorAll('.pane-divider')).toHaveLength(0);
  // Hit regions preserve committed 50/50 bounds so edge dragging cannot oscillate.
  expect(root.querySelectorAll('.pane-dock-region')).toHaveLength(2);
  const leftTabbar = root.querySelector<HTMLElement>('.workspace-pane-tabbars > .workspace-pane-tabbar:not(.workspace-pane-tabbar-preview-collapsed)')!;
  expect(leftTabbar.style.right).toBe('0px');

  // 2. Dragging the sole tab 'c' onto the shared divider (left pane's right edge) is a no-op:
  // right pane stays visible with no preview flash and no entering animation on restore.
  fixture.store.paneDrop = { paneId: leftPane.id, side: 'right' };
  await nextTick();

  expect(rightEl().classList.contains('workspace-pane-preview-collapsed')).toBe(false);
  expect(rightEl().classList.contains('workspace-pane-entering')).toBe(false);
  expect(root.querySelector('.pane-dock-preview')).toBeNull();
  expect(leftEl().style.width).toBe('50%');
  expect(rightEl().style.width).toBe('50%');
  expect(root.querySelectorAll('.pane-divider')).toHaveLength(1);

  // 3. Dragging the sole tab 'c' to left pane's left edge swaps sides cleanly (50/50, not 25/25/50).
  fixture.store.paneDrop = { paneId: leftPane.id, side: 'left' };
  await nextTick();

  expect(leftEl().style.left).toBe('50%');
  expect(leftEl().style.width).toBe('50%');
  const preview = root.querySelector<HTMLElement>('.pane-dock-preview')!;
  expect(preview.style.left).toBe('0%');
  expect(preview.style.width).toBe('50%');
  expect(rightEl().classList.contains('workspace-pane-preview-collapsed')).toBe(true);
  expect(root.querySelectorAll('.pane-divider')).toHaveLength(0);

  // 4. When the right pane has another tab ('d'), dragging 'c' onto left pane keeps the right pane open showing 'd'.
  rightPane.tabs = ['d', 'c'];
  rightPane.activeId = 'c';
  fixture.store.paneDrop = { paneId: leftPane.id, side: 'center', index: 2 };
  await nextTick();

  expect(rightEl().classList.contains('workspace-pane-preview-collapsed')).toBe(false);
  expect(leftEl().style.width).toBe('50%');
  expect(rightEl().style.width).toBe('50%');
  expect(rightEl().querySelector('.pane-body')?.textContent).toBe('delta.md');
  expect(root.querySelectorAll('.pane-divider')).toHaveLength(1);

  // Cancelling restores everything cleanly.
  fixture.store.paneDrop = undefined;
  fixture.store.paneDropTabId = '';
  await nextTick();
  expect(rightEl().querySelector('.pane-body')?.textContent).toBe('gamma.md');
});

it('renders a single top-level overlay across split panes and keeps editors mounted while covered', async () => {
  const layout = newPane(['a', 'b']);
  fixture.store = reactive({
    layout: dockLayout(layout, 'b', { paneId: layout.id, side: 'right' }),
    get panes() { return layoutPanes(this.layout); },
    activePaneId: layout.id,
    covered: false,
    documents: [{ id: 'a' }, { id: 'b' }],
    tabs: [{ id: 'a', path: 'a.md' }, { id: 'b', path: 'b.md' }],
    focusPane: vi.fn(),
  });
  const mounted = vi.fn();
  const editor = defineComponent({ setup() { mounted(); return () => h('textarea', { value: 'draft' }); } });
  root = document.createElement('div');
  document.body.append(root);
  app = createApp({
    render: () => h(WorkspacePanes, { covered: fixture.store.covered }, {
      default: () => h(editor),
      overlay: () => h('button', { class: 'assistant-launcher', type: 'button' }, 'assistant'),
    }),
  });
  app.mount(root);
  await nextTick();

  const panes = [...root.querySelectorAll<HTMLElement>('.workspace-pane')];
  expect(panes).toHaveLength(2);
  expect(root.querySelectorAll('.assistant-launcher')).toHaveLength(1);
  expect(root.querySelector('.assistant-launcher')!.closest('.workspace-pane')).toBeNull();
  expect(root.querySelector('.assistant-launcher')!.parentElement).toBe(root.querySelector('.workspace-panes'));

  fixture.store.covered = true;
  await nextTick();
  expect(root.querySelector('.workspace-panes')!.classList.contains('workspace-panes-covered')).toBe(true);
  expect(panes.every(pane => pane.hasAttribute('inert'))).toBe(true);
  expect(mounted).toHaveBeenCalledTimes(2);

  fixture.store.covered = false;
  await nextTick();
  expect(root.querySelector('.workspace-panes')!.classList.contains('workspace-panes-covered')).toBe(false);
  expect(panes.every(pane => !pane.hasAttribute('inert'))).toBe(true);
  expect(mounted).toHaveBeenCalledTimes(2);
});
