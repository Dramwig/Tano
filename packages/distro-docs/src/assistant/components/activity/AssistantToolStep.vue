<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { Check, ChevronRight, CircleAlert, CircleSlash, Copy, LoaderCircle } from 'lucide-vue-next';
import type { AssistantActivity, AssistantToolResult } from '@tano.page/protocol';
import { t, uiLocale } from '@tano.page/workbench/i18n/i18n';
import { assistantCopy } from '../../language';
import { assistantToolLabel } from '../../results';
import { assistantToolIcon, assistantToolInputText, assistantToolOutputText, assistantToolTarget } from './tool-detail';

const props = defineProps<{ tool: Extract<AssistantActivity, { kind: 'tool' }>; result?: AssistantToolResult }>();

const status = computed(() => props.tool.status);
const statusText = computed(() => assistantCopy(uiLocale.value).activity[status.value]);
const label = computed(() => assistantToolLabel(props.tool.name));
const icon = computed(() => assistantToolIcon(props.tool.name));
const target = computed(() => assistantToolTarget(props.tool.input));
const input = computed(() => assistantToolInputText(props.tool.input));
const output = computed(() => assistantToolOutputText(props.tool.output));
const expandable = computed(() => !!(input.value.text || output.value));
const open = ref(false);
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

async function copyDetail() {
  const text = [input.value.command ? `$ ${input.value.text}` : input.value.text, output.value].filter(Boolean).join('\n\n');
  try { await navigator.clipboard.writeText(text); } catch { return; }
  copied.value = true;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copied.value = false; }, 1400);
}
onBeforeUnmount(() => clearTimeout(copiedTimer));
</script>

<template>
  <div class="assistant-tool-step" :data-status="status" :data-open="open || undefined" role="status">
    <!-- Steps without recorded detail (older sessions) stay plain rows rather than dimmed disabled buttons. -->
    <component
      :is="expandable ? 'button' : 'div'" :type="expandable ? 'button' : undefined" class="assistant-tool-step-row"
      :data-static="expandable ? undefined : ''" :aria-expanded="expandable ? open : undefined"
      :title="statusText" @click="expandable && (open = !open)"
    >
      <span class="assistant-tool-step-icon" aria-hidden="true">
        <LoaderCircle v-if="status === 'running'" class="assistant-tool-step-spinner" :size="14" />
        <CircleAlert v-else-if="status === 'failed'" :size="14" />
        <CircleSlash v-else-if="status === 'interrupted'" :size="14" />
        <component :is="icon" v-else :size="14" />
      </span>
      <span class="assistant-tool-step-label">{{ label }}</span>
      <span v-if="target" class="assistant-tool-step-target">{{ target }}</span>
      <span class="assistant-tool-step-status">{{ statusText }}</span>
      <ChevronRight v-if="expandable" class="assistant-tool-step-chevron" :size="13" aria-hidden="true" />
    </component>
    <p v-if="result?.error" class="assistant-tool-step-error">{{ result.error }}</p>
    <div v-if="open && expandable" class="assistant-tool-step-detail">
      <button type="button" class="assistant-tool-step-copy" :aria-label="t('复制')" :data-tooltip="copied ? t('已复制') : t('复制')" @click="copyDetail">
        <Check v-if="copied" :size="13" /><Copy v-else :size="13" />
      </button>
      <pre v-if="input.text" class="assistant-tool-step-input" :aria-label="t('输入')" :data-command="input.command || undefined">{{ input.text }}</pre>
      <pre v-if="output" class="assistant-tool-step-output" :aria-label="t('输出')">{{ output }}</pre>
      <p v-else-if="status === 'running'" class="assistant-tool-step-pending"><LoaderCircle class="assistant-tool-step-spinner" :size="12" /></p>
    </div>
  </div>
</template>

<style scoped>
.assistant-tool-step { min-width: 0; }
.assistant-tool-step-row {
  display: flex; align-items: center; gap: 8px; width: calc(100% + 6px); min-width: 0; margin: -3px 0 -3px -6px; padding: 3px 6px;
  border: 0; border-radius: 6px; background: transparent; color: var(--text-secondary); font: inherit; line-height: 18px; text-align: left;
  cursor: pointer; transition: background-color var(--motion-quick) var(--ease-standard), color var(--motion-quick) var(--ease-standard);
}
.assistant-tool-step-row[data-static] { cursor: default; }
.assistant-tool-step-row:not([data-static]):hover, .assistant-tool-step[data-open] .assistant-tool-step-row { background: var(--hover); color: var(--text); }
.assistant-tool-step-row:focus-visible { outline: 2px solid var(--green); outline-offset: -2px; }

