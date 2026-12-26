// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent } from 'vue';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { registerWorkspaceOpener } from '@tano.page/workspace/workspace/adapter';
import { t } from '@tano.page/workbench/i18n';
import type { FactoryContributionDefinition } from '@tano.page/workbench/protocol-registry';
import { claimNativeActivation, isNativeRuntime } from '@tano.page/workbench/platform/native-bridge';
import { createSshClient } from '../client';
import { useSshStore } from '../store';
import { activeSshWorkspace } from './active-remote';
import SshModalsHost from './SshModalsHost.vue';
import SshStatusTopbarItem from './SshStatusTopbarItem.vue';

const SettingsSshPage = defineAsyncComponent(() => import('../components/SettingsSshPage.vue'));

export const sshContribution: FactoryContributionDefinition = {
  id: 'ssh',
  provides: ['ssh.hosts'],
  create: ({ pinia, store, native, mobile }) => {
    if (!native || mobile) return;
    const ssh = useSshStore(pinia);
    return {
      status: [{
        id: 'ssh-status',
        component: SshStatusTopbarItem,
        matches: () => !!activeSshWorkspace(store)?.remote,
      }],
      regions: [
        {
          id: 'ssh-modals',
          component: SshModalsHost,
          isModalOpen: () => ssh.available && Boolean(ssh.connectModalOpen || ssh.activeChallenge),
        },
        {
          id: 'settings-page-ssh',
          component: SettingsSshPage,
        },
      ],
      commands: [
        {
          id: 'workbench.ssh-connect',
          resolve: () => ({
            id: 'workbench.ssh-connect',
            category: t('SSH 远程'),
            get label() { return t('连接 SSH 服务器…'); },
            keywords: 'ssh remote server sftp',
            available: !store.busy,
            run: () => ssh.openConnectModal(),
          }),
        },
        {
          id: 'workbench.ssh-terminal',
          resolve: () => ({
            id: 'workbench.ssh-terminal',
            category: t('SSH 远程'),
            get label() { return t('打开远端 SSH 终端'); },
            keywords: 'ssh terminal shell',
            available: !!activeSshWorkspace(store)?.remote,
            run: () => {
              const remote = activeSshWorkspace(store)?.remote;
              if (remote) return ssh.client().openTerminal(remote.hostId, remote.remotePath);
            },
          }),
        },
        {
          id: 'workbench.ssh-reconnect',
          resolve: () => ({
            id: 'workbench.ssh-reconnect',
            category: t('SSH 远程'),
            get label() { return t('重新连接 SSH 服务器'); },
            keywords: 'ssh reconnect',
            available: !!activeSshWorkspace(store)?.remote,
            run: async () => {
              const remote = activeSshWorkspace(store)?.remote;
              if (!remote) return;
              await ssh.reconnect(remote.hostId);
              await store.refresh();
            },
          }),
        },
        {
          id: 'workbench.ssh-disconnect',
          resolve: () => ({
            id: 'workbench.ssh-disconnect',
            category: t('SSH 远程'),
            get label() { return t('断开 SSH 连接'); },
            keywords: 'ssh disconnect',
            available: !!activeSshWorkspace(store)?.remote,
            run: () => {
              const remote = activeSshWorkspace(store)?.remote;
              if (remote) return ssh.disconnect(remote.hostId);
            },
          }),
        },
        {
          id: 'workbench.settings.ssh',
          resolve: ({ openSettings }) => ({
            id: 'workbench.settings.ssh',
            category: t('设置'),
            get label() { return t('SSH 远程设置'); },
            keywords: 'ssh known_hosts server',
            run: () => openSettings('ssh'),
          }),
        },
      ],
    };
  },
  activate: ({ pinia, native, mobile }, moduleCtx) => {
    if (!native || mobile) return;
    const ssh = useSshStore(pinia);
    const lease = isNativeRuntime() ? claimNativeActivation('tano.ssh', () => {
      ssh.disposeListeners();
      ssh.closeConnectModal();
      moduleCtx?.reportFailure(new Error('SSH 原生授权已失效'));
    }) : undefined;
    const unregister = lease && registerWorkspaceOpener(useWorkbenchRuntime(pinia).adapter, 'ssh',
      (path, mode) => lease.invoke(mode === 'mount' ? 'ssh_mount_workspace' : 'ssh_open_workspace', { path }));
    if (lease) {
      ssh.bind(createSshClient(lease.invoke));
      moduleCtx?.waitUntilReady?.(lease.ready);
    }
    moduleCtx?.provide('ssh.hosts', {
      listHosts: () => ssh.savedHosts,
      allHosts: () => ssh.allHosts,
      loadHosts: () => ssh.loadHosts(),
      client: ssh.client(),
    });
    void ssh.initListeners();
    return () => {
      ssh.disposeListeners();
      ssh.closeConnectModal();
      unregister?.();
      ssh.$dispose();
      delete pinia.state.value[ssh.$id];
      return lease?.release();
    };
  },
};
