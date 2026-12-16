// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from '@tano.page/workbench/kernel-host/factory/modules';
import { configureWorkbench, type WorkbenchRuntime } from '@tano.page/workbench/runtime';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/shell/contributions';
import { mailBridge } from '../mail-bridge';
import { useMailStore } from '../store';
import { MAIL_TAB_ID } from '../types';
import { mailContribution } from './contribution';

function setupKernel(pinia: ReturnType<typeof createPinia>) {
  const kernel = createKernel();
  const registry = createWorkbenchContributionRegistry();
  const context = { pinia, native: true, mobile: false } as FactoryContributionContext;
  const ready = kernel.load({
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
  return { kernel, registry, context, ready };
}

describe('mailContribution lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('initializes on load, stops timers/listeners on unload, and reloads cleanly', async () => {
    vi.useFakeTimers();
    const pinia = createPinia();
    configureWorkbench(pinia, { native: true, mobile: false } as WorkbenchRuntime);
    setActivePinia(pinia);

    const accountsList = vi.spyOn(mailBridge, 'accountsList').mockResolvedValue([
      {
        id: 'acc-1',
        provider: 'custom',
        label: 'Work',
        email: 'a@example.com',
        displayName: 'Alice',
        authKind: 'password',
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapTls: 'tls',
        smtpHost: 'smtp.example.com',
        smtpPort: 465,
        smtpTls: 'tls',
        appendSent: 'auto',
        sendImapId: false,
        createdAt: 0,
      },
    ]);
    vi.spyOn(mailBridge, 'presetsList').mockResolvedValue([]);
    vi.spyOn(mailBridge, 'foldersList').mockResolvedValue([]);
    vi.spyOn(mailBridge, 'draftsList').mockResolvedValue([]);
    vi.spyOn(mailBridge, 'cacheStats').mockResolvedValue({
      messageCount: 0,
      cachedBodyBytes: 0,
      cachedAttachmentBytes: 0,
      limitBytes: 0,
    });
    const syncAccount = vi.spyOn(mailBridge, 'syncAccount').mockResolvedValue({
      accountId: 'acc-1',
      foldersSynced: 0,
      messagesAdded: 0,
      syncedAt: 0,
    });

    const addListener = vi.spyOn(document, 'addEventListener');
    const removeListener = vi.spyOn(document, 'removeEventListener');

    const { kernel, registry, context, ready } = setupKernel(pinia);
    await ready;

    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      definitions: [mailContribution],
    });

    await loader.start();
    await vi.waitFor(() => expect(useMailStore(pinia).initialized).toBe(true));

    expect(registry.get('tabViews', MAIL_TAB_ID)).toBeDefined();
    expect(registry.get('sidebarItems', MAIL_TAB_ID)).toBeDefined();
    expect(addListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));

    // Unload before startup silent sync (1500ms) or polling (5m) fires.
    await loader.unload('tano.mail');
    expect(registry.get('tabViews', MAIL_TAB_ID)).toBeUndefined();
    expect(registry.get('sidebarItems', MAIL_TAB_ID)).toBeUndefined();
    expect(useMailStore(pinia).initialized).toBe(false);
    expect(removeListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(syncAccount).not.toHaveBeenCalled();

    // Reloading re-registers contributions and re-initializes the store.
    await loader.load('tano.mail');
    await vi.waitFor(() => expect(useMailStore(pinia).initialized).toBe(true));
    expect(accountsList).toHaveBeenCalledTimes(2);
    expect(registry.get('tabViews', MAIL_TAB_ID)).toBeDefined();

    await loader.stop();
  });

  it('aborts in-flight init when unloaded before bridge calls settle', async () => {
    vi.useFakeTimers();
    const pinia = createPinia();
    configureWorkbench(pinia, { native: true, mobile: false } as WorkbenchRuntime);
    setActivePinia(pinia);

    let resolvePresets!: (value: []) => void;
    vi.spyOn(mailBridge, 'presetsList').mockReturnValue(
      new Promise((resolve) => {
        resolvePresets = resolve;
      }),
    );
    vi.spyOn(mailBridge, 'accountsList').mockResolvedValue([]);
    vi.spyOn(mailBridge, 'foldersList').mockResolvedValue([]);
    vi.spyOn(mailBridge, 'draftsList').mockResolvedValue([]);
    vi.spyOn(mailBridge, 'cacheStats').mockResolvedValue({
      messageCount: 0,
      cachedBodyBytes: 0,
      cachedAttachmentBytes: 0,
      limitBytes: 0,
    });
    const addListener = vi.spyOn(document, 'addEventListener');

    const { kernel, registry, context, ready } = setupKernel(pinia);
    await ready;
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError: vi.fn(),
      definitions: [mailContribution],
    });

    await loader.start();
    await loader.unload('tano.mail');
    resolvePresets([]);
    await Promise.resolve();
    await Promise.resolve();

    expect(useMailStore(pinia).initialized).toBe(false);
    expect(addListener).not.toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  });
});
