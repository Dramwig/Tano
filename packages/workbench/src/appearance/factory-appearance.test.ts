// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';
import { ObjectTypeRegistry, type PluginAppearance } from '@tano.page/protocol';
import { defaultFileIconTheme } from '../file-icons/default-theme';
import { FileIconRegistry } from '../file-icons/registry';
import { listDistroPluginV2Modules } from '@tano.page/distro-docs/kernel-host/factory/distro-manifest';
import { installUserPlugin } from '../plugins/user-plugins';
import { WorkspacePluginHost } from '../plugins/workspace-plugins';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { AppearanceController } from './appearance';
import { createAppearanceOverrides } from './module-overrides';

const entries = listDistroPluginV2Modules().filter(entry => entry.sandboxLoader?.category?.id === 'appearance');

it.each(entries)('loads $id only by choice and restores the selected slot without writes', async entry => {
  const { id, sandboxLoader } = entry;
  expect(entry).toMatchObject({ origin: 'factory', domain: 'sandboxed', enabledByDefault: false, optional: true });
  const adapter = new DemoAdapter({ files: { 'notes.md': '# Notes' } });
  const workspace = await adapter.open();
  const create = vi.spyOn(adapter, 'create'), write = vi.spyOn(adapter, 'write');
  const open = () => new WorkspacePluginHost(new ObjectTypeRegistry(), localStorage, id, [], [id]);
  let host = open();
  const registry = new FileIconRegistry();
  const controller = new AppearanceController(registry, id, localStorage, () => {});
  const sync = async () => {
    const installed = await host.loadWorkspace(adapter, workspace);
    controller.sync(workspace.id, installed);
    return installed;
  };
  const toggle = (enabled: boolean) => host.changeWorkspace(adapter, workspace, { id, enabled }, () => {});
  expect(await sync()).toHaveLength(0);
  await toggle(true);
  const [plugin] = await sync();
  expect(plugin).toMatchObject({ factory: true, enabled: true, authorized: true });
  expect(plugin!.rule!.manifest).toEqual(sandboxLoader!.pluginManifest);
  const data = plugin!.manifest.appearance!;
  const kind = data.colors ? 'color' : data.layouts ? 'layout' : 'icons';
  const choice = id + ':' + (data.colors ?? data.layouts ?? data.icons)![0]!.id;
  expect(controller.state.value.active[kind]).toBe('builtin:tano');
  controller.select({ workspaceId: workspace.id, kind, id: choice });
  expect(controller.state.value.active[kind]).toBe(choice);
  if (data.icons) {
    const theme = data.icons[0]!;
    const selected = id + ':' + theme.id;
    controller.select({ workspaceId: workspace.id, kind: 'icons', id: selected });
    const resolve = (path: string) => registry.resolve({ path });
    for (const field of ['fileNames', 'fileExtensions'] as const) {
      for (const key of Object.keys(defaultFileIconTheme[field]!)) {
        const icon = resolve((field === 'fileNames' ? key : 'file.' + key).toUpperCase());
        expect(icon.themeId, key).toBe(selected);
        if (kind === 'icons') {
          expect(icon.id, key).toBe(theme[field]![key]);
          expect(icon.id, key).not.toBe(theme.file);
          expect(icon.icon.image, key).toMatch(/^data:image\/png;base64,/);
        }
      }
    }
    expect(resolve('unknown.xyz').id).toBe(theme.file);
    expect(registry.resolve({ path: 'src', kind: 'directory' }).id).toBe(theme.folderNames?.src ?? theme.folder);
    expect(registry.resolve({ path: 'src', kind: 'directory', expanded: true }).id)
      .toBe(theme.folderNamesExpanded?.src ?? theme.folderExpanded);
    if (kind === 'icons') {
      expect(resolve('xposed_init').id).toBe(theme.file);
      expect(resolve('types.d.ts').id).toBe(theme.fileExtensions!['d.ts']);
      expect(resolve('package.json').id).toBe(theme.fileNames!['package.json']);
    }
  }
  await toggle(false);
  await sync();
  expect(controller.state.value.active[kind]).toBe('builtin:tano');
  expect(registry.resolve({ path: 'notes.md' }).themeId).toBe('builtin:tano');
  await toggle(true);
  host.dispose();
  host = open();
  await sync();
  expect(controller.state.value.active[kind]).toBe(choice);
  expect(write).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  controller.dispose();
  host.dispose();
}, 20000);

