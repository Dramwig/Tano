// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createApp, h, nextTick } from 'vue';
import { expect, it, vi } from 'vitest';
import type { CompositionSession } from '@tano.page/workbench/distro/composition';
import GeneratedModules from './GeneratedModules.vue';

it('renders the installed digest and history as text, and emits only a digest-bound review request', async () => {
  const digest = '1'.repeat(64);
  const id = 'local.board';
  const record = {
    id, version: '1.0.0', enabled: true, digest, canRollback: true,
    history: [{ digest, time: 1, decision: 'approved', committed: true, permissions: ['app.data'], reason: '<b>text</b>' }],
  };
  const session = {
    revision: {
      current: { id: 'mine' },
      document: { revision: 4, previousHash: null, profiles: [{ id: 'mine', selection: { modules: { [id]: false } } }] },
    },
  } as unknown as CompositionSession;
  const onReview = vi.fn();
  const onPrefer = vi.fn();
  const container = document.createElement('div');
  const app = createApp({ render: () => h(GeneratedModules, {
    records: [record], choices: [{ ...record, preference: false }], busy: false, session, onReview, onPrefer,
  }) });
  try {
    app.mount(container);
    await nextTick();
    expect(container.textContent).toContain('版本 4 · 希望停用');
    expect(container.textContent).toContain('app.data');
    expect(container.textContent).toContain('<b>text</b>');
    expect(container.querySelector('b')).toBeNull();
    const choice = container.querySelector('select')!;
    expect(choice.value).toBe('off');
    choice.value = 'on';
    choice.dispatchEvent(new Event('change'));
    expect(onPrefer).toHaveBeenCalledWith(id, 'on');
    expect(onReview).not.toHaveBeenCalled();
    for (const button of container.querySelectorAll('button')) button.click();
    expect(onReview.mock.calls).toEqual(['open', 'toggle', 'rollback'].map(operation => [{ id, digest, operation }]));
  } finally { app.unmount(); }
});
