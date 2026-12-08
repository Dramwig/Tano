// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import DocumentConflictMerge from './DocumentConflictMerge.vue';

let app: App | undefined;
let root: HTMLDivElement;

afterEach(() => {
  app?.unmount();
  root?.remove();
});

function mountView(props: { base: string; ours: string; theirs: string; copyPath?: string }) {
  const applied = vi.fn();
  const state = ref({
    copyPath: 'note.conflict-123.md',
    ...props,
  });
  root = document.createElement('div');
  document.body.append(root);
  app = createApp({
    render: () =>
      h(DocumentConflictMerge, {
        ...state.value,
        onApply: applied,
      }),
  });
  app.mount(root);
  return { applied, state };
}

describe('DocumentConflictMerge', () => {
  it('requires choosing every conflict hunk before enabling apply and emits merged content', async () => {
    const { applied } = mountView({
      base: 'intro\nfirst\nmid\nsecond\n',
      ours: 'intro\nfirst-ours\nmid\nsecond-ours\n',
      theirs: 'intro\nfirst-theirs\nmid\nsecond-theirs\n',
    });
    await nextTick();

    const applyBtn = root.querySelector<HTMLButtonElement>('.conflict-merge-apply')!;
    expect(applyBtn.disabled).toBe(true);
    expect(root.textContent).toContain('已解决 0 / 2 处冲突');

    const hunks = root.querySelectorAll<HTMLElement>('.conflict-hunk-card');
    expect(hunks).toHaveLength(2);

    hunks[0]!.querySelector<HTMLButtonElement>('.conflict-choice-btn.ours')!.click();
    await nextTick();
    expect(applyBtn.disabled).toBe(true);
    expect(root.textContent).toContain('已解决 1 / 2 处冲突');

    hunks[1]!.querySelector<HTMLButtonElement>('.conflict-choice-btn.both')!.click();
    await nextTick();
    expect(applyBtn.disabled).toBe(false);
    expect(root.textContent).toContain('已解决 2 / 2 处冲突');

    applyBtn.click();
    expect(applied).toHaveBeenCalledWith(
      'intro\nfirst-ours\nmid\nsecond-ours\nsecond-theirs\n',
    );
  });

  it('supports bulk selection actions and resets choices if external disk changes again', async () => {
    const { applied, state } = mountView({
      base: 'a\nb\nc\n',
      ours: 'a-ours\nb\nc-ours\n',
      theirs: 'a-theirs\nb\nc-theirs\n',
    });
    await nextTick();

    const bulkTheirs = [...root.querySelectorAll<HTMLButtonElement>('.conflict-merge-btn')].find(
      (btn) => btn.textContent?.includes('全部采用外部'),
    )!;
    bulkTheirs.click();
    await nextTick();

    const applyBtn = root.querySelector<HTMLButtonElement>('.conflict-merge-apply')!;
    expect(applyBtn.disabled).toBe(false);
    applyBtn.click();
    expect(applied).toHaveBeenLastCalledWith('a-theirs\nb\nc-theirs\n');

    // Disk changes again: previous selections must reset for safety.
    state.value = { ...state.value, theirs: 'a-theirs-v2\nb\nc-theirs-v2\n' };
    await nextTick();
    expect(applyBtn.disabled).toBe(true);
    expect(root.textContent).toContain('已解决 0 / 2 处冲突');
  });
});
