// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createApp, h, KeepAlive, nextTick, reactive, ref } from 'vue';
import type { App } from 'vue';
import RelationGraph from './RelationGraph.vue';

const fixture = vi.hoisted(() => ({ store: null as any }));
vi.mock('@tano.page/workspace/stores/workspace', () => ({ useWorkspaceStore: () => fixture.store }));
let app: App;
let root: HTMLDivElement;
let canvas: HTMLCanvasElement;
let instance: any;
const active = ref(true);
const controlsTarget = ref<string>();
const content: Record<string, string> = {
  'Start.md': '[[Target]]',
  'Target.md': '',
  'Alone.md': '',
};

function pointer(
  target: Element,
  type: string,
  x: number,
  y: number,
  extra?: { ctrlKey?: boolean; metaKey?: boolean },
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX: x,
    clientY: y,
    ctrlKey: extra?.ctrlKey,
    metaKey: extra?.metaKey,
  });
  Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
  target.dispatchEvent(event);
}

function nodeScreenPos(id: string) {
  const pos = instance.graphHost.debugEngine?.getNodeScreenPosition(id);
  expect(pos).not.toBeNull();
  return pos!;
}

async function ready() {
  await vi.waitFor(() => {
    const el = root.querySelector<HTMLCanvasElement>('canvas.graph-viewport');
    expect(el?.dataset.nodeCount).toBe('3');
  });
  canvas = root.querySelector('canvas.graph-viewport')!;
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
  canvas.setPointerCapture = vi.fn();
  canvas.hasPointerCapture = () => true;
  canvas.releasePointerCapture = vi.fn();
}

