// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import type { SandboxedModulePackage } from '@tano.page/kernel';
import type { ReadOnlySession } from './index';
import { projectPrivate } from '../autp/projection';
import { privateDialog, renderPrivate } from './view';

const { authorize, openPrivate } = vi.hoisted(() => ({ authorize: vi.fn(), openPrivate: vi.fn() }));
vi.mock('./index', () => ({ createReadOnlyTransport: () => ({ authorize }) }));
vi.mock('./private', () => ({ openPrivate, target: {} }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  document.body.replaceChildren();
});

function fixture() {
  const root = document.body.appendChild(document.createElement('div')).attachShadow({ mode: 'open' });
  const lifetime = new AbortController();
  const current = vi.fn();
  const release = vi.fn(async () => {});
  const request = vi.fn(async () => ({ uid: 7, uidValidity: 2, flags: [] as string[], bodyBase64: 'YQ==' }));
  const session = { request, revoke: release };
  authorize.mockResolvedValue(session);
  vi.spyOn(window, 'prompt').mockReturnValue('7');
  const create = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation((name: string) => {
    const node = create(name);
    if (name === 'dialog') Object.assign(node, { showModal: vi.fn(), close: vi.fn() });
    return node;
  });
  const start = () => privateDialog(root, { manifest: { id: 'reader' } } as SandboxedModulePackage,
    'a'.repeat(64), { list:'list', open:'open' }, lifetime.signal, current);
  return { root, start, lifetime, current, release, request, session };
}

it('clears a pending authorization dialog immediately and revokes a late grant', async () => {
  const { root, lifetime, release, start, session } = fixture();
  let grant!: (value: ReadOnlySession) => void;
  authorize.mockReturnValue(new Promise<ReadOnlySession>(resolve => { grant = resolve; }));
  const done = start();
  lifetime.abort();
  const hidden = root.querySelector('dialog') === null;
  grant(session);
  await expect(done).rejects.toThrow();
  expect(hidden).toBe(true);
  expect(openPrivate).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(1);
});

it('revokes immediately during worker startup even before it settles', async () => {
  const { root, lifetime, release, start } = fixture();
  let finish!: () => void;
  openPrivate.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
  const done = start();
  await vi.waitFor(() => expect(openPrivate).toHaveBeenCalled());
  lifetime.abort();
  const immediate = release.mock.calls.length;
  const hidden = root.querySelector('dialog') === null;
  finish();
  await done;
  expect(hidden).toBe(true);
  expect(immediate).toBe(1);
  expect(release).toHaveBeenCalledTimes(1);
});

it('does not send a peek after a profile change during the initial flags check', async () => {
  const { root, lifetime, release, current, request, start } = fixture();
  let checked!: ReadOnlySession;
  openPrivate.mockImplementation(async (_pkg, _digest, session) => { checked = session; return {}; });
  request.mockImplementationOnce(async () => {
    current.mockImplementation(() => { throw new Error('stale'); });
    return { uid: 7, uidValidity: 2, flags: [], bodyBase64: 'YQ==' };
  });
  const done = start();
  try {
    await vi.waitFor(() => expect(checked).toBeDefined());
    await expect(checked.request({ op: 'peek', uid: 7, uidValidity: 2 })).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
    expect(root.querySelector('dialog')).toBeNull();
  } finally { lifetime.abort(); await done; }
  expect(release).toHaveBeenCalledTimes(1);
});

it.each(['flags changed', 'search failure', 'missing uid', 'flags failure', 'native close'])(
  'removes previously rendered mail and stops the worker before revocation settles on %s', async mode => {
    const { root, lifetime, request, release, start } = fixture();
    let finish!: () => void;
    release.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
    const done = start().then(() => 'closed', () => 'failed');
    try {
      await vi.waitFor(() => expect(openPrivate).toHaveBeenCalled());
      const [, , checked, , signal, , paint] = openPrivate.mock.calls[0];
      const tree = projectPrivate('reader', [{ id:'body', kind:'text', label:'previous private message' }]);
      paint(tree);
      expect(root.textContent).toContain('previous private message');
      let pending: Promise<unknown> | undefined;
      if (mode === 'native close') {
        root.querySelector('dialog')!.dispatchEvent(new Event('close'));
      } else {
        if (mode === 'flags changed') {
          const sample = {uid:7,uidValidity:2,flags:[],bodyBase64:'YQ=='};
          request.mockResolvedValueOnce(sample).mockResolvedValueOnce(sample)
            .mockResolvedValueOnce({...sample, flags:['\\Seen']});
        } else if (mode === 'missing uid') {
          request.mockResolvedValueOnce({uid:7,uidValidity:2,flags:[],bodyBase64:''});
        } else request.mockRejectedValueOnce(new Error('sensitive transport detail'));
        const op = mode === 'flags changed' ? 'peek' : mode === 'flags failure' ? 'flags' : 'search';
        pending = checked.request(op === 'search' ? {op} : {op,uid:7,uidValidity:2})
          .then(() => 'accepted', () => 'rejected');
      }
      await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
      expect(signal.aborted).toBe(true);
      expect(root.querySelector('dialog')).toBeNull();
      expect(() => paint(tree)).toThrow();
      expect(root.textContent).toBe('');
      finish();
      if (pending) expect(await pending).toBe('rejected');
      expect(await done).toBe(mode === 'native close' ? 'closed' : 'failed');
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      lifetime.abort();
      finish();
      await done;
    }
  });

it('indexes only the actual trusted control text and the latest rendered paragraphs', () => {
  const output = document.createElement('section');
  const controller = new AbortController();
  const press = vi.fn();
  const controls = { list: 'list', open: 'open' };
  const draw = (rows: unknown[]) => renderPrivate(output, projectPrivate('user.reader', rows),
    controller.signal, press, controls);
  const buttons = draw([
    { id: 'list', kind: 'button', actions: ['press'], label: '41、42' },
    { id: 'open', kind: 'button', actions: ['press'], label: 'Read only' },
  ]);
  expect([...buttons.values()]).toEqual([...output.children]);
  expect(buttons.get('list')?.textContent).toBe('列出邮件编号');
  expect(buttons.get('open')?.textContent).toBe('打开已授权邮件正文');
  const next = draw([{ id: 'open', kind: 'text', label: 'Read only' }]);
  expect(next.has('list')).toBe(false);
  expect(next.get('open')).toBe(output.firstElementChild);
  expect(next.get('open')?.localName).toBe('p');
  expect(next.get('open')?.textContent).toBe('Read only');
  expect(output.contains(buttons.get('open')!)).toBe(false);
  expect(press).not.toHaveBeenCalled();
  controller.abort();
  expect(() => draw([])).toThrow();
});
