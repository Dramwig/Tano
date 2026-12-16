<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { getActivePinia } from 'pinia';
import { WORKBENCH_API_VERSION } from '@tano.page/workbench/distro';
import { boardComposedDistro } from './distro';
import { bootBoardWorkbench } from './board-workbench';
import {
  createAgentRewrittenDashboardPackage,
  type BoardCard,
  type DashboardSummary,
} from './sandbox-packages';

const cards = ref<BoardCard[]>([]);
const summary = ref<DashboardSummary | null>(null);
const autpNodeCount = ref(0);
let addSampleCard: (() => Promise<void>) | undefined;
let applyAgentRewrite: (() => Promise<void>) | undefined;

onMounted(async () => {
  const pinia = getActivePinia();
  if (!pinia) return;
  const wb = await bootBoardWorkbench({ pinia });
  await wb.getKanban().addCard('Design L1 workbench contract', 'done');
  await wb.getKanban().addCard('Verify W7 board distro', 'doing', true);

  async function refresh() {
    cards.value = await wb.getKanban().listCards();
    summary.value = await wb.getDashboard().summarize();
    const tree = await wb.uiTree.inspect({ format: 'json' });
    autpNodeCount.value = 1 + (tree.root?.children?.length ?? 0);
  }

  addSampleCard = async () => {
    await wb.getKanban().addCard(`Task #${cards.value.length + 1}`, 'todo');
    await refresh();
  };

  applyAgentRewrite = async () => {
    await wb.installSandboxedModule(createAgentRewrittenDashboardPackage('0.2.0-agent'));
    await refresh();
  };

  await refresh();
});
</script>

<template>
  <main style="font-family: system-ui, sans-serif; max-width: 760px; margin: 32px auto; padding: 0 20px;">
    <h1>{{ boardComposedDistro.manifest.product?.name ?? boardComposedDistro.manifest.name }}</h1>
    <p>
      Workbench API <code>{{ WORKBENCH_API_VERSION }}</code> · AUTP nodes: <strong>{{ autpNodeCount }}</strong>
    </p>
    <p v-if="summary">
      Dashboard v{{ summary.version }} — Total: {{ summary.total }}, Done: {{ summary.done }} ({{ summary.completionRate }}%)
      <span v-if="summary.blockedCount !== undefined"> · Blocked: {{ summary.blockedCount }} ({{ summary.authoredBy }})</span>
    </p>
    <div style="display: flex; gap: 8px; margin-bottom: 16px;">
      <button type="button" @click="addSampleCard?.()">Add Card</button>
      <button type="button" @click="applyAgentRewrite?.()">Apply Agent Rewrite to Dashboard</button>
    </div>
    <ul>
      <li v-for="card in cards" :key="card.id">[{{ card.column }}] {{ card.title }}</li>
    </ul>
  </main>
</template>
