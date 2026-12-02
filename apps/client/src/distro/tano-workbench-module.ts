// SPDX-License-Identifier: MIT
import { KERNEL_ABI_VERSION, type Disposer, type KernelModule } from '@tano/kernel';
import type { Pinia } from 'pinia';
import { createApp, type Component } from 'vue';
import { version } from '../../package.json';

interface WorkbenchModuleDependencies {
  view: Component;
  desktopFrame?: Component;
  pinia: Pinia;
  startTitleEffect(): Disposer;
}

export function createTanoWorkbenchModule(deps: WorkbenchModuleDependencies): KernelModule {
  return {
    manifest: {
      id: 'tano.workbench',
      version,
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      surfaces: ['root'],
    },
    activate(ctx) {
      ctx.onDispose(deps.startTitleEffect());
      const app = deps.desktopFrame
        ? createApp(deps.desktopFrame, { view: deps.view })
        : createApp(deps.view);
      app.use(deps.pinia);
      ctx.mount('root', host => {
        // The kernel owns the mount element. Preserve the previous layout box
        // tree so viewport sizing and desktop drag regions keep their geometry.
        host.style.display = 'contents';
        app.mount(host);
        return () => app.unmount();
      });
    },
  };
}
