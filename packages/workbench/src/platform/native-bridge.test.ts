// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: mock.isTauri,
  invoke: mock.invoke,
  convertFileSrc: vi.fn((p: string) => p),
  Channel: class {},
}));
vi.mock('@tauri-apps/api/dpi', () => ({ PhysicalPosition: class {} }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), emitTo: vi.fn(), listen: vi.fn() }));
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
  getNativeHostCapabilities,
  hasNativeCapability,
  hasNativeCommand,
  isNativeCapabilityAbsentError,
  nativeInvokeOptional,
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
