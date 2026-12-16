<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Check, ChevronDown, GitMerge } from 'lucide-vue-next';
import {
  buildConflictSegments,
  resolveConflictSegments,
  type ConflictChoice,
  type ConflictHunkSegment,
  type ConflictSegment,
} from '@tano.page/markdown';
import { t } from '@tano.page/workbench/i18n/i18n';

const props = withDefaults(
  defineProps<{
    base: string;
    ours: string;
    theirs: string;
    copyPath: string;
    saving?: boolean;
  }>(),
  { saving: false },
);

const emit = defineEmits<{
  apply: [mergedContent: string];
}>();

const CONTEXT_EDGE_LINES = 3;

const parsed = computed(() => buildConflictSegments(props.base, props.ours, props.theirs));
const segments = computed(() => parsed.value.segments);
const conflictHunks = computed<ConflictHunkSegment[]>(() =>
  segments.value.filter((seg): seg is ConflictHunkSegment => seg.kind === 'conflict'),
);
const totalConflicts = computed(() => conflictHunks.value.length);

const choices = ref<Record<string, ConflictChoice>>({});
const expandedContexts = ref<Record<number, boolean>>({});

watch(
  () => [props.base, props.ours, props.theirs],
  () => {
    choices.value = {};
    expandedContexts.value = {};
  },
);

const resolvedCount = computed(
  () => conflictHunks.value.filter((hunk) => Boolean(choices.value[hunk.id])).length,
);
const allResolved = computed(() => resolvedCount.value === totalConflicts.value);

function selectHunk(id: string, choice: ConflictChoice) {
  choices.value = { ...choices.value, [id]: choice };
}

function selectAll(choice: ConflictChoice) {
  const next: Record<string, ConflictChoice> = {};
  for (const hunk of conflictHunks.value) next[hunk.id] = choice;
  choices.value = next;
}

function applyMerge() {
  if (!allResolved.value || props.saving) return;
  const merged = resolveConflictSegments(segments.value, choices.value);
  emit('apply', merged);
}

function stripNewline(line: string) {
  return line.replace(/\r?\n$/, '');
}

function hunkNumber(segment: ConflictSegment) {
  if (segment.kind !== 'conflict') return 0;
  return conflictHunks.value.findIndex((item) => item.id === segment.id) + 1;
}

function choiceLabel(choice?: ConflictChoice) {
  if (choice === 'ours') return t('已选：采用当前');
  if (choice === 'theirs') return t('已选：采用外部');
  if (choice === 'both') return t('已选：保留双方');
  return t('待选择');
}

function splitContextLines(index: number, lines: string[]) {
  if (expandedContexts.value[index] || lines.length <= CONTEXT_EDGE_LINES * 2 + 2) {
    return { head: lines, hiddenCount: 0, tail: [] as string[] };
  }
  return {
    head: lines.slice(0, CONTEXT_EDGE_LINES),
    hiddenCount: lines.length - CONTEXT_EDGE_LINES * 2,
    tail: lines.slice(-CONTEXT_EDGE_LINES),
  };
}
</script>