it('disposes only the committed override for an enabled factory declaration', () => {
  const manifest = entries[0]!.sandboxLoader!.pluginManifest!;
  const plugin = { manifest, enabled: true, factory: true };
  const overrides = createAppearanceOverrides();
  const bind = (paper: string) => overrides.bind(manifest.id, {
    appearance: { version: 2, colors: [{ id: 'paper', label: '纸页', light: { paper } }] } satisfies PluginAppearance,
  });
  const old = bind('#eeeeee');
  const current = bind('#dddddd');
  old();
  expect(overrides.apply([plugin])[0]!.manifest.appearance!.colors![0]!.light!.paper).toBe('#dddddd');
  for (const other of [{ ...plugin, factory: false }, { ...plugin, enabled: false }]) {
    expect(overrides.apply([other])[0]).toBe(other);
  }
  current();
  expect(overrides.apply([plugin])[0]).toBe(plugin);
});

it('retains a previously imported choice after the F0 migration, but only loads factory bytes', async () => {
  const id = 'theme-paper';
  const adapter = new DemoAdapter({ files: {} });
  const workspace = await adapter.open();
  const principal = 'legacy-paper';
  const host = new WorkspacePluginHost(new ObjectTypeRegistry(), localStorage, principal, [], [id]);
  expect(await host.loadWorkspace(adapter, workspace)).toHaveLength(0);
  const original = entries.find(entry => entry.id === id)!.sandboxLoader!.pluginManifest!;
  const old = { ...original, version: '1.0.0', name: '旧版纸页' };
  await installUserPlugin(old, { packageVersion: 1, manifest: old }, { storage: localStorage, principal });
  const installed = await host.loadWorkspace(adapter, workspace);
  expect(installed).toHaveLength(1);
  expect(installed[0]).toMatchObject({ factory: true, enabled: true, manifest: original });
  await host.changeWorkspace(adapter, workspace, { id, enabled: false }, () => {});
  expect(await host.loadWorkspace(adapter, workspace)).toHaveLength(0);
  host.dispose();
});

it('keeps both offline themes independent across disable and reload', async () => {
  const ids = ['material-icon-theme', 'vscode-icons'];
  const adapter = new DemoAdapter({ files: { 'notes.md': '# Notes' } });
  const workspace = await adapter.open();
  const host = new WorkspacePluginHost(new ObjectTypeRegistry(), localStorage, 'both', [], ids);
  const registry = new FileIconRegistry();
  const open = () => new AppearanceController(registry, 'both', localStorage, () => {});
  const controller = open();
  await host.loadWorkspace(adapter, workspace);
  for (const id of ids) await host.changeWorkspace(adapter, workspace, { id, enabled: true }, () => {});
  const installed = await host.loadWorkspace(adapter, workspace);
  controller.sync(workspace.id, installed);
  const current = () => registry.resolve({ path: 'notes.md' }).themeId;
  for (const id of ['material-icon-theme:material', 'vscode-icons:classic']) {
    controller.select({ workspaceId: workspace.id, kind: 'icons', id });
    expect(current()).toBe(id);
  }
  controller.sync(workspace.id, installed.filter(row => row.manifest.id !== 'vscode-icons'));
  expect(current()).toBe('builtin:tano');
  controller.dispose();
  const reloaded = open();
  reloaded.sync(workspace.id, installed);
  expect(current()).toBe('vscode-icons:classic');
  reloaded.dispose();
  host.dispose();
}, 20000);
