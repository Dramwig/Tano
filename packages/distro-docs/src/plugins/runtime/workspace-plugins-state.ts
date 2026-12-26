import { getActivePinia } from 'pinia';
import { computed, getCurrentScope, onScopeDispose, ref, shallowRef, watch } from 'vue';
import {
  canonicalPluginJson,
  isDataTableFilePath,
  isMarkdown,
  isWorkspaceInternalPath,
  parsePluginConnectionInput,
  type PluginConnectionInput,
  type PluginHostEnvironment,
  type PluginOAuthInput,
  type Workspace,
  type WorkspacePersonalPluginPolicy,
} from '@tano.page/protocol';
import workbenchPackage from '../../../package.json';
import { t } from '@tano.page/workbench/i18n';
import { PluginAttachmentReader } from './attachment-reader';
import { listActivePluginContextProviders } from './assistant-bridge';
import { PluginQueryPager, pluginChanges } from '@tano.page/workbench/plugins/runtime/data';
import type { PluginDevelopmentState } from '@tano.page/workbench/plugins/catalog/development';
import { parsePluginCatalogDetailTabId, pluginCatalogDetailTabId, type LoadedPluginCatalogSource } from '@tano.page/workbench/plugins/catalog/catalog-sources';
import { resolveRecommendedCatalogRelease } from '@tano.page/protocol/plugin-catalog';
import { resolvePluginDistro } from '../catalog/distro-catalog';
import { bundledObjectPluginCatalog } from '@tano.page/workbench/plugins/catalog/plugin-catalog';
import type { PluginRuntimeState } from '@tano.page/workbench/plugins/host';
import { canManageWorkspacePlugins } from '@tano.page/workbench/plugins/catalog/policy';
import {
  dispatchPluginRpcCall,
  type PluginAiRunner,
  type PluginEditorBridge,
} from '../sandbox/plugin-rpc-router';
import {
  createPluginUiDialogs,
  type PluginUiDialogRequest,
  type PluginUiToastItem,
} from '@tano.page/workbench/plugins/runtime/plugin-ui-dialogs';
import {
  isPluginPreviewTab,
  pluginViewKey,
  pluginWorkbenchCodeBlockRenderers,
  pluginWorkbenchCommands,
  pluginWorkbenchDecorations,
  pluginWorkbenchFileHandlers,
  pluginWorkbenchSlashCommands,
  pluginWorkbenchStatusBarItems,
  pluginWorkbenchViews,
  resolvePluginFileHandler,
  type PluginInteraction,
} from '@tano.page/workbench/plugins/workbench';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { resolveEditorInputRulesRegistry } from '@tano.page/workbench/plugins/input-rules/registry';
import { listDistroSandboxModules, tanoWorkbenchDistroManifest } from '../../kernel-host/factory/distro-manifest';
import { resolveWorkbenchCapabilityBridge } from '@tano.page/workbench/kernel-host/factory/capability-bridge';
import { resolveOverlayExtension, type WorkbenchOverlaySnapshot } from '@tano.page/workbench/runtime';
import type { WorkspacePluginsStateDeps, WorkspacePluginsStatePort } from '@tano.page/workbench/stores/ports/workspace-plugins-port';
import { WorkspacePluginRuntime } from '@tano.page/workbench/plugins/workspace-plugin-runtime';
import type { PluginChange } from '@tano.page/workbench/plugins/workspace-plugins';
import {
  buildPluginSettingsContributions,
  createPluginHostSettingsBridge,
} from '@tano.page/workbench/plugins/runtime/plugin-settings-bridge';
import { PLUGINS_TAB_ID } from '@tano.page/workbench/plugins/workspace-plugins';

export type { PluginUiDialogRequest, PluginUiToastItem, PluginEditorBridge, WorkspacePluginsStateDeps };

import { resolveCompositionSession } from '@tano.page/workbench/distro/composition';

