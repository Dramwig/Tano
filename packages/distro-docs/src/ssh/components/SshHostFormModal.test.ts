// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import type { App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import type { SshConnectResult, SshHostListResponse, SshHostProfile } from '../types';

const listHostsMock = vi.fn<() => Promise<SshHostListResponse>>();
const saveHostMock = vi.fn();
const testHostMock = vi.fn<(hostId: string) => Promise<SshConnectResult>>();

vi.mock('../client', () => ({
  sshClient: {
    available: () => true,
    listHosts: () => listHostsMock(),
    saveHost: (input: unknown) => saveHostMock(input),
    testHost: (hostId: string) => testHostMock(hostId),
    onHostKeyPrompt: vi.fn(async () => () => {}),
    onAuthPrompt: vi.fn(async () => () => {}),
    onConnectionStatus: vi.fn(async () => () => {}),
  },
}));

vi.mock('@tano.page/workbench/features', () => ({
  isFeatureEnabled: () => true,
}));

import SshHostFormModal from './SshHostFormModal.vue';

const savedProfile: SshHostProfile = {
  id: 'gpu-1',
  name: 'GPU Dev',
  host: '10.0.0.5',
  port: 22,
  username: 'ubuntu',
  authMethod: 'auto',
  forwardAgent: false,
  source: 'saved',
  hasSavedPassword: false,
  hasSavedPassphrase: false,
};

const testResult: SshConnectResult = {
  hostId: 'gpu-1',
  hostLabel: 'GPU Dev',
  homeDir: '/home/ubuntu',
  recentPaths: [],
  latencyMs: 14,
  capabilities: {
    shell: true,
    fastScan: true,
    inotify: true,
    git: true,
    node: false,
    codexCli: false,
    claudeCli: false,
  },
};

let app: App | null = null;
let root: HTMLDivElement | null = null;

async function flushAsync() {
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }
}

describe('SshHostFormModal', () => {
  beforeEach(() => {
    listHostsMock.mockReset().mockResolvedValue({
      savedHosts: [savedProfile],
      configHosts: [],
      configPath: '/home/user/.ssh/config',
      configError: null,
    });
    saveHostMock.mockReset().mockResolvedValue(savedProfile);
    testHostMock.mockReset().mockResolvedValue(testResult);
  });

  afterEach(() => {
    app?.unmount();
    app = null;
    root?.remove();
    root = null;
  });

  it('saves a newly created SSH host and emits saved + close', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    root = document.createElement('div');
    document.body.append(root);

    const onSaved = vi.fn();
    const onClose = vi.fn();
    app = createApp(() => h(SshHostFormModal, { open: true, onSaved, onClose }));
    app.use(pinia);
    app.mount(root);
    await flushAsync();

    const inputs = [...document.querySelectorAll<HTMLInputElement>('.ssh-form-grid input')];
    inputs[0]!.value = 'GPU Dev';
    inputs[0]!.dispatchEvent(new Event('input'));
    inputs[1]!.value = '10.0.0.5';
    inputs[1]!.dispatchEvent(new Event('input'));
    inputs[3]!.value = 'ubuntu';
    inputs[3]!.dispatchEvent(new Event('input'));
    await nextTick();

    const form = document.querySelector<HTMLFormElement>('.ssh-host-form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flushAsync();

    expect(saveHostMock).toHaveBeenCalledOnce();
    expect(onSaved).toHaveBeenCalledWith(savedProfile);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('consumes Escape at window capture phase without closing underlying overlays', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    root = document.createElement('div');
    document.body.append(root);

    const open = ref(true);
    const onClose = vi.fn(() => {
      open.value = false;
    });
    const underlyingWindowKeydown = vi.fn();
    window.addEventListener('keydown', underlyingWindowKeydown);

    try {
      app = createApp(() => h(SshHostFormModal, { open: open.value, onClose }));
      app.use(pinia);
      app.mount(root);
      await flushAsync();

      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      window.dispatchEvent(event);
      await nextTick();

      expect(onClose).toHaveBeenCalledOnce();
      expect(event.defaultPrevented).toBe(true);
      expect(underlyingWindowKeydown).not.toHaveBeenCalled();
      expect(document.body.querySelector('.ssh-host-form-backdrop')).toBeNull();
    } finally {
      window.removeEventListener('keydown', underlyingWindowKeydown);
    }
  });
});
