// SPDX-License-Identifier: Apache-2.0
/**
 * Factory workbench shell module (`tano.shell.workbench`, ADR 0007 S3).
 *
 * Encapsulates the default Vue desktop/browser workbench layout as a
 * replaceable `ShellModuleDefinition` providing `shell.host`.
 */
import { createApp, type Component } from 'vue';
import type { Pinia } from 'pinia';
import { FACTORY_SHELL_MODULE_ID } from '@tano.page/protocol/shell-host';
import { appearanceOverridesKey, type AppearanceOverrides } from '../../appearance/module-overrides';
import type { ShellModuleDefinition } from '../../kernel-host/shell-manager';

export interface FactoryWorkbenchShellDeps {
  readonly view: Component;
  readonly desktopFrame?: Component;
  readonly pinia: Pinia;
  readonly appearances: AppearanceOverrides;
  readonly openView?: (viewId: string) => void;
  readonly closeView?: (viewId: string) => void;
  readonly deferRender?: (mount: () => void) => void;
}

export function createFactoryWorkbenchShell(
  deps: FactoryWorkbenchShellDeps,
): ShellModuleDefinition {
  return {
    id: FACTORY_SHELL_MODULE_ID,
    label: '同页工作台外壳',
    isFactory: true,
    mount({ container, signal }) {
      const app = deps.desktopFrame
        ? createApp(deps.desktopFrame, { view: deps.view })
        : createApp(deps.view);
      app.provide(appearanceOverridesKey, deps.appearances);
      app.use(deps.pinia);

      container.style.display = 'contents';
      let disposed = false;
      let mounted = false;

      function doMount() {
        if (disposed || mounted || signal.aborted) return;
        app.mount(container);
        mounted = true;
      }

      if (deps.deferRender) {
        deps.deferRender(doMount);
      } else {
        doMount();
      }

      return {
        host: {
          shellId: FACTORY_SHELL_MODULE_ID,
          label: '同页工作台外壳',
          openView(viewId: string) {
            deps.openView?.(viewId);
          },
          closeView(viewId: string) {
            deps.closeView?.(viewId);
          },
        },
        unmount() {
          disposed = true;
          if (mounted) {
            app.unmount();
            mounted = false;
          }
        },
      };
    },
  };
}
