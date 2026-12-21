// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ObjectTypeRegistry,
  canonicalPluginJson,
  workspacePluginPath,
  type PluginPackage,
} from '@tano.page/protocol';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import '../../kernel-host/factory/distro-manifest';
import { WorkspacePluginHost } from '@tano.page/workbench/plugins/workspace-plugins';
import { factorySandboxPlugin, factorySandboxPluginIds, systemPluginIds } from '@tano.page/workbench/plugins/system';
import { installUserPlugin } from '@tano.page/workbench/plugins/user-plugins';
import { PluginPackageCache } from '@tano.page/workbench/plugins/catalog/packages';
import {
  factorySandboxMigrationMarkerKey,
  migrateFactorySandboxModulesForWorkspace,
} from '@tano.page/workbench/plugins/kernel/factory-sandbox-migration';

beforeEach(() => {
  localStorage.clear();
});

describe('factory sandbox module upgrade migration (F0)', () => {
  it('preserves Word preview and workspace-installed Excalidraw state & authorization across upgrade without re-prompting', async () => {
    const { pkg: excalidrawPkg, integrity: excalidrawIntegrity } = await factorySandboxPlugin('excalidraw');
    const workspaceId = 'ws-upgrade-1';

    // Simulate legacy workspace policy (.tano/plugins.tano.json) where user installed Excalidraw
    const legacyPolicy = canonicalPluginJson({
      version: 1,
      plugins: [
        {
          manifest: excalidrawPkg.manifest,
          integrity: excalidrawIntegrity,
          mode: 'recommended',
          settings: { gridEnabled: true },
        },
      ],
    });
    const adapter = new DemoAdapter({
      files: { [workspacePluginPath]: legacyPolicy },
    });
    const workspace = { ...(await adapter.open()), id: workspaceId };
    const createSpy = vi.spyOn(adapter, 'create');
    const writeSpy = vi.spyOn(adapter, 'write');

    // Simulate legacy device preferences: Word preview explicitly enabled, Presentation disabled,
    // Excalidraw enabled & authorized with its exact legacy digest.
    localStorage.setItem(
      `tano.plugin-preferences.v1.device.${encodeURIComponent(workspaceId)}`,
      JSON.stringify({
        'word-preview': { enabled: true },
        'presentation-preview': { enabled: false },
        excalidraw: { enabled: true, integrity: excalidrawIntegrity },
      }),
    );

    const host = new WorkspacePluginHost(
      new ObjectTypeRegistry(),
      localStorage,
      'device',
      systemPluginIds,
      factorySandboxPluginIds,
    );

    // First load triggers one-time migration
    const installed = await host.loadWorkspace(adapter, workspace);
    expect(createSpy).not.toHaveBeenCalled();
    expect(writeSpy).not.toHaveBeenCalled();

    const word = installed.find((item) => item.manifest.id === 'word-preview');
    const ppt = installed.find((item) => item.manifest.id === 'presentation-preview');
    const excalidraw = installed.find((item) => item.manifest.id === 'excalidraw');

    expect(word).toMatchObject({ factory: true, system: true, enabled: true, authorized: true });
    expect(ppt).toMatchObject({ factory: true, system: true, enabled: false, authorized: true });
    expect(excalidraw).toMatchObject({
      factory: true,
      enabled: true,
      authorized: true,
      rule: { integrity: excalidrawIntegrity, settings: { gridEnabled: true } },
    });
    // No duplicate entries for migrated Excalidraw
    expect(installed.filter((item) => item.manifest.id === 'excalidraw')).toHaveLength(1);

    // Migration marker recorded; legacy preferences remain read-only/untouched
    expect(localStorage.getItem(factorySandboxMigrationMarkerKey('device'))).toContain(workspaceId);
    expect(
      localStorage.getItem(`tano.plugin-preferences.v1.device.${encodeURIComponent(workspaceId)}`),
    ).toContain(excalidrawIntegrity);

    // Post-migration user disables Excalidraw -> subsequent load MUST NOT re-migrate & overwrite
    await host.changeWorkspace(adapter, workspace, { id: 'excalidraw', enabled: false }, () => {});
    const afterDisable = await host.loadWorkspace(adapter, workspace);
    // Still listed because a shared workspace rule governs it, but disabled on this device.
    expect(afterDisable.find((item) => item.manifest.id === 'excalidraw')).toMatchObject({
      factory: true,
      enabled: false,
    });

    // Re-enabling Excalidraw restores it immediately without needing untrusted approval
    await host.changeWorkspace(adapter, workspace, { id: 'excalidraw', enabled: true }, () => {});
    const afterReEnable = await host.loadWorkspace(adapter, workspace);
    expect(afterReEnable.find((item) => item.manifest.id === 'excalidraw')).toMatchObject({
      factory: true,
      enabled: true,
      authorized: true,
    });

    host.dispose();
  });

  it('keeps shared workspace rules authoritative for non-system factory modules', async () => {
    const { pkg: excalidrawPkg, integrity: excalidrawIntegrity } = await factorySandboxPlugin('excalidraw');
    const policyFor = (mode: string, settings: Record<string, unknown> = {}) =>
      canonicalPluginJson({
        version: 1,
        plugins: [{ manifest: excalidrawPkg.manifest, integrity: excalidrawIntegrity, mode, settings }],
      });
    const newHost = () =>
      new WorkspacePluginHost(new ObjectTypeRegistry(), localStorage, 'device', systemPluginIds, factorySandboxPluginIds);

    // A member joining after the upgrade (no legacy local state) still gets a required module.
    const requiredAdapter = new DemoAdapter({ files: { [workspacePluginPath]: policyFor('required', { theme: 'dark' }) } });
    const requiredWorkspace = { ...(await requiredAdapter.open()), id: 'ws-gov-required', canManagePlugins: false };
    const member = newHost();
    // ADR 0005 D12: portable rules cannot activate an unselected module.
    member.profileEnabled = id => id === 'excalidraw' ? false : undefined;
    expect((await member.loadWorkspace(requiredAdapter, requiredWorkspace))
      .find(item => item.manifest.id === 'excalidraw')).toMatchObject({
        enabled: false, rule: { mode:'required', settings:{theme:'dark'} },
      });
    member.profileEnabled = undefined;
    const required = (await member.loadWorkspace(requiredAdapter, requiredWorkspace)).find(
      (item) => item.manifest.id === 'excalidraw',
    );
    expect(required).toMatchObject({ factory: true, enabled: true, rule: { mode: 'required', settings: { theme: 'dark' } } });
    await expect(
      member.changeWorkspace(requiredAdapter, requiredWorkspace, { id: 'excalidraw', enabled: false }, () => {}),
    ).rejects.toThrow('工作区管理员');
    await expect(
      member.changeWorkspace(
        requiredAdapter,
        requiredWorkspace,
        { id: 'excalidraw', settings: { theme: 'light' }, scope: 'user' },
        () => {},
      ),
    ).rejects.toThrow('工作区规则');
    await expect(
      member.changeWorkspace(
        requiredAdapter,
        requiredWorkspace,
        { id: 'excalidraw', mode: 'disabled', settings: {} },
        () => {},
      ),
    ).rejects.toThrow('仅工作区管理员');
    member.dispose();

    // A disabled rule cannot be overridden by a member's local toggle.
    localStorage.clear();
    const disabledAdapter = new DemoAdapter({ files: { [workspacePluginPath]: policyFor('disabled') } });
    const disabledWorkspace = { ...(await disabledAdapter.open()), id: 'ws-gov-disabled', canManagePlugins: false };
    const blocked = newHost();
    blocked.profileEnabled = id => id === 'excalidraw' ? true : undefined;
    expect(
      (await blocked.loadWorkspace(disabledAdapter, disabledWorkspace)).find((item) => item.manifest.id === 'excalidraw'),
    ).toMatchObject({ enabled: false, rule: { mode: 'disabled' } });
    await expect(
      blocked.changeWorkspace(disabledAdapter, disabledWorkspace, { id: 'excalidraw', enabled: true }, () => {}),
    ).rejects.toThrow('工作区管理员');
    blocked.dispose();

    // An administrator can create the shared rule from the built-in module.
    localStorage.clear();
    const adminAdapter = new DemoAdapter({ files: {} });
    const adminWorkspace = { ...(await adminAdapter.open()), id: 'ws-gov-admin', canManagePlugins: true };
    const admin = newHost();
    await admin.loadWorkspace(adminAdapter, adminWorkspace);
    await admin.changeWorkspace(
      adminAdapter,
      adminWorkspace,
      { id: 'excalidraw', mode: 'required', settings: { theme: 'dark' } },
      () => {},
    );
    const saved = JSON.parse((await adminAdapter.read(workspacePluginPath)).content);
    expect(saved.plugins).toEqual([
      expect.objectContaining({ mode: 'required', integrity: excalidrawIntegrity, settings: { theme: 'dark' } }),
    ]);
    admin.dispose();
  });

  it('migrates user-scoped Excalidraw installation idempotently and keeps fresh users with Excalidraw disabled', async () => {
    const { pkg: excalidrawPkg, integrity: excalidrawIntegrity } = await factorySandboxPlugin('excalidraw');
    await new PluginPackageCache(localStorage).put(excalidrawPkg as PluginPackage);
    await installUserPlugin(excalidrawPkg.manifest, excalidrawPkg, {
      storage: localStorage,
      principal: 'device',
    });

    // Simulate legacy authorizedIntegrity on the user record
    const userKey = 'tano.user-plugins.v1.device';
    const parsed = JSON.parse(localStorage.getItem(userKey)!);
    parsed.plugins[0].authorizedIntegrity = excalidrawIntegrity;
    localStorage.setItem(userKey, JSON.stringify(parsed));

    const adapter = new DemoAdapter({ files: {} });
    const workspace = await adapter.open();
    const host = new WorkspacePluginHost(
      new ObjectTypeRegistry(),
      localStorage,
      'device',
      systemPluginIds,
      factorySandboxPluginIds,
    );

    const installed = await host.loadWorkspace(adapter, workspace);
    expect(installed.find((item) => item.manifest.id === 'excalidraw')).toMatchObject({
      factory: true,
      enabled: true,
      authorized: true,
    });

    // Idempotent second migration call is a no-op
    const second = migrateFactorySandboxModulesForWorkspace({
      storage: localStorage,
      principal: 'device',
      workspaceId: workspace.id,
      policy: null,
      userPlugins: [],
    });
    expect(second.alreadyMigrated).toBe(true);
    expect(second.migratedIds).toEqual([]);
    host.dispose();

    // Fresh storage: Excalidraw is disabled by default while Word & Presentation previews are enabled
    localStorage.clear();
    const freshHost = new WorkspacePluginHost(
      new ObjectTypeRegistry(),
      localStorage,
      'device',
      systemPluginIds,
      factorySandboxPluginIds,
    );
    const freshInstalled = await freshHost.loadWorkspace(adapter, workspace);
    expect(freshInstalled.find((item) => item.manifest.id === 'word-preview')?.enabled).toBe(true);
    expect(freshInstalled.find((item) => item.manifest.id === 'presentation-preview')?.enabled).toBe(true);
    expect(freshInstalled.find((item) => item.manifest.id === 'excalidraw')).toBeUndefined();
    freshHost.dispose();
  });
});