/* Status lives in the glyph: category icon at rest, spinner while running, alert on failure. */
.assistant-tool-step-icon { display: inline-grid; place-items: center; flex-shrink: 0; width: 16px; height: 16px; color: var(--muted); }
.assistant-tool-step[data-status="succeeded"] .assistant-tool-step-icon > svg { animation: assistant-tool-settle var(--motion-base) var(--ease-standard) both; }
.assistant-tool-step[data-status="running"] .assistant-tool-step-icon { color: var(--text); }
.assistant-tool-step[data-status="failed"] .assistant-tool-step-icon,
.assistant-tool-step[data-status="failed"] .assistant-tool-step-row { color: var(--danger, #ab3e35); }
.assistant-tool-step[data-status="interrupted"] .assistant-tool-step-row { opacity: 0.55; }

.assistant-tool-step-label { flex-shrink: 0; max-width: 70%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.assistant-tool-step-target { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
.assistant-tool-step:not([data-status="running"]) .assistant-tool-step-row:not([data-static]):hover .assistant-tool-step-target,
.assistant-tool-step:not([data-status="running"])[data-open] .assistant-tool-step-target,
.assistant-tool-step[data-status="failed"] .assistant-tool-step-target { color: inherit; }
/* Running label sweeps a soft highlight across the text instead of saying "running". */
.assistant-tool-step[data-status="running"] .assistant-tool-step-label,
.assistant-tool-step[data-status="running"] .assistant-tool-step-target {
  background: linear-gradient(90deg, var(--muted) 0%, var(--muted) 35%, var(--text) 50%, var(--muted) 65%, var(--muted) 100%) 0 0 / 250% 100%;
  -webkit-background-clip: text; background-clip: text; color: transparent;
  animation: assistant-tool-shimmer 1.8s linear infinite;
}
.assistant-tool-step-status {
  position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
.assistant-tool-step-chevron {
  flex-shrink: 0; margin-left: auto; opacity: 0; color: var(--muted);
  transition: opacity var(--motion-quick) var(--ease-standard), transform var(--motion-base) var(--ease-standard);
}
.assistant-tool-step-row:hover .assistant-tool-step-chevron, .assistant-tool-step-row:focus-visible .assistant-tool-step-chevron,
.assistant-tool-step[data-open] .assistant-tool-step-chevron { opacity: 1; }
.assistant-tool-step[data-open] .assistant-tool-step-chevron { transform: rotate(90deg); }

.assistant-tool-step-error { margin: 4px 0 0 24px; color: var(--danger, #ab3e35); overflow-wrap: anywhere; }

.assistant-tool-step-detail {
  position: relative; margin: 6px 0 2px -6px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface);
  color: var(--text-secondary); animation: assistant-tool-detail-in var(--motion-base) var(--ease-standard) both;
}
.assistant-tool-step-detail pre {
  max-height: 240px; margin: 0; padding: 7px 34px 7px 10px; overflow: auto; font: 10.5px/1.4 var(--font-mono);
  white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 2;
}
.assistant-tool-step-input { color: var(--text); }
.assistant-tool-step-input[data-command]::before { content: '$ '; color: var(--muted); }
.assistant-tool-step-input + .assistant-tool-step-output { border-top: 1px solid var(--line); }
.assistant-tool-step-output { color: var(--text-secondary); }
.assistant-tool-step-pending { display: flex; margin: 0; padding: 8px 12px; border-top: 1px solid var(--line); color: var(--muted); }
.assistant-tool-step-copy {
  position: absolute; top: 5px; right: 5px; z-index: 1; display: inline-grid; place-items: center; width: 24px; height: 24px;
  border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer; opacity: 0;
  transition: opacity var(--motion-quick) var(--ease-standard), background-color var(--motion-quick) var(--ease-standard);
}
.assistant-tool-step-detail:hover .assistant-tool-step-copy, .assistant-tool-step-copy:focus-visible { opacity: 1; }
.assistant-tool-step-copy:hover { background: var(--hover); color: var(--text); }

.assistant-tool-step-spinner { animation: assistant-tool-spin 1.1s linear infinite; }
@keyframes assistant-tool-spin { to { transform: rotate(360deg); } }
@keyframes assistant-tool-shimmer { from { background-position: 100% 0; } to { background-position: -50% 0; } }
@keyframes assistant-tool-settle { from { opacity: 0; transform: scale(0.6); } }
@keyframes assistant-tool-detail-in { from { opacity: 0; transform: translateY(-3px); } }
@media (prefers-reduced-motion: reduce) {
  .assistant-tool-step-spinner, .assistant-tool-step-detail, .assistant-tool-step-icon > svg { animation: none !important; }
  .assistant-tool-step[data-status="running"] .assistant-tool-step-label,
  .assistant-tool-step[data-status="running"] .assistant-tool-step-target { animation: none; background: none; color: var(--text); }
}
</style>
