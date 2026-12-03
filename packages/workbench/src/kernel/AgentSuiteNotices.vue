<script setup lang="ts">
import type { AssistantAgentSuiteEvent } from '@tano/protocol';

defineProps<{ events: AssistantAgentSuiteEvent[]; disabled: boolean }>();
const emit = defineEmits<{ rollback: [hash: string] }>();
</script>

<template>
  <div v-for="(event, index) in events" :key="index" class="agent-suite-notice" role="status">
    <span v-if="event.kind === 'switched'">Agent 工具链已切换到 {{ event.version }}（SHA-256 {{ event.hash }}）</span>
    <span v-else-if="event.kind === 'discarded'">Agent 工具链 {{ event.version }} 的切换已取消。{{ event.reason }}</span>
    <template v-else>
      <span>Agent 工具链 {{ event.version }} 的首次调用失败。{{ event.error }}</span>
      <button v-if="!events.slice(index + 1).some(item => item.kind === 'switched')" type="button"
        class="assistant-text-action" :disabled="disabled" @click="emit('rollback', event.hash)">回到上一版本</button>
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
