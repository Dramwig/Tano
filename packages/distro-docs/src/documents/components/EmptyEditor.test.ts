// @vitest-environment jsdom
import { createApp, nextTick } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { BROWSER_VIEW_ID } from '../../browser/types';
import { useTerminalStore } from '../../terminal/store';
import { TERMINAL_VIEW_ID } from '../../terminal/types';
import { MAIL_TAB_ID } from '../../mail/types';
import EmptyEditor from './EmptyEditor.vue';
import {
  compactDisplayDir,
  deduplicateWorkspaceFiles,
  detectLauncherInputIntent,
  scoreFileSearchMatch,
} from './launcher-utils';

let host: HTMLElement | undefined;
let cleanup: (() => void) | undefined;

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  host?.remove();
  host = undefined;
});

function mountEmptyEditor(options?: {
  tabId?: string;
  autoFocusBlank?: boolean;
  recentOpened?: Record<string, number>;
  commands?: Array<{
    id: string;
    label: string;
    keywords?: string;
    shortcut?: string;
    run: () => void;
    placement?: 'new-tab';
  }>;
  withMail?: boolean;
  withBrowser?: boolean;
  withTerminal?: boolean;
}) {
  const pinia = createPinia();
  configureWorkbench(pinia, {
    adapter: {
      open: async () => null,
      refresh: async () => {
        throw new Error('unused');
      },
      read: async () => {
        throw new Error('unused');
      },
      write: async () => {
        throw new Error('unused');
      },
      create: async () => {
        throw new Error('unused');
      },
      rename: async () => {
        throw new Error('unused');
      },
      remove: async () => {
        throw new Error('unused');
      },
    } as never,
    native: false,
    mobile: false,
  });
  setActivePinia(pinia);

  const store = useWorkspaceStore(pinia);
  store.workspace = {
    id: 'ws-1',
    name: 'Test',
    path: '/test',
    readOnly: false,
    files: [
      {
        id: 'doc-daily-dir',
        path: 'obsidian-notes/10-Journal/Daily/2024-03-18.md',
        name: '2024-03-18.md',
        kind: 'file',
        size: 10,
        modified: Date.now() - 60_000,
      },
      {
        id: 'doc-daily-title',
        path: 'obsidian-notes/99-Templates/Daily 模板.md',
        name: 'Daily 模板.md',
        kind: 'file',
        size: 10,
        modified: Date.now() - 86_400_000,
      },
    ],
  } as never;
  if (options?.recentOpened) {
    store.recentOpened = options.recentOpened;
  }
  vi.spyOn(store, 'consumeBlankTabFocus').mockReturnValue(Boolean(options?.autoFocusBlank));
  const openFile = vi.spyOn(store, 'openFile').mockResolvedValue();
  const openViewTab = vi.spyOn(store, 'openViewTab').mockImplementation(() => {});
  const openResourceTab = vi.spyOn(store, 'openResourceTab').mockImplementation(() => {});

  const contributions = useWorkbenchContributions(pinia);
  if (options?.withMail) {
    contributions.register({
      id: 'test.mail',
      contributions: {
        views: [{ id: MAIL_TAB_ID } as never],
      },
    });
  }
  if (options?.withBrowser) {
    contributions.register({
      id: 'test.browser',
      contributions: {
        views: [{ id: BROWSER_VIEW_ID } as never],
      },
    });
  }
  const terminal = useTerminalStore(pinia);
  const createTerminalSession = vi.spyOn(terminal, 'createSession').mockResolvedValue({
    id: 'term-1',
    tabId: 'terminal:term-1',
  } as never);
  const writeTerminal = vi.spyOn(terminal, 'write').mockResolvedValue();
  if (options?.withTerminal) {
    contributions.register({
      id: 'test.terminal',
      contributions: {
        views: [{ id: TERMINAL_VIEW_ID } as never],
      },
    });
  }
  if (options?.commands?.length) {
    contributions.register({
      id: 'test.commands',
      contributions: {
        commands: options.commands as never,
      },
    });
  }

  const emitted: { create: number; open: number; search: Array<string | undefined> } = {
    create: 0,
    open: 0,
    search: [],
  };
  const app = createApp(EmptyEditor, {
    tabId: options?.tabId ?? 'blank:1',
    onCreate: () => {
      emitted.create++;
    },
    onOpen: () => {
      emitted.open++;
    },
    onSearch: (q?: string) => {
      emitted.search.push(q);
    },
  });
  app.use(pinia);
  app.provide(workbenchShellKey, {
    workbenchCommands: options?.commands ?? [],
  } as never);
  app.mount(host!);
  cleanup = () => app.unmount();

  return {
    store,
    contributions,
    openFile,
    openViewTab,
    openResourceTab,
    createTerminalSession,
    writeTerminal,
    emitted,
    root: host!,
  };
}

