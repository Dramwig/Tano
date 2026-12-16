// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { editorViewCtx } from '@milkdown/kit/core';
import { undoDepth } from '@milkdown/kit/prose/history';
import { TextSelection } from '@milkdown/kit/prose/state';
import MarkdownEditor from './MarkdownEditor.vue';
import type {
  ExternalCodeBlockRenderer,
  ExternalEditorDecoration,
} from '../plugins/external-decorations';

let app: App | undefined;
let root: HTMLDivElement | undefined;

afterEach(async () => {
  app?.unmount();
  app = undefined;
  root?.remove();
  root = undefined;
  await nextTick();
});

async function waitForReady(ready: { value: boolean }) {
  for (let i = 0; i < 60 && !ready.value; i++) {
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  await nextTick();
}

describe('MarkdownEditor external codeBlockRenderers and decorations', () => {
  it('mounts sandboxed code block renderer, toggles source editing, and writes back source', async () => {
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    root = document.createElement('div');
    document.body.append(root);
    const content = ref('```chart\nseries: 1,2,3\n```\n');
    const ready = ref(false);
    let capturedUpdateSource: ((next: string) => void) | undefined;
    const updatedSources: string[] = [];
    const mounted = vi.fn();
    const disposed = vi.fn();
    const renderer: ExternalCodeBlockRenderer = {
      id: 'chart-renderer-1',
      languages: ['chart'],
      label: '交互图表',
      height: 240,
      mount(container, context) {
        mounted();
        capturedUpdateSource = context.updateSource;
        const card = container.ownerDocument.createElement('div');
        card.className = 'mock-chart-sandbox';
        card.textContent = `${context.language}:${context.source.trim()}`;
        container.append(card);
        return {
          update(next) {
            updatedSources.push(next.source.trim());
            card.textContent = `${next.language}:${next.source.trim()}`;
          },
          dispose: disposed,
        };
      },
    };
    const renderers = [renderer];
    app = createApp({
      render: () =>
        h(MarkdownEditor, {
          documentId: 'doc-cb',
          modelValue: content.value,
          codeBlockRenderers: renderers,
          'onUpdate:modelValue': (next: string) => {
            content.value = next;
          },
          onReady: () => {
            ready.value = true;
          },
        }),
    });
    app.mount(root);
    await waitForReady(ready);

    const card = root.querySelector('.tano-plugin-code-block')!;
    expect(card).not.toBeNull();
    expect(card.textContent).toContain('交互图表');
    expect(card.querySelector('.mock-chart-sandbox')?.textContent).toBe('chart:series: 1,2,3');
    const mountsBeforeUpdate = mounted.mock.calls.length;

    const toggle = card.querySelector<HTMLButtonElement>('.tano-plugin-code-toggle')!;
    expect(card.classList.contains('is-editing-source')).toBe(false);
    toggle.click();
    expect(card.classList.contains('is-editing-source')).toBe(true);

    // Interactive sandbox writes updated source back into Markdown without tearing down the iframe
    capturedUpdateSource!('series: 4,5,6');
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(content.value).toContain('series: 4,5,6');
    expect(updatedSources.at(-1)).toBe('series: 4,5,6');
    expect(mounted.mock.calls.length).toBe(mountsBeforeUpdate);

    app.unmount();
    app = undefined;
    expect(disposed).toHaveBeenCalledTimes(mounted.mock.calls.length);
  });

  it('renders declarative inline highlights and clickable badges from UTF-16 source offsets', async () => {
    root = document.createElement('div');
    document.body.append(root);
    const content = ref('Hello world from Tano.\n');
    const ready = ref(false);
    const clicked = vi.fn();
    const decorations = ref<ExternalEditorDecoration[]>([
      {
        key: 'deco-1',
        from: 6,
        to: 11,
        tone: 'warning',
        badge: '待核对',
        tooltip: '检查此词',
        onClick: clicked,
      },
    ]);
    app = createApp({
      render: () =>
        h(MarkdownEditor, {
          documentId: 'doc-deco',
          modelValue: content.value,
          decorations: decorations.value,
          onReady: () => {
            ready.value = true;
          },
        }),
    });
    app.mount(root);
    await waitForReady(ready);

    const highlight = root.querySelector<HTMLElement>('.tano-plugin-deco-warning');
    expect(highlight).not.toBeNull();
    expect(highlight?.textContent).toBe('world');
    expect(highlight?.title).toBe('检查此词');

    const badge = root.querySelector<HTMLButtonElement>('.tano-plugin-badge-warning');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe('待核对');
    badge!.click();
    expect(clicked).toHaveBeenCalledOnce();

    // Clearing decorations removes both DOM elements cleanly
    decorations.value = [];
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(root.querySelector('.tano-plugin-deco-warning')).toBeNull();
    expect(root.querySelector('.tano-plugin-badge-warning')).toBeNull();
  });

  it('rebuilds only affected code block NodeViews on unregister, re-register, and hot-swap without altering undo history, content, or selection', async () => {
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    root = document.createElement('div');
    document.body.append(root);
    const content = ref(
      'Intro paragraph\n\n```chart\ntype: bar\ntitle: Sales\n```\n\n```ts\nconst x = 1;\n```\n\n```markmap\n# Root\n```\n',
    );
    const ready = ref(false);
    const editorRef = ref<InstanceType<typeof MarkdownEditor>>();

    const makeRenderer = (id: string, lang: string, tag: string) => {
      const mounted = vi.fn();
      const disposed = vi.fn();
      const renderer: ExternalCodeBlockRenderer = {
        id,
        languages: [lang],
        label: tag,
        height: 220,
        mount(container, context) {
          mounted();
          const el = container.ownerDocument.createElement('div');
          el.className = `mock-${tag}`;
          el.textContent = `${tag}:${context.source.trim()}`;
          container.append(el);
          return {
            update(next) {
              el.textContent = `${tag}:${next.source.trim()}`;
            },
            dispose: disposed,
          };
        },
      };
      return { renderer, mounted, disposed };
    };

    const chartV1 = makeRenderer('chart:v1', 'chart', 'chart-v1');
    const chartV2 = makeRenderer('chart:v2', 'chart', 'chart-v2');
    const markmap = makeRenderer('markmap:v1', 'markmap', 'markmap-v1');
    const renderers = ref<ExternalCodeBlockRenderer[]>([chartV1.renderer, markmap.renderer]);

    app = createApp({
      render: () =>
        h(MarkdownEditor, {
          ref: editorRef,
          documentId: 'doc-cb-rebuild',
          modelValue: content.value,
          codeBlockRenderers: renderers.value,
          'onUpdate:modelValue': (next: string) => {
            content.value = next;
          },
          onReady: () => {
            ready.value = true;
          },
        }),
    });
    app.mount(root);
    await waitForReady(ready);

    // Initial state: chart & markmap rendered by plugins, ts rendered as plain code block
    expect(root.querySelector('.tano-plugin-code-block[data-language="chart"] .mock-chart-v1')).not.toBeNull();
    expect(root.querySelector('.tano-plugin-code-block[data-language="markmap"] .mock-markmap-v1')).not.toBeNull();
    const tsBlockBefore = root.querySelector('.tano-code-block[data-language="ts"]');
    const markmapBlockBefore = root.querySelector('.tano-plugin-code-block[data-language="markmap"]');
    expect(tsBlockBefore).not.toBeNull();
    expect(markmapBlockBefore).not.toBeNull();
    const markmapMountsBefore = markmap.mounted.mock.calls.length;

    // Make one real edit to create a known undo step and place selection in the intro paragraph
    const getEditorStats = () =>
      editorRef.value!.withContext((ctx) => {
        const view = ctx.get(editorViewCtx);
        return {
          undo: undoDepth(view.state),
          from: view.state.selection.from,
          to: view.state.selection.to,
          docText: view.state.doc.textContent,
        };
      })!;

    editorRef.value!.withContext((ctx) => {
      const view = ctx.get(editorViewCtx);
      const tr = view.state.tr.insertText('!', 6);
      tr.setSelection(TextSelection.create(tr.doc, 7));
      view.dispatch(tr);
    });
    await nextTick();

    const baseline = getEditorStats();
    const baselineMarkdown = content.value;
    expect(baseline.undo).toBe(1);
    expect(baseline.from).toBe(7);
    expect(baseline.to).toBe(7);
    expect(baselineMarkdown).toContain('Intro! paragraph');

    // 1. Unregister chart renderer -> chart immediately falls back to plain code block
    renderers.value = [markmap.renderer];
    await nextTick();

    expect(root.querySelector('.tano-plugin-code-block[data-language="chart"]')).toBeNull();
    const fallbackChart = root.querySelector('.tano-code-block[data-language="chart"]');
    expect(fallbackChart).not.toBeNull();
    expect(fallbackChart?.textContent).toContain('type: bar');
    expect(fallbackChart?.textContent).toContain('title: Sales');
    expect(chartV1.disposed).toHaveBeenCalledTimes(chartV1.mounted.mock.calls.length);
    // Unaffected ts & markmap blocks were NOT rebuilt
    expect(root.querySelector('.tano-code-block[data-language="ts"]')).toBe(tsBlockBefore);
    expect(root.querySelector('.tano-plugin-code-block[data-language="markmap"]')).toBe(markmapBlockBefore);
    expect(markmap.mounted.mock.calls.length).toBe(markmapMountsBefore);
    expect(markmap.disposed).not.toHaveBeenCalled();
    // Content, selection, and undo depth are completely unchanged
    expect(content.value).toBe(baselineMarkdown);
    expect(getEditorStats()).toEqual(baseline);

    // 2. Re-register chart renderer -> chart immediately restores custom rendering
    renderers.value = [chartV1.renderer, markmap.renderer];
    await nextTick();

    expect(root.querySelector('.tano-code-block[data-language="chart"]')).toBeNull();
    expect(root.querySelector('.tano-plugin-code-block[data-language="chart"] .mock-chart-v1')).not.toBeNull();
    expect(root.querySelector('.tano-code-block[data-language="ts"]')).toBe(tsBlockBefore);
    expect(root.querySelector('.tano-plugin-code-block[data-language="markmap"]')).toBe(markmapBlockBefore);
    expect(markmap.mounted.mock.calls.length).toBe(markmapMountsBefore);
    expect(content.value).toBe(baselineMarkdown);
    expect(getEditorStats()).toEqual(baseline);

    // 3. Hot-swap chart renderer v1 -> v2 -> chart immediately rebuilds with v2
    renderers.value = [chartV2.renderer, markmap.renderer];
    await nextTick();

    expect(root.querySelector('.tano-plugin-code-block[data-language="chart"] .mock-chart-v1')).toBeNull();
    expect(root.querySelector('.tano-plugin-code-block[data-language="chart"] .mock-chart-v2')).not.toBeNull();
    expect(chartV2.mounted).toHaveBeenCalledTimes(1);
    expect(chartV1.disposed).toHaveBeenCalledTimes(chartV1.mounted.mock.calls.length);
    expect(root.querySelector('.tano-code-block[data-language="ts"]')).toBe(tsBlockBefore);
    expect(root.querySelector('.tano-plugin-code-block[data-language="markmap"]')).toBe(markmapBlockBefore);
    expect(markmap.mounted.mock.calls.length).toBe(markmapMountsBefore);
    expect(content.value).toBe(baselineMarkdown);
    expect(getEditorStats()).toEqual(baseline);

    // 4. Undo still reverts the original user edit in a single step
    expect(editorRef.value!.undoLastChange()).toBe(true);
    await nextTick();
    expect(content.value).toContain('Intro paragraph');
    expect(content.value).not.toContain('Intro! paragraph');
    expect(getEditorStats().undo).toBe(0);
  });
});
