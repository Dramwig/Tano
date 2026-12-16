// SPDX-License-Identifier: Apache-2.0
import { createKernel, parseSandboxPackage, type Disposer, type ModuleOrigin, type SandboxedModulePackage } from '@tano/kernel';
import {
  distroEntryDomain,
  distroEntryEnabledByDefault,
  resolveDistroModules,
  type DistroManifest,
} from './factory/distro-manifest-schema';
import type { WindowControls } from '@tano/kernel/dom';
import { convertPluginPackageToKernelPackage, EDITOR_INPUT_RULES_CAPABILITY, parsePluginInputRules, type WorkspaceAdapter } from '@tano/protocol';
import type { Pinia } from 'pinia';
import { nextTick, watch, type Component } from 'vue';
import { isFeatureEnabled } from '../features';
import type { WorkbenchKernelBridge } from '../runtime';
import { useWorkbenchContributions } from '../shell/contributions';
import { useWorkspaceStore } from '../stores/workspace';
import { resolveEditorInputRulesRegistry } from '../documents/editor/input-rules';
import { resolveDefaultDistroManifest, resolveDistroPlatform } from './factory/distro-manifest';
import {
  createFactoryModulesController,
  isTrustedDistroModuleEnabled,
  registerFactoryModulesController,
} from './factory/module-controller';
import { createFactoryModuleLoader, type ListedFactoryModule } from './factory/modules';
import { createClientKernel } from './kernel/client-kernel';
import { tanoRecoveryCopy } from './recovery-copy';
import { createTanoWorkbenchModule } from './tano-workbench-module';
import {
  createWorkspaceModuleRuntime,
  type WorkspaceModuleRuntime,
} from './workspace-modules';

export interface BootKernelWorkbenchOptions {
  root: HTMLElement;
  view: Component;
  desktopFrame?: Component;
  native: boolean;
  mobile: boolean;
  locale: Parameters<typeof tanoRecoveryCopy>[0];
  enableSandbox: boolean;
  desktopWindow?: WindowControls;
  adapter?: WorkspaceAdapter;
  distroManifest?: DistroManifest;
  watchdogRecovery?: boolean;
  signal?: AbortSignal;
  startTitleEffect(): Disposer;
  configurePinia(options: { contributionLoading: 'kernel'; kernel?: WorkbenchKernelBridge }): Pinia;
}

export interface BootedKernelWorkbench {
  recovered: boolean;
  unload(): Promise<void>;
  listModules(): ListedFactoryModule[];
  loadModule(id: string): Promise<void>;
  unloadModule(id: string): Promise<void>;
  workspaceModules?: WorkspaceModuleRuntime;
}

/**
 * Shared kernel bootstrap for Tano distros (both the public local client and private
 * cloud desktop shells using CloudExtension v1).
 */
