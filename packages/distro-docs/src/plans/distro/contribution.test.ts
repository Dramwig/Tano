// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from '@tano.page/workbench/kernel-host/factory/modules';
import { usePlanSyncStore } from '../sync/store';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/shell/contributions';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { plansContribution } from './contribution';
import * as native from '@tano.page/workbench/platform/native-bridge';

describe('plansContribution lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function setup(definition = plansContribution) {
    const pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), native: false, mobile: false });
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();

    const kernel = createKernel();
    const registry = createWorkbenchContributionRegistry();
    await kernel.load({
      manifest: {
        id: 'tano.workbench',
        version: '1',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: factoryCapabilityNames,
      },
      activate(ctx) {
        provideFactoryContributionCapabilities(ctx, registry);
      },
    });

    const context = { pinia, store, native: false, mobile: false } as FactoryContributionContext;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      definitions: [definition],
    });

    return { pinia, registry, loader, kernel };
  }

  it('releases partial plan activation and starts a fresh instance after capability registration fails', async () => {
    vi.useFakeTimers();
    const release = vi.fn(async () => {});
    const invoke = vi.fn().mockRejectedValue(new Error('unavailable'));
    vi.spyOn(native, 'isNativeRuntime').mockReturnValue(true);
    const claim = vi.spyOn(native, 'claimNativeActivation').mockImplementation(() => ({
      ready: Promise.reject(new Error('late startup rejection')), invoke, release,
    }));
    let reject = true;
    let previous: ReturnType<typeof usePlanSyncStore> | undefined;
    const { pinia, loader, registry } = await setup({
      ...plansContribution,
      activate(context, ctx) {
        if (!reject) return plansContribution.activate!(context, ctx);
        // A native claim can still reject after synchronous registration fails.
        let count = 0;
        return plansContribution.activate!({ ...context, native: true }, {
          ...ctx!,
          provide(name, impl, effects) {
            if (++count === 2) {
              previous = usePlanSyncStore(context.pinia);
              throw new Error('agenda registration failed');
            }
            ctx!.provide(name, impl, effects);
          },
        });
      },
    });
    const baseline = vi.getTimerCount();
    await loader.start();
    expect(previous).toBeDefined();
    expect(claim).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(registry.service('plans')).toBeUndefined();
    expect(pinia.state.value[previous!.$id]).toBeUndefined();
    expect(vi.getTimerCount()).toBe(baseline);
    reject = false;
    await loader.load('tano.plans');
    expect(registry.service('plans')).toBeDefined();
    expect(usePlanSyncStore(pinia)).not.toBe(previous);
    await loader.stop();
  });

  it('withdraws before releasing a native lease and ignores lost callbacks from a prior activation', async () => {
    const losses: Array<() => void> = [];
    const registrations: boolean[] = [];
    vi.spyOn(native,'isNativeRuntime').mockReturnValue(true);
    const { loader, registry } = await setup({
      ...plansContribution,
      activate(context, ctx) {
        return plansContribution.activate!({ ...context, native: true }, ctx);
      },
    });
    vi.spyOn(native,'claimNativeActivation').mockImplementation((_id,lost) => {
      losses.push(lost!);
      return { ready:Promise.resolve(), invoke:vi.fn(), release:async () => {
        registrations.push(!!registry.service('plans'));
      } };
    });
    await loader.start();
    expect(registry.service('plans')).toBeDefined();
    const stopping = loader.unload('tano.plans');
    const restarting = loader.load('tano.plans');
    // The loss is observed while the old activation is current, but its
    // serialized withdrawal will run behind a complete unload/reload.
    losses[0]!();
    await stopping;
    expect(registrations).toEqual([false]);
    await restarting;
    const current = registry.service('plans');
    expect(current).toBeDefined();
    losses[0]!();
    await new Promise(resolve => setTimeout(resolve,0));
    expect(registry.service('plans')).toBe(current);
    losses[1]!();
    await vi.waitFor(() => expect(registry.service('plans')).toBeUndefined());
    expect(registrations).toEqual([false,false]);
    await loader.load('tano.plans');
    expect(registry.service('plans')).toBeDefined();
    expect(registry.service('plans')).not.toBe(current);
    await loader.stop();
  });

  it('keeps preflight vetoes effective and permits an explicit retry after lease loss', async () => {
    const release = vi.fn(async () => {});
    let lost!: () => void;
    vi.spyOn(native,'isNativeRuntime').mockReturnValue(true);
    const { loader, kernel, registry } = await setup({
      ...plansContribution,
      activate: (context, ctx) => plansContribution.activate!({ ...context, native:true }, ctx),
    });
    vi.spyOn(native,'claimNativeActivation').mockImplementation((_id,onLost) => {
      lost=onLost!;
      return { ready:Promise.resolve(), invoke:vi.fn(), release };
    });
    await loader.start();
    const initial = registry.service('plans');
    let attempts = 0;
    const detach = kernel.onBeforeDeactivate(ids => {
      if (ids.includes('tano.plans')) { attempts++; return false; }
    });
    lost();
    await vi.waitFor(() => expect(attempts).toBe(1));
    expect(loader.list().find(m=>m.id==='tano.plans')).toMatchObject({state:'failed',active:false});
    await expect(loader.load('tano.plans')).rejects.toThrow(/vetoed/);
    expect(attempts).toBe(2);
    expect(release).not.toHaveBeenCalled();
    expect(registry.service('plans')).toBe(initial);
    await detach();
    await loader.load('tano.plans');
    expect(release).toHaveBeenCalledOnce();
    expect(registry.service('plans')).not.toBe(initial);
    expect(loader.list().find(m=>m.id==='tano.plans')).toMatchObject({state:'active',active:true});
    await loader.stop();
  });

  it('registers plans service, stops background listeners/timers on unload, and reloads cleanly', async () => {
    vi.useFakeTimers();
    const addListener = vi.spyOn(window, 'addEventListener');
    const removeListener = vi.spyOn(window, 'removeEventListener');

    const { pinia, loader, registry } = await setup();
    await loader.start();
    expect(registry.service('plans')).toBeDefined();
    expect(registry.get('regions', 'plan-connections')).toBeDefined();
    expect(addListener).toHaveBeenCalledWith('focus', expect.any(Function));
    expect(addListener).toHaveBeenCalledWith('storage', expect.any(Function));

    const previous = registry.service('plans')!;
    const planSync = usePlanSyncStore(pinia);
    planSync.openDialog('calendar');
    expect(registry.service('plans')?.syncDialogOpen).toBe(true);
    expect(registry.get('regions', 'plan-connections')?.isModalOpen?.()).toBe(true);

    const insert = vi.fn();
    const source = { workspace: 'ws', type: 'document', id: 'a00001', name: 'source', path: 'note.md' };
    const create = vi.fn(async () => {
      await loader.unload('tano.plans');
      return {
        object: { version: 1 as const, id: 'b00001', type: 'event', name: 'task', description: '', properties: {}, archived: false },
        path: '.tano/objects/b00001.tano.json',
        snapshot: { content: '', hash: 'h', modified: 0 },
      };
    });
    const selected = previous.createSelectionTodoSession!('text', source, { create, insert });
    await expect(selected.save('task')).rejects.toThrow('计划服务已停用');
    expect(create).toHaveBeenCalledOnce();
    expect(selected.created?.object.id).toBe('b00001');
    expect(insert).not.toHaveBeenCalled();
    expect(registry.service('plans')).toBeUndefined();
    expect(registry.get('regions', 'plan-connections')).toBeUndefined();
    expect(planSync.dialogKind).toBeUndefined();
    expect(removeListener).toHaveBeenCalledWith('focus', expect.any(Function));
    expect(removeListener).toHaveBeenCalledWith('storage', expect.any(Function));

    await loader.load('tano.plans');
    expect(registry.service('plans')).toBeDefined();
    expect(registry.get('regions', 'plan-connections')).toBeDefined();

    const next = registry.service('plans')!;
    expect(Object.is(next, previous)).toBe(false);
    expect(previous.view).toBe('workspace');
    expect(previous.personal).toEqual([]);
    expect(previous.personalWritable).toBe(false);
    expect(previous.workspaceWritable).toBe(false);
    expect(previous.syncDialogOpen).toBe(false);
    const view = next.view;
    expect(() => { previous.view = view === 'personal' ? 'workspace' : 'personal'; }).toThrow();
    expect(next.view).toBe(view);
    expect(() => previous.recordsFor('all')).toThrow();
    await loader.stop();
  });
});
