// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue';
import { createPinia } from 'pinia';
import type { FileEntry, Workspace } from '@tano.page/protocol';
import { provideWorkbenchContexts } from '@tano.page/workbench/shell/workbench-context';
import MountedSpaceTree from './MountedSpaceTree.vue';
import { PERSONAL_SPACE_ID } from './unified-space-adapter';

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

describe('MountedSpaceTree unified FileTree motion', () => {
  let host: HTMLDivElement | undefined;
  let app: ReturnType<typeof createApp> | undefined;

  afterEach(() => {
    app?.unmount();
    host?.remove();
    vi.restoreAllMocks();
  });

  it('renders all mounted folders in one native FileTree with unified FLIP + foldClip animations', async () => {
    const files: FileEntry[] = [
      { id: 'mount:ws-a', path: '01-alpha', name: '01-alpha', kind: 'directory', size: 0, modified: 0 },
      { id: 'ws-a:doc-1', path: '01-alpha/00-测试说明.md', name: '00-测试说明.md', kind: 'file', size: 10, modified: 1 },
      { id: 'ws-a:doc-2', path: '01-alpha/新建文档 2.md', name: '新建文档 2.md', kind: 'file', size: 10, modified: 2 },
      { id: 'mount:ws-b', path: '02-beta', name: '02-beta', kind: 'directory', size: 0, modified: 0 },
      { id: 'ws-b:dir-1', path: '02-beta/build-from-zero', name: 'build-from-zero', kind: 'directory', size: 0, modified: 0 },
      { id: 'ws-b:doc-1', path: '02-beta/build-from-zero/00-system-design.md', name: '00-system-design.md', kind: 'file', size: 10, modified: 3 },
      { id: 'mount:ws-c', path: '03-gamma', name: '03-gamma', kind: 'directory', size: 0, modified: 0 },
    ];
    const space: Workspace = {
      id: PERSONAL_SPACE_ID,
      name: '我的空间',
      path: '/docs/preview',
      files,
    };

    const workspaceRef = ref<Workspace | null>(space);
    const treeFiles = ref<FileEntry[]>(files);
    const animateCalls: { el: HTMLElement; keyframes: Keyframe[]; delay: number }[] = [];
    let ghostMeasurements = 0;

    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this: HTMLElement) {
      return [makeRect(0)] as unknown as DOMRectList;
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute('data-motion-ghost')) {
        ghostMeasurements++;
        return makeRect(12);
      }
      const rootUl = host?.querySelector<HTMLElement>('ul.file-tree');
      if (this === rootUl) return makeRect(0, 400);
      const rows = [...(rootUl?.querySelectorAll<HTMLElement>('.tree-row[data-entry-id], .tree-row[data-tree-motion-id]') ?? [])];
      const idx = rows.indexOf(this);
      return makeRect(idx >= 0 ? idx * 32 : 0, 32);
    });
    HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement, keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: KeyframeAnimationOptions) {
      if (Array.isArray(keyframes)) animateCalls.push({ el: this, keyframes, delay: options?.delay ?? 0 });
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
              recent: [],
              isDemo: false,
              isWeb: false,
              workspaceSettings: { folderHomeFileName: 'README.md', icon: undefined },
              openWorkspace: vi.fn(),
              refresh: vi.fn(),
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

    // First mounted root starts expanded; second starts collapsed by default
    const rootA = host.querySelector<HTMLButtonElement>('[data-entry-id="mount:ws-a"]')!;
    const rootB = host.querySelector<HTMLButtonElement>('[data-entry-id="mount:ws-b"]')!;
    expect(rootA.getAttribute('aria-expanded')).toBe('true');
    expect(rootB.getAttribute('aria-expanded')).toBe('false');

    // Collapse first mounted folder -> FLIP + foldClip fire cleanly (including trailing "+ 添加文件夹" row)
    const addRow = host.querySelector<HTMLButtonElement>('[data-tree-motion-id="space-mount:add-folder"]')!;
    expect(addRow).not.toBeNull();
    animateCalls.length = 0;
    rootA.click();
    await nextTick();
    await nextTick();
    expect(rootA.getAttribute('aria-expanded')).toBe('false');
    for (const row of [rootB, addRow]) {
      expect(animateCalls.find(c => c.el === row && 'translate' in c.keyframes[0]!)?.delay).toBe(0);
    }
    const clips = animateCalls.filter(c => 'clipPath' in c.keyframes[0]!);
    expect(clips.map(c => c.delay)).toEqual([0, 0]);
    // Both children use the same measured origin, but retain their own positions.
    expect(ghostMeasurements).toBe(1);
    expect(clips.map(c => c.el.style.top).sort()).toEqual(['20px', '52px']);

    // Expand second mounted folder -> inner subfolder `build-from-zero` is immediately live & animated!
    animateCalls.length = 0;
    rootB.click();
    await nextTick();
    await nextTick();
    expect(rootB.getAttribute('aria-expanded')).toBe('true');
    const subFolder = host.querySelector<HTMLButtonElement>('[data-entry-id="ws-b:dir-1"]')!;
    expect(subFolder).not.toBeNull();

    animateCalls.length = 0;
    subFolder.click();
    await nextTick();
    await nextTick();
    expect(subFolder.getAttribute('aria-expanded')).toBe('false');
    expect(animateCalls.find(c => 'clipPath' in c.keyframes[0]!)?.delay).toBe(0);
    expect(ghostMeasurements).toBe(2);
  });
});
