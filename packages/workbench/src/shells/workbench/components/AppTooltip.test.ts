// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, type App } from 'vue';
import BlockExample from '@tano.page/distro-docs/settings/components/examples/BlockExample.vue';
import SettingExample from '@tano.page/distro-docs/settings/components/examples/SettingExample.vue';
import CapabilityExample from '@tano.page/distro-docs/workspace/components/CapabilityExample.vue';
import { useWorkbenchContributions } from '../../../shell/contributions/registry';
import AppTooltip from './AppTooltip.vue';
import WorkspaceBreadcrumb from './sidebar/WorkspaceBreadcrumb.vue';
import { settingHint } from '../../../settings/setting-examples';
import { windowContextKey } from '../windows/context';

// Rendering engines are exercised in browser tests; these tests cover hint lifecycle/props.
vi.mock('@tano.page/distro-docs/settings/components/examples/RenderedExample.vue', () => ({ default: { props: { markdown: String, source: String, folded: Boolean }, template: '<div class="rendered-example" inert :data-markdown="markdown" :data-source="source" :data-folded="folded" />' } }));
vi.mock('@tano.page/distro-docs/settings/components/examples/SourceExample.vue', () => ({ default: { props: ['markdown'], template: '<div data-renderer="source" :data-markdown="markdown" />' } }));
vi.mock('@tano.page/distro-docs/settings/components/examples/ExampleViewport.vue', () => ({ default: { template: '<div><slot /></div>' } }));

