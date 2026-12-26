// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  invoke: vi.fn(),
  menuNew: vi.fn(),
  menuItemNew: vi.fn(),
  checkMenuItemNew: vi.fn(),
  submenuNew: vi.fn(),
  predefinedMenuItemNew: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: mock.isTauri,
  invoke: mock.invoke,
  convertFileSrc: vi.fn((p: string) => p),
  Channel: class {},
}));
vi.mock('@tauri-apps/api/dpi', () => ({
  PhysicalPosition: class {},
  LogicalPosition: class {
    constructor(public x: number, public y: number) {}
  },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), emitTo: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/menu', () => ({
  Menu: { new: mock.menuNew },
  MenuItem: { new: mock.menuItemNew },
  CheckMenuItem: { new: mock.checkMenuItemNew },
  Submenu: { new: mock.submenuNew },
  PredefinedMenuItem: { new: mock.predefinedMenuItemNew },
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: class {} }));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: vi.fn(),
  Window: { getByLabel: vi.fn() },
  cursorPosition: vi.fn(),
  monitorFromPoint: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: vi.fn(), save: vi.fn() }));

import {
  NATIVE_CAPABILITY_ABSENT_PREFIX,
  claimNativeActivation,
  getNativeHostCapabilities,
  hasNativeCapability,
  hasNativeCommand,
  isNativeCapabilityAbsentError,
  nativeInvokeOptional,
  nativePopupMenu,
  resetNativeHostCapabilitiesCache,
} from './native-bridge';

describe('native-bridge capability absence handling (ADR 0003 W5)', () => {
  beforeEach(() => {
    resetNativeHostCapabilitiesCache();
    mock.isTauri.mockReset();
    mock.invoke.mockReset();
    mock.isTauri.mockReturnValue(true);
  });

  it('caches host_capabilities and reports linked vs absent capabilities', async () => {
    mock.invoke.mockResolvedValueOnce({
      hostVersion: '0.20.1',
      platform: 'windows',
      mobile: false,
      modules: ['host.window', 'host.updater'],
      capabilities: ['host.window', 'host.app-data', 'host.printing'],
      commands: ['host_capabilities', 'runtime_platform'],
    });

    expect(await hasNativeCapability('host.window')).toBe(true);
    expect(await hasNativeCapability('native.mail')).toBe(false);
    expect(await hasNativeCommand('runtime_platform')).toBe(true);
    expect(await hasNativeCommand('mail_send')).toBe(false);
    expect(mock.invoke).toHaveBeenCalledTimes(1);
    expect((await getNativeHostCapabilities())?.hostVersion).toBe('0.20.1');
  });

  it('returns { available: false } for unlinked commands without throwing', async () => {
    mock.invoke.mockRejectedValueOnce(new Error(`${NATIVE_CAPABILITY_ABSENT_PREFIX} mail_send`));
    const result = await nativeInvokeOptional('mail_send', { id: '1' });
    expect(result).toEqual({ available: false });
  });

  it('rethrows real runtime errors from linked commands', async () => {
    mock.invoke.mockRejectedValueOnce(new Error('permission denied'));
    await expect(nativeInvokeOptional('open_workspace')).rejects.toThrow('permission denied');
  });

  it('returns null / { available: false } cleanly in browser runtimes', async () => {
    mock.isTauri.mockReturnValue(false);
    expect(await getNativeHostCapabilities()).toBeNull();
    expect(await nativeInvokeOptional('runtime_platform')).toEqual({ available: false });
    expect(isNativeCapabilityAbsentError('Command ssh_connect not found')).toBe(true);
  });
});

