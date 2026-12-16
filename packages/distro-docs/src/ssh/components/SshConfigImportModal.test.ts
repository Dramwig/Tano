// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref } from 'vue';
import type { App } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import type { SshHostListResponse, SshHostProfile } from '../types';

const listHostsMock = vi.fn<() => Promise<SshHostListResponse>>();

vi.mock('../client', () => ({
  sshClient: {
    available: () => true,
    listHosts: () => listHostsMock(),
    onHostKeyPrompt: vi.fn(async () => () => {}),
    onAuthPrompt: vi.fn(async () => () => {}),
    onConnectionStatus: vi.fn(async () => () => {}),
  },
}));

vi.mock('@tano.page/workbench/features', () => ({
  isFeatureEnabled: () => true,
}));

import SshConfigImportModal from './SshConfigImportModal.vue';

const configProfile: SshHostProfile = {
  id: 'ssh-config:prod',
  name: 'prod',
  host: 'prod.example.com',
  port: 2222,
  username: 'deploy',
  authMethod: 'auto',
  forwardAgent: false,
  source: 'ssh-config',
  configAlias: 'prod',
  hasSavedPassword: false,
  hasSavedPassphrase: false,
};

let app: App | null = null;
let root: HTMLDivElement | null = null;

async function flushAsync() {
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
  }
}

describe('SshConfigImportModal', () => {
  beforeEach(() => {
    window.localStorage.setItem('tano.preference.sshImportedConfigHosts', '[]');
    listHostsMock.mockReset().mockResolvedValue({
      savedHosts: [],
      configHosts: [configProfile],
      configPath: '/home/user/.ssh/config',
      configError: null,
    });
  });

  afterEach(() => {
    window.localStorage.removeItem('tano.preference.sshImportedConfigHosts');
    app?.unmount();
    app = null;
    root?.remove();
    root = null;
  });

  it('teleports the backdrop to document.body outside contained settings panes', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    root = document.createElement('div');
    root.style.contain = 'layout style';
    document.body.append(root);

    app = createApp(() => h(SshConfigImportModal, { open: true }));
    app.use(pinia);
    app.mount(root);
    await flushAsync();

    expect(root.querySelector('.ssh-import-backdrop')).toBeNull();
    const backdrop = document.body.querySelector('.ssh-import-backdrop');
    expect(backdrop).not.toBeNull();
    expect(backdrop?.parentElement).toBe(document.body);
    expect(backdrop?.classList.contains('workbench-modal-backdrop')).toBe(true);
  });

  it('consumes Escape at window capture phase without letting underlying overlays close', async () => {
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
      app = createApp(() => h(SshConfigImportModal, { open: open.value, onClose }));
      app.use(pinia);
      app.mount(root);
      await flushAsync();

      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      window.dispatchEvent(event);
      await nextTick();

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
      expect(underlyingWindowKeydown).not.toHaveBeenCalled();
      expect(document.body.querySelector('.ssh-import-backdrop')).toBeNull();

      // Once closed, Escape propagates normally again.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      expect(underlyingWindowKeydown).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener('keydown', underlyingWindowKeydown);
    }
  });
});
