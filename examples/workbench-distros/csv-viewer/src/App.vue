<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { getActivePinia } from 'pinia';
import { WORKBENCH_API_VERSION } from '@tano.page/workbench/distro';
import { csvViewerComposedDistro } from './distro';
import { bootCsvViewerWorkbench } from './csv-workbench';
import { parseCsv, type ParsedCsv } from './csv-parser';

const files = ref<string[]>([]);
const csv = ref<ParsedCsv>({ headers: [], rows: [] });

onMounted(async () => {
  const pinia = getActivePinia();
  if (!pinia) return;
  const wb = await bootCsvViewerWorkbench({ pinia });
  const opened = await wb.adapter.open();
  files.value = opened.files.filter((e) => e.kind !== 'directory').map((e) => e.path);
  const snap = await wb.adapter.read('data/metrics.csv');
  csv.value = parseCsv(snap.content);
});
</script>

<template>
  <main style="font-family: system-ui, sans-serif; max-width: 760px; margin: 32px auto; padding: 0 20px;">
    <h1>{{ csvViewerComposedDistro.manifest.product?.name ?? csvViewerComposedDistro.manifest.name }}</h1>
    <p>
      Workbench API <code>{{ WORKBENCH_API_VERSION }}</code> · Modules:
      <code>{{ csvViewerComposedDistro.manifest.modules.map((m) => m.id).join(', ') }}</code>
    </p>
    <p>Workspace files: {{ files.join(', ') }}</p>
    <table v-if="csv.headers.length" border="1" cellpadding="6" style="border-collapse: collapse;">
      <thead>
        <tr>
          <th v-for="h in csv.headers" :key="h">{{ h }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, idx) in csv.rows" :key="idx">
          <td v-for="(cell, cidx) in row" :key="cidx">{{ cell }}</td>
        </tr>
      </tbody>
    </table>
  </main>
</template>
