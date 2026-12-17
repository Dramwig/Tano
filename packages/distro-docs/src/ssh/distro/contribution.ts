// SPDX-License-Identifier: Apache-2.0
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { defineAsyncComponent } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { FactoryContributionDefinition } from '@tano.page/workbench/shell/contributions/types';
import { sshClient } from '../client';
import { useSshStore } from '../store';
import SshModalsHost from './SshModalsHost.vue';
import SshStatusTopbarItem from './SshStatusTopbarItem.vue';

const SettingsSshPage = defineAsyncComponent(() => import('../components/SettingsSshPage.vue'));

export const sshContribution: FactoryContributionDefinition = {
  id: 'ssh',
  provides: ['ssh.hosts'],
  create: ({ pinia, store, native, mobile }) => {
    if (!native || mobile || !isFeatureEnabled('sshRemoteWorkspace')) return;
    const ssh = useSshStore(pinia);
    return {
      topbarItems: [{
        id: 'ssh-status',
        section: 'trailing',
        component: SshStatusTopbarItem,
        matches: () => store.workspace?.remote?.kind === 'ssh',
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
            available: store.workspace?.remote?.kind === 'ssh',
            run: () => {
              const remote = store.workspace?.remote;
              if (remote) return sshClient.openTerminal(remote.hostId, remote.remotePath);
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
            available: store.workspace?.remote?.kind === 'ssh',
            run: async () => {
              const remote = store.workspace?.remote;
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
            available: store.workspace?.remote?.kind === 'ssh',
            run: () => {
              const remote = store.workspace?.remote;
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
  activate: ({ pinia }, moduleCtx) => {
    const ssh = useSshStore(pinia);
    moduleCtx?.provide('ssh.hosts', {
      listHosts: () => ssh.savedHosts,
      client: sshClient,
    });
    void ssh.initListeners();
    return () => {
      ssh.disposeListeners();
      ssh.closeConnectModal();
    };
  },
};
