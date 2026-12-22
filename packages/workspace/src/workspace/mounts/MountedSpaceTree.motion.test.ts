// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue';
import { createPinia } from 'pinia';
import type { FileEntry, RecentWorkspace, Workspace } from '@tano.page/protocol';
import { provideWorkbenchContexts } from '@tano.page/workbench/shell/workbench-context';
import MountedSpaceTree from './MountedSpaceTree.vue';
import { MOUNTED_ROOTS_STORAGE_KEY } from './mounted-roots';

function makeRect(top: number, height = 32): DOMRect {
  return {
    x: 0,
    y: top,
    left: 0,
    top,
    right: 220,
    bottom: top + height,
    width: 220,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

describe('MountedSpaceTree fold/expand motion', () => {
  let host: HTMLDivElement | undefined;
  let app: ReturnType<typeof createApp> | undefined;

  afterEach(() => {
    app?.unmount();
    host?.remove();
    localStorage.removeItem(MOUNTED_ROOTS_STORAGE_KEY);
    vi.restoreAllMocks();
  });

  it('runs FLIP + foldClip animations strictly after Vue commits collapse and expand DOM updates', async () => {
    const wsA: Workspace = {
      id: 'ws-a',
      name: 'Tano-文件预览测试',
      path: '/docs/preview',
      files: [
        { id: 'doc-1', path: '00-测试说明.md', name: '00-测试说明.md', kind: 'file', size: 10, modified: 1 },
        { id: 'doc-2', path: '新建文档 2.md', name: '新建文档 2.md', kind: 'file', size: 10, modified: 2 },
      ],
    };
    const recent: RecentWorkspace[] = [
      { id: 'ws-a', name: 'Tano-文件预览测试', path: '/docs/preview', openedAt: 200 },
      { id: 'ws-b', name: 'codex-learn', path: '/docs/codex-learn', openedAt: 100 },
    ];

    const workspaceRef = ref<Workspace | null>(wsA);
    const treeFiles = ref<FileEntry[]>(wsA.files);
    const animateCalls: { el: HTMLElement; keyframes: Keyframe[] }[] = [];

    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
      return [makeRect(0)] as unknown as DOMRectList;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const rootUl = host?.querySelector<HTMLElement>('ul.file-tree');
      if (this === rootUl) return makeRect(0, 400);
      const rows = [
        ...(rootUl?.querySelectorAll<HTMLElement>(
          '.space-mount-row-wrap[data-mount-motion-id], .tree-row[data-mount-motion-id], .tree-row[data-entry-id]',
        ) ?? []),
      ];
      const idx = rows.indexOf(this);
      return makeRect(idx >= 0 ? idx * 32 : 0, 32);
    });
    HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement, keyframes: Keyframe[] | PropertyIndexedKeyframes | null) {
      if (Array.isArray(keyframes)) animateCalls.push({ el: this, keyframes });
      return {
        cancel: vi.fn(),
        addEventListener: vi.fn(),
        onfinish: null,
        oncancel: null,
      } as unknown as Animation;
    }) as typeof HTMLElement.prototype.animate;

    host = document.createElement('div');
    document.body.append(host);

    const Wrapper = defineComponent({
      setup() {
        provideWorkbenchContexts({
          prefs: reactive({ shortcuts: { newDocument: 'Ctrl+N' } }),
          shell: reactive({
            workspace: workspaceRef,
            store: {
              recent,
              isDemo: false,
              isWeb: false,
              workspaceSettings: { folderHomeFileName: 'README.md', icon: undefined },
              openWorkspace: vi.fn(),
              openFile: vi.fn(),
              prefetchFile: vi.fn(),
            },
            busy: ref(false),
            startupPending: ref(false),
            filesPending: ref(false),
            createNewDocument: vi.fn(),
            createNewEntry: vi.fn(),
            createNewWorkspace: vi.fn(),
            extensions: ref({ regions: {} }),
            extensionActions: {},
          }),
          documents: reactive({}),
          treeMenus: reactive({
            setFileTree: vi.fn(),
            draggedEntry: ref(null),
            dropFolder: ref(null),
            dropPlaceholders: ref([]),
            fileDragOver: vi.fn(),
            fileDragLeave: vi.fn(),
            fileDrop: vi.fn(),
            openDirectoryContextMenu: vi.fn(),
            openWorkspaceEntryContextMenu: vi.fn(),
            treeFiles,
            revealedHomeId: ref(''),
            treeDocumentIcons: ref({}),
            loadTreeDocumentIcon: vi.fn(),
            selectedEntryIds: ref(new Set<string>()),
            fileContextMenu: ref(null),
            canDragEntry: () => false,
            treeRename: ref(null),
            renameTreeEntry: vi.fn(),
            openTreeEntry: vi.fn(),
            selectFileTreeEntry: vi.fn(),
            openFileContextMenu: vi.fn(),
            fileDragStart: vi.fn(),
            fileDragEnd: vi.fn(),
            finishTreeRename: vi.fn(),
          }),
          modals: reactive({}),
        });
        return () => h(MountedSpaceTree);
      },
    });

    app = createApp(Wrapper).use(createPinia());
    app.mount(host);
    await nextTick();

    const trigger = host.querySelector<HTMLButtonElement>('[data-workspace-entry-id="ws-a"]')!;
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelectorAll('.tree-row[data-entry-id]').length).toBe(2);

    // 1. Collapse the mounted top-level folder
    animateCalls.length = 0;
    trigger.click();
    await nextTick();
    await nextTick();

    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelectorAll('.tree-row[data-entry-id]').length).toBe(0);
    // Sibling folder ws-b MUST FLIP upward with translate, and collapsed rows MUST ghostExit with foldClip!
    const collapseFlips = animateCalls.filter((c) => c.keyframes.some((k) => 'translate' in k));
    const collapseClips = animateCalls.filter((c) => c.keyframes.some((k) => 'clipPath' in k));
    expect(collapseFlips.length).toBeGreaterThan(0);
    expect(collapseClips.length).toBeGreaterThan(0);

    // 2. Re-expand the mounted top-level folder
    animateCalls.length = 0;
    trigger.click();
    await nextTick();
    await nextTick();

    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelectorAll('.tree-row[data-entry-id]').length).toBe(2);
    // Sibling folder ws-b MUST FLIP downward with translate, and entering rows MUST unfold with foldClip!
    const expandFlips = animateCalls.filter((c) => c.keyframes.some((k) => 'translate' in k));
    const expandClips = animateCalls.filter((c) => c.keyframes.some((k) => 'clipPath' in k));
    expect(expandFlips.length).toBeGreaterThan(0);
    expect(expandClips.length).toBeGreaterThan(0);

    // 3. Repeatedly toggling a nested subfolder without changing selection MUST still animate!
    treeFiles.value = [
      { id: 'sub-dir', path: 'build-from-zero', name: 'build-from-zero', kind: 'directory', size: 0, modified: 1 },
      { id: 'sub-doc', path: 'build-from-zero/00-system-design.md', name: '00-system-design.md', kind: 'file', size: 10, modified: 1 },
      { id: 'doc-2', path: '新建文档 2.md', name: '新建文档 2.md', kind: 'file', size: 10, modified: 2 },
    ];
    await nextTick();
    await nextTick();

    const subFolderBtn = host.querySelector<HTMLButtonElement>('[data-entry-id="sub-dir"]')!;
    expect(subFolderBtn.getAttribute('aria-expanded')).toBe('true');

    animateCalls.length = 0;
    subFolderBtn.click();
    await nextTick();
    await nextTick();
    expect(subFolderBtn.getAttribute('aria-expanded')).toBe('false');
    expect(animateCalls.some((c) => c.keyframes.some((k) => 'translate' in k))).toBe(true);
    expect(animateCalls.some((c) => c.keyframes.some((k) => 'clipPath' in k))).toBe(true);

    animateCalls.length = 0;
    subFolderBtn.click();
    await nextTick();
    await nextTick();
    expect(subFolderBtn.getAttribute('aria-expanded')).toBe('true');
    expect(animateCalls.some((c) => c.keyframes.some((k) => 'translate' in k))).toBe(true);
    expect(animateCalls.some((c) => c.keyframes.some((k) => 'clipPath' in k))).toBe(true);
  });
});