<template>
  <section class="conflict-merge-view" :aria-label="t('冲突合并视图')">
    <header class="conflict-merge-toolbar">
      <div class="conflict-merge-summary">
        <GitMerge :size="16" aria-hidden="true" />
        <strong>{{
          totalConflicts > 0
            ? t('已解决 {0} / {1} 处冲突', [resolvedCount, totalConflicts])
            : t('无重叠冲突，可直接保存合并结果')
        }}</strong>
      </div>
      <div class="conflict-merge-bulk">
        <button
          v-if="totalConflicts > 0"
          type="button"
          class="conflict-merge-btn"
          :disabled="saving"
          @click="selectAll('ours')"
        >
          {{ t('全部采用当前') }}
        </button>
        <button
          v-if="totalConflicts > 0"
          type="button"
          class="conflict-merge-btn"
          :disabled="saving"
          @click="selectAll('theirs')"
        >
          {{ t('全部采用外部') }}
        </button>
        <button
          v-if="totalConflicts > 0"
          type="button"
          class="conflict-merge-btn"
          :disabled="saving"
          @click="selectAll('both')"
        >
          {{ t('全部保留双方') }}
        </button>
        <button
          type="button"
          class="conflict-merge-apply"
          :disabled="!allResolved || saving"
          @click="applyMerge"
        >
          <Check :size="14" aria-hidden="true" />
          <span>{{ saving ? t('正在保存…') : t('完成合并并保存') }}</span>
        </button>
      </div>
    </header>

    <div class="conflict-merge-body">
      <template v-for="(segment, index) in segments" :key="segment.kind === 'conflict' ? segment.id : `ctx-${index}`">
        <div v-if="segment.kind === 'context'" class="conflict-context-block">
          <div
            v-for="(line, lineIndex) in splitContextLines(index, segment.lines).head"
            :key="`h-${lineIndex}`"
            class="conflict-code-line context"
          >
            <span class="conflict-gutter" aria-hidden="true">·</span>
            <code>{{ stripNewline(line) || ' ' }}</code>
          </div>
          <button
            v-if="splitContextLines(index, segment.lines).hiddenCount > 0"
            type="button"
            class="conflict-expand-context"
            @click="expandedContexts = { ...expandedContexts, [index]: true }"
          >
            <ChevronDown :size="13" aria-hidden="true" />
            <span>{{ t('展开其余 {0} 行未冲突内容', [splitContextLines(index, segment.lines).hiddenCount]) }}</span>
          </button>
          <div
            v-for="(line, lineIndex) in splitContextLines(index, segment.lines).tail"
            :key="`t-${lineIndex}`"
            class="conflict-code-line context"
          >
            <span class="conflict-gutter" aria-hidden="true">·</span>
            <code>{{ stripNewline(line) || ' ' }}</code>
          </div>
        </div>

        <article
          v-else
          class="conflict-hunk-card"
          :class="{ resolved: Boolean(choices[segment.id]) }"
          :data-conflict-id="segment.id"
        >
          <div class="conflict-hunk-header">
            <div class="conflict-hunk-meta">
              <span class="conflict-hunk-title">{{ t('冲突 #{0}', [hunkNumber(segment)]) }}</span>
              <span class="conflict-hunk-status" :class="{ chosen: Boolean(choices[segment.id]) }">
                {{ choiceLabel(choices[segment.id]) }}
              </span>
            </div>
            <div class="conflict-hunk-actions" role="group" :aria-label="t('冲突 #{0} 解决方案', [hunkNumber(segment)])">
              <button
                type="button"
                class="conflict-choice-btn ours"
                :class="{ active: choices[segment.id] === 'ours' }"
                :aria-pressed="choices[segment.id] === 'ours'"
                :disabled="saving"
                @click="selectHunk(segment.id, 'ours')"
              >
                {{ t('采用当前') }}
              </button>
              <button
                type="button"
                class="conflict-choice-btn theirs"
                :class="{ active: choices[segment.id] === 'theirs' }"
                :aria-pressed="choices[segment.id] === 'theirs'"
                :disabled="saving"
                @click="selectHunk(segment.id, 'theirs')"
              >
                {{ t('采用外部') }}
              </button>
              <button
                type="button"
                class="conflict-choice-btn both"
                :class="{ active: choices[segment.id] === 'both' }"
                :aria-pressed="choices[segment.id] === 'both'"
                :disabled="saving"
                @click="selectHunk(segment.id, 'both')"
              >
                {{ t('保留双方') }}
              </button>
            </div>
          </div>

          <div
            class="conflict-side conflict-side-ours"
            :class="{
              selected: choices[segment.id] === 'ours' || choices[segment.id] === 'both',
              discarded: choices[segment.id] === 'theirs',
            }"
          >
            <div class="conflict-side-label">{{ t('<<<<<<< 当前内容（我的修改）') }}</div>
            <div v-if="!segment.ours.length" class="conflict-empty-side">{{ t('（此侧已删除该段内容）') }}</div>
            <div
              v-for="(line, lineIndex) in segment.ours"
              :key="`o-${lineIndex}`"
              class="conflict-code-line ours"
            >
              <span class="conflict-gutter" aria-hidden="true">+</span>
              <code>{{ stripNewline(line) || ' ' }}</code>
            </div>
          </div>

          <div class="conflict-side-divider" aria-hidden="true">=======</div>

          <div
            class="conflict-side conflict-side-theirs"
            :class="{
              selected: choices[segment.id] === 'theirs' || choices[segment.id] === 'both',
              discarded: choices[segment.id] === 'ours',
            }"
          >
            <div class="conflict-side-label">{{ t('>>>>>>> 外部内容（磁盘版本）') }}</div>
            <div v-if="!segment.theirs.length" class="conflict-empty-side">{{ t('（此侧已删除该段内容）') }}</div>
            <div
              v-for="(line, lineIndex) in segment.theirs"
              :key="`r-${lineIndex}`"
              class="conflict-code-line theirs"
            >
              <span class="conflict-gutter" aria-hidden="true">~</span>
              <code>{{ stripNewline(line) || ' ' }}</code>
            </div>
          </div>
        </article>
      </template>
    </div>

    <footer class="conflict-merge-footer">
      <span>{{ t('原始草稿副本保存在 {0}，合并保存后仍会保留该备份。', [copyPath]) }}</span>
    </footer>
  </section>
