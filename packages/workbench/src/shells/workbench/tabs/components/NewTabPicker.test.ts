// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, nextTick, reactive } from 'vue';
import type { App } from 'vue';
import NewTabPicker from './NewTabPicker.vue';
import { createPinia, setActivePinia } from 'pinia';
import { useWorkbenchContributions } from '../../../../shell/contributions/registry';

const fixture = vi.hoisted(() => ({ store: null as any }));
import { registerWorkbenchStoreFactory } from '../../../../shell/contracts/workbench-store';
vi.mock('@tano.page/workspace/stores/workspace', () => ({ useWorkspaceStore: () => fixture.store }));
registerWorkbenchStoreFactory(() => fixture.store);
let app: App, root: HTMLDivElement, trigger: HTMLButtonElement;
const close = vi.fn(),
  create = vi.fn(),
  createTable = vi.fn();
const files = [
  { id: 'one', path: '项目/计划.md', kind: 'file', modified: 1 },
  { id: 'two', path: '归档/计划.md', kind: 'file', modified: 3 },
  { id: 'three', path: '说明.markdown', kind: 'file', modified: 2 },
  { id: 'image', path: '图片.png', kind: 'file', modified: 4 },
  { id: 'folder', path: '文件夹.md', kind: 'directory', modified: 5 },
];
const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
const input = () => document.querySelector<HTMLInputElement>('[role="combobox"]')!;
async function search(text: string) {
  input().value = text;
  input().dispatchEvent(new Event('input', { bubbles: true }));
  await nextTick();
}
async function mount(readOnly = false, pinia?: ReturnType<typeof createPinia>) {
  fixture.store.workspace.readOnly = readOnly;
  app = createApp(NewTabPicker, { onClose: close, onNewDocument: create, onNewTable: createTable });
  if (pinia) app.use(pinia);
  app.mount(root);
  await nextTick();
  for (const option of options()) option.scrollIntoView = vi.fn();
}
beforeEach(() => {
  vi.clearAllMocks();
  fixture.store = reactive({
    workspace: { id: 'workspace', name: '同页', files, readOnly: false },
    documents: [{ id: 'one' }],
    tabs: [{ id: 'one' }],
    dataTableRecords: [],
    openDataTable: vi.fn(async (id) => {
      fixture.store.activeId = `table:${id}`;
    }),
    activeId: 'one',
    busy: false,
    fatal: '',
    openFile: vi.fn(async (file) => {
      fixture.store.activeId = file.path.endsWith('.table.json') ? `table:${file.id}` : file.id;
    }),
  });
  root = document.createElement('div');
  trigger = document.createElement('button');
  document.body.append(root, trigger);
  trigger.focus();
});
afterEach(() => {
  app?.unmount();
  root.remove();
  trigger.remove();
  vi.restoreAllMocks();
});

it('focuses search and groups open Markdown documents before recently modified files', async () => {
  await mount();
  expect(document.activeElement).toBe(input());
  expect(options().map((row) => row.dataset.tooltip ?? '')).toEqual([
    '',
    '',
    '项目/计划.md',
    '归档/计划.md',
    '说明.markdown',
  ]);
  expect(document.querySelectorAll('.new-tab-group')).toHaveLength(2);
  options()[0].click();
  expect(create).toHaveBeenCalledOnce();
  expect(fixture.store.openFile).not.toHaveBeenCalled();
});
it('finds a document by title and folder, then opens the selected result with Enter', async () => {
  await mount();
  await search('归档 计划');
  expect(options()).toHaveLength(1);
  expect(options()[0].getAttribute('aria-selected')).toBe('true');
  input().dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }),
  );
  expect(fixture.store.openFile).not.toHaveBeenCalled();
  input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await nextTick();
  expect(fixture.store.openFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'two' }));
  expect(close).toHaveBeenCalledOnce();
});
it('allows opening existing tabs in a read-only workspace without offering creation', async () => {
  await mount(true);
  expect(options()).toHaveLength(3);
  options()[0].click();
  await nextTick();
  expect(fixture.store.openFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'one' }));
  expect(create).not.toHaveBeenCalled();
  expect(createTable).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});
