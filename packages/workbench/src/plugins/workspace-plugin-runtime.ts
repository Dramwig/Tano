import { checkPluginCompatibility, objectTypeRegistry, parsePluginPackage, type Workspace, type WorkspaceAdapter } from '@tano.page/protocol';
import type { PluginCatalogRelease } from '@tano.page/protocol/plugin-catalog';
import { WorkspacePluginHost, type InstalledObjectPlugin, type PluginChange } from './workspace-plugins';
import { PluginExecutionHost, type PluginAccess, type PluginRuntimeServices, type PluginRuntimeState } from './host';
import { PluginDevelopmentRunner, type PluginDevelopmentState } from './catalog/development';
import { PluginPackageCache } from './catalog/packages';
import { canManageWorkspacePlugins } from './catalog/policy';
import { MultiSourcePluginCatalog, OFFICIAL_PLUGIN_CATALOG_ID } from './catalog/catalog-sources';
import { verifyCatalogPackage } from './catalog/catalog';
import { factorySandboxPluginIds, systemPluginIds } from './system';

export interface WorkspacePluginRuntimeHost {
  adapter: WorkspaceAdapter;
  services?: PluginRuntimeServices;
  environment?: import('@tano.page/protocol').PluginHostEnvironment;
  workspace(): Workspace | null;
  setWorkspace(workspace: Workspace): void;
  installed(): readonly InstalledObjectPlugin[];
  canManage(): boolean;
  serial<T>(task: () => Promise<T>): Promise<T>;
  refresh(): Promise<void>;
  call: PluginAccess['call'];
  changed(states: PluginRuntimeState[]): void;
  developmentChanged(state: PluginDevelopmentState): void;
}

/** Owns plugin execution, development sessions and guarded management operations. */
export class WorkspacePluginRuntime {
  readonly policy: WorkspacePluginHost;
  readonly executor: PluginExecutionHost;
  readonly developer: PluginDevelopmentRunner;
  readonly catalogs: MultiSourcePluginCatalog;
  private developmentState: PluginDevelopmentState = { pluginId: '', active: false, message: '' };
  constructor(private readonly host: WorkspacePluginRuntimeHost) {
    this.catalogs = new MultiSourcePluginCatalog(host.services?.catalog, host.services?.principal);
    this.policy = new WorkspacePluginHost(
      objectTypeRegistry,
      undefined,
      host.services?.principal,
      systemPluginIds,
      factorySandboxPluginIds,
    );
    this.executor = new PluginExecutionHost({ call: host.call }, host.changed, host.services);
    this.developer = new PluginDevelopmentRunner({
      snapshot: (id) => {
        const installation = this.host.installed().find(plugin => plugin.manifest.id === id);
        const workspace = this.host.workspace();
        if (!workspace || installation?.manifest.manifestVersion !== 2 || !installation.rule?.integrity) return;
        return { workspaceId: workspace.id, manifest: installation.manifest, integrity: installation.rule.integrity,
          authorized: !!installation.authorized, enabled: installation.enabled, canManage: this.host.canManage() };
      },
      apply: (pkg, integrity, previous, guards) => this.host.serial(async () => {
        const assertSession = guards.beforeInstall;
        assertSession(); await this.refresh(); assertSession();
        await this.policy.changeWorkspace(this.host.adapter, this.host.workspace()!, { install: pkg.manifest, package: pkg }, assertSession, this.host.services?.repository);
        // Re-read authority before authorizing the newly installed bytes. The previous
        // digest assertion remains valid until refreshObjects publishes the new rule.
        assertSession(); this.host.setWorkspace(await this.host.adapter.refresh());
        const workspace = this.host.workspace();
        if (!workspace || workspace.id !== previous.workspaceId || !canManageWorkspacePlugins(this.host.adapter, workspace)) throw new Error('工作区或管理权限已变化');
        await this.host.refresh();
        if (this.host.installed().find(plugin => plugin.manifest.id === pkg.manifest.id)?.rule?.integrity !== integrity) throw new Error('插件版本被另一操作更改，请重新连接开发服务');
        guards.beforeAuthorize();
        this.policy.authorize(previous.workspaceId, pkg.manifest.id, integrity, previous.integrity);
        await this.host.refresh();
      }),
    }, state => { this.developmentState = state; host.developmentChanged(state); });
  }