</template>

<style scoped>
.conflict-merge-view {
  max-width: min(920px, 100%);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  color: var(--text);
}
.conflict-merge-toolbar {
  position: sticky;
  top: 0;
  z-index: 6;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--line-strong, var(--line));
  border-radius: var(--radius-card, 10px);
  background: var(--paper);
  box-shadow: 0 2px 10px rgb(0 0 0 / 5%);
}
.conflict-merge-summary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.conflict-merge-summary strong {
  font-weight: 500;
}
.conflict-merge-bulk {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.conflict-merge-btn {
  padding: 5px 10px;
  border: 1px solid var(--control-border, var(--line));
  border-radius: var(--radius-control, 6px);
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
}
.conflict-merge-btn:hover:not(:disabled) {
  background: var(--hover);
}
.conflict-merge-apply {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  border-radius: var(--radius-control, 6px);
  background: var(--green-fill, var(--green));
  color: var(--on-accent, #ffffff);
  font-size: 12px;
  font-weight: 500;
}
.conflict-merge-apply:hover:not(:disabled) {
  background: var(--green-fill-hover, var(--green-hover));
}
.conflict-merge-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-card, 10px);
  background: var(--paper);
  overflow: hidden;
  padding: 10px 0;
}
.conflict-context-block {
  display: flex;
  flex-direction: column;
}
.conflict-code-line {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr);
  padding: 1px 12px;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.conflict-code-line.context {
  color: var(--text-secondary);
}
.conflict-gutter {
  user-select: none;
  color: var(--muted);
  text-align: center;
}
.conflict-expand-context {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 5px 12px;
  margin: 4px 0;
  border-top: 1px dashed var(--line);
  border-bottom: 1px dashed var(--line);
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 12px;
}
.conflict-expand-context:hover {
  background: var(--hover);
  color: var(--text);
}
.conflict-hunk-card {
  margin: 4px 12px;
  border: 1px solid var(--warning-border, var(--line));
  border-radius: 8px;
  overflow: hidden;
  background: var(--paper);
}
.conflict-hunk-card.resolved {
  border-color: color-mix(in srgb, var(--brand-green, #1f7a52) 45%, var(--line));
}
.conflict-hunk-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  background: var(--surface);
  border-bottom: 1px solid var(--line);
}
.conflict-hunk-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.conflict-hunk-title {
  font-weight: 600;
  color: var(--text);
}
.conflict-hunk-status {
  color: var(--warning);
}
.conflict-hunk-status.chosen {
  color: var(--brand-green, var(--green));
}
.conflict-hunk-actions {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 5px;
}
.conflict-choice-btn {
  padding: 3px 9px;
  border: 1px solid var(--control-border, var(--line));
  border-radius: 5px;
  background: var(--paper);
  color: var(--text-secondary);
  font-size: 12px;
}
.conflict-choice-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}
.conflict-choice-btn.active {
  border-color: var(--green);
  background: var(--green-fill, var(--green));
  color: var(--on-accent, #ffffff);
  font-weight: 500;
}
.conflict-side {
  transition: opacity var(--motion-quick, 140ms) var(--ease-standard, ease);
}
.conflict-side.discarded {
  opacity: 0.42;
}
.conflict-side.discarded code {
  text-decoration: line-through;
}
.conflict-side-label {
  padding: 3px 12px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
  user-select: none;
}
.conflict-side-ours .conflict-side-label {
  background: color-mix(in srgb, var(--brand-green, #1f7a52) 15%, var(--paper));
  color: var(--brand-green, #1f7a52);
}
.conflict-side-ours .conflict-code-line.ours {
  background: color-mix(in srgb, var(--brand-green, #1f7a52) 8%, var(--paper));
}
.conflict-side-theirs .conflict-side-label {
  background: color-mix(in srgb, var(--suggestion-color, #2683e8) 15%, var(--paper));
  color: var(--suggestion-color, #2683e8);
}
.conflict-side-theirs .conflict-code-line.theirs {
  background: color-mix(in srgb, var(--suggestion-color, #2683e8) 8%, var(--paper));
}
.conflict-side-divider {
  padding: 1px 12px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--muted);
  background: var(--surface);
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
  user-select: none;
}
.conflict-empty-side {
  padding: 5px 12px 6px 36px;
  font-size: 12px;
  font-style: italic;
  color: var(--muted);
}
.conflict-merge-footer {
  font-size: 12px;
  color: var(--muted);
  padding: 0 4px;
}
</style>
