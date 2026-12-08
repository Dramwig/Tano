// SPDX-License-Identifier: Apache-2.0
import { KERNEL_ABI_VERSION, type Disposer, type KernelModule } from '@tano/kernel';
import { factoryContributions, type FactoryContributionContext, type WorkbenchContributionRegistry } from '@tano/workbench/distro';
import { factoryCapabilityNames, provideFactoryContributionCapabilities } from './factory/modules';
import type { Pinia } from 'pinia';
import { createApp, type Component } from 'vue';
import { version } from '../../package.json';
import { provideWorkspaceCapabilities, workspaceCapabilityNames } from './kernel/workspace-capabilities';
import { sandboxWorkbenchCapabilities, type createSandboxWorkbench } from './sandbox-workbench';

type WorkspaceSource = Parameters<typeof provideWorkspaceCapabilities>[1];

interface WorkbenchModuleDependencies {
  view: Component;
  desktopFrame?: Component;
  pinia: Pinia;
  startTitleEffect(): Disposer;
  workspaceSource?: WorkspaceSource;
  contributions?: { registry: WorkbenchContributionRegistry; context: FactoryContributionContext };
  sandboxWorkbench?: ReturnType<typeof createSandboxWorkbench>;
  deferRender?(mount: () => void): void;
}

export function createTanoWorkbenchModule(deps: WorkbenchModuleDependencies): KernelModule {
  const provides = [
    ...(deps.workspaceSource ? workspaceCapabilityNames : []),
    ...(deps.contributions ? factoryCapabilityNames : []),
    ...(deps.sandboxWorkbench ? sandboxWorkbenchCapabilities : []),
  ];
  return {
    manifest: {
      id: 'tano.workbench',
      version,
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      surfaces: ['root'],
      ...(provides.length && { provides }),
    },
    activate(ctx) {
      ctx.onDispose(deps.startTitleEffect());
      if (deps.workspaceSource) provideWorkspaceCapabilities(ctx, deps.workspaceSource);
      if (deps.contributions) {
        const { registry, context } = deps.contributions;
        const shell = factoryContributions.find(group => group.id === 'shell')!;
        ctx.onDispose(registry.register({ id: shell.id, contributions: shell.create(context)! }));
        provideFactoryContributionCapabilities(ctx, registry);
        deps.sandboxWorkbench?.provide(ctx, registry, context.store);
      }
      const app = deps.desktopFrame
        ? createApp(deps.desktopFrame, { view: deps.view })
        : createApp(deps.view);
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
