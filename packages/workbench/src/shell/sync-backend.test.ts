// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';
import { createWorkspaceSyncArbitrator, type SyncBackendCapability } from './sync-backend';

it.each(['enable','disable','syncNow','status','conflicts'] as const)(
  'rejects a late %s after the same provider is registered again', async op => {
    const owner = createWorkspaceSyncArbitrator();
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    const reply = async () => {
      await wait;
      return { backend: null, active:false, busy:false, lastSynced:null, message:'', error:'', conflicts:[] };
    };
    const provider: SyncBackendCapability = {
      id:'test', label:'Test', isAvailable: () => true, status: reply, enable: reply, disable: reply,
      syncNow: reply, conflicts: async () => { await wait; return ['old']; },
    };
    const release = owner.register(provider);
    const pending = owner[op]('A', 'test');
    const remove = owner.register(provider);
    owner.observeActive('A','test');
    release();
    finish();
    await expect(pending).rejects.toThrow();
    expect(owner.activeBackendId('A')).toBe('test');
    expect(owner.get('test')).toBe(provider);
    remove();
    expect(owner.get('test')).toBeUndefined();
  },
);

it('does not dispatch to an unavailable workspace or clear another owner', async () => {
  const owner = createWorkspaceSyncArbitrator();
  const reply = vi.fn(async () => ({
    backend:null,active:false,busy:false,lastSynced:null,message:'',error:'',conflicts:[],
  }));
  owner.register({id:'test',label:'Test',isAvailable:id=>id==='A',
    status:reply,enable:reply,disable:reply,syncNow:reply,conflicts:async()=>[]});
  await expect(owner.disable('B','test')).rejects.toThrow();
  expect(await owner.status('B','test')).toBeUndefined();
  expect(reply).not.toHaveBeenCalled();
  owner.observeActive('A','other');
  await owner.status('A','test');
  expect(owner.activeBackendId('A')).toBe('other');
});

it('commits the checked status before the next provider registration microtask', async () => {
  const owner = createWorkspaceSyncArbitrator();
  const reply = async () => ({
    backend:null,active:false,busy:false,lastSynced:null,message:'',error:'',conflicts:[],
  });
  const provider = {id:'test',label:'Test',isAvailable:()=>true,
    status:reply,enable:reply,disable:reply,syncNow:reply,conflicts:async()=>[]};
  owner.register(provider);
  const done = owner.status('A','test');
  queueMicrotask(() => {
    owner.register(provider);
    owner.observeActive('A','test');
  });
  await done;
  expect(owner.activeBackendId('A')).toBe('test');
});
