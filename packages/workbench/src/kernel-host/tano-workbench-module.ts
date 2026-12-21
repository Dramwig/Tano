// SPDX-License-Identifier: Apache-2.0
import { KERNEL_ABI_VERSION, type Disposer, type KernelModule } from '@tano.page/kernel';
import { TANO_DECLARATIVE_CAPABILITIES } from '@tano.page/protocol';
import { SHELL_HOST_CAPABILITY } from '@tano.page/protocol/shell-host';
import { shellContribution, type FactoryContributionContext, type WorkbenchContributionRegistry } from '../shell/contributions';
import { useWorkbenchRuntime } from '../runtime';
import { useWorkspaceSyncArbitrator } from '../shell/sync-backend';
import { bindKernelModuleSettings } from '../settings/registry';
import { factoryCapabilityNames, provideFactoryContributionCapabilities } from './factory/modules';
import type { Pinia } from 'pinia';
import type { DescribedWorkbenchDistro } from './factory/distro-describe';
import type { CompositionSession } from '../composition/session';
import { appearanceOverridesKey, createAppearanceOverrides } from '../appearance/module-overrides';
import { createApp, type Component } from 'vue';
import { version } from '../../package.json';
import { isFeatureEnabled } from '../features';
import { createFactoryWorkbenchShell } from '../shells/workbench/factory-shell';
import {
  activateInstalledGeneratedShell,
  reportGeneratedShellFault,
  stageAndActivateGeneratedShell,
  type GeneratedShellCandidate,
  type ShellSwapOutcome,
} from './shell-bootstrap';
import { createShellManager, type ShellManager } from './shell-manager';
import { createTrustedMinimalSurface, type TrustedMinimalSurface } from './trust-surface';
import { provideTanoSdkCapabilities, tanoSdkCapabilityNames } from './kernel/tano-sdk-capabilities';
import { provideWorkspaceCapabilities, workspaceCapabilityNames } from './kernel/workspace-capabilities';
import { sandboxWorkbenchCapabilities, type createSandboxWorkbench } from './sandbox-workbench';

type WorkspaceSource = Parameters<typeof provideWorkspaceCapabilities>[1];

interface WorkbenchModuleDependencies {
  composition?: CompositionSession;
  view: Component;
  desktopFrame?: Component;
  pinia: Pinia;
  startTitleEffect(): Disposer;
  workspaceSource?: WorkspaceSource;
  describeDistro?(): DescribedWorkbenchDistro;
  contributions?: { registry: WorkbenchContributionRegistry; context: FactoryContributionContext };
  sandboxWorkbench?: ReturnType<typeof createSandboxWorkbench>;
  deferRender?(mount: () => void): void;
  onShellManagerReady?(manager: ShellManager): void;
}

export function createTanoWorkbenchModule(deps: WorkbenchModuleDependencies): KernelModule {
  const provides = [...new Set([
    SHELL_HOST_CAPABILITY,
    ...(deps.workspaceSource ? workspaceCapabilityNames : []),
    ...(deps.contributions ? factoryCapabilityNames : []),
    ...(deps.describeDistro ? ['workbench.distro'] : []),
    ...(deps.composition ? ['workbench.composition'] : []),
    ...(deps.sandboxWorkbench ? sandboxWorkbenchCapabilities : []),
    ...(deps.sandboxWorkbench ? tanoSdkCapabilityNames : []),
  ])];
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
      if (deps.composition) {
        const session = deps.composition;
        ctx.provide('workbench.composition', {
          propose: (request: Parameters<CompositionSession['propose']>[0]) => session.propose(request),
        }, {
          writes: ['propose'],
          documentation: { description: '提议启停已有模块。propose({enable, disable, reason}) 经可信窗口确认后才能应用。' },
        });
      }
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
        const sandboxOwned = deps.sandboxWorkbench ? new Set<string>(sandboxWorkbenchCapabilities) : undefined;
        provideFactoryContributionCapabilities(ctx, registry, deps.pinia, sandboxOwned);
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
      let activeShellManager: ShellManager | undefined;
      let activeTrustSurface: TrustedMinimalSurface | undefined;
      ctx.provide(SHELL_HOST_CAPABILITY, {
        get shellId() {
          return activeShellManager?.getStatus().activeShellId ?? 'tano.shell.workbench';
        },
        openView(viewId: string) {
          activeShellManager?.getActiveHost()?.openView(viewId);
        },
        closeView(viewId: string) {
          activeShellManager?.getActiveHost()?.closeView?.(viewId);
        },
        activateGeneratedShell(candidate: GeneratedShellCandidate, signal?: AbortSignal): Promise<ShellSwapOutcome> {
          if (!activeShellManager || !activeTrustSurface) {
            return Promise.resolve({ ok: false, stage: 'activate', error: '当前未启用可替换外壳管理器。' });
          }
          return stageAndActivateGeneratedShell(activeShellManager, activeTrustSurface, candidate, signal);
        },
        activateInstalledShell(candidate: GeneratedShellCandidate): Promise<ShellSwapOutcome> {
          if (!activeShellManager) {
            return Promise.resolve({ ok: false, stage: 'activate', error: '当前未启用可替换外壳管理器。' });
          }
          return activateInstalledGeneratedShell(activeShellManager, candidate);
        },
        reportShellFault(shellId: string, error: unknown, unregister?: () => void) {
          if (!activeShellManager) return Promise.resolve(undefined);
          return reportGeneratedShellFault(activeShellManager, shellId, error, unregister);
        },
      }, {
        writes: ['openView', 'closeView', 'activateGeneratedShell', 'activateInstalledShell', 'reportShellFault'],
        documentation: { description: '当前窗口唯一生效的外壳能力（ADR 0007 S3 / P4）。' },
      });

      const fallbackOpenView = (viewId: string) => {
        const store = deps.contributions?.context.store as { openViewTab?(id: string): void } | undefined;
        store?.openViewTab?.(viewId);
      };
      const fallbackCloseView = (viewId: string) => {
        const store = deps.contributions?.context.store as { close?(id: string): Promise<void> } | undefined;
        void store?.close?.(viewId);
      };

      ctx.mount('root', host => {
        // The kernel owns the mount element. Preserve the previous layout box
        // tree so viewport sizing and desktop drag regions keep their geometry.
        host.style.display = 'contents';
        if (isFeatureEnabled('replaceableShell') && deps.contributions && typeof document !== 'undefined') {
          let manager: ShellManager;
          const trustSurface = createTrustedMinimalSurface({
            document: host.ownerDocument,
            onRestoreFactoryShell: async () => {
              await manager.restoreFactoryShell();
            },
          });
          manager = createShellManager({
            container: host,
            registry: deps.contributions.registry,
            trustSurface,
          });
          activeShellManager = manager;
          activeTrustSurface = trustSurface;
          const factoryShell = createFactoryWorkbenchShell({
            view: deps.view,
            desktopFrame: deps.desktopFrame,
            pinia: deps.pinia,
            appearances,
            openView: fallbackOpenView,
            closeView: fallbackCloseView,
            deferRender: deps.deferRender,
          });
          manager.registerShell(factoryShell);
          deps.onShellManagerReady?.(manager);
          void manager.restoreFactoryShell();
          return () => {
            activeShellManager = undefined;
            activeTrustSurface = undefined;
            void manager.dispose();
            trustSurface.dispose();
          };
        }

        const app = deps.desktopFrame
          ? createApp(deps.desktopFrame, { view: deps.view })
          : createApp(deps.view);
        app.provide(appearanceOverridesKey, appearances);
        app.use(deps.pinia);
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
