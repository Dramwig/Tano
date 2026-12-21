// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import { recommendedModulesPath, type Workspace } from '@tano.page/protocol';
import type { CompositionSession } from '@tano.page/workbench/distro/composition';
import { parseRecommendations, watchRecommendations } from './recommendations';

afterEach(() => vi.unstubAllGlobals());

const data = '{"modules":["tano.plans","kanban"],"reason":"看板"}';
it('accepts bounded suggestions only', () => {
  expect(parseRecommendations(data)?.modules).toEqual(['tano.plans', 'kanban']);
  for (const content of ['bad', 'null', data + ' '.repeat(16384),
    '{"modules":["x"],"grant":true}', '{"modules":["../x"]}', '{"modules":["x","x"]}',
    '{"modules":["x"],"reason":"\\u202e"}']) expect(parseRecommendations(content)).toBeUndefined();
});

it('isolates dismissals by workspace and content and invalidates stale reads on unload', async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: saved.get.bind(saved), setItem: saved.set.bind(saved) });
  const file = { path: recommendedModulesPath, id: 'rule', name: 'rule', kind: 'file', size: 100, modified: 0 } as const;
  const current = ref<Workspace | null>({ id: 'alpha', path: 'a', name: 'a', files: [file] });
  let content = data;
  const read = vi.fn(async () => ({ content, hash: 'same', modified: 0 }));
  const close = vi.fn();
  const show = vi.fn((_session: CompositionSession, _ids: readonly string[], _reason: string, _ignore: () => void) => close);
  const session = { enabled: [] } as unknown as CompositionSession;
  const start = () => watchRecommendations(session, () => current.value, { read }, show);
  const stop = start();
  await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(1));
  show.mock.calls[0][3]();
  stop();
  expect(close).toHaveBeenCalledOnce();
  const stopAgain = start();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(show).toHaveBeenCalledTimes(1);
  current.value!.id = 'beta';
  await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
  current.value!.id = 'alpha';
  content += ' ';
  await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(3));
  expect(read).toHaveBeenCalledWith(recommendedModulesPath);
  current.value!.files[0].size = 20000;
  await nextTick();
  expect(read).toHaveBeenCalledTimes(4);
  stopAgain();
  current.value!.files[0].size = 100;
  start()();
  await nextTick();
  expect(show).toHaveBeenCalledTimes(3);
});
