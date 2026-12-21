// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { createKernel, KERNEL_ABI_VERSION } from '@tano.page/kernel';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as native from '@tano.page/workbench/platform/native-bridge';
import { createFactoryModuleLoader, factoryCapabilityNames, provideFactoryContributionCapabilities } from '@tano.page/workbench/kernel-host/factory/modules';
import { configureWorkbench, type WorkbenchRuntime } from '@tano.page/workbench/runtime';
import { createWorkbenchContributionRegistry, type FactoryContributionContext } from '@tano.page/workbench/shell/contributions';
import * as bridges from '../mail-bridge';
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
  const mailBridge = bridges.createMailBridge(vi.fn());
  beforeEach(() => {
    vi.spyOn(native, 'claimNativeActivation').mockImplementation(() => ({
      ready: Promise.resolve(), invoke: vi.fn(), release: vi.fn(async () => {}),
    }));
    vi.spyOn(bridges, 'createMailBridge').mockReturnValue(mailBridge);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('does not turn a confirmed send into a retry when refreshing Sent fails', async () => {
    vi.useFakeTimers();
    const pinia = createPinia();
    configureWorkbench(pinia, { native: true, mobile: false } as WorkbenchRuntime);
    const mail = useMailStore(pinia);
    mail.bind(vi.fn());
    mail.folders = [{
      id: 'sent', accountId: 'fixture', remoteName: 'Sent', displayName: 'Sent', specialUse: 'sent',
      uidValidity: null, uidNext: null, unreadCount: 0, totalCount: 0, syncedAt: null,
    }];
    const result = { messageId: 'accepted', appendedToSent: true };
    const send = vi.spyOn(mailBridge, 'sendMail').mockResolvedValue(result);
    const refresh = vi.spyOn(mailBridge, 'foldersList').mockRejectedValue(new Error('offline'));
    const request = { accountId: 'fixture', to: ['test@example.invalid'], subject: 'fixture', textBody: 'test' };
    await expect(mail.sendMail(request)).resolves.toEqual(result);
    expect(refresh).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    mail.revokeAccess();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(send).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(mail.folders).toEqual([]);
  });

  it('withdraws contributions on rejected native approval before marking the module active', async () => {
    const pinia = createPinia();
    configureWorkbench(pinia, { native: true, mobile: false } as WorkbenchRuntime);
    setActivePinia(pinia);
    const { kernel, registry, context, ready } = setupKernel(pinia);
    await ready;
    const release = vi.fn().mockResolvedValue(undefined);
    vi.mocked(native.claimNativeActivation).mockImplementation(() => ({
      ready: Promise.reject(new Error('denied')), invoke: vi.fn(), release,
    }));
    const onError = vi.fn();
    const loader = createFactoryModuleLoader(kernel, registry, context, {
      onError, definitions: [mailContribution],
    });
    await loader.start();
    expect(onError).toHaveBeenCalledOnce();
    expect(registry.get('tabViews', MAIL_TAB_ID)).toBeUndefined();
    expect(release).toHaveBeenCalledOnce();
    expect(loader.list().find(entry => entry.id === 'tano.mail')?.active).toBe(false);
    await loader.stop();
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
    const previous = useMailStore(pinia);
    expect(native.claimNativeActivation).toHaveBeenCalledWith('tano.mail', expect.any(Function));

    expect(registry.get('tabViews', MAIL_TAB_ID)).toBeDefined();
    expect(registry.get('sidebarItems', MAIL_TAB_ID)).toBeDefined();
    expect(addListener).toHaveBeenCalledWith('visibilitychange', expect.any(Function));

    // A profile switch cannot discard an open draft or expose its content
    // to the general buffer registry. Only an explicit close allows removal.
    previous.openComposer({ subject:'private subject', markdownBody:'unsaved body' });
    expect(previous.composerOpen).toBe(true);
    const seed = previous.composeSeed;
    previous.openComposer();
    previous.openDraftInComposer({
      id: 'another', accountId: 'fixture', to: [], cc: [], bcc: [], subject: 'different',
      markdownBody: 'other', inReplyTo: null, references: [], updatedAt: 0,
    });
    expect(previous.composeSeed).toBe(seed);
    await expect(loader.unload('tano.mail')).rejects.toThrow(/写信/);
    expect(registry.get('tabViews', MAIL_TAB_ID)).toBeDefined();
    expect(previous.composeSeed?.markdownBody).toBe('unsaved body');
    expect(vi.mocked(native.claimNativeActivation).mock.results[0]?.value.release).not.toHaveBeenCalled();
    const buffer = registry.get('buffers','mail.composer')!;
    expect(buffer.isDirty()).toBe(true);
    expect(buffer.isDirty('file:///notes.md')).toBe(false);
    expect(JSON.stringify(buffer.list())).not.toMatch(/private subject|unsaved body|a@example/);
    previous.closeComposer();
    expect(buffer.isDirty()).toBe(false);

    // Unload before startup silent sync (1500ms) or polling (5m) fires.
    await loader.unload('tano.mail');
    expect(vi.mocked(native.claimNativeActivation).mock.results[0]?.value.release).toHaveBeenCalledOnce();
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
    expect(previous).not.toBe(useMailStore(pinia));
    const replacement = useMailStore(pinia);
    replacement.openComposer({ subject: 'renewal pending' });
    expect(registry.get('buffers','mail.composer')!.isDirty()).toBe(true);
    expect(buffer.isDirty()).toBe(false);
    const lose = vi.mocked(native.claimNativeActivation).mock.calls.at(-1)![1]!;
    lose();
    expect(replacement.available).toBe(false);
    expect(replacement.composerOpen).toBe(true);
    expect(replacement.composeSeed?.subject).toBe('renewal pending');
    await expect(loader.unload('tano.mail')).rejects.toThrow(/写信/);
    await replacement.syncAccount('acc-1');
    expect(syncAccount).not.toHaveBeenCalled();
    expect(registry.get('tabViews', MAIL_TAB_ID)).toBeDefined();
    replacement.closeComposer();
    await previous.init();
    await previous.syncAccount('acc-1');
    expect(accountsList).toHaveBeenCalledTimes(2);
    await loader.load('tano.mail');
    expect(useMailStore(pinia)).not.toBe(replacement);
    expect(useMailStore(pinia).available).toBe(true);
    expect(syncAccount).not.toHaveBeenCalled();
    expect(registry.get('tabViews', MAIL_TAB_ID)).toBeDefined();

    await loader.stop();
  });

  it('keeps late mail results and retired actions out of a same-name Pinia restart', async () => {
    const pinia = createPinia();
    configureWorkbench(pinia, { native: true, mobile: false } as WorkbenchRuntime);
    setActivePinia(pinia);
    const { kernel, registry, context, ready } = setupKernel(pinia);
    await ready;
    const loader = createFactoryModuleLoader(kernel, registry, context, { definitions: [mailContribution], onError: vi.fn() });
    vi.spyOn(mailBridge, 'presetsList').mockResolvedValue([]);
    vi.spyOn(mailBridge, 'accountsList').mockResolvedValue([]);
    const folders = vi.spyOn(mailBridge, 'foldersList').mockResolvedValue([]);
    vi.spyOn(mailBridge, 'draftsList').mockResolvedValue([]);
    vi.spyOn(mailBridge, 'cacheStats').mockResolvedValue({
      messageCount: 5, cachedBodyBytes: 0, cachedAttachmentBytes: 0, limitBytes: 0,
    });
    const draft = { id: 'old', accountId: 'fixture', to: [], cc: [], bcc: [], subject: 'fixture',
      markdownBody: 'private', inReplyTo: null, references: [], updatedAt: 1 };
    let finish!: () => void;
    const wait = new Promise<void>(resolve => { finish = resolve; });
    vi.spyOn(mailBridge, 'draftSave').mockImplementation(async () => { await wait; return draft; });
    vi.spyOn(mailBridge, 'syncAccount').mockImplementation(async () => {
      await wait;
      return { accountId: 'fixture', foldersSynced: 0, messagesAdded: 0, syncedAt: 0 };
    });
    vi.spyOn(mailBridge, 'messageGet').mockImplementation(async () => { await wait; throw Error('old failure'); });
    let finishAttachment!: () => void;
    vi.spyOn(mailBridge, 'downloadAttachment').mockImplementation(async () => {
      await new Promise<void>(resolve => { finishAttachment = resolve; });
      return { id: 'old', filename: 'fixture.txt', contentType: 'text/plain', sizeBytes: 1, bytesBase64: 'YQ==' };
    });
    try {
      await loader.start();
      const old = useMailStore(pinia);
      await vi.waitFor(() => expect(old.initialized).toBe(true));
      old.searchQuery = 'account-specific';
      old.accountDialogPreset = 'private-preset';
      const pending = [old.saveDraft(draft), old.syncAccount('fixture'), old.selectMessage('old')];
      const attachment = old.downloadAttachment('old');
      await loader.unload('tano.mail');
      finish();
      await Promise.all(pending);
      await old.search('retired');
      await old.setFilter('unread');
      expect.soft(old.drafts).toEqual([]);
      expect.soft(old.cacheStats).toBeNull();
      expect.soft(old.error).toBe('');
      expect.soft(old.searchQuery).toBe('');
      expect.soft(folders).toHaveBeenCalledOnce();
      expect(pinia.state.value.mail).toBeUndefined();
      old.searchQuery = 'late component update';
      await loader.load('tano.mail');
      const next = useMailStore(pinia);
      await vi.waitFor(() => expect(next.initialized).toBe(true));
      finishAttachment();
      await expect(attachment).rejects.toThrow('邮箱已停用');
      expect(mailBridge.cacheStats).toHaveBeenCalledTimes(2);
      vi.mocked(native.claimNativeActivation).mock.calls[0]?.[1]?.();
      expect(old.error).toBe('');
      expect(next.available).toBe(true);
      expect(next).not.toBe(old);
      expect.soft(next.searchQuery).toBe('');
      expect.soft(next.filter).toBe('all');
      expect.soft(next.accountDialogPreset).toBe('');
      expect.soft(next.drafts).toEqual([]);
      expect(() => old.bind(vi.fn())).toThrow();
    } finally { await loader.stop(); }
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