beforeEach(async () => {
  active.value = true;
  controlsTarget.value = undefined;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  fixture.store = reactive({
    workspace: {
      id: 'workspace',
      path: 'workspace',
      files: Object.keys(content).map((path, i) => ({
        id: String(i),
        path,
        name: path,
        size: 0,
        modified: 0,
        kind: 'file',
      })),
    },
    documents: [],
    relations: [],
    relationError: '',
    readGraphDocument: vi.fn(async (_workspace, file) => content[file.path]),
    openFileInNewTab: vi.fn(),
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  root = document.createElement('div');
  document.body.append(root);
  const graphRef = ref<any>();
  app = createApp({
    render: () =>
      h(KeepAlive, () =>
        active.value
          ? h(RelationGraph, { ref: graphRef, controlsTarget: controlsTarget.value })
          : null,
      ),
  });
  app.mount(root);
  await ready();
  instance = graphRef.value;
});

afterEach(() => {
  app.unmount();
  root.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('debounces hover to prevent rapid-sweep flicker, keeps hover separate from focus, and supports keyboard activation', async () => {
  const pos0 = nodeScreenPos('0');
  const pos1 = nodeScreenPos('1');

  // Rapid sweep across nodes into empty space must not trigger hover flicker.
  pointer(canvas, 'pointermove', pos0.x, pos0.y);
  pointer(canvas, 'pointermove', pos1.x, pos1.y);
  pointer(canvas, 'pointermove', 10, 10);
  await nextTick();
  expect(canvas.dataset.hovered).toBe('');
  expect(canvas.dataset.focused).toBe('');

  // Resting on a node activates lightweight hover after the dwell delay (without locking focus).
  pointer(canvas, 'pointermove', pos0.x, pos0.y);
  expect(canvas.dataset.hovered).toBe('');
  await vi.waitFor(() => {
    expect(canvas.dataset.hovered).toBe('0');
  });
  expect(canvas.dataset.focused).toBe('');
  expect(canvas.dataset.highlighted).toBe('0');
  expect(instance.snapshot.hovered?.id).toBe('0');
  expect(instance.snapshot.focused).toBeNull();
  expect(instance.snapshot.hovered?.neighbours).toEqual(['Target']);
  expect(canvas.getAttribute('aria-label')).toContain('Start');
  expect(canvas.getAttribute('aria-label')).toContain('Target');

  canvas.dispatchEvent(new MouseEvent('pointerleave'));
  await nextTick();
  expect(canvas.dataset.highlighted).toBe('');
  expect(canvas.dataset.hovered).toBe('');

  // Focus via keyboard Tab and open with Enter.
  canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  await nextTick();
  const focusedId = instance.snapshot.focused?.id;
  expect(focusedId).toBeTruthy();
  expect(canvas.dataset.focused).toBe(focusedId);
  canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const expectedFile = fixture.store.workspace.files.find((f: any) => f.id === focusedId);
  expect(fixture.store.openFileInNewTab).toHaveBeenCalledExactlyOnceWith(expectedFile);
});

it('focuses on single click without opening, preserves focus during pan, and opens on double-click or Ctrl+click', async () => {
  const startPos = nodeScreenPos('0');
  const connectedBefore = nodeScreenPos('1');
  pointer(canvas, 'pointerdown', startPos.x, startPos.y);
  pointer(canvas, 'pointermove', startPos.x + 160, startPos.y + 20);
  await nextTick();
  const movedPos = nodeScreenPos('0');
  expect(movedPos.worldX).not.toBeCloseTo(startPos.worldX, 1);
  expect(canvas.classList.contains('is-dragging')).toBe(true);

  pointer(canvas, 'pointermove', startPos.x + 200, startPos.y + 50);
  await vi.waitFor(() => {
    const nextConnected = nodeScreenPos('1');
    expect(
      Math.hypot(nextConnected.worldX - connectedBefore.worldX, nextConnected.worldY - connectedBefore.worldY),
    ).toBeGreaterThan(0.1);
  });

  const beforeRelease = nodeScreenPos('1');
  pointer(canvas, 'pointerup', startPos.x + 200, startPos.y + 50);
  await vi.waitFor(() => {
    const afterRelease = nodeScreenPos('1');
    expect(
      Math.hypot(afterRelease.worldX - beforeRelease.worldX, afterRelease.worldY - beforeRelease.worldY),
    ).toBeGreaterThan(0.01);
  });
  expect(fixture.store.openFileInNewTab).not.toHaveBeenCalled();

  const currentPos = nodeScreenPos('0');
  pointer(canvas, 'pointerdown', currentPos.x, currentPos.y);
  pointer(canvas, 'pointercancel', currentPos.x, currentPos.y);
  expect(fixture.store.openFileInNewTab).not.toHaveBeenCalled();

  // Single click focuses the node without accidentally opening the document or showing a floating bar.
  const clickPos = nodeScreenPos('0');
  pointer(canvas, 'pointerdown', clickPos.x, clickPos.y);
  pointer(canvas, 'pointerup', clickPos.x + 2, clickPos.y + 1);
  await nextTick();
  expect(fixture.store.openFileInNewTab).not.toHaveBeenCalled();
  expect(canvas.dataset.focused).toBe('0');
  expect(root.querySelector('.graph-focus-bar')).toBeNull();

  // Panning empty canvas preserves the pinned focus so users can explore distant neighbours.
  pointer(canvas, 'pointerdown', 10, 10);
  pointer(canvas, 'pointermove', 60, 40);
  pointer(canvas, 'pointerup', 60, 40);
  await nextTick();
  expect(canvas.dataset.focused).toBe('0');

  // Clicking empty canvas (without panning) clears focus.
  pointer(canvas, 'pointerdown', 10, 10);
  pointer(canvas, 'pointerup', 10, 10);
  await nextTick();
  expect(canvas.dataset.focused).toBe('');

  // Double-clicking a node opens it.
  const dblPos = nodeScreenPos('0');
  pointer(canvas, 'pointerdown', dblPos.x, dblPos.y);
  pointer(canvas, 'pointerup', dblPos.x, dblPos.y);
  pointer(canvas, 'pointerdown', dblPos.x, dblPos.y);
  pointer(canvas, 'pointerup', dblPos.x, dblPos.y);
  expect(fixture.store.openFileInNewTab).toHaveBeenCalledTimes(1);
  expect(fixture.store.openFileInNewTab).toHaveBeenLastCalledWith(fixture.store.workspace.files[0]);

  // Ctrl/Cmd+Click opens a node directly on a single click.
  const targetPos = nodeScreenPos('1');
  pointer(canvas, 'pointerdown', targetPos.x, targetPos.y);
  pointer(canvas, 'pointerup', targetPos.x, targetPos.y, { ctrlKey: true });
  expect(fixture.store.openFileInNewTab).toHaveBeenCalledTimes(2);
  expect(fixture.store.openFileInNewTab).toHaveBeenLastCalledWith(fixture.store.workspace.files[1]);
});

it('pans and zooms the viewport and preserves the camera while switching tabs', async () => {
  const original = canvas.dataset.camera;
  // Pan from empty corner away from nodes.
  pointer(canvas, 'pointerdown', 10, 10);
  pointer(canvas, 'pointermove', 130, 90);
  pointer(canvas, 'pointerup', 130, 90);
  await nextTick();
  expect(canvas.dataset.camera).not.toBe(original);

  const afterPan = canvas.dataset.camera;
  canvas.dispatchEvent(
    new WheelEvent('wheel', { deltaY: -100, clientX: 400, clientY: 300, cancelable: true }),
  );
  await vi.waitFor(() => expect(canvas.dataset.camera).not.toBe(afterPan));
  const moved = canvas.dataset.camera;

  active.value = false;
  await nextTick();
  active.value = true;
  await nextTick();
  expect(root.querySelector<HTMLCanvasElement>('.graph-viewport')?.dataset.camera).toBe(moved);
  expect(fixture.store.readGraphDocument).toHaveBeenCalledTimes(3);
  expect(fixture.store.openFileInNewTab).not.toHaveBeenCalled();
});

it('keeps toolbar controls in the shared header only while the graph tab is active', async () => {
  const target = document.createElement('div');
  target.id = 'graph-toolbar-test';
  document.body.append(target);
  try {
    controlsTarget.value = '#graph-toolbar-test';
    await nextTick();
    expect(root.querySelector('.graph-controls')).toBeNull();
    expect(target.querySelectorAll('.graph-controls')).toHaveLength(1);
    const original = canvas.dataset.camera;
    (target.querySelector('[aria-label="放大图谱"]') as HTMLButtonElement).click();
    await nextTick();
    expect(canvas.dataset.camera).not.toBe(original);
    active.value = false;
    await nextTick();
    expect(target.querySelector('.graph-controls')).toBeNull();
    active.value = true;
    await nextTick();
    expect(target.querySelectorAll('.graph-controls')).toHaveLength(1);
  } finally {
    controlsTarget.value = undefined;
    await nextTick();
    target.remove();
  }
});

it('updates edges from unsaved drafts, toggles isolated nodes, and removes deleted documents', async () => {
  fixture.store.documents = [{ id: '0', content: '[[Alone]] [[Target]]' }];
  await vi.waitFor(() => expect(canvas.dataset.edgeCount).toBe('2'));

  fixture.store.workspace.files = fixture.store.workspace.files.filter(
    (file: any) => file.id !== '1',
  );
  await vi.waitFor(() => expect(canvas.dataset.nodeCount).toBe('2'));
  expect(canvas.dataset.edgeCount).toBe('1');

  // Remove the link so both remaining nodes become orphans, then hide orphans via settings.
  fixture.store.documents = [{ id: '0', content: '' }];
  await vi.waitFor(() => expect(canvas.dataset.edgeCount).toBe('0'));
  (root.querySelector('[aria-label="布局设置"]') as HTMLButtonElement).click();
  await nextTick();
  const orphanToggle = root.querySelector<HTMLInputElement>('[aria-label="显示孤立节点"]')!;
  orphanToggle.checked = false;
  orphanToggle.dispatchEvent(new Event('change'));
  await vi.waitFor(() => expect(canvas.dataset.nodeCount).toBe('0'));
});

it('isolates background updates when the graph tab is deactivated in KeepAlive', async () => {
  const callsBefore = fixture.store.readGraphDocument.mock.calls.length;
  active.value = false;
  await nextTick();

  // Rapid document edits and file changes in another tab must not trigger graph reloads.
  for (let i = 0; i < 20; i++) {
    fixture.store.documents = [{ id: '0', content: `edit ${i} [[Target]]` }];
    fixture.store.workspace.files[1].modified = i + 1;
    await nextTick();
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(fixture.store.readGraphDocument).toHaveBeenCalledTimes(callsBefore);
});

it('reports unreadable documents while preserving the rest of the graph', async () => {
  fixture.store.readGraphDocument.mockRejectedValueOnce(new Error('unreadable'));
  fixture.store.workspace.files[0].modified = 1;
  await vi.waitFor(() =>
    expect(root.querySelector('.graph-warning')?.textContent).toContain('1 篇文档未能读取'),
  );
  expect(canvas.dataset.nodeCount).toBe('3');
  expect(root.querySelector('[aria-label="刷新图谱"]')).toBeNull();
  (root.querySelector('.graph-warning button') as HTMLButtonElement).click();
  await vi.waitFor(() => expect(root.querySelector('.graph-warning')).toBeNull());
});

it('displays a centered loading skeleton overlay while the initial graph is loading', async () => {
  app.unmount();
  let release!: () => void;
  const pending = new Promise<string>((resolve) => {
    release = () => resolve('');
  });
  fixture.store.readGraphDocument = vi.fn(() => pending);
  app = createApp({ render: () => h(RelationGraph) });
  app.mount(root);
  await nextTick();

  const skeleton = root.querySelector('.graph-skeleton-overlay');
  expect(skeleton).not.toBeNull();
  expect(skeleton?.classList.contains('is-overlay')).toBe(true);
  expect(skeleton?.getAttribute('role')).toBe('status');
  expect(skeleton?.getAttribute('aria-busy')).toBe('true');
  expect(skeleton?.querySelectorAll('.graph-skeleton-nodes circle').length).toBeGreaterThan(80);
  expect(skeleton?.querySelectorAll('.graph-skeleton-orphans circle').length).toBeGreaterThan(40);
  expect(skeleton?.querySelectorAll('.graph-skeleton-edges line').length).toBeGreaterThan(20);
  expect(skeleton?.querySelector('.graph-skeleton-bar')).toBeNull();
  expect(skeleton?.querySelector('.graph-skeleton-hint')).toBeNull();
  expect(root.querySelector('.graph-help')).toBeNull();
  expect(skeleton?.getAttribute('aria-label')).toContain('正在构建关系图谱');

  release();
  await vi.waitFor(() => expect(root.querySelector('.graph-skeleton-overlay')).toBeNull());
  expect(root.querySelector<HTMLCanvasElement>('canvas.graph-viewport')?.dataset.nodeCount).toBe('3');
});
