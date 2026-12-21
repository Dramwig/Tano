// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bundledObjectPlugins, coreObjectTypes, ObjectTypeRegistry, workspacePluginPath } from '@tano.page/protocol';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { WorkspacePluginHost } from './workspace-plugins';
let registry: ObjectTypeRegistry, host: WorkspacePluginHost;
beforeEach(() => {
  localStorage.clear();
  registry = new ObjectTypeRegistry();
  host = new WorkspacePluginHost(registry);
});
afterEach(() => {
  host.dispose();
});

async function delayedLoad(fail = false) {
  const policy = JSON.stringify({ version: 1, personalCodePlugins: 'block', plugins: [] });
  const adapter = new DemoAdapter({ files: { [workspacePluginPath]: policy }, workspaceId: 'old' });
  const workspace = await adapter.open();
  const snapshot = await adapter.read(workspacePluginPath);
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const read = vi.spyOn(adapter, 'read').mockImplementationOnce(async () => {
    await wait;
    if (fail) throw new Error('late policy error');
    return snapshot;
  });
  return { adapter, workspace, release, read };
}

it('rejects a superseded policy read without replacing the current rules or registrations', async () => {
  const old = await delayedLoad();
  const next = new DemoAdapter({ files: {}, workspaceId: 'next', storageKey: 'next' });
  const workspace = await next.open();
  await host.change(workspace.id, { install: bundledObjectPlugins[0]! });
  const pending = host.loadWorkspace(old.adapter, old.workspace);
  expect(old.read).toHaveBeenCalledOnce();
  await host.loadWorkspace(next, workspace);
  old.release();
  await expect(pending).rejects.toThrow('插件加载已失效');
  expect(host.personalCodePluginPolicy()).toBe('allow');
  expect(registry.get('research.dataset')).toBeDefined();
});

it('keeps a newer load of the same workspace when the previous read fails late', async () => {
  const old = await delayedLoad(true);
  const pending = host.loadWorkspace(old.adapter, old.workspace);
  await host.loadWorkspace(old.adapter, old.workspace);
  old.release();
  await expect(pending).rejects.toThrow('插件加载已失效');
  expect(host.personalCodePluginPolicy()).toBe('block');
});

it('does not let an already revoked caller supersede the active load', async () => {
  const old = await delayedLoad();
  const pending = host.loadWorkspace(old.adapter, old.workspace);
  await expect(host.loadWorkspace(old.adapter, old.workspace, undefined, () => false)).rejects.toThrow('插件加载已失效');
  old.release();
  await pending;
  expect(host.personalCodePluginPolicy()).toBe('block');
});

it.each(['dispose', 'revoke'])('rejects late reads after %s without migrating grants', async stop => {
  const old = await delayedLoad();
  const migrate = vi.spyOn(host.getTrustManager(), 'migrateLegacyForWorkspace');
  let current = true;
  const pending = host.loadWorkspace(old.adapter, old.workspace, undefined, () => current);
  if (stop === 'dispose') host.dispose();
  else current = false;
  old.release();
  await expect(pending).rejects.toThrow('插件加载已失效');
  expect(migrate).not.toHaveBeenCalled();
  expect(host.personalCodePluginPolicy()).toBe('allow');
});
it('does not publish an old committed policy after switching workspaces', async () => {
  const files = { [workspacePluginPath]: JSON.stringify({version:1, plugins:[]}) };
  const a = new DemoAdapter({files, workspaceId:'a', storageKey:'a'});
  const b = new DemoAdapter({files, workspaceId:'b', storageKey:'b'});
  const first = await a.open();
  await host.loadWorkspace(a, first);
  let finish!: () => void;
  let committed!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const ready = new Promise<void>(resolve => { committed = resolve; });
  const write = a.write.bind(a);
  vi.spyOn(a, 'write').mockImplementationOnce(async (...args) => {
    const result = await write(...args);
    committed();
    await gate;
    return result;
  });
  const old = host.changeWorkspace(a, first, { personalCodePlugins: 'block' }, () => {});
  await ready;
  await host.loadWorkspace(b, await b.open());
  finish();
  await expect(old).rejects.toThrow();
  expect(host.personalCodePluginPolicy()).toBe('allow');
  expect(JSON.parse((await a.read(workspacePluginPath)).content).personalCodePlugins).toBe('block');
});

it('retires legacy Git installation without deleting its saved record', async () => {
  const manifest = { ...bundledObjectPlugins[0]!, id: 'git-inspector', objectTypes: [], relationTypes: [] };
  const raw = JSON.stringify({ version: 1, plugins: [{ manifest, enabled: true }] });
  localStorage.setItem('tano.object-plugins.v1.one', raw);
  expect(host.load('one')).toEqual([]);
  expect(localStorage.getItem('tano.object-plugins.v1.one')).toBe(raw);
  await expect(host.change('one', { install: manifest })).rejects.toThrow('Git 功能已内置');
  await expect(host.change('one', { id: manifest.id, enabled: true })).rejects.toThrow('Git 功能已内置');
});
it('installs, restores after restart, scopes by workspace, disables, and uninstalls declarations', async () => {
  await host.change('one', { install: bundledObjectPlugins[0]! });
  expect(registry.get('research.dataset')).toBeDefined();
  host.dispose();
  expect(registry.get('research.dataset')).toBeUndefined();
  expect(host.load('one')[0]?.enabled).toBe(true);
  expect(registry.get('research.dataset')).toBeDefined();
  host.load('two');
  expect(registry.get('research.dataset')).toBeUndefined();
  host.load('one');
  await host.change('one', { id: 'research', enabled: false });
  expect(registry.get('research.paper')).toBeUndefined();
  expect(host.load('one')).toHaveLength(1);
  await host.change('one', { id: 'research', enabled: true });
  await host.change('one', { uninstall: 'research' });
  expect(host.load('one')).toEqual([]);
  expect(registry.list()).toEqual(coreObjectTypes);
});
it('does not activate a plugin on persistence failure or partially register conflicting manifests', async () => {
  const failing = new WorkspacePluginHost(registry, {
    getItem: () => null,
    setItem: () => {
      throw new Error('quota');
    },
  });
  await expect(failing.change('one', { install: bundledObjectPlugins[0]! })).rejects.toThrow(
    'quota',
  );
  expect(registry.list()).toEqual(coreObjectTypes);
  registry.registerObjectType({
    plugin: 'research',
    type: 'research.experiment',
    label: '外部注册',
  });
  await expect(host.change('one', { install: bundledObjectPlugins[0]! })).rejects.toThrow('已注册');
  expect(registry.get('research.paper')).toBeUndefined();
  expect(localStorage.length).toBe(0);
});
it('preserves corrupt installed state rather than overwriting it', async () => {
  localStorage.setItem('tano.object-plugins.v1.one', '{broken');
  await expect(host.change('one', { install: bundledObjectPlugins[0]! })).rejects.toThrow();
  expect(localStorage.getItem('tano.object-plugins.v1.one')).toBe('{broken');
});
it('merges another host installation before applying a toggle', async () => {
  await host.change('one', { install: bundledObjectPlugins[0]! });
  const other = new WorkspacePluginHost(new ObjectTypeRegistry());
  await other.change('one', { install: bundledObjectPlugins[1]! });
  expect(await host.change('one', { id: 'research', enabled: false })).toHaveLength(2);
  expect(registry.get('reading.book')).toBeDefined();
  other.dispose();
});