export function createWorkspacePluginsState(deps: WorkspacePluginsStateDeps,
  moduleCtx?: Pick<import('@tano.page/kernel').ModuleContext, 'signal' | 'optionalCapability'>): WorkspacePluginsStatePort {
  const {
    adapter,
    runtime,
    workspace,
    fileRegistry,
    documents,
    documentIndex,
    dataTableRecords,
    capabilities,
    objects,
    relations,
    relationError,
    getRelationBase,
    relationDefinitions,
    referenceTargets,
    tabIds,
    activeId,
    installedPlugins,
    activePluginSidebar,
    serial,
    writable,
    scheduleRefresh,
    refreshObjects,
    openInternal,
    saveInternal,
    ensureTabNavigation,
    touchNavigation,
  } = deps;

  const contributions = useWorkbenchContributions();
  const pluginsEnabled = computed(() => !contributions.isGroupUnavailable('plugins'));
  const pluginAttachmentReader = new PluginAttachmentReader();
  let pluginEditorBridge: PluginEditorBridge | undefined;
  let pluginAiRunner: PluginAiRunner | undefined;
  const pluginRuntime = shallowRef<PluginRuntimeState[]>([]);
  const stopAttachmentWatch = watch(
    [
      () => workspace.value?.id,
      () => pluginRuntime.value.map((plugin) => `${plugin.instanceId}:${plugin.status}`).join(','),
    ],
    () => pluginAttachmentReader.clear(),
  );
  const pluginQueryPager = new PluginQueryPager();
  const canManagePlugins = computed(
    () => !!workspace.value && canManageWorkspacePlugins(adapter, workspace.value),
  );
  const pluginStorageChanged = (event: StorageEvent) => {
    if (event.key?.startsWith('tano.plugin-catalog-sources.v1.')) {
      pluginServices.catalogs.custom.refreshFromStorage(event.key);
      return;
    }
    if (
      event.key?.startsWith('tano.object-plugins.v1.') ||
      event.key?.startsWith('tano.plugin-') ||
      event.key?.startsWith('tano.user-plugins.v1.')
    )
      scheduleRefresh();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', pluginStorageChanged);
  if (getCurrentScope()) {
    onScopeDispose(() => {
      stopAttachmentWatch();
      if (typeof window !== 'undefined') window.removeEventListener('storage', pluginStorageChanged);
    });
  }

  const installedPluginWorkspace = ref('');
  const personalCodePluginPolicy = ref<WorkspacePersonalPluginPolicy>('allow');
  const overlayExtension = () => resolveOverlayExtension(runtime);
  const overlaySnapshot = computed<WorkbenchOverlaySnapshot>(
    () => overlayExtension()?.snapshot ?? { safeMode: false },
  );
  const pluginDevelopment = shallowRef<PluginDevelopmentState>({
    pluginId: '',
    active: false,
    message: '',
  });
  const pluginHostEnvironment: PluginHostEnvironment = runtime.plugins?.host ?? {
    coreVersion: workbenchPackage.version,
    platform: runtime.mobile
      ? 'mobile'
      : adapter.mode === 'desktop'
        ? 'desktop-local'
        : runtime.native
          ? 'desktop-online'
          : 'web',
  };

  const uiDialogs = createPluginUiDialogs();
  const {
    activePluginDialog,
    pluginToasts,
    cancelActivePluginDialog,
    resolvePluginDialog,
    dismissPluginToast,
    clearPluginToasts,
    showPluginToast,
    openPluginDialog,
  } = uiDialogs;

  const pluginCall = (
    method: string,
    params: Record<string, unknown>,
    assertInstance: () => void,
  ) =>
    dispatchPluginRpcCall(
      {
        moduleCtx,
        adapter,
        runtime,
        workspace,
        fileRegistry,
        documents,
        documentIndex,
        capabilities,
        objects,
        relations,
        relationError,
        getRelationBase,
        relationDefinitions,
        referenceTargets,
        pluginAttachmentReader,
        pluginQueryPager,
        getPluginEditorBridge: () => pluginEditorBridge,
        getPluginAiRunner: () => pluginAiRunner,
        openPluginDialog,
        showPluginToast,
        openPluginView,
        serial,
        writable,
        refreshObjects,
        openInternal,
        saveInternal,
        ensureTabNavigation,
        touchNavigation,
      },
      method,
      params,
      assertInstance,
    );

  let disposed = false;
  let ownerRevision = 0;
  let loadRevision = 0;
  const active = () => !disposed && !moduleCtx?.signal.aborted && pluginsEnabled.value;
  let changePluginRef: ((change: PluginChange, checkOwner: () => void) => Promise<void>) | undefined;
  let notifyPluginSettingsChangedRef:
    | ((
        pluginId: string,
        keys: string[],
        nextSettings?: Record<string, unknown>,
        options?: { source?: 'external' | 'plugin' },
      ) => void)
    | undefined;

  const pluginSettingsBridgeDeps = {
    getPrincipal: () => runtime.plugins?.principal ?? 'device',
    getWorkspace: () => workspace.value,
    getInstalledPlugins: () => installedPlugins.value,
    canManagePlugins: () => canManagePlugins.value,
    changePlugin: async (change: PluginChange) => {
      const revision = ownerRevision;
      if (!('id' in change)) throw new Error('插件设置缺少模块标识');
      const lookup = () => installedPlugins.value.find(item => item.manifest.id === change.id);
      const installed = lookup();
      if (!installed?.enabled) throw new Error('插件设置已失效，请重新打开设置');
      // These are all fields copied into a workspace settings proposal.
      // Never replay an older administrative rule onto a refreshed base.
      const policy = () => {
        const rule = lookup()?.rule;
        return canonicalPluginJson({
          mode: rule?.mode ?? 'optional',
          settings: rule?.settings ?? {},
          pathScopes: rule?.pathScopes,
          sourceUrl: rule?.sourceUrl,
        });
      };
      const base = policy();
      const workspaceId = workspace.value?.id;
      const sameOwner = () => {
        const next = lookup();
        return !!next?.enabled && next.scope === installed.scope && next.authorized === installed.authorized &&
          next.manifest.version === installed.manifest.version && next.rule?.integrity === installed.rule?.integrity;
      };
      let retired = false;
      const checkOwner = () => {
        if (retired || !active() || revision !== ownerRevision || workspace.value?.id !== workspaceId || !sameOwner()) {
          throw new Error('插件设置已失效，请重新打开设置');
        }
      };
      checkOwner();
      if (!changePluginRef) throw new Error('插件服务尚未启动');
      // Remember a transient disable even when it is undone in the same tick.
      const stop = watch(sameOwner, valid => { if (!valid) retired = true; }, { flush: 'sync' });
      try {
        await changePluginRef(change, () => {
          checkOwner();
          // A refresh can rebuild an equivalent installation during queueing.
          if (policy() !== base) {
            throw new Error('插件设置已变化，请重试');
          }
        });
        checkOwner();
      } finally {
        stop();
      }
    },
    notifySettingsChanged: (
      pluginId: string,
      keys: string[],
      nextSettings?: Record<string, unknown>,
      options?: { source?: 'external' | 'plugin' },
    ) => {
      notifyPluginSettingsChangedRef?.(pluginId, keys, nextSettings, options);
    },
  };
  const pluginHostSettingsBridge = createPluginHostSettingsBridge(pluginSettingsBridgeDeps);

  const activePinia = getActivePinia();
  const pluginServices = new WorkspacePluginRuntime({
    environment: pluginHostEnvironment,
    adapter,
    services: {
      ...runtime.plugins,
      host: pluginHostEnvironment,
      hostMode: adapter.mode === 'demo' ? 'demo' : adapter.mode === 'web' ? 'web' : 'local',
      settings: pluginHostSettingsBridge,
      capabilityBridge: runtime.plugins?.capabilityBridge,
      getCapabilityBridge: () =>
        runtime.plugins?.capabilityBridge ?? resolveWorkbenchCapabilityBridge(activePinia),
    },
    serial,
    refresh: refreshObjects,
    call: pluginCall,
    workspace: () => workspace.value,
    setWorkspace: (current) => {
      workspace.value = current;
    },
    installed: () => installedPlugins.value,
    canManage: () => canManagePlugins.value,
    changed: (states) => {
      pluginRuntime.value = states;
    },
    developmentChanged: (state) => {
      pluginDevelopment.value = state;
    },
  });
  const { policy: pluginHost, executor: pluginExecutor, developer: pluginDeveloper } = pluginServices;
  const composition = resolveCompositionSession(activePinia);
  let detachComposition: (() => void) | undefined;
  if (composition) {
    let selected = composition.preview(composition.selection);
    pluginHost.profileEnabled = id => {
      if (selected.modules.some(item => item.id === id && item.sources.some(s => s.kind === 'upgrade')) &&
          !Object.hasOwn(selected.selection.modules, id)) return;
      return composition.enabled.includes(id);
    };
    detachComposition = composition.onActivation(async target => {
      ownerRevision++;
      selected = target;
      if (!workspace.value) return;
      await refreshPlugins(workspace.value);
      if (pluginError.value) throw new Error(pluginError.value);
    });
  }
  changePluginRef = async (change, checkOwner) => {
    if (composition && 'id' in change && 'enabled' in change &&
        composition.product.modules.some(entry => entry.id === change.id && entry.domain === 'sandboxed')) {
      await composition.propose({ enable: change.enabled ? [change.id] : [], disable: change.enabled ? [] : [change.id], reason: '调整插件启用状态' }, false);
      return;
    }
    const current = workspace.value;
    if (current) await pluginServices.changePlugin(change, current.id, checkOwner);
  };
  notifyPluginSettingsChangedRef = (pluginId, keys, nextSettings, options) => {
    pluginExecutor.notifySettingsChanged(pluginId, keys, nextSettings, options);
  };
  const settingsOwner = () => workspace.value?.id;
  watch([pluginsEnabled, installedPlugins, settingsOwner, installedPluginWorkspace], (values, _, onCleanup) => {
    const [enabled, installed, workspaceId, loaded] = values;
    if (!enabled || !workspaceId || loaded !== workspaceId) return;
    // Settings controls can retain callbacks after the registry drops their group.
    // Invalidate this generation even if the same plugin ID is enabled again.
    let current = true;
    const { sections, settings } = buildPluginSettingsContributions(
      pluginSettingsBridgeDeps,
      installed,
      () => current && active() &&
        installedPlugins.value === installed && workspace.value?.id === workspaceId,
    );
    if (!sections.length && !settings.length) return;
    const withdraw = contributions.register(
      {
        id: 'plugins.settings',
        contributions: {
          settingSections: sections,
          settings,
        },
      },
      true,
    );
    onCleanup(() => {
      current = false;
      void withdraw().catch(() => {});
    });
  }, { immediate: true, flush: 'sync' });

  const pluginInputRuleDisposers = new Map<string, () => void>();
  function clearPluginInputRules() {
    for (const dispose of pluginInputRuleDisposers.values()) dispose();
    pluginInputRuleDisposers.clear();
  }
  function syncPluginInputRules() {
    clearPluginInputRules();
    if (!pluginsEnabled.value) return;
    const registry = resolveEditorInputRulesRegistry();
    if (!registry) return;
    for (const item of installedPlugins.value) {
      if (!item.enabled || item.manifest.manifestVersion !== 2 || !item.manifest.inputRules?.length) {
        continue;
      }
      const dispose = registry.registerProvider({
        moduleId: item.manifest.id,
        moduleName: item.manifest.name,
        origin: item.system || item.factory ? 'factory' : item.scope === 'user' ? 'user' : 'workspace',
        rules: item.manifest.inputRules,
      });
      pluginInputRuleDisposers.set(item.manifest.id, dispose);
    }
  }
  watch([pluginsEnabled, installedPlugins], syncPluginInputRules, { immediate: true });
  onScopeDispose(() => {
    disposed = true;
    clearPluginInputRules();
    pluginServices.dispose();
  });

  const pluginViews = computed(() => pluginsEnabled.value ? pluginWorkbenchViews(installedPlugins.value) : []);
  const pluginCommands = computed(() => pluginWorkbenchCommands(pluginRuntime.value));
  const pluginFileHandlers = computed(() =>
    pluginsEnabled.value ? pluginWorkbenchFileHandlers(installedPlugins.value, pluginRuntime.value) : [],
  );
  const pluginSlashCommands = computed(() =>
    pluginsEnabled.value ? pluginWorkbenchSlashCommands(installedPlugins.value, pluginRuntime.value) : [],
  );
  const pluginCodeBlockRenderers = computed(() =>
    pluginsEnabled.value ? pluginWorkbenchCodeBlockRenderers(installedPlugins.value, pluginRuntime.value) : [],
  );
  const pluginDecorationsFor = (fileId: string) =>
    pluginWorkbenchDecorations(pluginRuntime.value, fileId);
  const pluginStatusBarItems = computed(() => pluginWorkbenchStatusBarItems(pluginRuntime.value));
  const activeDocumentPluginSidebar = ref('');
  const pluginSettingsRequest = shallowRef<{ key: string; sequence: number }>();
  const pluginSettingsPages = computed(() =>
    pluginViews.value
      .filter((view) => view.location === 'settings')
      .map((view) => ({
        view,
        workspaceId: workspace.value?.id ?? '',
        runtime: pluginRuntime.value.find((rt) => rt.id === view.pluginId),
      })),
  );
  const pluginError = ref('');
  function syncPluginExecutor(current: Workspace) {
    if (pluginsEnabled.value) pluginExecutor.sync(current, installedPlugins.value, overlaySnapshot.value.safeMode);
  }

  watch(() => workspace.value?.id, () => { ownerRevision++; }, { flush: 'sync' });
  watch(pluginsEnabled, enabled => {
    ownerRevision++;
    if (enabled) {
      if (workspace.value && installedPluginWorkspace.value === workspace.value.id) {
        syncPluginExecutor(workspace.value);
      }
      return;
    }
    pluginExecutor.dispose();
    pluginDeveloper.stop();
    activePluginSidebar.value = '';
    activeDocumentPluginSidebar.value = '';
    pluginSettingsRequest.value = undefined;
    cancelActivePluginDialog(t('该模块已停用'));
    clearPluginToasts();
  }, { flush: 'sync' });

  watch(
    () => workspace.value?.id,
    () => {
      activePluginSidebar.value = '';
      activeDocumentPluginSidebar.value = '';
      pluginSettingsRequest.value = undefined;
      cancelActivePluginDialog('工作区已切换');
      clearPluginToasts();
    },
  );
  watch(pluginViews, (views) => {
    if (
      activeDocumentPluginSidebar.value &&
      !views.some(
        (view) => view.location === 'documentSidebar' && view.key === activeDocumentPluginSidebar.value,
      )
    ) {
      activeDocumentPluginSidebar.value = '';
    }
  });
  watch(
    () => {
      const id = activeId.value;
      const entry = id ? fileRegistry.value?.get(id) : undefined;
      return entry && isMarkdown(entry.path) && !isWorkspaceInternalPath(entry.path) ? entry.id : '';
    },
    (docId, prevDocId) => {
      if (!docId || docId === prevDocId || !workspace.value) return;
      for (const view of pluginViews.value) {
        if (view.location === 'documentHeader' || view.location === 'documentFooter') {
          if (pluginRuntime.value.some((rt) => rt.id === view.pluginId && rt.status === 'idle')) {
            void pluginExecutor.ensureActivated(view.pluginId).catch(() => {});
          }
        }
      }
      pluginExecutor.notify({ type: 'workspace.changed', fileId: docId });
    },
  );

  let pluginEventTimer: ReturnType<typeof setTimeout> | undefined;
  onScopeDispose(() => clearTimeout(pluginEventTimer));

  const pluginDataRevision = computed(
    () =>
      [
        workspace.value?.id,
        workspace.value?.files
          .filter(
            (file) =>
              file.kind === 'file' && isMarkdown(file.path) && !isWorkspaceInternalPath(file.path),
          )
          .map((file) => {
            const draft = documentIndex.byId.value.get(file.id);
            return [
              file.id,
              JSON.stringify([
                file.path,
                file.size,
                file.modified,
                !!(workspace.value?.readOnly || file.readOnly),
                draft ? documentIndex.draftRevision(draft) : 0,
                !!draft?.conflict,
                !!draft?.missing,
              ]),
            ] as [string, string];
          }) ?? [],
        objects.value.map((record) => [record.object.id, record.snapshot.hash] as [string, string]),
        relations.value.map(
          (relation) => [relation.id, JSON.stringify(relation)] as [string, string],
        ),
        workspace.value?.files
          .filter(
            (file) =>
              file.kind === 'file' && isDataTableFilePath(file.path) && !isWorkspaceInternalPath(file.path),
          )
          .map((file) => {
            const record = dataTableRecords?.value.find((item) => item.fileId === file.id);
            return [
              file.id,
              JSON.stringify([
                file.path,
                file.size,
                file.modified,
                record?.snapshot.hash ?? '',
                record ? JSON.stringify(record.draft) : '',
              ]),
            ] as [string, string];
          }) ?? [],
      ] as const,
  );
  let pluginEventScope: string | undefined;
  let pluginPrevious = [
    new Map<string, string>(),
    new Map<string, string>(),
    new Map<string, string>(),
    new Map<string, string>(),
  ];
  watch(
    pluginDataRevision,
    (revision) => {
      clearTimeout(pluginEventTimer);
      const [scope, ...values] = revision;
      const next = values.map((rows) => new Map(rows));
      if (scope !== pluginEventScope) {
        pluginEventScope = scope;
        pluginPrevious = next;
        pluginQueryPager.clear();
        pluginDeveloper.stop();
        return;
      }
      pluginEventTimer = setTimeout(() => {
        if (workspace.value?.id !== scope) return;
        const types = ['documents.changed', 'objects.changed', 'relations.changed'] as const;
        let changed = false;
        for (let index = 0; index < types.length; index++) {
          const event = pluginChanges(types[index]!, pluginPrevious[index]!, next[index]!);
          if (event) {
            changed = true;
            pluginExecutor.notify(event);
          }
        }
        const prevTables = pluginPrevious[3]!;
        const nextTables = next[3]!;
        if (
          prevTables.size !== nextTables.size ||
          [...nextTables.entries()].some(([id, stamp]) => prevTables.get(id) !== stamp)
        ) {
          changed = true;
        }
        pluginPrevious = next;
        if (changed) pluginExecutor.notify({ type: 'workspace.changed' });
      }, 150);
    },
    { immediate: true },
  );

  watch(
    () => (workspace.value ? ([workspace.value.id, overlaySnapshot.value.safeMode] as const) : null),
    (current, previous) => {
      if (current && previous && current[0] === previous[0] && current[1] !== previous[1] && workspace.value) {
        syncPluginExecutor(workspace.value);
      }
    },
  );

  watch(
    () => {
      const id = activeId.value;
      const entry = id ? fileRegistry.value?.get(id) : undefined;
      return entry && !isWorkspaceInternalPath(entry.path) ? entry.path : '';
    },
    (docPath) => {
      if (workspace.value) overlayExtension()?.syncContext?.(workspace.value.id, docPath);
    },
    { immediate: true },
  );

  async function refreshPlugins(current: Workspace) {
    if (!active() || workspace.value?.id !== current.id) return;
    const owner = ownerRevision;
    const load = ++loadRevision;
    const isCurrent = () => active() && workspace.value?.id === current.id &&
      ownerRevision === owner && loadRevision === load;
    try {
      const activeEntry = activeId.value ? fileRegistry.value?.get(activeId.value) : undefined;
      overlayExtension()?.syncContext?.(current.id, activeEntry?.path ?? '');
      const installed = await pluginHost.loadWorkspace(adapter, current, runtime.plugins?.repository, isCurrent);
      if (!isCurrent()) return;
      installedPlugins.value = installed;
      installedPluginWorkspace.value = current.id;
      personalCodePluginPolicy.value = pluginHost.personalCodePluginPolicy();
      syncPluginExecutor(current);
      pluginError.value = '';
    } catch (error) {
      if (!isCurrent()) return;
      pluginExecutor.dispose();
      pluginHost.dispose();
      installedPlugins.value = [];
      pluginError.value = `无法加载插件：${String(error)}。安装记录已保留。`;
    }
  }

  // Restoration can populate tabs before or after the plugin host publishes its first snapshot.
  watch([() => [...tabIds.value], pluginRuntime], ([ids, states]) => {
    const viewIds = ids.filter(id => !parsePluginCatalogDetailTabId(id));
    for (const state of states) {
      if (state.status === 'idle' && viewIds.some(id => id.startsWith('plugin:' + state.id + ':'))) {
        void pluginExecutor.ensureActivated(state.id).catch(() => {});
      }
    }
  });

  function openPluginView(pluginId: string, viewId: string) {
    const view = pluginViews.value.find((view) => view.key === pluginViewKey(pluginId, viewId));
    if (!workspace.value || !view) throw new Error('插件视图已停用或不存在');
    if (pluginRuntime.value.some((rt) => rt.id === pluginId && rt.status === 'idle')) {
      void pluginExecutor.ensureActivated(pluginId).catch(() => {});
    }
    if (view.location === 'tab' || view.location === 'homeTab' || view.location === 'newTab') {
      if (!tabIds.value.includes(view.key)) tabIds.value.push(view.key);
      activeId.value = view.key;
      ensureTabNavigation(view.key);
      touchNavigation();
    } else if (view.location === 'sidebar') activePluginSidebar.value = view.key;
    else if (view.location === 'documentSidebar') activeDocumentPluginSidebar.value = view.key;
    else if (view.location === 'documentHeader' || view.location === 'documentFooter') {
      // Document header/footer slots render automatically on the active document.
    } else if (view.location === 'settings')
      pluginSettingsRequest.value = {
        key: view.key,
        sequence: (pluginSettingsRequest.value?.sequence ?? 0) + 1,
      };
    else {
      if (!tabIds.value.includes(PLUGINS_TAB_ID)) tabIds.value.push(PLUGINS_TAB_ID);
      activeId.value = PLUGINS_TAB_ID;
      ensureTabNavigation(PLUGINS_TAB_ID);
      touchNavigation();
    }
  }

  const pluginContextProviders = computed(() =>
    listActivePluginContextProviders(installedPlugins.value, pluginRuntime.value),
  );
  const pluginHomeTabView = computed(() => {
    if (overlaySnapshot.value.safeMode) return null;
    const pinnedKey = overlaySnapshot.value.homeTabViewKey;
    if (pinnedKey) {
      return pluginViews.value.find((view) => view.key === pinnedKey && view.location === 'homeTab') ?? null;
    }
    return pluginViews.value.find((view) => view.location === 'homeTab') ?? null;
  });
  const pluginNewTabView = computed(() => {
    if (overlaySnapshot.value.safeMode) return null;
    const pinnedKey = overlaySnapshot.value.newTabViewKey;
    if (pinnedKey) {
      return pluginViews.value.find((view) => view.key === pinnedKey && view.location === 'newTab') ?? null;
    }
    return pluginViews.value.find((view) => view.location === 'newTab') ?? null;
  });

  function invokePluginAssistantTool(pluginId: string, toolName: string, args: Record<string, unknown>) {
    if (!workspace.value) return Promise.reject(new Error('请先打开工作区'));
    const entry = activeId.value ? fileRegistry.value?.get(activeId.value) : undefined;
    const activeFileId = entry && isMarkdown(entry.path) && !isWorkspaceInternalPath(entry.path) ? entry.id : undefined;
    return pluginExecutor.invokeAssistantTool(pluginId, toolName, args, {
      workspaceId: workspace.value.id,
      ...(activeFileId ? { activeFileId } : {}),
    });
  }

  function queryPluginAssistantContext(pluginId: string, providerId: string, query: string) {
    if (!workspace.value) return Promise.reject(new Error('请先打开工作区'));
    const entry = activeId.value ? fileRegistry.value?.get(activeId.value) : undefined;
    const activeFileId = entry && isMarkdown(entry.path) && !isWorkspaceInternalPath(entry.path) ? entry.id : undefined;
    return pluginExecutor.queryAssistantContext(pluginId, providerId, query, {
      workspaceId: workspace.value.id,
      ...(activeFileId ? { activeFileId } : {}),
    });
  }

  function queryPluginUiTree(
    pluginId: string,
    viewId: string,
    context?: import('@tano.page/protocol/plugin-sdk').PluginUiTreeContext,
  ) {
    if (!workspace.value) return Promise.resolve([]);
    return pluginExecutor.queryPluginUiTree(pluginId, viewId, context);
  }

  function executePluginUiTreeAction(
    pluginId: string,
    viewId: string,
    nodeId: string,
    action: string,
    args: Record<string, unknown>,
    context?: import('@tano.page/protocol/plugin-sdk').PluginUiTreeContext,
  ) {
    if (!workspace.value) return Promise.reject(new Error('请先打开工作区'));
    return pluginExecutor.executePluginUiTreeAction(pluginId, viewId, nodeId, action, args, context);
  }

  function ensurePluginActivated(pluginId: string) {
    if (!pluginsEnabled.value) return Promise.reject(new Error(t('该模块已停用')));
    if (!workspace.value) return Promise.reject(new Error('请先打开工作区'));
    return pluginExecutor.ensureActivated(pluginId);
  }

  function interactWithPlugin(interaction: PluginInteraction) {
    if (!pluginsEnabled.value) return Promise.reject(new Error(t('该模块已停用')));
    if (workspace.value?.id !== interaction.workspaceId)
      return Promise.reject(new Error('工作区已切换，请重新打开插件界面'));
    return pluginExecutor.invoke(
      interaction.pluginId,
      interaction.kind,
      interaction.name,
      interaction.payload,
      interaction.instanceId,
    );
  }

  // OAuth, connections & package repository helpers
  async function startPluginOAuth(
    workspaceId: string,
    input: PluginOAuthInput,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const installation = installedPlugins.value.find((item) => item.manifest.id === input.pluginId);
    const oauth = runtime.plugins?.connections?.oauth;
    if (
      workspace.value?.id !== workspaceId ||
      !oauth ||
      !installation?.enabled ||
      !installation.authorized ||
      installation.rule?.integrity !== input.integrity ||
      installation.manifest.manifestVersion !== 2 ||
      !installation.manifest.permissions.includes('connections') ||
      !installation.manifest.networkOrigins.includes(input.origin)
    )
      throw new Error('请先启用并授权此插件的当前版本');
    const flow = await oauth.start(workspaceId, input, signal);
    signal.throwIfAborted();
    if (workspace.value?.id !== workspaceId) throw new Error(t('工作区已切换'));
    return flow;
  }

  async function loadPluginConnections(workspaceId: string, signal: AbortSignal) {
    if (workspace.value?.id !== workspaceId || !runtime.plugins?.connections)
      throw new Error('当前工作区未提供凭据连接');
    const connections = await runtime.plugins.connections.list(workspaceId, signal);
    signal.throwIfAborted();
    if (workspace.value?.id !== workspaceId) throw new Error(t('工作区已切换'));
    return connections;
  }

  async function savePluginConnection(
    workspaceId: string,
    input: PluginConnectionInput,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const installation = installedPlugins.value.find((item) => item.manifest.id === input.pluginId);
    if (
      workspace.value?.id !== workspaceId ||
      !runtime.plugins?.connections ||
      !installation?.enabled ||
      !installation.authorized ||
      installation.rule?.integrity !== input.integrity ||
      installation.manifest.manifestVersion !== 2 ||
      !installation.manifest.permissions.includes('connections') ||
      !installation.manifest.networkOrigins.includes(input.origin)
    )
      throw new Error('请先启用并授权此插件的当前版本');
    const connection = await runtime.plugins.connections.save(
      workspaceId,
      parsePluginConnectionInput(input),
      signal,
    );
    signal.throwIfAborted();
    if (workspace.value?.id !== workspaceId) throw new Error(t('工作区已切换'));
    return connection;
  }

  async function removePluginConnection(
    workspaceId: string,
    pluginId: string,
    origin: string,
    version: string,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    if (workspace.value?.id !== workspaceId || !runtime.plugins?.connections)
      throw new Error(t('工作区已切换'));
    await runtime.plugins.connections.remove(workspaceId, pluginId, origin, version, signal);
    signal.throwIfAborted();
  }

  const removePluginPackage = (integrity: string, expectedWorkspace: string) =>
    serial(async () => {
      if (workspace.value?.id !== expectedWorkspace || !canManagePlugins.value)
        throw new Error('工作区或管理权限已变化');
      if (!runtime.plugins?.repository?.remove) throw new Error('当前环境不支持云端包回收');
      await runtime.plugins.repository.remove(expectedWorkspace, integrity);
    });

  async function loadPluginPackageUsage(expectedWorkspace: string) {
    if (workspace.value?.id !== expectedWorkspace || !canManagePlugins.value)
      throw new Error('工作区或管理权限已变化');
    const usage = await runtime.plugins?.repository?.usage?.(expectedWorkspace);
    if (workspace.value?.id !== expectedWorkspace || !canManagePlugins.value)
      throw new Error('工作区或管理权限已变化');
    return usage;
  }

  const sourceResults = shallowRef<ReadonlyMap<string, LoadedPluginCatalogSource>>(new Map());
  const catalogRequests = new Map<string, symbol>();
  const catalogLifetime = new AbortController();
  const catalogSources = pluginServices.catalogs.sources;
  const loadedPluginCatalogs = computed(() => catalogSources.value.flatMap(source => {
    const result = sourceResults.value.get(source.id);
    return source.enabled && result?.source === source ? [result] : [];
  }));
  async function loadPluginCatalogSource(sourceId: string, signal: AbortSignal): Promise<LoadedPluginCatalogSource> {
    const source = pluginServices.catalogs.source(sourceId);
    if (!source) throw new Error('此插件目录源不可用');
    const scoped = AbortSignal.any([signal, catalogLifetime.signal]);
    const request = Symbol(sourceId);
    catalogRequests.set(sourceId, request);
    let result: LoadedPluginCatalogSource;
    try {
      const catalog = await pluginServices.catalogs.load(sourceId, scoped);
      result = { source, catalog, loadedAt: new Date().toISOString() };
    } catch (cause) {
      scoped.throwIfAborted();
      result = { source, error: cause instanceof Error ? cause.message : String(cause) };
    } finally {
      if (scoped.aborted && catalogRequests.get(sourceId) === request) catalogRequests.delete(sourceId);
    }
    scoped.throwIfAborted();
    if (catalogRequests.get(sourceId) === request) {
      catalogRequests.delete(sourceId);
      if (pluginServices.catalogs.source(sourceId) === source) {
        sourceResults.value = new Map(sourceResults.value).set(sourceId, result);
      }
    }
    return result;
  }
  function forgetCatalogResult(sourceId: string) {
    const updated = new Map(sourceResults.value);
    updated.delete(sourceId);
    sourceResults.value = updated;
    catalogRequests.delete(sourceId);
  }

  function disposePlugins() {
    catalogLifetime.abort();
    disposed = true;
    detachComposition?.();
    stopAttachmentWatch();
    cancelActivePluginDialog('工作区已关闭');
    clearPluginToasts();
    pluginAttachmentReader.clear();
    clearTimeout(pluginEventTimer);
    overlayExtension()?.dispose?.();
    pluginServices.dispose();
    if (typeof window !== 'undefined') window.removeEventListener('storage', pluginStorageChanged);
  }

  return {
    pluginRuntime,
    pluginHostEnvironment,
    canManagePlugins,
    installedPlugins,
    installedPluginWorkspace,
    personalCodePluginPolicy,
    overlaySnapshot,
    setSafeMode: (enabled: boolean) => overlayExtension()?.setSafeMode(enabled),
    pluginHomeTabView,
    pluginNewTabView,
    pluginDevelopment,
    pluginViews,
    pluginCommands,
    pluginFileHandlers,
    pluginSlashCommands,
    pluginCodeBlockRenderers,
    pluginDecorationsFor,
    pluginStatusBarItems,
    pluginContextProviders,
    activePluginSidebar,
    activeDocumentPluginSidebar,
    activePluginDialog,
    resolvePluginDialog,
    pluginToasts,
    dismissPluginToast,
    pluginSettingsRequest,
    pluginSettingsPages,
    pluginError,
    refreshPlugins,
    openPluginView,
    ensurePluginActivated,
    interactWithPlugin,
    invokePluginAssistantTool,
    queryPluginAssistantContext,
    queryPluginUiTree,
    executePluginUiTreeAction,
    setPluginAiRunner: (runner?: PluginAiRunner) => {
      pluginAiRunner = runner;
    },
    startPluginOAuth,
    loadPluginConnections,
    savePluginConnection,
    removePluginConnection,
    removePluginPackage,
    loadPluginPackageUsage,
    clearPluginLogs: (id: string) => pluginExecutor.clearLogs(id),
    userPluginIntegrities: () => pluginHost.userPluginIntegrities(),
    setPluginEditor: (
      bridge?:
        | PluginEditorBridge
        | ((id: string, before: string, after: string) => Promise<boolean>),
    ) => {
      pluginEditorBridge =
        typeof bridge === 'function' ? { applyEdit: bridge } : bridge;
    },
    authorizePlugin: pluginServices.authorizePlugin,
    restartPlugin: pluginServices.restartPlugin,
    rollbackPlugin: pluginServices.rollbackPlugin,
    startPluginDevelopment: (id: string, url: string) => pluginDeveloper.start(id, url),
    stopPluginDevelopment: () => pluginDeveloper.stop(),
    pluginStorageUsage: (workspaceId: string, id: string) => pluginExecutor.storageUsage(workspaceId, id),
    catalogSources,
    loadedPluginCatalogs,
    addCatalogSource: (url, label) => pluginServices.catalogs.custom.add(url, label),
    removeCatalogSource(sourceId) {
      pluginServices.catalogs.custom.remove(sourceId);
      forgetCatalogResult(sourceId);
    },
    toggleCatalogSource(sourceId, enabled) {
      pluginServices.catalogs.custom.toggle(sourceId, enabled);
      if (!enabled) forgetCatalogResult(sourceId);
    },
    loadAllPluginCatalogs: (signal) => Promise.all(
      catalogSources.value.filter(source => source.enabled).map(source => loadPluginCatalogSource(source.id, signal)),
    ),
    loadPluginCatalogSource,
    async approveCatalogInstallation(id, integrity, workspaceId, signal) {
      const outcome = await pluginServices.requestKernelApproval(id, workspaceId, {
        expectedIntegrity: integrity, allowNonWideningCarryover: false,
        signal: AbortSignal.any([signal, catalogLifetime.signal]),
      });
      return outcome.approved;
    },
    installFromCatalogSource: (id, release, expectedWorkspace, signal, scope) =>
      pluginServices.installFromCatalogSource(id, release, expectedWorkspace, AbortSignal.any([signal, catalogLifetime.signal]), scope),
    loadPluginCatalog: pluginServices.loadPluginCatalog,
    installCatalogRelease: pluginServices.installCatalogRelease,
    cachePluginPackage: pluginServices.cachePluginPackage,
    async changePlugin(change, expectedWorkspace) {
      if (workspace.value?.id !== expectedWorkspace) throw new Error('工作区已切换，请重试');
      const revision = ownerRevision;
      await changePluginRef!(change, () => {
        if (workspace.value?.id !== expectedWorkspace || revision !== ownerRevision) {
          throw new Error('工作区已切换，请重试');
        }
      });
    },
    invokeFileHandlerCommand: (pluginId: string, command: string, payload: unknown) =>
      pluginExecutor.invoke(pluginId, 'command', command, payload),
    resolveFileHandler: (path: string, mode) =>
      resolvePluginFileHandler(path, mode, pluginFileHandlers.value),
    isPreviewTab: (tabId: string) => isPluginPreviewTab(tabId, installedPlugins.value),
    findCatalogManifest: (tabId: string) => {
      const remote = parsePluginCatalogDetailTabId(tabId);
      if (remote) {
        const catalog = loadedPluginCatalogs.value.find(item => item.source.id === remote.sourceId)?.catalog;
        if (!catalog) return undefined;
        const versions = resolveRecommendedCatalogRelease(
          catalog.releases.filter(release => release.manifest.id === remote.pluginId), pluginHostEnvironment,
        );
        return (versions.recommended ?? versions.latestPublished ?? versions.allVersions[0])?.manifest;
      }
      const fromCatalog = bundledObjectPluginCatalog.find((item) => `plugin:${item.manifest.id}` === tabId)?.manifest;
      if (fromCatalog) return fromCatalog;
      const manifest = resolvePluginDistro(activePinia);
      const builtinManifest = listDistroSandboxModules(manifest)
        .find(entry => 'plugin:' + entry.id === tabId)?.sandboxLoader?.pluginManifest;
      if (builtinManifest) return builtinManifest;
      const seed = listDistroSandboxModules(manifest).find(
        (entry) => entry.sandboxLoader?.format === 'kernel-sandbox' && `plugin:${entry.id}` === tabId,
      );
      if (!seed) return undefined;
      return {
        manifestVersion: 1 as const,
        id: seed.id,
        name: seed.name ?? seed.id,
        version: seed.version ?? manifest.version,
        description: seed.description ?? '',
        objectTypes: [],
        relationTypes: [],
      };
    },
    catalogDetailTabIds: () => [
      ...loadedPluginCatalogs.value.flatMap(({ source, catalog }) =>
        [...new Set(catalog?.releases.map(release => pluginCatalogDetailTabId(release.manifest.id, source.id)))],
      ),
      ...bundledObjectPluginCatalog.map((item) => `plugin:${item.manifest.id}`),
      ...listDistroSandboxModules(resolvePluginDistro(activePinia))
        .filter((entry) => entry.sandboxLoader?.format === 'kernel-sandbox' || entry.sandboxLoader?.pluginManifest)
        .map((entry) => `plugin:${entry.id}`),
    ],
    disposeExecutor: () => {
      ownerRevision++;
      pluginExecutor.dispose();
    },
    disposeHostAndExecutor: () => {
      ownerRevision++;
      pluginHost.dispose();
      pluginExecutor.dispose();
    },
    disposePlugins,
  };
}
