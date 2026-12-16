// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enhancedRegions } from '../markdown/enhanced-markdown';
import { unsupportedMarkdown } from '../markdown/syntax';
import type { ExternalBlockContext, ExternalBlockRenderer } from '../plugins/external-decorations';
import { mount, registerEditorCleanup, root } from './editor.test.helpers';

vi.mock('mermaid', () => ({ default: { initialize: vi.fn(), render: vi.fn(async () => ({ svg: '<svg></svg>' })) } }));
registerEditorCleanup();

const source = '# 看板\n\n:::embed\n\n[任务看板](任务.table.json#看板)\n\n:::\n\n:::button\n\n[新增任务](任务.table.json?状态=待开始)\n\n:::\n';

describe('host-rendered embeds and buttons', () => {
  it('parses buttons as single-link containers and keeps them out of the compatibility guard', () => {
    expect(enhancedRegions(source).map(region => region.kind)).toEqual(['embed', 'button']);
    expect(unsupportedMarkdown(source)).toEqual([]);
  });

  it('mounts host content for matching targets, updates in place and round-trips the Markdown', async () => {
    const mounts: ExternalBlockContext[] = [];
    const updates: ExternalBlockContext[] = [];
    const disposed = vi.fn();
    const renderer: ExternalBlockRenderer = {
      matches: target => /\.table\.json(?:[?#]|$)/.test(target.url),
      mount(container, context) {
        mounts.push(context);
        container.textContent = `${context.kind}:${context.title}`;
        return { update: next => { updates.push(next); container.textContent = `${next.kind}:${next.title}`; }, dispose: disposed };
      },
    };
    const { value, blockRenderers, readonly, errors } = await mount(source);
    // Without a host, the blocks stay readable link rows.
    expect(root.querySelector('.tano-button .tano-resource-row')?.textContent).toContain('新增任务');
    blockRenderers.value = [renderer];
    await nextTick(); await nextTick();
    expect(mounts.map(context => [context.kind, context.url])).toEqual([
      ['embed', '任务.table.json#看板'], ['button', '任务.table.json?状态=待开始'],
    ]);
    expect(root.querySelector('.tano-embed .tano-host-block')?.textContent).toBe('embed:任务看板');
    expect(root.querySelector<HTMLElement>('.tano-embed')!.dataset.resourceState).toBe('host');
    readonly.value = true;
    await nextTick(); await nextTick();
    expect(mounts).toHaveLength(2);
    expect(updates.at(-1)?.readonly).toBe(true);
    // The editor's own link panel stays reachable from the host.
    readonly.value = false; await nextTick();
    mounts[0]!.editLink();
    expect(root.querySelector<HTMLElement>('.tano-embed .tano-resource-editor-panel')!.hidden).toBe(false);
    expect(value.value).toBe(source);
    blockRenderers.value = []; await nextTick(); await nextTick();
    expect(disposed).toHaveBeenCalledTimes(2);
    expect(errors).toEqual([]);
  });
});
