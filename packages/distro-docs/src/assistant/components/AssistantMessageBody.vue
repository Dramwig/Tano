<script setup lang="ts">
import { computed } from 'vue';
import { ChevronRight, LoaderCircle } from 'lucide-vue-next';
import type { AssistantMessage } from '@tano.page/protocol';
import { uiLocale } from '@tano.page/workbench/i18n/i18n';
import { assistantCopy, formatAssistantText } from '../language';
import { assistantDisplayParts } from '../results';
import AssistantRunSummary from './AssistantRunSummary.vue';
import AssistantToolStep from './activity/AssistantToolStep.vue';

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
        <AssistantToolStep v-else :tool="part.tool" :result="part.result" />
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
.assistant-process-failures { color: var(--danger, #b44235); }
.assistant-process-items { margin: 6px 0 4px 6px; padding: 3px 0 3px 16px; border-left: 1px solid color-mix(in srgb, var(--line) 70%, transparent); animation: assistant-process-in var(--motion-base) var(--ease-standard) both; }
@keyframes assistant-process-in { from { opacity: 0; transform: translateY(-3px); } }
.assistant-process-item + .assistant-process-item { margin-top: 10px; }
/* Consecutive tool calls read as one tight list; prose and questions keep their breathing room. */
.assistant-process-item:has(> .assistant-tool-step) + .assistant-process-item:has(> .assistant-tool-step) { margin-top: 6px; }
.assistant-process-spinner { animation: assistant-process-spin 1.4s linear infinite; flex-shrink: 0; }
@keyframes assistant-process-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .assistant-process-spinner, .assistant-process-items { animation: none; } .assistant-process-chevron { transition: none; } }
</style>
