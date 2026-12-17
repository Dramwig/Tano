// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION, type ModuleVersion, type SandboxedModulePackage } from '@tano.page/kernel';
import type { WorkspaceAdapter } from '@tano.page/protocol';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick } from 'vue';
import { configureWorkbench } from '../../runtime';
import SettingsModulesPage from './SettingsModulesPage.vue';

describe('SettingsModulesPage pending re-approval and user sandbox module actions', () => {
  const mountedApps: Array<{ unmount(): void }> = [];
  const pinias: ReturnType<typeof createPinia>[] = [];

  afterEach(() => {
    for (const app of mountedApps.splice(0)) app.unmount();
    for (const pinia of pinias.splice(0)) disposePinia(pinia);
    document.body.replaceChildren();
    localStorage.clear();
  });

  it('surfaces user sandbox modules requiring re-approval and allows re-approving or disabling them', async () => {
    let bindingText = 'Read notes';
    const saved = new Map<string, readonly ModuleVersion[]>();
    const disabledIds = new Set<string>();
    const approveSpy = vi.fn(async () => true);

    const kernel = createKernel({
      sandboxObserveMs: 0,
      approve: approveSpy,
      bootGuard: { read: () => [], setPending: () => {} },
      moduleStore: {
        ids: () => [...saved.keys()],
        history: (id) => saved.get(id) ?? [],
        isDisabled: (id) => disabledIds.has(id),
        save: (id, versions, selected) => {
          saved.set(id, versions);
          if (selected === 'disabled') disabledIds.add(id);
          else if (selected) disabledIds.delete(id);
        },
      },
      sandboxExecutor: {
        start: () => ({
          ready: Promise.resolve(),
          call: async () => null,
          ping: async () => {},
          probe: async () => undefined,
          terminate: () => {},
        }),
      },
    });

    const loadProvider = () =>
      kernel.load({
        manifest: {
          id: 'host.notes',
          version: '1.0.0',
          abi: KERNEL_ABI_VERSION,
          origin: 'factory',
          domain: 'trusted',
          provides: ['cap.notes'],
        },
        activate(ctx) {
          ctx.provide('cap.notes', {}, {
            binding: {
              validate: () => undefined,
              describe: () => [bindingText],
              bind: () => () => {},
            },
          });
        },
      });

    await loadProvider();
    const userPkg: SandboxedModulePackage = {
      manifest: {
        id: 'user.note-helper',
        version: '1.2.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'user',
        domain: 'sandboxed',
        requires: [{ name: 'cap.notes', config: { scope: 'all' } }],
      },
      worker: '// helper',
    };
    await kernel.load(userPkg);

    // Reload provider with expanded binding description so user.note-helper enters waiting + needsReapproval
    await kernel.unload('host.notes');
    bindingText = 'Read and archive all notes';
    await loadProvider();
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'user.note-helper')).toMatchObject({
      state: 'waiting',
      needsReapproval: true,
    });

    approveSpy.mockClear();
    const pinia = createPinia();
    pinias.push(pinia);
    setActivePinia(pinia);
    configureWorkbench(pinia, {
      adapter: { mode: 'web' } as WorkspaceAdapter,
      native: false,
      mobile: false,
      kernel: {
        inspect: kernel.inspect,
        stage: kernel.stage,
        install: kernel.install,
        rollback: kernel.rollback,
        reapprove: kernel.reapprove,
        unload: async (id) => {
          await kernel.unload(id, { reason: 'disable' });
          disabledIds.add(id);
        },
        exitTakeover: kernel.exitTakeover,
      },
    });

    const host = document.createElement('div');
    document.body.append(host);
    const app = createApp(SettingsModulesPage);
    app.use(pinia);
    app.mount(host);
    mountedApps.push(app);
    await nextTick();

    const reapproveBtn = host.querySelector(
      '[data-autp-id="settings-module-reapprove-user.note-helper"]',
    ) as HTMLButtonElement | null;
    expect(reapproveBtn).not.toBeNull();
    expect(host.textContent).toContain('user.note-helper');
    expect(host.textContent).toContain('需要重新批准');

    // Click "重新批准" -> invokes kernel approval presenter and transitions module to active
    reapproveBtn!.click();
    await vi.waitFor(() => {
      expect(approveSpy).toHaveBeenCalledOnce();
      expect(kernel.inspect().modules.find((m) => m.manifest.id === 'user.note-helper')?.state).toBe('active');
    });
    await nextTick();

    expect(host.querySelector('[data-autp-id="settings-module-reapprove-user.note-helper"]')).toBeNull();
    expect(host.textContent).toContain('运行中');

    // Click "停用" -> unloads and removes it from active sandbox list
    const unloadBtn = host.querySelector(
      '[data-autp-id="settings-module-unload-user.note-helper"]',
    ) as HTMLButtonElement | null;
    expect(unloadBtn).not.toBeNull();
    unloadBtn!.click();
    await vi.waitFor(() => {
      expect(kernel.inspect().modules.find((m) => m.manifest.id === 'user.note-helper')?.state).toBe('disposed');
    });
    await nextTick();
    expect(disabledIds.has('user.note-helper')).toBe(true);
    expect(host.querySelector('[data-settings-key="sandbox-module.user.note-helper"]')).toBeNull();
  });
});