let app: App | undefined;
let root: HTMLElement;
let button: HTMLButtonElement;
const hint = () => document.querySelector<HTMLElement>('.app-tooltip');
it('reuses setting demonstrations for hover and focus, updates scenes, and dismisses only the hint on Escape', async () => {
  for (const [name, value] of Object.entries(settingHint('editing-preview-math'))) button.setAttribute(name, String(value));
  button.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(250); await flush();
  expect(hint()?.querySelector('.setting-example')?.getAttribute('data-scene')).toBe('math');
  expect(hint()?.querySelector('.demo-after[data-source="math"]')).not.toBeNull();
  button.dataset.tooltipSetting = 'editing-folding'; await flush();
  expect(hint()?.querySelector('.demo-after[data-folded="true"]')).not.toBeNull();
  const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  window.dispatchEvent(escape); await flush();
  expect(escape.defaultPrevented).toBe(true);
  expect(hint()).toBeNull();
  button.focus(); await flush();
  expect(hint()?.querySelector('.setting-example')?.getAttribute('data-scene')).toBe('folding');
});
it('renders block examples to the right and updates the heading level without editing content', async () => {
  button.dataset.tooltip = '3 级标题';
  button.dataset.tooltipBlock = 'heading';
  button.dataset.tooltipBlockValue = '3';
  button.dataset.tooltipPlacement = 'right';
  button.getBoundingClientRect = () => new DOMRect(100, 200, 326, 28);
  button.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(250); await flush();
  expect(hint()?.querySelector<HTMLElement>('.rendered-example')?.dataset.markdown).toContain('### 在灯塔下等日落');
  expect(hint()?.style.left).toBe('428px');
  expect(hint()?.querySelector('.rendered-example')?.hasAttribute('inert')).toBe(true);
  button.dataset.tooltipBlockValue = '1'; await flush();
  expect(hint()?.querySelector<HTMLElement>('.rendered-example')?.dataset.markdown).toContain('# 周末去看海');
  button.hidden = true; await flush();
  expect(hint()).toBeNull();
});
it('shows only rendered capability examples using the shared hover and focus hint', async () => {
  button.dataset.tooltip = 'Mermaid 图表';
  button.dataset.tooltipExample = 'mermaid';
  button.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(250); await flush();
  expect(hint()?.querySelector('pre')).toBeNull();
  expect(hint()?.textContent).not.toContain('语法示例');
  expect(hint()?.querySelector<HTMLElement>('.rendered-example')?.dataset.markdown).toContain('flowchart LR');
  button.dataset.tooltipExample = 'superscript';
  await flush();
  expect(hint()?.querySelector<HTMLElement>('.rendered-example')?.dataset.markdown).toBe('x^2^');
  const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
  window.dispatchEvent(escape); await flush();
  expect(escape.defaultPrevented).toBe(true);
  expect(hint()).toBeNull();
  button.focus(); await flush();
  expect(hint()?.querySelector<HTMLElement>('.rendered-example')?.dataset.markdown).toBe('x^2^');
  button.dataset.tooltipExample = 'unknown';
  await flush();
  expect(hint()?.querySelector('.capability-example')).toBeNull();
});
async function flush() {
  await nextTick();
  await vi.dynamicImportSettled();
  await nextTick();
}
beforeEach(() => {
  vi.useFakeTimers();
  root = document.createElement('div');
  button = document.createElement('button');
  button.dataset.tooltip = '斜体';
  button.dataset.tooltipShortcut = 'Mod+I';
  button.setAttribute('aria-describedby', 'existing');
  button.getBoundingClientRect = () => new DOMRect(20, 200, 30, 30);
  button.getClientRects = () => [button.getBoundingClientRect()] as unknown as DOMRectList;
  document.body.append(root, button);
  const pinia = createPinia();
  setActivePinia(pinia);
  useWorkbenchContributions(pinia).registerPoint('editor.markdown', 'regions', [
    { id: 'capability-example', component: CapabilityExample },
    { id: 'block-example', component: BlockExample },
    { id: 'setting-example', component: SettingExample },
  ]);
  app = createApp(AppTooltip);
  app.use(pinia);
  app.mount(root);
});
afterEach(() => {
  app?.unmount(); root.remove(); button.remove(); vi.useRealTimers(); vi.restoreAllMocks();
});
it('keeps delegated hints in the auxiliary document', async () => {
  app!.unmount();
  const frame = document.createElement('iframe');
  root.append(frame);
  const target = frame.contentWindow!;
  const mount = target.document.createElement('div');
  target.document.body.append(mount, button);
  app = createApp(AppTooltip);
  app.provide(windowContextKey, {
    id: 'aux-test', label: 'aux-aux-test', window: target, document: target.document,
    overlays: target.document.body, native: undefined,
  });
  app.mount(mount);
  button.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(250);
  await flush();
  expect(target.document.querySelector('.app-tooltip')?.textContent).toBe('斜体Ctrl + I');
  expect(hint()).toBeNull();
});
it('supports delegated hover on disabled controls and preserves existing descriptions', async () => {
  button.disabled = true;
  button.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  expect(hint()).toBeNull();
  await vi.advanceTimersByTimeAsync(250); await flush();
  expect(hint()?.textContent).toBe('斜体Ctrl + I');
  expect(button.getAttribute('aria-describedby')).toBe(`existing ${hint()?.id}`);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await flush();
  expect(hint()).toBeNull();
  expect(button.getAttribute('aria-describedby')).toBe('existing');
});
it.each([
  ['Win32', 'Ctrl'],
  ['MacIntel', '⌘'],
])('shows %s link hints, updates Wiki targets, and hides hints while editing Wiki source', async (platform, modifier) => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
  const prose = document.createElement('div');
  prose.className = 'tano-prose';
  const link = document.createElement('a');
  link.href = '#';
  link.textContent = 'Target';
  link.getClientRects = button.getClientRects;
  prose.append(link);
  document.body.append(prose);
  try {
    link.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(250); await flush();
    expect(hint()?.textContent).toBe(`${modifier} + 点击跳转`);
    link.className = 'tano-wiki-link';
    link.dataset.markdownSource = '[[Target]]';
    await flush();
    expect(hint()?.textContent).toBe(`[[Target]] · ${modifier} + 点击跳转`);
    link.classList.add('tano-live-wiki');
    await flush();
    expect(hint()).toBeNull();
    expect(link.hasAttribute('aria-describedby')).toBe(false);
  } finally { prose.remove(); }
});
it('updates active hints and removes them when a dynamic button is removed', async () => {
  button.focus(); await flush();
  expect(hint()).not.toBeNull();
  button.dataset.tooltip = '新的名称';
  delete button.dataset.tooltipShortcut;
  await flush();
  expect(hint()?.textContent).toBe('新的名称');
  button.remove(); await flush();
  expect(hint()).toBeNull();
  expect(button.getAttribute('aria-describedby')).toBe('existing');
});
it('allows moving into the hint, but dismisses on scroll and unmount', async () => {
  button.focus(); await flush();
  const element = hint()!;
  root.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(150);
  expect(hint()).toBe(element);
  button.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: element }));
  await vi.advanceTimersByTimeAsync(150);
  expect(hint()).toBe(element);
  document.dispatchEvent(new Event('scroll')); await flush();
  expect(hint()).toBeNull();
  button.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); await flush();
  app!.unmount(); app = undefined; await flush();
  expect(hint()).toBeNull();
  expect(button.getAttribute('aria-describedby')).toBe('existing');
  button.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
  await vi.advanceTimersByTimeAsync(300);
  expect(hint()).toBeNull();
});
it('does not show a tooltip for touch input or a hidden control', async () => {
  const touch = new MouseEvent('pointerover', { bubbles: true });
  Object.defineProperty(touch, 'pointerType', { value: 'touch' });
  button.dispatchEvent(touch);
  await vi.advanceTimersByTimeAsync(300);
  expect(hint()).toBeNull();
  button.hidden = true;
  button.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); await flush();
  expect(hint()).toBeNull();
});

