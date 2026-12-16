<script setup lang="ts">
import { computed } from 'vue';
import { CircleAlert, CirclePause, CircleStop } from 'lucide-vue-next';
import type { AssistantMessage } from '@tano.page/protocol';
import { assistantCopy, formatAssistantText } from '../language';
import { uiLocale } from '@tano.page/workbench/i18n/i18n';

const props = defineProps<{ message: AssistantMessage }>();
const copy = computed(() => assistantCopy(uiLocale.value).run);
const reason = computed(() => props.message.termination?.reason ?? (props.message.state === 'cancelled' ? 'cancelled' : props.message.state === 'interrupted' ? 'interrupted' : 'error'));
const icon = computed(() => props.message.state === 'cancelled' ? CircleStop : props.message.state === 'interrupted' ? CirclePause : CircleAlert);
const receipts = computed(() => [
  [copy.value.succeeded, props.message.toolResults?.filter(result => result.status === 'succeeded').length ?? 0],
  [copy.value.failed, props.message.toolResults?.filter(result => result.status === 'failed').length ?? 0],
  [copy.value.interrupted, props.message.activity?.filter(item => item.kind === 'tool' && item.status === 'interrupted').length ?? 0],
] as const);
</script>

<template>
  <div v-if="message.state && ['failed', 'cancelled', 'interrupted'].includes(message.state)" class="assistant-run-summary" :data-tone="message.state === 'failed' ? 'danger' : undefined" role="status">
    <div class="assistant-run-heading"><component :is="icon" :size="15" aria-hidden="true" /><strong>{{ copy.reasons[reason] }}</strong></div>
    <!-- The concrete error (when known) replaces the generic explanation so the card never repeats itself. -->
    <p class="assistant-run-detail">{{ message.error ?? copy.incomplete }}</p>
    <p v-if="receipts.some(([, count]) => count > 0)" class="assistant-run-receipts"><span v-for="[label, count] in receipts.filter(([, count]) => count > 0)" :key="label">{{ formatAssistantText(label, [count]) }}</span></p>
  </div>
</template>

<style scoped>
.assistant-run-summary { --run-indent: 23px; margin: 14px 0 2px; padding: 11px 14px 12px; border-radius: 14px; background: color-mix(in srgb, var(--surface) 88%, var(--paper)); color: var(--text-secondary); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.assistant-run-heading { display: flex; align-items: center; gap: 8px; color: var(--text); font-size: 13px; line-height: 20px; }
.assistant-run-heading strong { font-weight: 500; }
.assistant-run-heading svg { flex-shrink: 0; color: var(--muted); }
.assistant-run-summary[data-tone='danger'] .assistant-run-heading svg { color: var(--danger); }
.assistant-run-detail { margin: 2px 0 0 var(--run-indent); }
.assistant-run-summary[data-tone='danger'] .assistant-run-detail { color: color-mix(in srgb, var(--danger) 80%, var(--text-secondary)); }
.assistant-run-receipts { display: flex; flex-wrap: wrap; margin: 2px 0 0 var(--run-indent); color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.assistant-run-receipts > span + span::before { content: '·'; margin: 0 6px; opacity: 0.7; }
</style>
