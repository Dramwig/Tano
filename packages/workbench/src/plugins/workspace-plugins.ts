import {
  ObjectTypeRegistry,
  objectTypeRegistry,
  parseObjectPlugin,
  parsePluginManifest,
  parsePluginPackage,
  parsePluginPathScopes,
  parsePluginSettings,
  parsePluginPolicy,
  canonicalPluginJson,
  externalizeHeavyIconAssets,
  hasRasterIconAssets,
  hydratePluginPackageAssets,
} from '@tano.page/protocol';
import type { PluginManifest, PluginMode, PluginPackage, Workspace, WorkspaceAdapter, WorkspacePersonalPluginPolicy, WorkspacePluginRule } from '@tano.page/protocol';
import { canManageWorkspacePlugins, loadPluginPolicy, savePluginRule, saveWorkspacePersonalPluginPolicy } from './catalog/policy';
import type { PluginPolicySnapshot } from './catalog/policy';
import { PluginPackageCache, type PluginPackageRepository } from './catalog/packages';
import { factorySandboxPlugin } from './system';
import {
  distroEntryEnabledByDefault,
  findDistroSandboxModule,
} from '../kernel-host/factory/distro-manifest-schema';
import {
  migrateFactorySandboxModulesForWorkspace,
  readFactorySandboxStates,
  setFactorySandboxModuleEnabled,
  writeFactorySandboxStates,
} from './kernel/factory-sandbox-migration';
import {
  installUserPlugin,
  readUserPlugins,
  resolveUserPlugins,
  setUserPluginEnabled,
  setUserPluginSettings,
  uninstallUserPlugin,
  type PluginInstallScope,
} from './user-plugins';
import {
  createPluginKernelTrustManager,
  type PluginKernelTrustManager,
} from './kernel/authorization-migration';

export type { PluginInstallScope } from './user-plugins';
export const retiredSystemPlugin = (id: string) => id === 'git-inspector';
const retiredMessage = 'Git 功能已内置，请从工作区菜单打开“Git 与同步”，无需安装或授权插件';

export const PLUGINS_TAB_ID = 'view:plugins';
export type MarketplaceSection = 'featured' | 'plugins' | 'templates' | 'installed' | 'customize' | 'developer';
export interface MarketplaceBreadcrumbPage {
  id: string;
  label: string;
  current?: boolean;
  disabled?: boolean;
  action?: () => void;
}

export interface InstalledObjectPlugin {
  /** Product-owned registration; never copied from untrusted package metadata. */
  system?: boolean;
  /** True when backed by a factory sandboxed entry in `tanoWorkbenchDistroManifest`. */
  factory?: boolean;
  /** Where the active plugin installation originates. */
  scope?: PluginInstallScope;
  /** True when a workspace rule shadows a user-scoped plugin with the same ID. */
  shadowedUserPlugin?: boolean;
  /** True when a user-scoped v2 plugin has exact-version authorization across owned workspaces. */
  globallyAuthorized?: boolean;
  /** Effective team workspace policy applied to user-scoped executable plugins. */
  personalCodePolicy?: WorkspacePersonalPluginPolicy;
  /** Effective directory prefix allowlist restricting document/attachment access. */
  pathScopes?: string[];
  manifest: PluginManifest;
  enabled: boolean;
  rule?: WorkspacePluginRule;
  authorized?: boolean;
  /** Kernel capabilities approved for this exact `(scope, moduleId, contentHash)`. */
  approvedCapabilities?: readonly string[];
}
const keyFor = (workspace: string) => `tano.object-plugins.v1.${encodeURIComponent(workspace)}`;
export type PluginChange =
  | {
      install: PluginManifest;
      package?: PluginPackage;
      binaryAssets?: Record<string, Uint8Array>;
      sourceUrl?: string;
      scope?: 'workspace' | 'user';
    }
  | { id: string; enabled: boolean; scope?: 'workspace' | 'user' }
  | { uninstall: string; scope?: 'workspace' | 'user' }
  | { id: string; forgetVersion: string }
  | { id: string; mode: PluginMode; settings: Record<string, unknown>; sourceUrl?: string; pathScopes?: string[] }
  | { id: string; settings: Record<string, unknown>; pathScopes?: string[]; scope: 'user' }
  | { personalCodePlugins: WorkspacePersonalPluginPolicy };

