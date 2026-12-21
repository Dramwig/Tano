// SPDX-License-Identifier: Apache-2.0
import { createKernel, parseSandboxPackage, type Disposer, type ModuleOrigin, type SandboxedModulePackage } from '@tano.page/kernel';
import {
  distroEntryDomain,
  distroEntryEnabledByDefault,
  resolveDefaultDistroManifest,
  resolveDistroModules,
  resolveDistroPlatform,
  type DistroManifest,
} from './factory/distro-manifest-schema';
import type { WindowControls } from '@tano.page/kernel/dom';
import { convertPluginPackageToKernelPackage, EDITOR_INPUT_RULES_CAPABILITY, type WorkspaceAdapter } from '@tano.page/protocol';
import type { Pinia } from 'pinia';
import type { CompositionRuntime, CompositionSession } from '../composition/session';
import { nextTick, watch, type Component } from 'vue';
import { isFeatureEnabled } from '../features';
import { t } from '../i18n/i18n';
import type { WorkbenchKernelBridge } from '../runtime';
import { useWorkbenchContributions, type FactoryContributionContext } from '../shell/contributions';
import { useWorkbenchStore } from '../shell/contracts/workbench-store';
import {
  composeUserDistroOverlay,
  createFactoryModulesController,
  isTrustedDistroModuleEnabled,
  readTrustedModulePreferences,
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
  composition?: {
    session: CompositionSession;
    lifecycle(pinia: Pinia): Pick<CompositionRuntime, 'beforeSwitch' | 'startSwitch' | 'afterSwitch' | 'sessions'>;
  };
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
  const session = options.composition?.session;
  if (session) session.restoring.value = enableSandbox;
  const manifest = session?.composed.manifest ?? distroManifest ?? resolveDefaultDistroManifest();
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
    ? createClientKernel(native, recoveryCopy, desktopWindow, factorySeeds,
        session && (id => !manifest.modules.some(entry => entry.id === id) || session.enabled.includes(id)))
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
    pkg: Pick<SandboxedModulePackage, 'manifest'> | undefined,
  ) => {
    const requirement = pkg?.manifest.requires?.find(item => item.name === EDITOR_INPUT_RULES_CAPABILITY);
    const config = requirement?.config;
    if (!config || typeof config !== 'object') return;
    const rules = (config as { rules?: unknown }).rules;
    if (!Array.isArray(rules)) return;
    const moduleName = typeof (config as { moduleName?: unknown }).moduleName === 'string'
      ? (config as { moduleName: string }).moduleName
      : fallbackName;
    return registry.service('editor-input-rules')?.bindDeclarativeRules(moduleId, moduleName, origin, rules);
  };
  const contributionContext: FactoryContributionContext = {
    pinia,
    store: useWorkbenchStore<FactoryContributionContext['store']>(pinia),
    native,
    mobile,
  };
  // Compose the user overlay layer (`base -> product -> dev -> user`) at boot so startup
  // consumes the effective composed manifest rather than bypassing D11 overlay composition.
  const bootComposed = session?.composed ?? composeUserDistroOverlay(manifest);
  const modules = createFactoryModuleLoader(kernel, registry, contributionContext, {
    manifest: bootComposed.manifest,
    // Default kernel-sandbox seeds load after the first mount (see `sandbox.restore` below);
    // starting them here would block cold start on the sandbox worker (ADR 0002 D5).
    conversation: sandbox?.conversation,
    confirmFlush: dirty => window.confirm(t('保存 {0} 项未保存的修改并停用模块？', [String(dirty.length)])),
    isModuleEnabled: (entry) =>
      session ? session.enabled.includes(entry.id) : distroEntryDomain(entry) === 'trusted'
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
    composition: session,
    manifest,
    list: modules.list,
    load: modules.load,
    unload: modules.unload,
  });
  const detachModuleController = registerFactoryModulesController(pinia, moduleController);
  function bindSelectedRules(id: string) {
    const active = kernel.inspect().modules.find(entry => entry.manifest.id === id && entry.state === 'active');
    if (!active || preboundInputRules.has(id)) return;
    const label = manifest.modules.find(item => item.id === id)?.name ?? id;
    const dispose = bindDeclarativeInputRules(id, label, active.manifest.origin, active);
    if (dispose) preboundInputRules.set(id, dispose);
  }
  const enableSelectedSeed = async (id: string) => {
    // An inactive replacement has no current kernel hash. Rollback rechecks
    // its most recent approved version and asks before granting it access.
    const result = sandbox?.selectedReplacement(id) ? await kernel.rollback(id) : await kernel.enableFactorySeed(id);
    if (!result.ok) throw new Error(`${id} 未授权或无法启动 · ${result.error}`);
    bindSelectedRules(id);
  };
  const detachComposition = session?.bind(pinia, {
    ...options.composition?.lifecycle(pinia),
    list: modules.list,
    async load(id) {
      const entry = manifest.modules.find(item => item.id === id);
      if (entry?.sandboxLoader?.format === 'kernel-sandbox' && sandbox) {
        await enableSelectedSeed(id);
      } else await modules.load(id);
    },
    async unload(id) {
      await modules.unload(id);
      if (kernel.inspect().modules.some(item => item.manifest.id === id && item.state === 'active')) {
        await kernel.unload(id, { reason: 'disable' });
      }
      preboundInputRules.get(id)?.();
      preboundInputRules.delete(id);
    },
  });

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
  const clearEnable = registry.setEnableGroup(id => session
    ? moduleController.setEnabled('tano.' + id, true) : modules.load('tano.' + id));
  kernel.attachRoot(root);
  const workbench = createTanoWorkbenchModule({
    view,
    desktopFrame,
    pinia,
    startTitleEffect,
    contributions: { registry, context: contributionContext },
    describeDistro: moduleController.describe,
    composition: session,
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
    detachComposition?.();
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
          // Profiles may carry a replacement or an interrupted boot guard.
          // Do not bind any rules until its selected package is actually active.
          if (session || !entry || !distroEntryEnabledByDefault(entry) || sandbox.isFactorySeedDisabled(id)) continue;
          const dispose = bindDeclarativeInputRules(id, entry.name ?? id, entry.origin ?? 'factory', pkg);
          if (dispose) preboundInputRules.set(id, dispose);
        }
      } else {
        // Environments without a sandbox worker (e.g. mobile or standalone file windows) still
        // register the factory Chinese input rules declaratively into the editor registry.
        const dispose = await registry.service('editor-input-rules')?.bindFallbackChineseInput();
        if (unloaded || signal?.aborted) {
          dispose?.();
        } else {
          disposeFallbackInputRules = dispose;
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
        const oldChoices = !session && readTrustedModulePreferences();
        for (const seedId of defaultKernelSandboxIds) {
          if (unloaded || signal?.aborted) return;
          if (oldChoices && oldChoices[seedId] === false && !sandbox.hasPersistedModuleState(seedId)) continue;
          if (sandbox.isFactorySeedDisabled(seedId) || (session && !session.enabled.includes(seedId))) continue;
          const active = kernel.inspect().modules.some((m) => m.manifest.id === seedId && m.state === 'active');
          if (active) {
            if (session) bindSelectedRules(seedId);
            continue;
          }
          try {
            if (session) {
              // A profile restored on another device is never proof of approval. Keep
              // waiting or failed user replacements intact instead of overwriting them.
              if (!sandbox.hasPersistedModuleState(seedId)) await enableSelectedSeed(seedId);
            } else await modules.load(seedId);
          } catch (error) {
            preboundInputRules.get(seedId)?.();
            preboundInputRules.delete(seedId);
            if (session) session.error.value = String(error);
            console.error('Failed to load default factory sandbox module', seedId, error);
          }
        }
        if (session) session.restoring.value = false;
      });
    }
    if (workspaceModules) {
      const store = contributionContext.store;
      stopWorkspaceModulesWatch = watch(
        () => {
          const ws = store.workspace;
          if (!ws) return '';
          const moduleFiles = ws.files
            .filter((entry: { kind: string; path: string }) => entry.kind === 'file' && (entry.path.startsWith('.tano/modules/') || entry.path === '.tano/plugins.tano.json'))
            .map((entry: { path: string; contentHash?: string; modified?: number }) => `${entry.path}:${entry.contentHash ?? entry.modified ?? ''}`)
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