describe('launcher-utils', () => {
  it('deduplicates overlapping unified-space mounts by keeping the deeper mount', () => {
    const files = [
      {
        id: 'shallow',
        path: 'Desktop/obsidian-notes/10-Journal/Daily/2024-02-13.md',
        name: '2024-02-13.md',
        kind: 'file' as const,
        size: 10,
        modified: 100,
      },
      {
        id: 'deep',
        path: 'obsidian-notes/10-Journal/Daily/2024-02-13.md',
        name: '2024-02-13.md',
        kind: 'file' as const,
        size: 10,
        modified: 100,
      },
    ];
    const mounts = [
      { prefix: 'Desktop', path: 'C:\\Users\\demo\\Desktop' },
      { prefix: 'obsidian-notes', path: 'C:\\Users\\demo\\Desktop\\obsidian-notes' },
    ];
    const result = deduplicateWorkspaceFiles(files, mounts);
    expect(result.map((f) => f.id)).toEqual(['deep']);
  });

  it('deduplicates nested Windows mounts whose folder names contain uppercase letters', () => {
    const files = [
      { id: 'shallow', path: 'Desktop/Tano-文件预览测试/新建文档 4.md', name: '新建文档 4.md', kind: 'file' as const, size: 1, modified: 1 },
      { id: 'deep', path: 'Tano-文件预览测试/新建文档 4.md', name: '新建文档 4.md', kind: 'file' as const, size: 1, modified: 1 },
    ];
    const mounts = [
      { prefix: 'Desktop', path: 'C:\\Users\\demo\\Desktop' },
      { prefix: 'Tano-文件预览测试', path: 'C:\\Users\\demo\\Desktop\\Tano-文件预览测试' },
    ];
    expect(deduplicateWorkspaceFiles(files, mounts).map((f) => f.id)).toEqual(['deep']);
  });

  it('compacts paths to mount › leaf directory', () => {
    expect(compactDisplayDir('obsidian-notes/10-Journal/Daily/2024-02-13.md')).toBe(
      'obsidian-notes › Daily',
    );
    expect(compactDisplayDir('Tano-文件预览测试/新建文档 4.md')).toBe('Tano-文件预览测试');
    expect(compactDisplayDir('root.md')).toBe('');
  });

  it('ranks filename matches above path-only matches', () => {
    expect(scoreFileSearchMatch({ path: 'obsidian-notes/99-Templates/Daily 模板.md' }, 'daily')).toBe(3);
    expect(scoreFileSearchMatch({ path: 'obsidian-notes/10-Journal/Daily/2024-03-18.md' }, 'daily')).toBe(1);
  });

  it('detects URLs, shell commands, and general queries adaptively', () => {
    expect(detectLauncherInputIntent('github.com')).toMatchObject({ kind: 'url', url: 'https://github.com/' });
    expect(detectLauncherInputIntent('localhost:3000')).toMatchObject({ kind: 'url', url: 'http://localhost:3000/' });
    expect(detectLauncherInputIntent('git status')).toEqual({ kind: 'shell', command: 'git status', explicit: false });
    expect(detectLauncherInputIntent('$ echo hello')).toEqual({ kind: 'shell', command: 'echo hello', explicit: true });
    expect(detectLauncherInputIntent('npm run dev && ls')).toEqual({ kind: 'shell', command: 'npm run dev && ls', explicit: false });
    expect(detectLauncherInputIntent('周报')).toEqual({ kind: 'general' });
    expect(detectLauncherInputIntent('12')).toEqual({ kind: 'general' });
  });
});

