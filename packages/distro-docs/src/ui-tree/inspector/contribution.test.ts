// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it, vi } from 'vitest';
import {
  createFactoryModuleLoader,
  factoryCapabilityNames,
  provideFactoryContributionCapabilities,
} from '@tano.page/workbench/kernel-host/factory/modules';
import { tanoWorkbenchDistroManifest } from '../../kernel-host/factory/distro-manifest';
import { configureWorkbench } from '@tano.page/workbench/runtime';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/shell/contributions';
import type { WorkbenchCommandsDeps } from '@tano.page/workbench/shell/navigation/use-workbench-commands';
import { DemoAdapter } from '@tano.page/workspace/workspace/adapter';
import {
  UI_TREE_INSPECTOR_COMMAND,
  UI_TREE_INSPECTOR_REGION,
  uiTreeInspectorContribution,
} from './contribution';

async function setup(native: boolean, mobile = false) {
  const pinia = configureWorkbench(createPinia(), { adapter: new DemoAdapter(), native, mobile });
  setActivePinia(pinia);
  const kernel = createKernel();
  const registry = createWorkbenchContributionRegistry();
  const context = {
    pinia,
    store: { flush: vi.fn(async () => true), documents: [] },
    native,
    mobile,
  } as unknown as FactoryContributionContext;
  await kernel.load({
    manifest: {
      id: 'tano.workbench',
      version: '1',
      abi: KERNEL_ABI_VERSION,
      origin: 'factory',
      domain: 'trusted',
      provides: factoryCapabilityNames,
    },
    activate(ctx) {
      provideFactoryContributionCapabilities(ctx, registry);
    },
  });
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    onError: vi.fn(),
    definitions: [uiTreeInspectorContribution],
  });
  return { registry, loader };
}

describe('tano.ui-tree-inspector', () => {
  it('is a desktop factory trusted module gated by workbenchUiTree', () => {
    const entry = tanoWorkbenchDistroManifest.modules.find(item => item.id === 'tano.ui-tree-inspector');
    expect(entry).toMatchObject({
      origin: 'factory',
      domain: 'trusted',
      platforms: ['desktop'],
      feature: 'workbenchUiTree',
    });
  });

  it('contributes the inspector window and command, and withdraws both on unload', async () => {
    const { registry, loader } = await setup(true);
    await loader.start();
    expect(registry.get('regions', UI_TREE_INSPECTOR_REGION)).toBeDefined();
    const command = registry.entries('commands').find(item => item.id === UI_TREE_INSPECTOR_COMMAND);
    expect(command).toBeDefined();

    const open = vi.fn();
    const resolved = 'resolve' in command!
      ? command.resolve({ openUiTreeInspector: open } as unknown as WorkbenchCommandsDeps)
      : command!;
    expect(resolved.available).toBe(true);
    void resolved.run();
    expect(open).toHaveBeenCalledOnce();

    await loader.unload('tano.ui-tree-inspector');
    expect(registry.get('regions', UI_TREE_INSPECTOR_REGION)).toBeUndefined();
    expect(registry.entries('commands').some(item => item.id === UI_TREE_INSPECTOR_COMMAND)).toBe(false);

    await loader.load('tano.ui-tree-inspector');
    expect(registry.get('regions', UI_TREE_INSPECTOR_REGION)).toBeDefined();
    await loader.stop();
  });

  it('contributes nothing in the browser demo or on mobile', async () => {
    for (const [native, mobile] of [[false, false], [true, true]] as const) {
      const { registry, loader } = await setup(native, mobile);
      await loader.start();
      expect(registry.get('regions', UI_TREE_INSPECTOR_REGION)).toBeUndefined();
      await loader.stop();
    }
  });
});
