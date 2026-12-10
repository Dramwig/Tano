// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano/kernel';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '../../shell/contributions';
import { createPinia } from 'pinia';
import { expect, it, vi } from 'vitest';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from './modules';

function fixture() {
  const kernel = createKernel();
  const registry = createWorkbenchContributionRegistry();
  const context = { pinia: createPinia(), native: false, mobile: false } as FactoryContributionContext;
  const shell = kernel.load({
    manifest: {
      id: 'tano.workbench', version: '1', abi: KERNEL_ABI_VERSION,
      origin: 'factory', domain: 'trusted', provides: factoryCapabilityNames,
    },
    activate(ctx) { provideFactoryContributionCapabilities(ctx, registry); },
  });
  return { kernel, registry, context, shell };
}

it('records a failed factory group and keeps loading the remaining groups in order', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  const broken = new Error('fixture failed');
  const onError = vi.fn();
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    onError,
    definitions: [{
      id: 'broken',
      create() { throw broken; },
    }, {
      id: 'healthy',
      create: () => ({ regions: [{ id: 'healthy', component: { render: () => null } }] }),
    }],
  });
  await loader.start();
  expect(onError).toHaveBeenCalledExactlyOnceWith('tano.broken', broken);
  expect(registry.get('regions', 'healthy')).toBeDefined();
  expect(kernel.inspect().modules.find(module => module.manifest.id === 'tano.healthy')?.state).toBe('active');
});

it('refuses to dispose a factory module when its active file handler fails to flush', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  const save = vi.fn(async () => false);
  registry.setFileHandlerFlush(save);
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    onError: vi.fn(),
    definitions: [{
      id: 'editor.markdown',
      create: () => ({
        fileHandlers: [{ id: 'markdown', component: { render: () => null }, matches: () => true }],
      }),
    }],
  });
  const tab = { tabId: 'note' };
  await loader.start();
  await expect(loader.unload('tano.editor.markdown')).rejects.toThrow('未保存');
  expect(registry.resolveFileHandler(tab)?.id).toBe('markdown');
  expect(kernel.inspect().modules.find(module => module.manifest.id === 'tano.editor.markdown')?.state).toBe('active');
  save.mockResolvedValueOnce(true);
  await loader.unload('tano.editor.markdown');
  expect(registry.unavailableFileOwner(tab)).toBe('editor.markdown');
  expect(registry.resolveFileHandler(tab)).toBeUndefined();
  await loader.load('tano.editor.markdown');
  expect(registry.unavailableFileOwner(tab)).toBeUndefined();
  expect(registry.resolveFileHandler(tab)?.id).toBe('markdown');
});

it('runs factory module activate and dispose hooks across unload and reload', async () => {
  const { kernel, registry, context, shell } = fixture();
  await shell;
  const activated = vi.fn();
  const disposed = vi.fn();
  const loader = createFactoryModuleLoader(kernel, registry, context, {
    onError: vi.fn(),
    definitions: [{
      id: 'lifecycle',
      create: () => ({ regions: [{ id: 'lifecycle-region', component: { render: () => null } }] }),
      activate() {
        activated();
        return disposed;
      },
    }],
  });
  await loader.start();
  expect(activated).toHaveBeenCalledTimes(1);
  expect(disposed).not.toHaveBeenCalled();

  await loader.unload('tano.lifecycle');
  expect(disposed).toHaveBeenCalledTimes(1);
  expect(registry.get('regions', 'lifecycle-region')).toBeUndefined();

  await loader.load('tano.lifecycle');
  expect(activated).toHaveBeenCalledTimes(2);
  expect(registry.get('regions', 'lifecycle-region')).toBeDefined();

  await kernel.unload('tano.lifecycle');
  expect(disposed).toHaveBeenCalledTimes(2);
});
