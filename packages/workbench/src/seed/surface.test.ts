// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import type { CapabilityCaller, ModuleContext } from '@tano.page/kernel';
import { afterEach, expect, it, vi } from 'vitest';
import { sha256HexBytes } from '../kernel-host/factory/sandbox-loader';
import { createSeedSurface } from './surface';

afterEach(() => vi.unstubAllGlobals());

const hash = (text: string) => sha256HexBytes(new TextEncoder().encode(text));

function fixture(phase: CapabilityCaller['phase'] = 'active') {
  const signal = new AbortController();
  let current = true;
  const state = {
    data: '初始',
    writes: 0,
    afterRead: () => {},
    invalidate() { current = false; },
  };
  const surface = createSeedSurface(document.body, {
    getItem() {
      const content = state.data;
      queueMicrotask(state.afterRead);
      state.afterRead = () => {};
      return content;
    },
    setItem(_, content) { state.writes++; state.data = content; },
  }, () => { if (!current) throw new Error('档案已切换'); });
  vi.stubGlobal('navigator', { locks: {
    request: (_key: string, _options: unknown, run: () => Promise<unknown>) => run(),
  } });
  const provide = vi.fn();
  surface.provide({ provide } as unknown as ModuleContext);
  const caller: CapabilityCaller = {
    manifest: { id: 'example.data', origin: 'user', version: '1.0.0', abi: 1, domain: 'sandboxed' },
    signal: signal.signal, phase,
  };
  const data = provide.mock.calls.find(([name]) => name === 'app.data')![1].forCaller(caller);
  return { data, state, signal };
}

it('preserves an external change while the base digest is pending', async () => {
  const { data, state } = fixture();
  const base = await hash(state.data);
  state.afterRead = () => { state.data = '外部修改'; };
  expect(await data.writeIfMatch('本地修改', base)).toEqual({
    ok: false, reason: 'conflict', current: { content: '外部修改', hash: await hash('外部修改') },
  });
  expect(state.data).toBe('外部修改');
  expect(state.writes).toBe(0);
});

it('does not deliver a pending read to an outdated profile', async () => {
  const { data, state } = fixture();
  state.afterRead = state.invalidate;
  await expect(data.read()).rejects.toThrow('档案已切换');
});

it('rejects broken UTF-16 instead of hashing it as a replacement character', async () => {
  const { data, state } = fixture();
  const base = await hash(state.data);
  await expect(data.writeIfMatch('\ud800', base)).rejects.toThrow(/UTF/);
  expect(state.writes).toBe(0);
  const text = '\ufeff记录📅';
  expect(await data.writeIfMatch(text, base)).toEqual({ ok: true, hash: await hash(text) });
  expect(state.data).toBe(text);
  state.data = '\udfff';
  await expect(data.writeIfMatch('替换', await hash('\ufffd'))).rejects.toThrow(/UTF/);
  expect(state.data).toBe('\udfff');
  expect(state.writes).toBe(1);
});

it('does not commit after revocation or during candidate observation', async () => {
  const { data, state, signal } = fixture();
  state.afterRead = () => signal.abort();
  await expect(data.writeIfMatch('修改', await hash(state.data))).rejects.toThrow();
  expect(state.writes).toBe(0);
  const staged = fixture('candidate');
  expect(await staged.data.read()).toEqual({ content: null, hash: null });
  expect(await staged.data.writeIfMatch('候选', null)).toEqual({ ok: false, reason: 'staged' });
  expect(staged.state.writes).toBe(0);
});