describe('instance-bound native activations', () => {
  const lease = { token: 'first', generation: 1, commands: ['read'], scope: 'device', ttlMs: 300_000 };
  beforeEach(() => {
    vi.useFakeTimers();
    mock.invoke.mockReset();
    mock.isTauri.mockReturnValue(true);
  });
  afterEach(() => { vi.useRealTimers(); });

  it('renews only the same generation and never reuses a replacement handle', async () => {
    mock.invoke.mockResolvedValueOnce(lease).mockResolvedValueOnce(17)
      .mockResolvedValueOnce(lease).mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ ...lease, token: 'second', generation: 2 });
    const first = claimNativeActivation('owner');
    await first.ready;
    expect(await first.invoke('read', { n: 1 })).toBe(17);
    expect(mock.invoke).toHaveBeenLastCalledWith('read', { n: 1 }, { headers: { 'x-tano-activation': 'first' } });
    await expect(first.invoke('write')).rejects.toThrow(NATIVE_CAPABILITY_ABSENT_PREFIX);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mock.invoke).toHaveBeenLastCalledWith('host_renew_activation', { token: 'first' });
    await first.release();
    await first.release();
    expect(mock.invoke).toHaveBeenCalledTimes(4);
    const second = claimNativeActivation('owner');
    await second.ready;
    await expect(first.invoke('read')).rejects.toThrow(NATIVE_CAPABILITY_ABSENT_PREFIX);
    await second.release();
    expect(mock.invoke).toHaveBeenLastCalledWith('host_release_activation', { token: 'second' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases a late claim without dispatching queued calls', async () => {
    let resolve!: (value: typeof lease) => void;
    mock.invoke.mockReturnValueOnce(new Promise(r => { resolve = r; }));
    const scope = claimNativeActivation('owner');
    const queued = scope.invoke('read');
    const stopped = scope.release();
    resolve(lease);
    await stopped;
    await expect(queued).rejects.toThrow(NATIVE_CAPABILITY_ABSENT_PREFIX);
    expect(mock.invoke).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('fails closed on unexpected generation change', async () => {
    const lost = vi.fn();
    mock.invoke.mockResolvedValueOnce(lease).mockResolvedValueOnce({ ...lease, generation: 2 });
    const scope = claimNativeActivation('owner', lost);
    await scope.ready;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lost).toHaveBeenCalledOnce();
    await expect(scope.invoke('read')).rejects.toThrow(NATIVE_CAPABILITY_ABSENT_PREFIX);
    expect(mock.invoke).toHaveBeenLastCalledWith('host_release_activation', { token: 'first' });
  });

  it('falls back to direct nativeInvoke when host binary does not link host_claim_activation', async () => {
    resetNativeHostCapabilitiesCache();
    mock.invoke
      .mockRejectedValueOnce(new Error(`${NATIVE_CAPABILITY_ABSENT_PREFIX} host_claim_activation`))
      .mockResolvedValueOnce({
        hostVersion: '0.23.1',
        platform: 'windows',
        mobile: false,
        modules: ['native.mail'],
        capabilities: ['native.mail'],
        commands: ['host_capabilities', 'mail_accounts_list'],
      })
      .mockResolvedValueOnce(['acc-1']);
    const scope = claimNativeActivation('tano.mail');
    await scope.ready;
    expect(await scope.invoke('mail_accounts_list')).toEqual(['acc-1']);
    expect(mock.invoke).toHaveBeenLastCalledWith('mail_accounts_list');
    await scope.release();
    expect(mock.invoke).toHaveBeenCalledTimes(3);
  });

  it('stays fail-closed when host links host_claim_activation and denies the claim', async () => {
    resetNativeHostCapabilitiesCache();
    mock.invoke
      .mockRejectedValueOnce(new Error(`${NATIVE_CAPABILITY_ABSENT_PREFIX} tano.mail`))
      .mockResolvedValueOnce({
        hostVersion: '0.23.1',
        platform: 'windows',
        mobile: false,
        modules: ['native.activation'],
        capabilities: ['native.activation'],
        commands: ['host_capabilities', 'host_claim_activation'],
      });
    const scope = claimNativeActivation('tano.mail');
    await expect(scope.ready).rejects.toThrow(NATIVE_CAPABILITY_ABSENT_PREFIX);
  });
});

describe('nativePopupMenu', () => {
  beforeEach(() => {
    mock.isTauri.mockReset();
    mock.isTauri.mockReturnValue(true);
    mock.menuNew.mockReset();
    mock.menuItemNew.mockReset();
    mock.checkMenuItemNew.mockReset();
    mock.submenuNew.mockReset();
    mock.predefinedMenuItemNew.mockReset();
  });

  it('returns false outside Tauri runtimes', async () => {
    mock.isTauri.mockReturnValue(false);
    expect(await nativePopupMenu([{ kind: 'item', text: 'Print' }])).toBe(false);
    expect(mock.menuNew).not.toHaveBeenCalled();
  });

  it('builds menu items, pops up at logical coordinates, and releases previous resources', async () => {
    const closeItem = vi.fn(async () => {});
    const closeMenu = vi.fn(async () => {});
    const popup = vi.fn(async () => {});
    mock.menuItemNew.mockResolvedValue({ close: closeItem });
    mock.predefinedMenuItemNew.mockResolvedValue({ close: closeItem });
    mock.checkMenuItemNew.mockResolvedValue({ close: closeItem });
    mock.submenuNew.mockResolvedValue({ close: closeItem });
    mock.menuNew.mockResolvedValue({ popup, close: closeMenu });

    const opened = await nativePopupMenu(
      [
        { kind: 'item', id: 'find', text: 'Find', accelerator: 'CmdOrCtrl+F' },
        { kind: 'separator' },
        {
          kind: 'submenu',
          id: 'engines',
          text: 'Engine',
          items: [{ kind: 'check', id: 'bing', text: 'Bing', checked: true }],
        },
      ],
      { x: 100.4, y: 40.6 },
    );

    expect(opened).toBe(true);
    expect(popup).toHaveBeenCalledWith(expect.objectContaining({ x: 100, y: 41 }));

    await nativePopupMenu([{ kind: 'item', text: 'Second' }]);
    expect(closeMenu).toHaveBeenCalledTimes(1);
    expect(closeItem).toHaveBeenCalled();
  });
});
