// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { useWorkbenchContributions } from '@tano.page/workbench/shell/contributions/registry';
import { WorkspacePluginHost, type InstalledObjectPlugin } from '@tano.page/workbench/plugins/workspace-plugins';
import { PluginExecutionHost } from '@tano.page/workbench/plugins/host';
import { createWorkspacePluginsState } from './workspace-plugins-state';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function setup() {
  const adapter = new DemoAdapter({ files: { 'note.md': '# Demo' } });
  setActivePinia(configureWorkbench(createPinia(), { adapter, native:false, mobile:false }));
  const workspace = useWorkspaceStore();
  let state!: ReturnType<typeof createWorkspacePluginsState>;
  let hold = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const detach = workspace.attachPluginsRuntime(deps => {
    state = createWorkspacePluginsState({
      ...deps,
      serial: async task => {
        if (hold) await gate;
        return deps.serial(task);
      },
    });
    return state;
  });
  await workspace.initialize();
  await workspace.changePlugin({id:'daily-report', enabled:true}, workspace.workspace!.id);
  await nextTick();
  const settings = useWorkbenchContributions();
  const folder = () => settings.entries('settings').find(f => f.key === 'plugin.daily-report.folder')!.backing!;
  expect(folder().get()).toBe('日报');
  return {workspace, state, folder, detach, block:() => { hold = true; }, release};
}

it('rejects queued settings writes when the plugin owner was detached', async () => {
  const { workspace, block, release, folder, detach } = await setup();
  try {
    const change = vi.spyOn(WorkspacePluginHost.prototype, 'changeWorkspace');
    const notify = vi.spyOn(PluginExecutionHost.prototype, 'notifySettingsChanged');
    block();
    const write = folder().set('retired');
    detach();
    release();
    await expect(write).rejects.toThrow();
    expect(change).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  } finally {
    workspace.dispose();
    workspace.$dispose();
  }
});

it.each(['success','failure'])('ignores a stale refresh %s after a newer load', async outcome => {
  const {workspace, state, folder, detach} = await setup();
  try {
    let release!: (value: InstalledObjectPlugin[]) => void;
    let fail!: (error: Error) => void;
    const pending = new Promise<InstalledObjectPlugin[]>((resolve, reject) => { release = resolve; fail = reject; });
    vi.spyOn(WorkspacePluginHost.prototype, 'loadWorkspace').mockReturnValueOnce(pending);
    const old = state.refreshPlugins(workspace.workspace!);
    await state.refreshPlugins(workspace.workspace!);
    await nextTick();
    const saved = folder();
    const dispose = vi.spyOn(PluginExecutionHost.prototype, 'dispose');
    const sync = vi.spyOn(PluginExecutionHost.prototype, 'sync');
    if (outcome === 'success') release([]);
    else fail(new Error('stale error'));
    await old;
    await nextTick();
    expect(dispose).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
    expect(folder()).toBe(saved);
    expect(saved.get()).toBe('日报');
  } finally {
    detach();
    workspace.dispose();
    workspace.$dispose();
  }
});

it.each(['equivalent', 'disabled', 'edited', 'mode', 'pathScopes', 'sourceUrl'])('checks queued write after %s refresh', async mode => {
  const {workspace, state, block, release, folder, detach} = await setup();
  try {
    block();
    const change = vi.spyOn(WorkspacePluginHost.prototype, 'changeWorkspace');
    const notify = vi.spyOn(PluginExecutionHost.prototype, 'notifySettingsChanged');
    const write = folder().set('proposed');
    const original = state.installedPlugins.value;
    state.installedPlugins.value = original.map(item => {
      if (item.manifest.id !== 'daily-report') return item;
      if (mode === 'disabled') return {...item, enabled:false};
      if (mode === 'mode') return {...item, rule:{...item.rule!, mode:'required' as const}};
      if (mode === 'pathScopes') return {...item, rule:{...item.rule!, pathScopes:['private/allowed']}};
      if (mode === 'sourceUrl') return {...item, rule:{...item.rule!, sourceUrl:'https://example.invalid/plugin'}};
      if (mode === 'edited') return {...item, rule:{...item.rule!, settings:{folder:'external'}}};
      return {...item};
    });
    if (mode === 'disabled') state.installedPlugins.value = [...original];
    release();
    if (mode === 'equivalent') {
      await write;
      expect(folder().get()).toBe('proposed');
      expect(change).toHaveBeenCalledOnce();
      expect(notify).toHaveBeenCalledOnce();
    } else {
      await expect(write).rejects.toThrow();
      expect(change).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    }
  } finally {
    detach();
    workspace.dispose();
    workspace.$dispose();
  }
});

it('retires settings even if the original installation array is restored in one tick', async () => {
  const {workspace, state, folder, detach} = await setup();
  try {
    const previous = folder();
    const original = state.installedPlugins.value;
    state.installedPlugins.value = [];
    state.installedPlugins.value = original;
    expect(() => previous.get()).toThrow('失效');
    await expect(previous.set('stale')).rejects.toThrow('失效');
    await nextTick();
    expect(folder()).not.toBe(previous);
    expect(folder().get()).toBe('日报');
  } finally {
    detach();
    workspace.dispose();
    workspace.$dispose();
  }
});