export async function bootKernelWorkbench(
  options: BootKernelWorkbenchOptions,
): Promise<BootedKernelWorkbench> {
  const {
    root, view, desktopFrame, native, mobile, locale, enableSandbox,
    desktopWindow, adapter, distroManifest, watchdogRecovery = false, signal,
    startTitleEffect, configurePinia,
  } = options;
  const manifest = distroManifest ?? resolveDefaultDistroManifest();
  const recoveryCopy = tanoRecoveryCopy(locale);
  const platform = resolveDistroPlatform(native, mobile);
  let factorySeeds: SandboxedModulePackage[] = [];
  if (enableSandbox) {
    const resolved = resolveDistroModules(manifest, {
      platform,
      isFeatureEnabled: (feature) => isFeatureEnabled(feature as never),
    });
    const resolvedKernelSandbox = resolved.filter(
      (entry) =>
        distroEntryDomain(entry) === 'sandboxed' &&
        entry.sandboxLoader?.format === 'kernel-sandbox',
    );
    const loadedSeeds = await Promise.all(
      resolvedKernelSandbox.map((entry) => entry.sandboxLoader!.load()),
    );
    factorySeeds = loadedSeeds
      .map((item) => item.kernelPackage)
      .filter((pkg): pkg is SandboxedModulePackage => Boolean(pkg));
    // Checkout needs only the v1 declaration. PNG data stays in the lazy, digest-checked bundle.
    for (const entry of resolved) {
      const preview = entry.sandboxLoader?.pluginManifest;
      if (entry.origin !== 'factory' || preview?.manifestVersion !== 1 || !preview.appearance) continue;
      const seed = convertPluginPackageToKernelPackage({ packageVersion: 1, manifest: preview });
      factorySeeds.push(parseSandboxPackage({
        ...seed, manifest: { ...seed.manifest, origin: 'factory' },
      }, 'factory'));
    }
    signal?.throwIfAborted();
  }
  const sandbox = enableSandbox
    ? createClientKernel(native, recoveryCopy, desktopWindow, factorySeeds)
    : undefined;
  signal?.throwIfAborted();

  const kernel = sandbox?.kernel ?? createKernel({
    recoveryCopy,
    protectedModuleIds: [...manifest.shell],
  });
  const pinia = configurePinia({
    contributionLoading: 'kernel',
    ...(sandbox && { kernel: sandbox.bridge }),
  });
  const registry = useWorkbenchContributions(pinia);
  // Declarative `editor.input-rules` rules bound before the sandbox worker starts, keyed by module ID.
  // The sandbox module adopts the binding when it activates so unloading it still withdraws the rules.
  const preboundInputRules = new Map<string, () => void>();
  const bindDeclarativeInputRules = (
    moduleId: string,
    fallbackName: string,
    origin: ModuleOrigin,
    pkg: SandboxedModulePackage | undefined,
  ) => {
    const requirement = pkg?.manifest.requires?.find(item => item.name === EDITOR_INPUT_RULES_CAPABILITY);
    const config = requirement?.config;
    if (!config || typeof config !== 'object') return;
    const rules = (config as { rules?: unknown }).rules;
    if (!Array.isArray(rules)) return;
    const inputRegistry = resolveEditorInputRulesRegistry(pinia);
    if (!inputRegistry || inputRegistry.getProvider(moduleId)) return;
    return inputRegistry.registerProvider({
      moduleId,
      moduleName: typeof (config as { moduleName?: unknown }).moduleName === 'string'
        ? (config as { moduleName: string }).moduleName
        : fallbackName,
      origin,
      rules: parsePluginInputRules(rules),
    });
  };
  const contributionContext = { pinia, store: useWorkspaceStore(pinia), native, mobile };
  const modules = createFactoryModuleLoader(kernel, registry, contributionContext, {
    manifest,
    // Default kernel-sandbox seeds load after the first mount (see `sandbox.restore` below);
    // starting them here would block cold start on the sandbox worker (ADR 0002 D5).
    conversation: sandbox?.conversation,
    isModuleEnabled: (entry) =>
      distroEntryDomain(entry) === 'trusted'
        ? isTrustedDistroModuleEnabled(entry)
        : (entry.enabledByDefault ?? true),
    onError(id, error) {
      console.error('Failed to load factory contribution module', id, error);
    },
    onSandboxModuleLoaded: (entry, loaded) => {
      if (entry.id !== 'tano.editor.chinese-input' || loaded.format !== 'kernel-sandbox') return;
      const adopted = preboundInputRules.get(entry.id);
      if (adopted) {
        preboundInputRules.delete(entry.id);
        return adopted;
      }
      return bindDeclarativeInputRules(entry.id, entry.name ?? entry.id, entry.origin ?? 'factory', loaded.kernelPackage);
    },
  });
  const moduleController = createFactoryModulesController({
    list: modules.list,
    load: modules.load,
    unload: modules.unload,
  });
  const detachModuleController = registerFactoryModulesController(pinia, moduleController);

  const workspaceModules =
    sandbox && adapter
      ? createWorkspaceModuleRuntime({
          kernel,
          adapter,
          onPendingApproval({ modules: pending, hashInvalidatedIds }) {
            const names = pending.map((entry) => entry.moduleId).join('、');
            const message = hashInvalidatedIds.length
              ? `工作区模块已更新（${hashInvalidatedIds.join('、')}），旧授权已失效；待审批模块：${names}（默认未执行）。`
              : `检测到待审批工作区模块：${names}（默认未执行，请在授予工作区信任后启用）。`;
            sandbox.chrome.onNotice({
              kind: 'sandbox-failure',
              id: pending[0]?.moduleId ?? 'workspace.modules',
              message,
            });
          },
        })
      : undefined;
  sandbox?.setWorkspaceApprovalGate(workspaceModules?.shouldAutoApproveRequest);

  let stopWorkspaceModulesWatch: (() => void) | undefined;
  let disposeFallbackInputRules: (() => void) | undefined;

  let mountWorkbench: (() => void) | undefined;
  const clearEnable = registry.setEnableGroup(id => modules.load('tano.' + id));
  kernel.attachRoot(root);
  const workbench = createTanoWorkbenchModule({
    view,
    desktopFrame,
    pinia,
    startTitleEffect,
    contributions: { registry, context: contributionContext },
    sandboxWorkbench: sandbox?.workbenchContributions,
    deferRender(mount) { mountWorkbench = mount; },
    ...(sandbox && adapter ? { workspaceSource: sandbox.workspaceSource(pinia, adapter) } : {}),
  });

  let unloaded = false;
  const unload = async () => {
    if (unloaded) return;
    unloaded = true;
    stopWorkspaceModulesWatch?.();
    stopWorkspaceModulesWatch = undefined;
    disposeFallbackInputRules?.();
    disposeFallbackInputRules = undefined;
    for (const dispose of preboundInputRules.values()) dispose();
    preboundInputRules.clear();
    sandbox?.setWorkspaceApprovalGate(undefined);
    await workspaceModules?.dispose();
    clearEnable();
    detachModuleController();
    await modules.stop();
    await kernel.unload(workbench.manifest.id);
  };
  const abort = () => { void unload().catch(console.error); };
  signal?.addEventListener('abort', abort, { once: true });

  try {
    try {
      await kernel.load(workbench);
      await modules.start(signal);
      signal?.throwIfAborted();
      if (sandbox) {
        // Bind the default seeds' declarative input rules now: they are plain data, so the editor
        // can use them from its first keystroke while the seed worker starts after mount.
        for (const pkg of factorySeeds) {
          const id = pkg.manifest.id;
          const entry = manifest.modules.find(item => item.id === id);
          if (!entry || !distroEntryEnabledByDefault(entry) || sandbox.isFactorySeedDisabled(id)) continue;
          const dispose = bindDeclarativeInputRules(id, entry.name ?? id, entry.origin ?? 'factory', pkg);
          if (dispose) preboundInputRules.set(id, dispose);
        }
      } else if (isFeatureEnabled('editorInputRules')) {
        // Environments without a sandbox worker (e.g. mobile or standalone file windows) still
        // register the factory Chinese input rules declaratively into the editor registry.
        const [{ resolveEditorInputRulesRegistry }, { CHINESE_INPUT_MODULE_ID, CHINESE_INPUT_MODULE_NAME, factoryChineseInputRules }] =
          await Promise.all([
            import('../documents/editor/input-rules'),
            import('../documents/editor/chinese-input-module'),
          ]);
        if (!unloaded && !signal?.aborted) {
          const inputRegistry = resolveEditorInputRulesRegistry(pinia);
          if (inputRegistry && !inputRegistry.getProvider(CHINESE_INPUT_MODULE_ID)) {
            disposeFallbackInputRules = inputRegistry.registerProvider({
              moduleId: CHINESE_INPUT_MODULE_ID,
              moduleName: CHINESE_INPUT_MODULE_NAME,
              origin: 'factory',
              rules: factoryChineseInputRules,
            });
          }
        }
      }
      signal?.throwIfAborted();
      if (!mountWorkbench) throw new Error('Workbench root surface did not initialize');
      mountWorkbench();
    } catch (error) {
      signal?.throwIfAborted();
      await kernel.enterRecovery(error, signal);
      return {
        recovered: true,
        unload,
        listModules: modules.list,
        loadModule: modules.load,
        unloadModule: modules.unload,
      };
    }
    signal?.throwIfAborted();
    await nextTick();
    signal?.throwIfAborted();
    if (sandbox) {
      const defaultKernelSandboxIds = resolveDistroModules(manifest, {
        platform,
        isFeatureEnabled: (feature) => isFeatureEnabled(feature as never),
      })
        .filter(
          (entry) =>
            distroEntryDomain(entry) === 'sandboxed' &&
            entry.sandboxLoader?.format === 'kernel-sandbox' &&
            distroEntryEnabledByDefault(entry),
        )
        .map((entry) => entry.id);

      sandbox.restore(watchdogRecovery, async () => {
        if (unloaded || signal?.aborted) return;
        for (const seedId of defaultKernelSandboxIds) {
          if (unloaded || signal?.aborted) return;
          if (sandbox.isFactorySeedDisabled(seedId)) continue;
          const active = kernel.inspect().modules.some((m) => m.manifest.id === seedId && m.state === 'active');
          if (active) continue;
          try {
            await modules.load(seedId);
          } catch (error) {
            preboundInputRules.get(seedId)?.();
            preboundInputRules.delete(seedId);
            console.error('Failed to load default factory sandbox module', seedId, error);
          }
        }
      });
    }
    if (workspaceModules) {
      const store = contributionContext.store;
      stopWorkspaceModulesWatch = watch(
        () => {
          const ws = store.workspace;
          if (!ws) return '';
          const moduleFiles = ws.files
            .filter((entry) => entry.kind === 'file' && (entry.path.startsWith('.tano/modules/') || entry.path === '.tano/plugins.tano.json'))
            .map((entry) => `${entry.path}:${entry.contentHash ?? entry.modified ?? ''}`)
            .sort()
            .join('|');
          return `${ws.id}::${moduleFiles}`;
        },
        () => {
          void workspaceModules.syncWorkspace(store.workspace).catch(console.error);
        },
        { immediate: true },
      );
    }
    return {
      recovered: false,
      unload,
      listModules: modules.list,
      loadModule: modules.load,
      unloadModule: modules.unload,
      ...(workspaceModules ? { workspaceModules } : {}),
    };
  } catch (error) {
    await unload();
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
