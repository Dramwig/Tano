<script setup lang="ts">
import { computed } from 'vue';
import { Check, ChevronRight, CircleAlert, LoaderCircle, Square } from 'lucide-vue-next';
import type { AssistantMessage } from '@tano/protocol';
import { uiLocale } from '../../i18n/i18n';
import { assistantCopy, formatAssistantText } from '../language';
import { assistantDisplayParts, assistantToolLabel } from '../results';
import AssistantRunSummary from './AssistantRunSummary.vue';

const props = defineProps<{ message: AssistantMessage }>();
const parts = computed(() => assistantDisplayParts(props.message));
const copy = computed(() => assistantCopy(uiLocale.value).activity);
const toolCount = computed(() => props.message.activity?.filter(item => item.kind === 'tool').length ?? 0);
const failures = computed(() => props.message.toolResults?.filter(result => result.status === 'failed').length ?? 0);
const active = computed(() => props.message.state === 'running' || props.message.state === 'waiting');
const waitingCopy = computed(() => assistantCopy(uiLocale.value).run.waiting);
</script>

<template>
  <details v-if="parts.process.length" class="assistant-process" :open="active">
    <summary>
      <ChevronRight class="assistant-process-chevron" :size="14" />
      <LoaderCircle v-if="message.state === 'running'" class="assistant-process-spinner" :size="13" />
      <span>{{ message.state === 'waiting' ? waitingCopy : active ? copy.working : copy.title }}</span>
      <span v-if="toolCount" class="assistant-process-count">{{ formatAssistantText(copy.calls, [toolCount]) }}</span>
      <span v-if="failures" class="assistant-process-failures">{{ formatAssistantText(copy.failures, [failures]) }}</span>
    </summary>
    <div class="assistant-process-items">
      <div v-for="part in parts.process" :key="part.key" class="assistant-process-item">
        <slot v-if="part.kind === 'text'" name="text" :content="part.content" :id="part.key" />
        <slot v-else-if="part.kind === 'input'" name="input" :input="part.input" />
        <div v-else class="assistant-tool-step" :data-status="part.tool.status" role="status">
          <div class="assistant-tool-step-heading">
            <LoaderCircle v-if="part.tool.status === 'running'" class="assistant-process-spinner" :size="13" />
            <Check v-else-if="part.tool.status === 'succeeded'" :size="13" />
            <CircleAlert v-else-if="part.tool.status === 'failed'" :size="13" />
            <Square v-else :size="12" />
            <span>{{ assistantToolLabel(part.tool.name) }}</span><small>{{ copy[part.tool.status] }}</small>
          </div>
          <p v-if="part.result?.error" class="assistant-tool-step-error">{{ part.result.error }}</p>
        </div>
      </div>
    </div>
  </details>
  <template v-for="part in parts.answer" :key="part.key">
    <slot v-if="part.kind === 'text'" name="text" :content="part.content" :id="part.key" />
    <slot v-else-if="part.kind === 'input'" name="input" :input="part.input" />
  </template>
  <AssistantRunSummary :message="message" />
</template>

<style scoped>
.assistant-process { margin: 2px 0 10px; color: var(--muted); font-size: 12px; }
/* The summary is a quiet pill: no chrome at rest, a soft fill on hover so it reads as clickable. */
.assistant-process > summary { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; max-width: 100%; margin-left: -8px; padding: 4px 10px 4px 8px; border-radius: 8px; cursor: pointer; list-style: none; line-height: 18px; transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard); }
.assistant-process > summary::-webkit-details-marker { display: none; }
.assistant-process > summary:hover { background: var(--surface); color: var(--text-secondary); }
.assistant-process > summary:focus-visible { outline: 2px solid var(--green); outline-offset: 1px; }
.assistant-process-chevron { flex-shrink: 0; opacity: 0.8; transition: transform var(--motion-base) var(--ease-spring-smooth, var(--ease-standard)); }
.assistant-process[open] .assistant-process-chevron { transform: rotate(90deg); }
.assistant-process-count, .assistant-process-failures { font-variant-numeric: tabular-nums; }
.assistant-process-count { opacity: 0.85; }
.assistant-process-count::before, .assistant-process-failures::before { content: '·'; margin-right: 6px; color: var(--muted); opacity: 0.7; }
.assistant-process-failures, .assistant-tool-step[data-status="failed"] { color: var(--danger, #b44235); }
.assistant-process-items { margin: 6px 0 4px 6px; padding: 2px 0 2px 16px; border-left: 1px solid color-mix(in srgb, var(--line) 70%, transparent); animation: assistant-process-in var(--motion-base) var(--ease-standard) both; }
@keyframes assistant-process-in { from { opacity: 0; transform: translateY(-3px); } }
.assistant-process-item + .assistant-process-item { margin-top: 10px; }
.assistant-tool-step-heading { display: flex; align-items: center; gap: 8px; min-width: 0; line-height: 18px; }
.assistant-tool-step-heading > span { min-width: 0; overflow: hidden; color: var(--text-secondary); text-overflow: ellipsis; white-space: nowrap; }
.assistant-tool-step-heading > svg { flex-shrink: 0; }
.assistant-tool-step[data-status="succeeded"] .assistant-tool-step-heading > svg { color: var(--muted); }
.assistant-tool-step[data-status="failed"] .assistant-tool-step-heading > span { color: inherit; }
.assistant-tool-step-heading small { margin-left: auto; flex-shrink: 0; font-size: 11px; }
.assistant-tool-step-error { margin: 4px 0 0 21px; overflow-wrap: anywhere; }
.assistant-process-spinner { animation: assistant-process-spin 1.4s linear infinite; flex-shrink: 0; }
@keyframes assistant-process-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .assistant-process-spinner, .assistant-process-items { animation: none; } .assistant-process-chevron { transition: none; } }
</style>