it('does not reopen hints when a pointer selection restores breadcrumb focus', async () => {
  const navigationRoot = document.createElement('div');
  document.body.append(navigationRoot);
  const navigation = createApp({ render: () => h(WorkspaceBreadcrumb, {
    workspaceId: 'workspace', workspaceName: 'Workspace', path: 'folder/old.md',
    entries: [
      { id: 'folder', path: 'folder', name: 'folder', kind: 'directory', size: 0, modified: 0 },
      { id: 'new', path: 'folder/new.md', name: 'new.md', kind: 'file', size: 0, modified: 0 },
    ],
  }) });
  navigation.mount(navigationRoot);
  try {
    const trigger = navigationRoot.querySelector<HTMLButtonElement>('[data-tooltip="folder"]')!;
    const menuTrigger = navigationRoot.querySelector<HTMLButtonElement>('[aria-label="浏览目录：folder"]')!;
    trigger.getClientRects = button.getClientRects;
    menuTrigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    menuTrigger.click(); await flush();
    const row = document.querySelector<HTMLButtonElement>('[data-path="folder/new.md"]')!;
    row.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    row.click(); await flush();
    expect(document.activeElement).toBe(menuTrigger);
    expect(document.querySelector('.breadcrumb-menu')).toBeNull();
    await vi.advanceTimersByTimeAsync(300); await flush();
    expect(hint()).toBeNull();

    trigger.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(250); await flush();
    expect(hint()?.textContent).toBe('folder');
    trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    trigger.blur();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    trigger.focus(); await flush();
    expect(hint()?.textContent).toBe('folder');
  } finally {
    navigation.unmount(); navigationRoot.remove();
  }
});

it('only shows truncated tooltips when a target element actually overflows', async () => {
  const card = document.createElement('div');
  card.dataset.tooltip = '完整标题 · 10:15 – 12:00';
  card.dataset.tooltipTruncated = 'strong';
  card.getClientRects = button.getClientRects;
  const title = document.createElement('strong');
  title.textContent = '完整标题';
  let scrollWidth = 80;
  let clientWidth = 80;
  Object.defineProperty(title, 'scrollWidth', { get: () => scrollWidth });
  Object.defineProperty(title, 'clientWidth', { get: () => clientWidth });
  card.append(title);
  document.body.append(card);
  try {
    card.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(250); await flush();
    expect(hint()).toBeNull();

    card.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
    scrollWidth = 140;
    card.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(250); await flush();
    expect(hint()?.textContent).toBe('完整标题 · 10:15 – 12:00');
  } finally {
    card.remove();
  }
});

it('suppresses hover hints while a button is held and hides active hints on dragstart', async () => {
  button.dataset.tooltip = '新标签页';
  button.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, buttons: 1 }));
  await vi.advanceTimersByTimeAsync(250); await flush();
  expect(hint()).toBeNull();

  button.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, buttons: 0 }));
  await vi.advanceTimersByTimeAsync(250); await flush();
  expect(hint()?.textContent).toContain('新标签页');

  button.dispatchEvent(new Event('dragstart', { bubbles: true }));
  await flush();
  expect(hint()).toBeNull();
});
