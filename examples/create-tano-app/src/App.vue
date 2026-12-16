<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { getActivePinia } from 'pinia';
import { WORKBENCH_API_VERSION } from '@tano.page/workbench/distro';
import { acmeComposedDistro } from './distro';
import { bootAcmeWorkbench } from './hello-module';

const modules = ref<string[]>([]);
const resources = ref<string[]>([]);
const pings = ref(0);
let runPing: (() => void) | undefined;

onMounted(async () => {
  const pinia = getActivePinia();
  if (!pinia) return;
  const booted = await bootAcmeWorkbench(pinia);
  modules.value = booted.kernel.inspect().modules.map((m) => `${m.manifest.id} (${m.state})`);
  resources.value = booted.registry.entries('resources').map((r) => r.scheme);
  const cmd = booted.registry.entries('commands').find((c) => c.id === 'acme.ping');
  runPing = () => {
    if (cmd && 'run' in cmd) cmd.run();
    pings.value = booted.getPingCount();
  };
});
</script>

<template>
  <main style="font-family: system-ui, sans-serif; max-width: 680px; margin: 40px auto; padding: 0 20px;">
    <h1>{{ acmeComposedDistro.manifest.product?.name ?? acmeComposedDistro.manifest.name }}</h1>
    <p>
      Workbench API: <code>{{ WORKBENCH_API_VERSION }}</code> · Root view:
      <code>{{ acmeComposedDistro.manifest.rootView }}</code>
    </p>
    <p>Active kernel modules: {{ modules.join(', ') || 'booting...' }}</p>
    <p>Registered resource schemes: {{ resources.join(', ') || 'none' }}</p>
    <button type="button" @click="runPing?.()">Ping module ({{ pings }})</button>
  </main>
</template>
