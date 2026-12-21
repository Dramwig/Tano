// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION, type ModuleVersion, type SandboxExecutor } from '@tano.page/kernel';
import { parsePluginPackage } from '@tano.page/protocol';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import periodicNotesBundle from '../../plugins/periodic-notes/bundle.tano-plugin.json';
import { convertPluginToKernelSandboxPackage } from '@tano.page/workbench/plugins/runtime/kernel-plugin-bridge';
import { provideTanoSdkCapabilities, tanoSdkCapabilityNames } from '@tano.page/workbench/kernel-host/kernel/tano-sdk-capabilities';
import { TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY } from '@tano.page/workbench/plugins/kernel/capability-map';
import { createCapabilityBridge } from '@tano.page/workbench/kernel-host/factory/capability-bridge';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/kernel-host/factory/modules';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import {
  createWorkbenchContributionRegistry,
  type FactoryContributionContext,
} from '@tano.page/workbench/shell/contributions';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import CalendarView from '../components/calendar/CalendarView.vue';
import { usePlanStore } from '../state/store';
import { plansContribution } from './contribution';
import { getPlansPeriodicBridge } from './periodic-bridge';

describe('tano.plans <-> periodic-notes bidirectional capability bridge', () => {
  const apps: App[] = [];
  const roots: HTMLElement[] = [];
  const piniaInstances: ReturnType<typeof createPinia>[] = [];

  afterEach(() => {
    for (const app of apps.splice(0)) app.unmount();
    for (const root of roots.splice(0)) root.remove();
    for (const pinia of piniaInstances.splice(0)) disposePinia(pinia);
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('stops all plan clocks at revocation before final teardown', async () => {
    const pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), native: false, mobile: false });
    piniaInstances.push(pinia);
    setActivePinia(pinia);
    const store = useWorkspaceStore(pinia);
    await store.initialize();
    vi.useFakeTimers();
    const signal = new AbortController();
    const schedule = vi.spyOn(globalThis, 'setInterval');
    const cancel = vi.spyOn(globalThis, 'clearInterval');
    const context = { pinia, store, native: false, mobile: false } as FactoryContributionContext;
    const activate = plansContribution.activate!;
    const dispose = activate(context, { signal: signal.signal, provide: vi.fn(), onDispose: vi.fn() } as unknown as Parameters<typeof activate>[1]);
    try {
      const reminders = vi.spyOn(usePlanStore(pinia), 'recordsFor');
      const clocks = schedule.mock.results.map(row => row.value);
      expect(clocks).toHaveLength(3);
      signal.abort();
      const cancelled = clocks.filter(clock => cancel.mock.calls.some(([id]) => id === clock));
      expect(cancelled).toHaveLength(3);
      for (const [run] of schedule.mock.calls) if (typeof run === 'function') run();
      expect(reminders).not.toHaveBeenCalled();
    } finally {
      await dispose?.();
      schedule.mockRestore();
      cancel.mockRestore();
      vi.useRealTimers();
    }
  });

  async function setupPlansWithBridge(files: Record<string, string>) {
    const adapter = new DemoAdapter({ files });
    const pinia = configureWorkbench(createPinia(), { adapter, native: false, mobile: false });
    piniaInstances.push(pinia);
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

    const bridge = createCapabilityBridge();
    const context = { pinia, store, native: false, mobile: false } as FactoryContributionContext;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      capabilityBridge: bridge,
      definitions: [plansContribution],
    });
    await loader.start();
    const plans = usePlanStore(pinia);
    return { adapter, pinia, store, kernel, registry, bridge, loader, plans };
  }

  it('calls periodic-notes resolve via CapabilityBridge and opens the daily note, degrading cleanly when disabled', async () => {
    const { store, bridge, loader, plans } = await setupPlansWithBridge({
      '日记/2026-12-11.md': '---\nperiodic: day\nperiodDate: 2026-12-11\n---\n# 2026年12月11日\n',
    });
    const dailyFile = store.workspace!.files.find((entry) => entry.path === '日记/2026-12-11.md')!;
    const periodicBridge = getPlansPeriodicBridge(plans)!;

    // Initially periodic-notes is not enabled -> unavailable, no throw
    expect(periodicBridge.isAvailable()).toBe(false);
    const whenDisabled = await periodicBridge.openDailyNote(new Date(2026, 11, 11));
    expect(whenDisabled.opened).toBe(false);

    // Attach periodic-notes sandbox service dispatcher
    let enabled = true;
    const invokeSpy = vi.fn(async (_caller: string, target: string, service: string, payload: unknown) => {
      expect(target).toBe('periodic-notes');
      expect(service).toBe('resolve');
      expect(payload).toEqual({ period: 'day', date: '2026-12-11', create: true });
      return {
        fileId: dailyFile.id,
        path: dailyFile.path,
        created: false,
        existed: true,
        conflict: false,
      };
    });
    const detach = bridge.attachSandboxDispatcher({
      isAvailable: (target, service) => enabled && target === 'periodic-notes' && service === 'resolve',
      invoke: invokeSpy,
    });

    expect(periodicBridge.isAvailable()).toBe(true);
    const openSpy = vi.spyOn(store, 'openFile');
    const result = await periodicBridge.openDailyNote(new Date(2026, 11, 11));
    expect(invokeSpy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ opened: true, fileId: dailyFile.id, path: dailyFile.path });
    expect(openSpy).toHaveBeenCalledWith(expect.objectContaining({ id: dailyFile.id }));

    // Conflict from periodic-notes -> does not open/overwrite, reports warning
    const reportSpy = vi.spyOn(store, 'report');
    invokeSpy.mockResolvedValueOnce({
      path: '日记/2026-12-12.md',
      created: false,
      existed: true,
      conflict: true,
      reason: '同名文件已存在且不是日记，已保留原文件未覆盖',
    } as never);
    const conflictRes = await periodicBridge.openDailyNote(new Date(2026, 11, 12));
    expect(conflictRes.opened).toBe(false);
    expect(conflictRes.conflict).toBe(true);
    expect(reportSpy).toHaveBeenCalledWith('同名文件已存在且不是日记，已保留原文件未覆盖');

    // Disable periodic-notes -> hides availability cleanly without throwing
    enabled = false;
    expect(periodicBridge.isAvailable()).toBe(false);
    const afterDisable = await periodicBridge.openDailyNote(new Date(2026, 11, 11));
    expect(afterDisable.opened).toBe(false);

    enabled = true;
    const before = invokeSpy.mock.calls.length;
    await loader.unload('tano.plans');
    expect.soft(periodicBridge.isAvailable()).toBe(false);
    expect.soft((await periodicBridge.openDailyNote(new Date(2026, 11, 11))).opened).toBe(false);
    expect(invokeSpy).toHaveBeenCalledTimes(before);

    detach();
    await loader.stop();
    store.dispose();
  });

  it('exposes read-only plans.agenda to sandboxed callers with approval summary and withdraws on unload', async () => {
    const { store, bridge, loader } = await setupPlansWithBridge({});

    const approval = bridge.describeForApproval('plans', 'agenda');
    expect(approval).toMatchObject({
      capabilityName: 'plans.agenda',
      providerModuleId: 'tano.plans',
      exposed: true,
    });
    expect(approval?.approvalSummary).toContain('日程');

    expect(bridge.isTrustedCapabilityAvailableForSandbox('plans', 'agenda')).toBe(true);
    const response = await bridge.callTrustedCapabilityFromSandbox<{ date: string; items: unknown[] }>(
      { moduleId: 'periodic-notes', origin: 'factory' },
      'plans',
      'agenda',
      { date: '2026-12-11' },
    );
    expect(response).toEqual({ date: '2026-12-11', items: [] });

    await loader.unload('tano.plans');
    expect(bridge.isTrustedCapabilityAvailableForSandbox('plans', 'agenda')).toBe(false);

    await loader.stop();
    store.dispose();
  });

  it('hides the calendar daily-note entry when periodic-notes is absent and renders it when available', async () => {
    const { pinia, store, loader } = await setupPlansWithBridge({});
    const canOpenDailyNote = ref(false);
    const openedDays: Date[] = [];

    const root = document.createElement('div');
    document.body.append(root);
    roots.push(root);

    const app = createApp({
      render: () =>
        h(CalendarView, {
          date: new Date(2026, 11, 11),
          mode: 'month',
          records: [],
          canOpenDailyNote: canOpenDailyNote.value,
          onOpenDailyNote: (day: Date) => openedDays.push(day),
        }),
    });
    app.use(pinia);
    app.mount(root);
    apps.push(app);
    await nextTick();

    // When periodic-notes is disabled -> entry is completely absent from DOM
    expect(root.querySelectorAll('[data-autp-id^="calendar-open-daily-note-"]')).toHaveLength(0);

    // Enable periodic-notes -> entry appears and clicking emits open-daily-note
    canOpenDailyNote.value = true;
    await nextTick();
    const targetBtn = root.querySelector<HTMLButtonElement>(
      '[data-autp-id="calendar-open-daily-note-2026-12-11"]',
    );
    expect(targetBtn).not.toBeNull();
    targetBtn!.click();
    expect(openedDays).toHaveLength(1);
    expect(openedDays[0]!.getFullYear()).toBe(2026);
    expect(openedDays[0]!.getMonth()).toBe(11);
    expect(openedDays[0]!.getDate()).toBe(11);

    // Disable again -> entry disappears without error
    canOpenDailyNote.value = false;
    await nextTick();
    expect(root.querySelectorAll('[data-autp-id^="calendar-open-daily-note-"]')).toHaveLength(0);

    await loader.stop();
    store.dispose();
  });

  it('supports agent.suite stage -> swap on periodic-notes and rolls back automatically on faulty candidate', async () => {
    const basePkg = parsePluginPackage(JSON.stringify(periodicNotesBundle));
    const started: Array<{ id: string; version: string; worker: string }> = [];
    const terminated: string[] = [];

    const sandboxExecutor: SandboxExecutor = {
      start(pkg) {
        started.push({ id: pkg.manifest.id, version: pkg.manifest.version, worker: pkg.worker });
        const shouldFail = pkg.worker.includes('__PERIODIC_NOTES_FAULTY_CANDIDATE__');
        return {
          ready: shouldFail ? Promise.reject(new Error('模拟候选版本启动抛错')) : Promise.resolve(),
          call: async () => null,
          ping: async () => {
            if (shouldFail) throw new Error('heartbeat failed');
          },
          probe: async () => undefined,
          terminate() {
            terminated.push(`${pkg.manifest.id}@${pkg.manifest.version}`);
          },
        };
      },
    };

    const history = new Map<string, readonly ModuleVersion[]>();
    const kernel = createKernel({
      sandboxExecutor,
      sandboxObserveMs: 10,
      bootGuard: { read: () => [], setPending() {} },
      moduleStore: {
        ids: () => [...history.keys()],
        history: (id) => history.get(id) ?? [],
        save: (id, versions) => {
          history.set(id, versions);
        },
      },
      approve: async () => true,
    });

    await kernel.load({
      manifest: {
        id: 'tano.plugin-sdk.host',
        version: '0.20.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: [...tanoSdkCapabilityNames, TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY],
      },
      activate(ctx) {
        provideTanoSdkCapabilities(ctx, { runtimeMethods: {}, runtimeEffects: {} });
        ctx.provide(TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY, { allowed: true });
      },
    });

    // 1. Load v1.1.0 converted from the real periodic-notes bundle
    const v1 = await convertPluginToKernelSandboxPackage(basePkg, { origin: 'user' });
    await kernel.load(v1.pkg);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'periodic-notes')?.manifest.version).toBe('1.1.0');

    // 2. Agent modifies a visible behavior (e.g. nav label) -> v1.1.1 -> stage -> swap succeeds
    if (typeof basePkg.source !== 'string') throw new Error('periodic-notes fixture is missing source');
    const editedV2Pkg = parsePluginPackage(
      JSON.stringify({
        ...basePkg,
        manifest: { ...basePkg.manifest, version: '1.1.1' },
        source: basePkg.source.replace('打开今日笔记', '立即打开今日笔记'),
      }),
    );
    const v2 = await convertPluginToKernelSandboxPackage(editedV2Pkg, { origin: 'user' });
    const stagedV2 = await kernel.stage(v2.pkg);
    expect(stagedV2.ok).toBe(true);
    if (!stagedV2.ok) throw new Error(stagedV2.error);
    const swapOk = await kernel.install(stagedV2.draftId);
    expect(swapOk.ok).toBe(true);
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'periodic-notes')).toMatchObject({
      state: 'active',
      manifest: { version: '1.1.1' },
    });
    expect(terminated).toContain('periodic-notes@1.1.0');

    // 3. Agent submits a throwing candidate -> v1.1.2 -> stage -> install fails and rolls back to v1.1.1
    const brokenV3Pkg = parsePluginPackage(
      JSON.stringify({
        ...basePkg,
        manifest: { ...basePkg.manifest, version: '1.1.2' },
        source: `throw new Error('__PERIODIC_NOTES_FAULTY_CANDIDATE__');\n${basePkg.source}`,
      }),
    );
    const v3 = await convertPluginToKernelSandboxPackage(brokenV3Pkg, { origin: 'user' });
    const stagedV3 = await kernel.stage(v3.pkg);
    expect(stagedV3.ok).toBe(true);
    if (!stagedV3.ok) throw new Error(stagedV3.error);
    const swapFail = await kernel.install(stagedV3.draftId);
    expect(swapFail.ok).toBe(false);
    // Active version remains 1.1.1 (rolled back cleanly)
    expect(kernel.inspect().modules.find((m) => m.manifest.id === 'periodic-notes')).toMatchObject({
      state: 'active',
      manifest: { version: '1.1.1' },
    });
  });
});
