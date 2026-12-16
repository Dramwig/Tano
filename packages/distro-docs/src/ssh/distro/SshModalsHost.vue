<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { defineAsyncComponent, inject, onBeforeUnmount, onMounted } from 'vue';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { useSshStore } from '../store';

const SshConnectModal = defineAsyncComponent(
  () => import('../components/SshConnectModal.vue'),
);
const SshAuthPromptModal = defineAsyncComponent(
  () => import('../components/SshAuthPromptModal.vue'),
);

const shell = inject(workbenchShellKey);
const ssh = useSshStore();

function onOpenSshConnectEvent(event: Event) {
  const detail = (event as CustomEvent<{ hostId?: string } | undefined>).detail;
  ssh.openConnectModal(detail?.hostId ?? null);
}

function consumePendingSshConnect() {
  if (!ssh.available || shell?.store.isWeb) return;
  let pending = false;
  try {
    pending = sessionStorage.getItem('tano.pendingSshConnect') === '1';
    if (pending) sessionStorage.removeItem('tano.pendingSshConnect');
  } catch {
    return;
  }
  if (pending) ssh.openConnectModal();
}

onMounted(() => {
  void ssh.initListeners();
  window.addEventListener('tano:open-ssh-connect', onOpenSshConnectEvent);
  consumePendingSshConnect();
});

onBeforeUnmount(() => {
  window.removeEventListener('tano:open-ssh-connect', onOpenSshConnectEvent);
});
</script>

<template>
  <SshConnectModal v-if="ssh.available && ssh.connectModalOpen" />
  <SshAuthPromptModal v-if="ssh.available && ssh.activeChallenge" />
</template>
