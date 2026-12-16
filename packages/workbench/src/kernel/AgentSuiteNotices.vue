<script setup lang="ts">
import type { AssistantAgentSuiteEvent } from '@tano.page/protocol';
import { t } from '../i18n/i18n';

defineProps<{ events: AssistantAgentSuiteEvent[]; disabled: boolean }>();
const emit = defineEmits<{ rollback: [hash: string] }>();
</script>

<template>
  <div v-for="(event, index) in events" :key="index" class="agent-suite-notice" role="status">
    <span v-if="event.kind === 'switched'">{{ t('Agent 工具链已切换到 {0}（SHA-256 {1}）', [event.version, event.hash]) }}</span>
    <span v-else-if="event.kind === 'discarded'">{{ t('Agent 工具链 {0} 的切换已取消。{1}', [event.version, event.reason]) }}</span>
    <template v-else>
      <span>{{ t('Agent 工具链 {0} 的首次调用失败。{1}', [event.version, event.error]) }}</span>
      <button v-if="!events.slice(index + 1).some(item => item.kind === 'switched')" type="button"
        class="assistant-text-action" :disabled="disabled" @click="emit('rollback', event.hash)">{{ t('回到上一版本') }}</button>
    </template>
  </div>
</template>

<style scoped>
.agent-suite-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
  color: var(--text-muted, currentColor);
  font-size: 12px;
  overflow-wrap: anywhere;
}
</style>