it('supports keyboard selection and leaves the picker open after an open failure', async () => {
  fixture.store.openFile.mockImplementation(async () => {
    fixture.store.fatal = '文件已移走';
  });
  await mount();
  await search('计划');
  expect(options()).toHaveLength(2);
  expect(options()[0].getAttribute('aria-selected')).toBe('true');
  input().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  await nextTick();
  expect(options()[1].getAttribute('aria-selected')).toBe('true');
  options()[1].click();
  await vi.waitFor(() =>
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('文件已移走'),
  );
  expect(close).not.toHaveBeenCalled();
});
it('shows an empty result and restores focus when dismissed', async () => {
  await mount(true);
  await search('不存在');
  expect(options()).toHaveLength(0);
  expect(document.querySelector('.new-tab-empty')?.textContent).toContain('没有找到匹配的文档');
  input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(close).toHaveBeenCalledOnce();
  const restoreFocus = vi.spyOn(trigger, 'focus');
  // The host removes the picker in response to close.
  app.unmount();
  expect(restoreFocus).toHaveBeenCalled();
  expect(document.activeElement).toBe(trigger);
});

it('offers table creation and opens existing tables without turning them into documents', async () => {
  fixture.store.workspace.files = [
    ...files,
    { id: 'abcdef', path: '项目/配件选择.table.json', kind: 'file', modified: 6 },
  ];
  await mount();
  const createTableOption = options().find((option) => option.textContent?.includes('新建数据表'));
  expect(createTableOption).toBeTruthy();
  createTableOption!.click();
  expect(createTable).toHaveBeenCalledOnce();
  await search('配件');
  expect(options()).toHaveLength(1);
  input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await nextTick();
  expect(fixture.store.openFile).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'abcdef', path: '项目/配件选择.table.json' }),
  );
  expect(options()[0].dataset.tooltip).toBe('项目/配件选择.table.json');
  expect(close).toHaveBeenCalledOnce();
});

it('withdraws module actions from an open picker without dispatching detached choices', async () => {
  const pinia = createPinia();
  setActivePinia(pinia);
  try {
    const registry = useWorkbenchContributions(pinia);
    const run = vi.fn();
    const withdraw = registry.register({ id: 'test-picker', contributions: { commands: [
      { id: 'test.open', placement: 'new-tab', label: '测试入口', run },
      { id: 'test.off', placement: 'new-tab', label: '停用入口', available: false, run },
    ] } });
    await mount(false, pinia);
    expect(options().some(row => row.textContent?.includes('停用入口'))).toBe(false);
    const old = options().find(row => row.textContent?.includes('测试入口'));
    expect(old).toBeDefined();
    await withdraw();
    await nextTick();
    expect(old!.isConnected).toBe(false);
    const replacement = vi.fn();
    const removeReplacement = registry.register({
      id: 'test-picker',
      contributions: { commands: [
        { id: 'test.open', placement: 'new-tab', label: '新版入口', run: replacement },
      ] },
    });
    await nextTick();
    old!.click();
    await nextTick();
    expect(run).not.toHaveBeenCalled();
    expect(replacement).not.toHaveBeenCalled();
    const current = options().find(row => row.textContent?.includes('新版入口'))!;
    await vi.waitFor(() => expect(current.disabled).toBe(false));
    current.click();
    await nextTick();
    expect(replacement).toHaveBeenCalledOnce();
    await removeReplacement();
  } finally {
    setActivePinia(undefined);
  }
});

it('merges deduplicated full-text search results with highlighted previews under 正文内容', async () => {
  const query = reactive({ value: '关键词' });
  const searchResults = reactive([
    { id: 'one', path: '项目/计划.md', kind: 'file' as const, modified: 1, preview: '这里包含关键词内容' },
    { id: 'three', path: '说明.markdown', kind: 'file' as const, modified: 2, preview: '正文里的关键词片段' },
  ]);
  app = createApp(NewTabPicker, {
    query: query.value,
    searchResults,
    onClose: close,
    onNewDocument: create,
    onNewTable: createTable,
  });
  app.mount(root);
  await nextTick();
  const groups = [...document.querySelectorAll('.new-tab-group')].map((el) => el.textContent?.trim());
  expect(groups).toEqual(['正文内容']);
  const previews = [...document.querySelectorAll('.new-tab-choice-preview')];
  expect(previews).toHaveLength(2);
  expect(previews[0].querySelector('mark')?.textContent).toBe('关键词');
  input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await nextTick();
  expect(fixture.store.openFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'one' }));
  expect(close).toHaveBeenCalledOnce();
});