  changePlugin = async (change: PluginChange, expectedWorkspace: string, checkOwner?: () => void) => {
    return this.host.serial(async () => {
      const workspace = this.host.workspace();
      if (!workspace || workspace.id !== expectedWorkspace) throw new Error('工作区已切换，请重试');
      const assertCurrent = () => {
        this.assertWorkspace(expectedWorkspace);
        checkOwner?.();
      };
      assertCurrent();
      await this.policy.changeWorkspace(this.host.adapter, workspace, change, assertCurrent, this.host.services?.repository);
      assertCurrent();
      await this.refresh(assertCurrent);
    });
  }
  loadPluginCatalog = (signal: AbortSignal) => this.catalogs.load(OFFICIAL_PLUGIN_CATALOG_ID, signal);

  installCatalogRelease = (release: PluginCatalogRelease, expectedWorkspace: string, signal: AbortSignal, scope?: 'workspace' | 'user') =>
    this.installFromCatalogSource(OFFICIAL_PLUGIN_CATALOG_ID, release, expectedWorkspace, signal, scope);

  installFromCatalogSource = async (
    sourceId: string,
    release: PluginCatalogRelease,
    expectedWorkspace: string,
    signal: AbortSignal,
    scope: 'workspace' | 'user' = 'workspace',
  ) => {
    const source = this.catalogs.source(sourceId);
    if (!source || release.status !== 'published') throw new Error('此目录版本不可安装');
    const environment = this.host.environment ?? this.host.services?.host;
    if (environment) {
      const result = checkPluginCompatibility(release.manifest, environment);
      if (!result.compatible) throw new Error(result.reason);
    }
    if (systemPluginIds.includes(release.manifest.id) || factorySandboxPluginIds.includes(release.manifest.id)) {
      throw new Error('目录发布版本不能替换出厂插件');
    }
    const assertCurrent = () => {
      signal.throwIfAborted();
      this.catalogs.custom.refreshFromStorage();
      this.assertWorkspace(expectedWorkspace, scope === 'workspace');
      if (this.catalogs.source(sourceId) !== source) throw new Error('此插件目录源已更改');
    };
    assertCurrent();
    const downloaded = await this.catalogs.download(sourceId, release, signal);
    assertCurrent();
    const pkg = parsePluginPackage(JSON.stringify(downloaded.pkg));
    await verifyCatalogPackage(release, pkg); assertCurrent();
    return this.host.serial(async () => {
      assertCurrent(); await this.refresh(); assertCurrent();
      await this.policy.changeWorkspace(
        this.host.adapter,
        this.host.workspace()!,
        { install: pkg.manifest, package: pkg, sourceUrl: downloaded.sourceUrl, scope },
        assertCurrent,
        scope === 'workspace' ? this.host.services?.repository : undefined,
      );
      assertCurrent(); await this.refresh();
    });
  }
  authorizePlugin = async (
    id: string,
    integrity: string | undefined,
    expectedWorkspace: string,
    options?: { allWorkspaces?: boolean },
  ) => {
    if (!integrity && this.host.workspace()?.id === expectedWorkspace && this.developmentState.pluginId === id) this.developer.stop();
    return this.host.serial(async () => {
      this.assertWorkspace(expectedWorkspace);
      this.policy.authorize(expectedWorkspace, id, integrity, undefined, options);
      await this.host.refresh();
    });
  }
  /**
   * Evaluates and presents plugin approval through the unified `@tano.page/kernel` approval UI
   * (`requestKernelPluginApproval` -> `kernel-host/kernel/approval.ts`), skipping re-approval
   * for non-widening upgrades while prompting for new installs, widened capabilities, or
   * collaborator-updated workspace plugins.
   */
  requestKernelApproval = async (
    id: string,
    expectedWorkspace: string,
    options?: {
      expectedIntegrity?: string;
      allowNonWideningCarryover?: boolean;
      allWorkspaces?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<{ approved: boolean; prompted: boolean }> => {
    return this.host.serial(async () => {
      this.assertWorkspace(expectedWorkspace);
      const installed = this.host.installed().find((item) => item.manifest.id === id);
      if (!installed || installed.manifest.manifestVersion !== 2 || !installed.rule?.integrity) {
        throw new Error('未找到可审批的代码插件');
      }
      if (options?.expectedIntegrity !== undefined && options.expectedIntegrity !== installed.rule.integrity) {
        throw new Error('插件版本已变化，请重新查看权限');
      }
      const scope = installed.scope === 'user' ? 'user' : 'workspace';
      const pkg = await new PluginPackageCache().resolve(
        expectedWorkspace,
        installed.rule,
        options?.signal ?? AbortSignal.timeout(15000),
        scope === 'workspace' ? this.host.services?.repository : undefined,
      );
      this.assertWorkspace(expectedWorkspace);
      const outcome = await this.policy.getTrustManager().ensureApprovedWithKernelUi({
        scope,
        workspaceId: expectedWorkspace,
        pkg,
        contentHash: installed.rule.integrity,
        pathScopes: installed.pathScopes ?? installed.rule.pathScopes,
        allowNonWideningCarryover: options?.allowNonWideningCarryover ?? scope === 'user',
        allWorkspaces: options?.allWorkspaces,
        presenter: this.host.services?.approve,
        signal: options?.signal,
      });
      await this.host.refresh();
      return { approved: outcome.approved, prompted: outcome.prompted };
    });
  }
  cachePluginPackage = async (content: string, binaryAssets?: Record<string, Uint8Array>) => {
    const pkg = parsePluginPackage(content);
    const integrity = await new PluginPackageCache().put(pkg, binaryAssets);
    this.executor.invalidate(pkg.manifest.id);
    return integrity;
  }
  restartPlugin = async (id: string, expectedWorkspace: string) => {
    return this.host.serial(async () => {
      if (this.host.workspace()?.id !== expectedWorkspace) throw new Error('工作区已切换');
      this.executor.invalidate(id);
      await this.refresh();
    });
  }
  rollbackPlugin = async (id: string, integrity: string, expectedWorkspace: string) => {
    return this.host.serial(async () => {
      const assertCurrent = () => {
        if (this.host.workspace()?.id !== expectedWorkspace || !this.host.canManage()) throw new Error('工作区或管理权限已变化');
      };
      assertCurrent();
      await this.refresh(); assertCurrent();
      const rule = this.host.installed().find(plugin => plugin.manifest.id === id)?.rule;
      const previous = rule?.history?.find(version => version.integrity === integrity);
      if (!rule || !previous) throw new Error('此历史版本已不可用，请刷新后重试');
      const pkg = await new PluginPackageCache().resolve(expectedWorkspace, { ...previous, mode: rule.mode, settings: rule.settings }, AbortSignal.timeout(15000), this.host.services?.repository);
      assertCurrent();
      await this.policy.changeWorkspace(this.host.adapter, this.host.workspace()!, { install: pkg.manifest, package: pkg, sourceUrl: previous.sourceUrl }, assertCurrent, this.host.services?.repository);
      await this.refresh();
    });
  }
  private assertWorkspace(expected: string, manage = false) {
    if (this.host.workspace()?.id !== expected || (manage && !this.host.canManage()))
      throw new Error('工作区或管理权限已变化');
  }
  private async refresh(checkOwner?: () => void) {
    const workspace = await this.host.adapter.refresh();
    checkOwner?.();
    this.host.setWorkspace(workspace);
    await this.host.refresh();
  }
  dispose() { this.developer.stop(); this.executor.dispose(); this.policy.dispose(); }
}
