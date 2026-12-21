// SPDX-License-Identifier: Apache-2.0
import type {
  CapabilityCaller, ModuleContext, SandboxExecutor, SandboxInstance,
} from '@tano.page/kernel';
import type { FactoryContributionContext, WorkbenchContributionRegistry } from '../../shell/contributions';
import { defineComponent, h, watch } from 'vue';
import { attachScopedContributionHandle } from '../factory/modules';
import {
  readCommands, readView, sandboxCommandsCapability, sandboxViewId, sandboxViewsCapability,
  sandboxWorkbenchCapabilities, validateWorkbenchConfig, viewIcons, viewConfigSchema, commandConfigSchema,
} from './config';
import { createOverlayLayout, createViewOverlay } from './overlay';
import { provideCollections } from './collections';

interface SandboxRuntime {
  owner: string;
  instance?: SandboxInstance;
  bindings: number;
  closed: boolean;
  view?: {
    id: string;
    activate(active: boolean): void;
    dispose(): void;
  };
}

export { sandboxWorkbenchCapabilities };

export function createSandboxWorkbench(doc: Document) {
  const layout = createOverlayLayout(doc);
  const runtimes = new Map<AbortSignal, SandboxRuntime>();
  const activeViews = new Map<string, SandboxRuntime>();
  let workspace: FactoryContributionContext['store'] | undefined;

  function emit(runtime: SandboxRuntime, name: string, payload: unknown) {
    if (!runtime.closed) runtime.instance?.emitEvent?.(name, payload);
  }

  function wrapExecutor(executor: SandboxExecutor): SandboxExecutor {
    return {
      start(pkg, host) {
        const viewConfig = pkg.manifest.requires?.find(({ name }) => name === sandboxViewsCapability)?.config;
        const wantsCommands = pkg.manifest.requires?.some(({ name, config }) =>
          name === sandboxCommandsCapability && config !== undefined,
        );
        if (viewConfig === undefined && !wantsCommands) return executor.start(pkg, host);
        const runtime: SandboxRuntime = { owner: pkg.manifest.id, bindings: 0, closed: false };
        let uiHost = host.uiHost;
        const view = viewConfig === undefined ? undefined : readView(viewConfig, pkg.manifest);
        if (view) {
          if (!workspace) throw new Error('此工作台未启用沙箱标签页。');
          const id = sandboxViewId(pkg.manifest.id, view.id);
          const overlay = createViewOverlay(doc, id, view.label, () => workspace?.activePaneId ?? '');
          const position = layout.track(id, overlay);
          runtime.view = { id, activate: position.setActive, dispose: position.dispose };
          uiHost = overlay.element;
        }
        function release() {
          runtime.closed = true;
          runtimes.delete(host.signal);
          runtime.view?.dispose();
        }
        try {
          const instance = executor.start(pkg, { ...host, uiHost });
          runtime.instance = instance;
          runtimes.set(host.signal, runtime);
          return {
            ...instance,
            terminate() { try { instance.terminate(); } finally { release(); } },
            async dispose() {
              try {
                if (instance.dispose) await instance.dispose();
                else instance.terminate();
              } finally { release(); }
            },
          };
        } catch (error) {
          release();
          throw error;
        }
      },
    };
  }

  function running(caller: CapabilityCaller) {
    const runtime = runtimes.get(caller.signal);
    if (!runtime || runtime.closed) throw new Error('找不到正在运行的沙箱模块。');
    return runtime;
  }

  function provide(ctx: ModuleContext, registry: WorkbenchContributionRegistry, store: FactoryContributionContext['store']) {
    provideCollections(ctx);
    workspace = store;
    const stop = watch(() => store.workspace?.id ?? null, id => {
      for (const runtime of runtimes.values()) {
        if (runtime.bindings) emit(runtime, 'workspaceChanged', { id });
      }
    });
    ctx.onDispose(() => { stop(); workspace = undefined; });

    ctx.provide(sandboxViewsCapability, attachScopedContributionHandle({
      open(caller: CapabilityCaller, id: unknown) {
        const runtime = running(caller);
        const tabId = typeof id === 'string' ? sandboxViewId(runtime.owner, id) : '';
        if (!runtime.view || runtime.view.id !== tabId || activeViews.get(tabId) !== runtime) {
          throw new Error('只能打开此模块已登记的标签页。');
        }
        store.openViewTab(tabId);
        return { ok: true };
      },
    }, registry, 'views'), {
      writes: ['open'], contextual: ['open'],
      documentation: { description: '添加一个工作台标签页。提供 UI 文件，不与窗口接管一起申请。', configSchema: viewConfigSchema },
      binding: {
        validate(config, manifest) {
          return validateWorkbenchConfig(sandboxViewsCapability, () => readView(config, manifest));
        },
        describe(config, manifest) {
          const view = readView(config, manifest);
          return view ? [`添加标签页「${view.label}」`] : [];
        },
        bind(owner, config, caller) {
          const view = readView(config, caller.manifest);
          if (!view) return () => {};
          const { id, label, icon } = view;
          const runtime = running(caller);
          const tabId = sandboxViewId(owner, id);
          if (!runtime.view || runtime.view.id !== tabId) throw new Error('沙箱标签页缺少观察界面。');
          const openLabel = `打开 ${label}`;
          const open = () => store.openViewTab(tabId);
          const Icon = icon ? viewIcons[icon] : viewIcons.LayoutDashboard;
          const SidebarButton = defineComponent({
            setup: () => () => h('button', {
              type: 'button', class: 'sidebar-navigation-button', 'aria-label': openLabel,
              'data-tooltip': openLabel, onClick: open,
            }, [h(Icon, { size: 18, 'aria-hidden': true }), h('span', openLabel)]),
          });
          const withdraw = registry.register({
            id: `sandbox-workbench-views:${owner}`,
            contributions: {
              views: [{
                id: tabId, component: layout.anchor(tabId), ...(view.home && { home: true }),
                tab: { label, icon: Icon, scope: 'account', detachable: false, detachBlockedMessage: '沙箱标签页暂不能移动到辅助窗口。' },
              }],
              navigation: [{
                id: tabId, label: openLabel, component: SidebarButton, workspaceIcon: Icon, open,
              }],
              commands: [{ id: `sandbox.open.${owner}.${id}`, label: openLabel, category: '沙箱模块', run: open }],
            },
          }, true);
          const previous = activeViews.get(tabId);
          previous?.view?.activate(false);
          activeViews.set(tabId, runtime);
          runtime.view.activate(true);
          runtime.bindings++;
          return async () => {
            runtime.bindings--;
            runtime.view?.activate(false);
            await withdraw();
            if (activeViews.get(tabId) !== runtime) return;
            if (previous && !previous.closed && registry.get('views', tabId)) {
              activeViews.set(tabId, previous);
              previous.view?.activate(true);
            } else {
              activeViews.delete(tabId);
              await store.close(tabId);
            }
          };
        },
      },
    });
    ctx.provide(sandboxCommandsCapability, attachScopedContributionHandle({}, registry, 'commands'), {
      documentation: { description: '添加命令面板命令。命令执行时向 Worker 发送 command 事件。', configSchema: commandConfigSchema },
      binding: {
        validate(config) { return validateWorkbenchConfig(sandboxCommandsCapability, () => readCommands(config)); },
        describe(config) { return readCommands(config).map(({ title }) => `添加命令「${title}」`); },
        bind(owner, config, caller) {
          const runtime = running(caller);
          const withdraw = registry.register({
            id: `sandbox-workbench-commands:${owner}`,
            contributions: {
              commands: readCommands(config).map(({ id, title }) => ({
                id: `sandbox.command.${owner}.${id}`, label: `${owner}：${title}`, category: '沙箱模块',
                run: () => emit(runtime, 'command', { id }),
              })),
            },
          }, true);
          runtime.bindings++;
          return () => { runtime.bindings--; return withdraw(); };
        },
      },
    });
  }

  return { wrapExecutor, provide };
}