describe('EmptyEditor unified workbench launcher', () => {
  it('routes new chats and explicit questions through the active assistant service', async () => {
    const { store, contributions, root } = mountEmptyEditor();
    const openPage = vi.fn();
    const askInNewSession = vi.fn();
    const unregister = contributions.register({
      id: 'test.assistant',
      contributions: {
        services: [{
          id: 'assistant', assistant: { available: true, loading: false }, openPage, askInNewSession,
        } as never],
      },
    });
    await nextTick();
    const chat = () => [...root.querySelectorAll<HTMLButtonElement>('.launcher-action-pill')]
      .find(button => button.textContent?.includes('AI 助手'));
    chat()!.click();
    expect(openPage).toHaveBeenCalledWith(store, undefined, true);
    const input = root.querySelector<HTMLInputElement>('.launcher-search-input')!;
    input.value = '  生成周报  ';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(askInNewSession).not.toHaveBeenCalled();
    root.querySelector<HTMLButtonElement>('.launcher-hit-ai')!.click();
    expect(askInNewSession).toHaveBeenCalledWith('生成周报');
    await unregister();
    await nextTick();
    expect(chat()).toBeUndefined();
  });

  it('renders single-row primary pills, moves secondary views to overflow menu, and shows dynamic shortcuts', async () => {
    const calendarRun = vi.fn();
    const graphRun = vi.fn();
    const terminalRun = vi.fn();
    const { openFile, openViewTab, emitted, root } = mountEmptyEditor({
      withMail: true,
      recentOpened: { 'doc-daily-title': Date.now() },
      commands: [
        { id: 'workbench.open', label: '打开文档', shortcut: 'Mod+O', run: () => {} },
        { id: 'workbench.search', label: '查找文档', shortcut: 'Mod+K', run: () => {} },
        { id: 'workbench.calendar', label: '打开日历', run: calendarRun },
        { id: 'workbench.graph', label: '打开关系图谱', run: graphRun },
        { id: 'terminal.new', label: '新建终端', placement: 'new-tab', run: terminalRun },
      ],
    });
    await nextTick();

    const pills = [...root.querySelectorAll<HTMLButtonElement>('.launcher-action-pill:not(.launcher-more-trigger)')];
    const labels = pills.map((btn) => btn.textContent?.trim() ?? '');
    expect(labels).toEqual(['新建文档', '日历', '邮箱', '终端']);
    expect(labels).not.toContain('打开文件');

    pills.find((btn) => btn.textContent?.includes('新建文档'))!.click();
    expect(emitted.create).toBe(1);
    pills.find((btn) => btn.textContent?.includes('日历'))!.click();
    expect(calendarRun).toHaveBeenCalledOnce();
    pills.find((btn) => btn.textContent?.includes('邮箱'))!.click();
    expect(openViewTab).toHaveBeenCalledWith(MAIL_TAB_ID);
    pills.find((btn) => btn.textContent?.includes('终端'))!.click();
    expect(terminalRun).toHaveBeenCalledOnce();

    // Secondary items live in the overflow menu.
    root.querySelector<HTMLButtonElement>('.launcher-more-trigger')!.click();
    await nextTick();
    const moreItems = [...root.querySelectorAll<HTMLButtonElement>('.launcher-more-item')];
    expect(moreItems.map((btn) => btn.textContent?.trim())).toContain('关系图谱');
    moreItems.find((btn) => btn.textContent?.includes('关系图谱'))!.click();
    expect(graphRun).toHaveBeenCalledOnce();

    // Recent opened order puts doc-daily-title first even though doc-daily-dir was modified more recently.
    const recentItems = [...root.querySelectorAll<HTMLButtonElement>('.launcher-recent-item')];
    expect(recentItems[0].textContent).toContain('Daily 模板');
    expect(recentItems[0].textContent).toContain('obsidian-notes › 99-Templates');
    recentItems[0].click();
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'doc-daily-title' }));

    // "全部文件" carries its shortcut in the tooltip (raw binding, formatted per platform), not an inline badge.
    const moreBtn = root.querySelector<HTMLButtonElement>('.launcher-section-more')!;
    expect(moreBtn.querySelector('kbd')).toBeNull();
    expect(moreBtn.dataset.tooltipShortcut).toBe('Mod+O');

    // The search box keeps its right edge clean without an inline Ctrl+K button.
    expect(root.querySelector('.launcher-search-shortcut')).toBeNull();
  });

  it('ranks filename matches first and hands off query to full-text search', async () => {
    const { emitted, root } = mountEmptyEditor({
      commands: [{ id: 'workbench.search', label: '查找文档', shortcut: 'Mod+K', run: () => {} }],
    });
    await nextTick();

    const input = root.querySelector<HTMLInputElement>('.launcher-search-input')!;
    input.value = 'daily';
    input.dispatchEvent(new Event('input'));
    await nextTick();

    const hits = [...root.querySelectorAll<HTMLButtonElement>('.launcher-hit')];
    expect(hits[0].textContent).toContain('Daily 模板');
    expect(hits[1].textContent).toContain('2024-03-18');

    const fulltextHit = hits.find((btn) => btn.textContent?.includes('在全部内容中搜索「daily」'))!;
    expect(fulltextHit).toBeDefined();
    fulltextHit.click();
    expect(emitted.search).toEqual(['daily']);
  });

  it('offers built-in browser search and direct URL opening when browser view is available', async () => {
    const { openResourceTab, root } = mountEmptyEditor({ withBrowser: true });
    await nextTick();

    const input = root.querySelector<HTMLInputElement>('.launcher-search-input')!;
    input.value = 'tano workbench';
    input.dispatchEvent(new Event('input'));
    await nextTick();

    const searchHit = [...root.querySelectorAll<HTMLButtonElement>('.launcher-hit')].find((btn) =>
      btn.textContent?.includes('在浏览器中搜索「tano workbench」'),
    )!;
    expect(searchHit).toBeDefined();
    searchHit.click();
    expect(openResourceTab).toHaveBeenCalledWith(expect.stringMatching(/^browser:/));

    input.value = 'github.com';
    input.dispatchEvent(new Event('input'));
    await nextTick();

    const urlHit = [...root.querySelectorAll<HTMLButtonElement>('.launcher-hit')].find((btn) =>
      btn.textContent?.includes('在浏览器中打开「github.com」'),
    )!;
    expect(urlHit).toBeDefined();
    // URL intent should be promoted to #1 and hide generic fallback footer actions.
    const allHits = [...root.querySelectorAll<HTMLButtonElement>('.launcher-hit')];
    expect(allHits[0]).toBe(urlHit);
    expect(root.querySelectorAll('.launcher-search-footer-group')).toHaveLength(0);
  });

  it('promotes terminal execution for shell commands and hides generic fallback footer', async () => {
    const { openResourceTab, createTerminalSession, writeTerminal, root } = mountEmptyEditor({
      withTerminal: true,
    });
    await nextTick();

    const input = root.querySelector<HTMLInputElement>('.launcher-search-input')!;
    input.value = '周报';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    expect(
      [...root.querySelectorAll<HTMLButtonElement>('.launcher-hit')].some((btn) =>
        btn.textContent?.includes('在终端执行'),
      ),
    ).toBe(false);

    input.value = 'git status';
    input.dispatchEvent(new Event('input'));
    await nextTick();
    const hits = [...root.querySelectorAll<HTMLButtonElement>('.launcher-hit')];
    expect(hits[0].textContent).toContain('在终端执行：git status');
    expect(root.querySelectorAll('.launcher-search-footer-group')).toHaveLength(0);

    hits[0].click();
    await nextTick();
    await nextTick();
    expect(createTerminalSession).toHaveBeenCalledWith({ cwd: '/test' });
    expect(openResourceTab).toHaveBeenCalledWith('terminal:term-1');
    expect(writeTerminal).toHaveBeenCalledWith('term-1', 'git status\r');
  });

  it('auto-focuses only user-created blank tabs and lets ArrowDown enter the recent list', async () => {
    const { openFile, root } = mountEmptyEditor({ autoFocusBlank: true });
    await nextTick();
    await nextTick();

    const input = root.querySelector<HTMLInputElement>('.launcher-search-input')!;
    expect(document.activeElement).toBe(input);

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await nextTick();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await nextTick();
    expect(openFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'doc-daily-dir' }));
  });
});
