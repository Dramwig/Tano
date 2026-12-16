// SPDX-License-Identifier: Apache-2.0
import { KERNEL_ABI_VERSION, type Disposer, type KernelModule } from '@tano.page/kernel';
import { TANO_DECLARATIVE_CAPABILITIES } from '@tano.page/protocol';
import { shellContribution, type FactoryContributionContext, type WorkbenchContributionRegistry } from '../shell/contributions';
import { useWorkbenchRuntime } from '../runtime';
import { useWorkspaceSyncArbitrator } from '../shell/sync-backend';
import { bindKernelModuleSettings } from '../settings/registry';
import { factoryCapabilityNames, provideFactoryContributionCapabilities } from './factory/modules';
import type { Pinia } from 'pinia';
import type { DescribedWorkbenchDistro } from './factory/distro-describe';
import { appearanceOverridesKey, createAppearanceOverrides } from '../appearance/module-overrides';
import { createApp, type Component } from 'vue';
import { version } from '../../package.json';
import { provideTanoSdkCapabilities, tanoSdkCapabilityNames } from './kernel/tano-sdk-capabilities';
import { provideWorkspaceCapabilities, workspaceCapabilityNames } from './kernel/workspace-capabilities';
import { sandboxWorkbenchCapabilities, type createSandboxWorkbench } from './sandbox-workbench';

type WorkspaceSource = Parameters<typeof provideWorkspaceCapabilities>[1];

interface WorkbenchModuleDependencies {
  view: Component;
  desktopFrame?: Component;
  pinia: Pinia;
  startTitleEffect(): Disposer;
  workspaceSource?: WorkspaceSource;
  describeDistro?(): DescribedWorkbenchDistro;
  contributions?: { registry: WorkbenchContributionRegistry; context: FactoryContributionContext };
  sandboxWorkbench?: ReturnType<typeof createSandboxWorkbench>;
  deferRender?(mount: () => void): void;
}

export function createTanoWorkbenchModule(deps: WorkbenchModuleDependencies): KernelModule {
  const provides = [
    ...(deps.workspaceSource ? workspaceCapabilityNames : []),
    ...(deps.contributions ? factoryCapabilityNames : []),
    ...(deps.describeDistro ? ['workbench.distro'] : []),
    ...(deps.sandboxWorkbench ? sandboxWorkbenchCapabilities : []),
    ...(deps.sandboxWorkbench ? tanoSdkCapabilityNames : []),
  ];
  return {
    manifest: {
      id: 'tano.workbench',
      version,
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      surfaces: ['root'],
      requires: [{ name: 'sync.backend', optional: true }],
      ...(provides.length && { provides }),
    },
    activate(ctx) {
      const appearances = createAppearanceOverrides();
      ctx.onDispose(deps.startTitleEffect());
      try {
        const runtime = useWorkbenchRuntime(deps.pinia);
        const arbitrator = useWorkspaceSyncArbitrator(deps.pinia);
        ctx.onDispose(
          arbitrator.setCollaborationChecker(() => Boolean(runtime.extensions?.().editing.active)),
        );
      } catch {
        // Standalone test harnesses without configureWorkbench skip collaboration wiring.
      }
      if (deps.workspaceSource) provideWorkspaceCapabilities(ctx, deps.workspaceSource);
      if (deps.describeDistro) {
        const snapshot = deps.describeDistro;
        ctx.provide('workbench.distro', {
          describe(id?: string) {
            const result = snapshot();
            return id === undefined ? result : result.modules.find(item => item.id === id) ?? null;
          },
        }, {
          reads: ['describe'],
          documentation: { description: '只读查询当前发行版、模块来源与等待原因。describe() 返回完整清单，describe(id) 查询单个模块。' },
        });
      }
      if (deps.contributions) {
        const { registry, context } = deps.contributions;
        ctx.onDispose(registry.register({ id: shellContribution.id, contributions: shellContribution.create(context)! }));
        provideFactoryContributionCapabilities(ctx, registry, deps.pinia);
        deps.sandboxWorkbench?.provide(ctx, registry, context.store);
      }
      if (deps.sandboxWorkbench) {
        const contributionRegistry = deps.contributions?.registry;
        const workspaceStore = deps.contributions?.context.store;
        provideTanoSdkCapabilities(
          ctx,
          contributionRegistry
            ? {
                onBind: (capability, moduleId, config) => {
                  if (capability === TANO_DECLARATIVE_CAPABILITIES.appearance) {
                    return appearances.bind(moduleId, config);
                  }
                  if (capability !== TANO_DECLARATIVE_CAPABILITIES.settingsSchema) return undefined;
                  const handle = bindKernelModuleSettings(contributionRegistry, moduleId, config, {
                    isWorkspaceWritable: () =>
                      Boolean(
                        workspaceStore?.workspace &&
                          !workspaceStore.workspace.readOnly &&
                          workspaceStore.workspace.canManageSettings !== false,
                      ),
                  });
                  return handle?.dispose;
                },
              }
            : undefined,
        );
      }
      const app = deps.desktopFrame
        ? createApp(deps.desktopFrame, { view: deps.view })
        : createApp(deps.view);
      app.provide(appearanceOverridesKey, appearances);
      app.use(deps.pinia);
      ctx.mount('root', host => {
        // The kernel owns the mount element. Preserve the previous layout box
        // tree so viewport sizing and desktop drag regions keep their geometry.
        host.style.display = 'contents';
        let disposed = false;
        let mounted = false;
        function mount() {
          if (disposed || mounted) return;
          ctx.signal.throwIfAborted();
          app.mount(host);
          mounted = true;
        }
        if (deps.deferRender) deps.deferRender(mount);
        else mount();
        return () => {
          disposed = true;
          if (mounted) app.unmount();
        };
      });
    },
  };
}
