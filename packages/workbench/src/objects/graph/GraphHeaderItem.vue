<script setup lang="ts">
import { inject } from 'vue';
import { GitFork } from 'lucide-vue-next';
import { GRAPH_TAB_ID } from '../../documents/document-graph';
import { t } from '../../i18n/i18n';
import { useWorkbenchContributions } from '../../shell/contributions/registry';
import { workbenchShellKey } from '../../shell/workbench-context';
import { vUiNode } from '../../ui-tree/vue';

const registry = useWorkbenchContributions();
async function openGraph() {
  const command = registry.get('commands', 'workbench.graph');
  if (command && 'run' in command && command.available !== false) await command.run();
}
const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
</script>

<template>
  <button
    v-ui-node="{ id: 'sidebar:btn:graph', parent: 'sidebar:header', kind: 'item', commandId: 'workbench.graph', label: t('关系图谱'), state: { active: shell.activeId === GRAPH_TAB_ID } }"
    type="button"
    class="icon-button"
    :aria-label="t('打开关系图谱')"
    :data-tooltip="t('关系图谱')"
    :aria-pressed="shell.activeId === GRAPH_TAB_ID"
    :disabled="!shell.workspace"
    @click="openGraph()"
  >
    <GitFork :size="16" :stroke-width="1.6" />
  </button>
</template>