/** Portable administrator rules and device/account-scoped activation and authorization. */
export class WorkspacePluginHost {
  /** Device intent never replaces workspace policy, integrity or grant checks. */
  profileEnabled?: (id: string) => boolean | undefined;
  private disposers: (() => void)[] = [];
  private owned = new Set<string>();
  private applied = '';
  private storage: Pick<Storage, 'getItem' | 'setItem'>;
  private readonly trustManager: PluginKernelTrustManager;
  private shared: PluginPolicySnapshot | null = null;
  private workspaceId = '';
  private pendingLoad?: AbortController;
  private workspaceGeneration = 0;
  private factoryIds: readonly string[];
  constructor(
    private registry = objectTypeRegistry,
    storage?: Pick<Storage, 'getItem' | 'setItem'>,
    private principal = 'device',
    private systemIds: readonly string[] = [],
    factoryIds?: readonly string[],
  ) {
    this.factoryIds = factoryIds ? [...new Set([...systemIds, ...factoryIds])] : [...systemIds];
    const memory = new Map<string, string>();
    this.storage =
      storage ??
      (typeof localStorage !== 'undefined'
        ? localStorage
        : {
            getItem: (key: string) => memory.get(key) ?? null,
            setItem: (key: string, value: string) => {
              memory.set(key, value);
            },
          });
    this.trustManager = createPluginKernelTrustManager(this.storage, this.principal);
  }
  getTrustManager(): PluginKernelTrustManager {
    return this.trustManager;
  }
  private read(workspace: string): InstalledObjectPlugin[] {
    const raw = this.storage.getItem(keyFor(workspace));
    if (!raw) return [];
    const data = JSON.parse(raw);
    if (data.version !== 1 || !Array.isArray(data.plugins) || data.plugins.length > 100)
      throw new Error('插件安装记录损坏，原记录已保留');
    const ids = new Set<string>();
    return data.plugins.map((item: InstalledObjectPlugin) => {
      const manifest = parseObjectPlugin(JSON.stringify(item.manifest));
      if (typeof item.enabled !== 'boolean' || ids.has(manifest.id))
        throw new Error('插件安装记录重复或无效');
      ids.add(manifest.id);
      return { manifest, enabled: item.enabled };
    });
  }
  private validate(plugins: InstalledObjectPlugin[]) {
    const registry = new ObjectTypeRegistry();
    for (const definition of this.registry.list()) {
      if (definition.plugin && !this.owned.has(definition.type))
        registry.registerObjectType({ ...definition, plugin: definition.plugin });
    }
    for (const { manifest, enabled } of plugins)
      if (enabled)
        for (const definition of manifest.objectTypes)
          registry.registerObjectType({ ...definition, plugin: manifest.id });
  }
  private apply(plugins: InstalledObjectPlugin[]) {
    const serialized = JSON.stringify(plugins);
    if (serialized === this.applied) return;
    this.clearRegistrations();
    for (const { manifest, enabled } of plugins)
      if (enabled)
        for (const definition of manifest.objectTypes) {
          this.disposers.push(
            this.registry.registerObjectType({ ...definition, plugin: manifest.id }),
          );
          this.owned.add(definition.type);
        }
    this.applied = serialized;
  }
  load(workspace: string) {
    this.pendingLoad?.abort();
    const plugins = this.read(workspace).filter(item => !retiredSystemPlugin(item.manifest.id));
    this.validate(plugins);
    this.apply(plugins);
    return plugins;
  }
  async change(workspace: string, change: PluginChange) {
    if ('personalCodePlugins' in change) throw new Error('仅共享工作区支持配置个人代码插件策略');
    const id = 'install' in change ? change.install.id : 'uninstall' in change ? change.uninstall : change.id;
    if (this.systemIds.includes(id)) throw new Error('系统插件随应用更新，不能导入替换或卸载');
    if (retiredSystemPlugin(id) && !('uninstall' in change)) throw new Error(retiredMessage);
    const update = () => {
      const before = this.storage.getItem(keyFor(workspace));
      let plugins = this.read(workspace);
      if ('install' in change) {
        const manifest = parseObjectPlugin(JSON.stringify(change.install));
        if (retiredSystemPlugin(manifest.id)) throw new Error(retiredMessage);
        plugins = [
          ...plugins.filter((item) => item.manifest.id !== manifest.id),
          { manifest, enabled: true },
        ];
      } else if ('uninstall' in change)
        plugins = plugins.filter((item) => item.manifest.id !== change.uninstall);
      else if ('enabled' in change) {
        if (!plugins.some((item) => item.manifest.id === change.id))
          throw new Error('插件已被卸载，请刷新后重试');
        plugins = plugins.map((item) =>
          item.manifest.id === change.id ? { ...item, enabled: change.enabled } : item,
        );
      }
      this.validate(plugins);
      if (before !== this.storage.getItem(keyFor(workspace)))
        throw new Error('插件状态已在另一窗口改变，请重试');
      this.storage.setItem(keyFor(workspace), JSON.stringify({ version: 1, plugins }));
      const active = plugins.filter(item => !retiredSystemPlugin(item.manifest.id));
      this.apply(active);
      return active;
    };
    return typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request(keyFor(workspace), update)
      : update();
  }
  private preferences(workspace: string): Record<string, { enabled?: boolean; integrity?: string }> {
    const raw = this.storage.getItem(`tano.plugin-preferences.v1.${encodeURIComponent(this.principal)}.${encodeURIComponent(workspace)}`);
    const value = raw ? JSON.parse(raw) : {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('插件个人设置损坏，原记录已保留');
    return value;
  }
  private setPreference(workspace: string, id: string, value: { enabled?: boolean; integrity?: string }) {
    const preferences = this.preferences(workspace);
    preferences[id] = { ...preferences[id], ...value };
    this.storage.setItem(`tano.plugin-preferences.v1.${encodeURIComponent(this.principal)}.${encodeURIComponent(workspace)}`, JSON.stringify(preferences));
  }
  userPluginIntegrities(): Set<string> {
    try {
      return new Set(readUserPlugins(this.storage, this.principal).map((row) => row.integrity));
    } catch {
      return new Set();
    }
  }
  authorize(
    workspace: string,
    id: string,
    integrity: string | undefined,
    expectedAuthorization?: string,
    options?: { allWorkspaces?: boolean },
  ) {
    if (this.systemIds.includes(id) || this.factoryIds.includes(id)) {
      throw new Error('系统插件无需单独授权，请使用启用或停用');
    }
    if (workspace !== this.workspaceId) throw new Error('工作区已切换');
    const rule = this.shared?.policy.plugins.find(row => row.manifest.id === id);
    if (rule) {
      if (integrity && rule.integrity !== integrity) throw new Error('插件版本已变化，请重新查看权限');
      const currentGrantHash = this.trustManager.latestApprovedGrant('workspace', workspace, id)?.contentHash ?? '';
      if (expectedAuthorization !== undefined && currentGrantHash !== expectedAuthorization)
        throw new Error('原版本授权已撤销或变化，开发会话已停止');
      if (!integrity) {
        this.trustManager.revoke('workspace', workspace, id);
      } else if (rule.manifest.manifestVersion === 2) {
        this.trustManager.recordApproval({
          scope: 'workspace',
          workspaceId: workspace,
          manifest: rule.manifest,
          contentHash: integrity,
        });
      }
      return;
    }
    const userRecord = readUserPlugins(this.storage, this.principal).find(row => row.id === id);
    if (!userRecord || (integrity && userRecord.integrity !== integrity))
      throw new Error('插件版本已变化，请重新查看权限');
    const currentGrantHash =
      this.trustManager.latestApprovedGrant('user', workspace, id, { allowGlobalUserGrant: false })?.contentHash ?? '';
    if (expectedAuthorization !== undefined && currentGrantHash !== expectedAuthorization)
      throw new Error('原版本授权已撤销或变化，开发会话已停止');
    if (!integrity) {
      this.trustManager.revoke('user', workspace, id);
      return;
    }
    const cachedManifest = this.lastResolvedUserManifests.get(id);
    if (cachedManifest?.manifestVersion === 2) {
      this.trustManager.recordApproval({
        scope: 'user',
        workspaceId: workspace,
        manifest: cachedManifest,
        contentHash: integrity,
        allWorkspaces: Boolean(options?.allWorkspaces),
      });
    }
  }
  private lastResolvedUserManifests = new Map<string, PluginManifest>();
  /** Shared workspace rule governing a non-system factory sandboxed module, if any. */
  private factoryWorkspaceRule(id: string, shared = this.shared): WorkspacePluginRule | undefined {
    if (!shared?.snapshot || this.systemIds.includes(id)) return undefined;
    return shared.policy.plugins.find(row => row.manifest.id === id);
  }
  personalCodePluginPolicy(): WorkspacePersonalPluginPolicy {
    return this.shared?.policy.personalCodePlugins ?? 'allow';
  }
  async loadWorkspace(
    adapter: WorkspaceAdapter, workspace: Workspace, repository?: PluginPackageRepository, isCurrent?: () => boolean,
  ) {
    const load = new AbortController();
    const { signal } = load;
    const assertCurrent = () => {
      if (signal.aborted || (isCurrent && !isCurrent())) throw new Error('插件加载已失效');
    };
    // A retired caller must not cancel a newer workspace's pending load.
    assertCurrent();
    const previous = this.pendingLoad;
    this.pendingLoad = load;
    previous?.abort();
    try {
      assertCurrent();
      const { plugins, shared, manifests } = await this.prepareWorkspace(adapter, workspace, repository, signal, assertCurrent);
      assertCurrent();
      this.validate(plugins);
      this.apply(plugins);
      if (this.workspaceId !== workspace.id) this.workspaceGeneration++;
      this.workspaceId = workspace.id;
      this.shared = shared;
      this.lastResolvedUserManifests = manifests;
      return plugins;
    } catch (error) {
      try { assertCurrent(); } finally { load.abort(); }
      throw error;
    } finally {
      if (this.pendingLoad === load) this.pendingLoad = undefined;
    }
  }
  private async prepareWorkspace(
    adapter: WorkspaceAdapter, workspace: Workspace, repository: PluginPackageRepository | undefined,
    signal: AbortSignal, assertCurrent: () => void,
  ) {
    const shared = await loadPluginPolicy(adapter, workspace);
    assertCurrent();
    const personalPolicy = shared.policy.personalCodePlugins ?? 'allow';
    const preferences = this.preferences(workspace.id);
    const cache = new PluginPackageCache(this.storage);
    const resolvedUserPlugins = await resolveUserPlugins(this.storage, this.principal);
    assertCurrent();
    const manifests = new Map(
      resolvedUserPlugins.map(({ record, pkg }) => [record.id, pkg.manifest]),
    );

    // One-time idempotent migration from legacy authorization storage into unified kernel trust
    // (`WorkspaceModuleTrustStore` + user kernel grants). Legacy keys remain read-only.
    this.trustManager.migrateLegacyForWorkspace({
      workspaceId: workspace.id,
      policy: shared.snapshot ? shared.policy : null,
      userPlugins: resolvedUserPlugins.map(({ record, pkg }) => ({
        id: record.id,
        integrity: record.integrity,
        authorizedIntegrity: record.authorizedIntegrity,
        manifest: pkg.manifest,
      })),
    });

    // One-time idempotent migration for factory sandboxed modules (Word preview, Presentation
    // preview, Excalidraw) from pre-F0 preferences / workspace rules / user plugins.
    const factoryMigration = this.factoryIds.length
      ? migrateFactorySandboxModulesForWorkspace({
          storage: this.storage,
          principal: this.principal,
          workspaceId: workspace.id,
          policy: shared.snapshot ? shared.policy : null,
          userPlugins: resolvedUserPlugins.map(({ record, pkg }) => ({
            id: record.id,
            enabled: record.enabled,
            integrity: record.integrity,
            authorizedIntegrity: record.authorizedIntegrity,
            settings: record.settings,
            manifest: pkg.manifest,
          })),
          trustManager: this.trustManager,
        })
      : { alreadyMigrated: true, migratedIds: [], states: {} };
    const factoryStates = factoryMigration.states;
    const factoryIdSet = new Set(this.factoryIds);

    const plugins: InstalledObjectPlugin[] = shared.snapshot
      ? await Promise.all(
          shared.policy.plugins
            .filter(rule => !retiredSystemPlugin(rule.manifest.id) && !factoryIdSet.has(rule.manifest.id))
            .map(async rule => {
              let manifest = rule.manifest;
              if (rule.manifest.appearance?.iconRefs?.length && rule.integrity) {
                const pkg = await cache.resolve(workspace.id, rule, AbortSignal.any([signal, AbortSignal.timeout(15000)]), repository).catch(() => null);
                assertCurrent();
                if (pkg) manifest = hydratePluginPackageAssets(rule.manifest, pkg);
              }
              const trust =
                rule.manifest.manifestVersion === 1
                  ? { approved: true as const }
                  : rule.integrity
                    ? this.trustManager.isApproved('workspace', workspace.id, rule.manifest, rule.integrity)
                    : { approved: false as const };
              return {
                manifest,
                scope: 'workspace' as const,
                rule,
                ...(rule.pathScopes?.length ? { pathScopes: [...rule.pathScopes] } : {}),
                enabled: rule.mode === 'required' || (rule.mode !== 'disabled' && (preferences[rule.manifest.id]?.enabled ?? rule.mode === 'recommended')),
                authorized: trust.approved,
                ...(trust.approvedCapabilities ? { approvedCapabilities: trust.approvedCapabilities } : {}),
              };
            }),
        )
      : this.read(workspace.id)
          .filter(item => !retiredSystemPlugin(item.manifest.id) && !factoryIdSet.has(item.manifest.id))
          .map(item => ({ ...item, scope: 'workspace' as const }));
    assertCurrent();
    const workspaceById = new Map(plugins.map(item => [item.manifest.id, item]));
    const canUseGlobalAuth = canManageWorkspacePlugins(adapter, workspace) && personalPolicy === 'allow';
    for (const { record, pkg } of resolvedUserPlugins) {
      if (retiredSystemPlugin(record.id) || factoryIdSet.has(record.id)) continue;
      const shadowed = workspaceById.get(record.id);
      if (shadowed) {
        // Workspace rules (including mode: 'disabled') always take precedence over user-scope plugins.
        shadowed.shadowedUserPlugin = true;
        continue;
      }
      const hydratedManifest = hydratePluginPackageAssets(pkg.manifest, pkg);
      const isCode = pkg.manifest.manifestVersion === 2;
      const globalGrant = isCode
        ? this.trustManager
            .listUserGrants()
            .find((grant) => grant.workspaceId === '*' && grant.moduleId === record.id && grant.contentHash === record.integrity)
        : undefined;
      const globallyAuthorized = Boolean(globalGrant);
      const trust =
        pkg.manifest.manifestVersion !== 2
          ? { approved: true as const }
          : personalPolicy === 'block'
            ? { approved: false as const }
            : this.trustManager.isApproved('user', workspace.id, pkg.manifest, record.integrity, {
                allowGlobalUserGrant: canUseGlobalAuth,
                allowNonWideningCarryover: false,
              });
      plugins.push({
        manifest: hydratedManifest,
        scope: 'user',
        enabled: record.enabled,
        authorized: trust.approved,
        ...(trust.approvedCapabilities ? { approvedCapabilities: trust.approvedCapabilities } : {}),
        globallyAuthorized,
        ...(isCode ? { personalCodePolicy: personalPolicy } : {}),
        ...(record.pathScopes?.length ? { pathScopes: [...record.pathScopes] } : {}),
        rule: {
          manifest: pkg.manifest,
          integrity: record.integrity,
          mode: 'optional',
          settings: record.settings,
          ...(record.pathScopes?.length ? { pathScopes: [...record.pathScopes] } : {}),
          ...(record.sourceUrl ? { sourceUrl: record.sourceUrl } : {}),
        },
      });
    }
    for (const id of this.factoryIds) {
      const isSystem = this.systemIds.includes(id);
      const saved = factoryStates[id];
      // Non-system factory modules (e.g. Excalidraw) stay governed by the shared workspace rule:
      // required / disabled are enforced for every member and shared settings and path scopes
      // come from `.tano/plugins.tano.json`. The rule's manifest and digest are ignored because
      // the code always comes from the application's own distro bundle.
      const governing = isSystem ? undefined : this.factoryWorkspaceRule(id, shared);
      const distroEntry = findDistroSandboxModule(id);
      const defaultEnabled = distroEntry ? distroEntryEnabledByDefault(distroEntry) : false;
      // A workspace can already have the F0 marker when a formerly imported theme ships.
      // Preserve only the old selection, never user-supplied bytes or authorization.
      const preview = distroEntry?.sandboxLoader?.pluginManifest;
      const previous = !saved && preview?.manifestVersion === 1 && preview.appearance
        ? governing
          ? preferences[id]?.enabled
          : resolvedUserPlugins.find(({ record, pkg }) =>
              record.id === id && pkg.manifest.manifestVersion === 1 && pkg.manifest.appearance,
            )?.record.enabled
        : undefined;
      const profileChoice = this.profileEnabled?.(id);
      const enabled = profileChoice !== undefined
        ? profileChoice && governing?.mode !== 'disabled'
        : isSystem
        ? (saved?.enabled ?? preferences[id]?.enabled ?? true)
        : governing?.mode === 'required'
          ? true
          : governing?.mode === 'disabled'
            ? false
            : (saved?.enabled ?? previous ?? (governing ? governing.mode === 'recommended' : defaultEnabled));
      // On-demand factory sandboxed modules remain lazy when disabled and not governed by a
      // workspace rule, so cold startup never parses their multi-megabyte bundles.
      if (!isSystem && !enabled && !governing) continue;
      // Only static factory metadata is needed for discovery. resolveSystemPlugin
      // verifies the actual bytes AND canonical manifest before stage/install.
      const loader = distroEntry?.sandboxLoader;
      const deferred = distroEntry?.activation && distroEntry.activation !== 'critical';
      let manifest: PluginManifest;
      let integrity: string;
      let display: PluginManifest;
      if (deferred && preview?.manifestVersion === 2 && loader?.expectedDigest) {
        // Match the packer: JSON schema hints belong only to the source file.
        const { $schema: _schema, ...source } = preview as PluginManifest & { $schema?: string };
        manifest = display = parsePluginManifest(source);
        integrity = loader.expectedDigest;
      } else {
        const loaded = await factorySandboxPlugin(id);
        assertCurrent();
        manifest = loaded.pkg.manifest;
        display = hydratePluginPackageAssets(manifest, loaded.pkg);
        integrity = loaded.integrity;
      }
      const pathScopes = governing?.pathScopes?.length ? [...governing.pathScopes] : undefined;
      plugins.push({
        manifest: display,
        factory: true,
        ...(isSystem ? { system: true } : {}),
        scope: 'system',
        enabled,
        authorized: true,
        ...(pathScopes ? { pathScopes } : {}),
        rule: {
          manifest,
          integrity,
          mode: isSystem ? 'recommended' : (governing?.mode ?? 'optional'),
          settings: governing ? governing.settings : (saved?.settings ?? {}),
          ...(pathScopes ? { pathScopes } : {}),
        },
      });
    }
    return { plugins, shared, manifests };
  }
  async changeWorkspace(adapter: WorkspaceAdapter, workspace: Workspace, change: PluginChange,
    checkCaller: () => void, repository?: PluginPackageRepository) {
    if (this.workspaceId !== workspace.id || !this.shared) throw new Error('请先载入工作区插件规则');
    const generation = this.workspaceGeneration;
    const prior = this.shared;
    const assertCurrent = () => {
      checkCaller();
      if (generation !== this.workspaceGeneration) throw new Error('工作区已切换，请重新读取插件规则');
    };
    const publish = (saved: PluginPolicySnapshot) => {
      // A write may already have reached disk. Never install its delayed
      // acknowledgement over a newer policy or another workspace.
      assertCurrent();
      if (prior === this.shared) this.shared = saved;
    };
    if ('personalCodePlugins' in change) {
      if (!canManageWorkspacePlugins(adapter, workspace)) throw new Error('仅工作区管理员可以修改插件规则');
      assertCurrent();
      publish(await saveWorkspacePersonalPluginPolicy(adapter, this.shared, change.personalCodePlugins, assertCurrent));
      return;
    }
    const id = 'install' in change ? change.install.id : 'uninstall' in change ? change.uninstall : change.id;
    if (this.systemIds.includes(id)) {
      assertCurrent();
      if ('enabled' in change) {
        setFactorySandboxModuleEnabled(this.storage, this.principal, workspace.id, id, change.enabled);
        this.setPreference(workspace.id, id, { enabled: change.enabled });
        return;
      }
      throw new Error('系统插件随应用更新，不能导入替换或卸载');
    }
    if (this.factoryIds.includes(id)) {
      assertCurrent();
      const governing = this.factoryWorkspaceRule(id);
      if ('mode' in change) {
        // Administrators govern built-in modules with the same shared rule as other plugins.
        if (!canManageWorkspacePlugins(adapter, workspace)) throw new Error('仅工作区管理员可以修改插件规则');
        const { pkg, integrity } = await factorySandboxPlugin(id);
        assertCurrent();
        const nextScopes =
          change.pathScopes === undefined ? governing?.pathScopes : parsePluginPathScopes(change.pathScopes);
        const desired: WorkspacePluginRule = {
          manifest: pkg.manifest,
          integrity,
          mode: change.mode,
          settings: parsePluginSettings(change.settings),
          ...(nextScopes?.length ? { pathScopes: nextScopes } : {}),
        };
        const base = this.shared.snapshot ? this.shared : { ...this.shared, policy: { version: 1 as const,
          plugins: this.read(workspace.id).map(row => ({ manifest: row.manifest, mode: (row.enabled ? 'recommended' : 'optional') as PluginMode, settings: {} })) } };
        publish(await savePluginRule(adapter, base, id, desired, assertCurrent));
        return;
      }
      const locked = governing?.mode === 'required' || governing?.mode === 'disabled';
      if ('enabled' in change || 'install' in change || 'uninstall' in change) {
        if (locked) throw new Error('此插件由工作区管理员统一控制');
        const enabled = 'enabled' in change ? change.enabled : 'install' in change;
        setFactorySandboxModuleEnabled(this.storage, this.principal, workspace.id, id, enabled);
        return;
      }
      if ('settings' in change) {
        if (governing) throw new Error('此插件的设置由工作区规则统一管理');
        const states = readFactorySandboxStates(this.storage, this.principal, workspace.id);
        states[id] = {
          ...(states[id] ?? { enabled: true }),
          settings: parsePluginSettings(change.settings),
        };
        writeFactorySandboxStates(this.storage, this.principal, workspace.id, states);
        return;
      }
      throw new Error('内置模块随应用更新，请直接启用或停用');
    }
    if (retiredSystemPlugin(id) && !('uninstall' in change)) throw new Error(retiredMessage);
    const rule = this.shared.policy.plugins.find(row => row.manifest.id === id);
    const hasWorkspaceRecord = !!rule || (!this.shared.snapshot && this.read(workspace.id).some(row => row.manifest.id === id));
    const hasUserRecord = readUserPlugins(this.storage, this.principal).some(row => row.id === id);
    if ('install' in change && change.scope === 'user') {
      assertCurrent();
      await installUserPlugin(change.install, change.package, {
        storage: this.storage,
        principal: this.principal,
        sourceUrl: change.sourceUrl,
        binaryAssets: change.binaryAssets,
      });
      assertCurrent();
      return;
    }
    if ('settings' in change && !('mode' in change) && change.scope === 'user') {
      assertCurrent();
      setUserPluginSettings(id, change.settings, this.storage, this.principal, change.pathScopes);
      return;
    }
    if ('enabled' in change && (change.scope === 'user' || (change.scope === undefined && !hasWorkspaceRecord && hasUserRecord))) {
      assertCurrent();
      setUserPluginEnabled(id, change.enabled, this.storage, this.principal);
      return;
    }
    if ('uninstall' in change && (change.scope === 'user' || (change.scope === undefined && !hasWorkspaceRecord && hasUserRecord))) {
      assertCurrent();
      uninstallUserPlugin(id, this.storage, this.principal);
      return;
    }
    if ('enabled' in change && this.shared.snapshot) {
      if (!rule) throw new Error('插件已被卸载，请刷新后重试');
      if (rule.mode === 'required' || rule.mode === 'disabled') throw new Error('此插件由工作区管理员统一控制');
      this.setPreference(workspace.id, id, { enabled: change.enabled });
      return;
    }
    if (!canManageWorkspacePlugins(adapter, workspace)) throw new Error('仅工作区管理员可以修改插件规则');
    let desired: WorkspacePluginRule | null = null;
    if ('install' in change) {
      let manifest = parsePluginManifest(change.install);
      let integrity: string | undefined;
      let sourceUrl = change.sourceUrl;
      if (manifest.manifestVersion === 2 || manifest.appearance?.iconRefs?.length || hasRasterIconAssets(manifest)) {
        const inputPkg =
          change.package && canonicalPluginJson(change.package.manifest) === canonicalPluginJson(manifest)
            ? parsePluginPackage(JSON.stringify(change.package))
            : manifest.manifestVersion === 1 && !manifest.appearance?.iconRefs?.length
              ? parsePluginPackage(JSON.stringify({ packageVersion: 1, manifest }))
              : (() => {
                  throw new Error(
                    manifest.manifestVersion === 2
                      ? '请导入包含此版本脚本的插件包'
                      : '请导入包含此版本图标资产的完整插件包',
                  );
                })();
        const normalizedPkg = externalizeHeavyIconAssets(inputPkg);
        if (canonicalPluginJson(normalizedPkg) !== canonicalPluginJson(inputPkg)) sourceUrl = undefined;
        manifest = normalizedPkg.manifest;
        const cache = new PluginPackageCache(this.storage);
        integrity = await cache.put(normalizedPkg, change.binaryAssets);
        assertCurrent();
        if (repository) await repository.publish(workspace.id, integrity, canonicalPluginJson(normalizedPkg));
      }
      desired = { manifest, mode: rule?.mode ?? 'recommended', settings: rule?.settings ?? {},
        ...(rule?.pathScopes?.length ? { pathScopes: rule.pathScopes } : {}),
        ...(integrity ? { integrity } : {}), ...(sourceUrl ? { sourceUrl } : {}) };
      if (rule) {
        const same = rule.integrity === integrity && canonicalPluginJson(rule.manifest) === canonicalPluginJson(manifest);
        const previous = { manifest: rule.manifest, ...(rule.integrity ? { integrity: rule.integrity } : {}), ...(rule.sourceUrl ? { sourceUrl: rule.sourceUrl } : {}), recordedAt: new Date().toISOString() };
        desired.history = (same ? rule.history ?? [] : [previous, ...(rule.history ?? [])]).filter(version =>
          version.integrity !== integrity || canonicalPluginJson(version.manifest) !== canonicalPluginJson(manifest)).slice(0, 10);
      }
    } else if ('forgetVersion' in change) {
      if (!rule || rule.integrity === change.forgetVersion || !rule.history?.some(version => version.integrity === change.forgetVersion))
        throw new Error('只能移除已有的历史版本引用');
      desired = { ...rule, history: rule.history.filter(version => version.integrity !== change.forgetVersion) };
    } else if ('mode' in change) {
      if (!rule) throw new Error('插件已被卸载，请刷新后重试');
      const nextScopes = change.pathScopes === undefined ? rule.pathScopes : parsePluginPathScopes(change.pathScopes);
      desired = {
        ...rule,
        mode: change.mode,
        settings: parsePluginSettings(change.settings),
        sourceUrl: change.sourceUrl || undefined,
        ...(nextScopes?.length ? { pathScopes: nextScopes } : { pathScopes: undefined }),
      };
    } else if ('enabled' in change) {
      const legacy = this.read(workspace.id).find(row => row.manifest.id === id);
      if (!legacy) throw new Error('插件已被卸载');
      desired = { manifest: legacy.manifest, mode: change.enabled ? 'recommended' : 'optional', settings: {} };
    }
    // First shared edit migrates existing declarations without deleting the recoverable local record.
    const base = this.shared.snapshot ? this.shared : { ...this.shared, policy: { version: 1 as const,
      plugins: this.read(workspace.id).map(row => ({ manifest: row.manifest, mode: (row.enabled ? 'recommended' : 'optional') as PluginMode, settings: {} })) } };
    const next = parsePluginPolicy(JSON.stringify({ version: 1, plugins: [...base.policy.plugins.filter(row => row.manifest.id !== id), ...(desired ? [desired] : [])] }));
    this.validate(next.plugins.filter(row => row.mode !== 'disabled').map(row => ({ manifest: row.manifest, enabled: true })));
    assertCurrent();
    publish(await savePluginRule(adapter, base, id, desired, assertCurrent));
  }
  dispose() {
    this.workspaceGeneration++;
    this.pendingLoad?.abort();
    this.workspaceId = '';
    this.shared = null;
    this.lastResolvedUserManifests.clear();
    this.clearRegistrations();
  }
  private clearRegistrations() {
    for (const unregister of this.disposers) unregister();
    this.disposers = [];
    this.owned.clear();
    this.applied = '';
  }
}
