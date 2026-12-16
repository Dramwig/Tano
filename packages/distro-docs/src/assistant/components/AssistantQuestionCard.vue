<script setup lang="ts">
import { ArrowRight, ArrowUp, ChevronLeft, LoaderCircle } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import { computed, nextTick, ref, watch } from 'vue';
import type { AssistantUserInput } from '@tano.page/protocol';
import { useAssistantStore } from '../store';
const props = defineProps<{ request: AssistantUserInput }>();
const assistant = useAssistantStore();
const pending = computed(() => assistant.pendingUserInput?.request.id === props.request.id ? assistant.pendingUserInput : null);
const question = computed(() => pending.value ? props.request.questions[pending.value.step]! : null);
const isLastStep = computed(() => !!pending.value && pending.value.step === props.request.questions.length - 1);
const input = ref<HTMLTextAreaElement>();
const body = ref<HTMLDivElement>();
const customAnswer = ref('');
const customSelected = ref(true);
function resizeInput() {
  if (!input.value) return;
  input.value.style.height = 'auto';
  input.value.style.height = `${Math.min(input.value.scrollHeight, 96)}px`;
}
function selectOption(option: string) {
  if (!pending.value) return;
  customSelected.value = false;
  pending.value.values[pending.value.step] = option;
}
function selectCustom() {
  if (!pending.value) return;
  customSelected.value = true;
  pending.value.values[pending.value.step] = customAnswer.value;
}
function updateCustom() {
  selectCustom();
  resizeInput();
}
function focusCustom() {
  if (pending.value?.submitting) return;
  selectCustom();
  input.value?.focus();
}
function advance(skip = false) {
  const state = pending.value;
  if (!state || state.submitting) return;
  if (skip) state.values[state.step] = '';
  if (state.step < props.request.questions.length - 1) state.step++;
  else void assistant.submitUserInput(props.request.id);
}
watch(() => pending.value?.step, () => {
  const value = pending.value?.values[pending.value.step] ?? '';
  customSelected.value = !question.value?.options?.includes(value);
  customAnswer.value = customSelected.value ? value : '';
  void nextTick(() => {
    if (body.value) body.value.scrollTop = 0;
    resizeInput();
    if (document.activeElement?.closest('.assistant-composer')) return;
    const target = customSelected.value ? input.value : body.value?.querySelector<HTMLInputElement>('input:checked');
    target?.focus({ preventScroll: true });
  });
}, { immediate: true });
</script>

<template>
  <form v-if="pending && question" class="assistant-question-card" :aria-label="t('回答助手问题')" @submit.prevent="advance()">
    <div class="assistant-question-heading">
      <label :for="`answer-${request.id}`">{{ question.question }}</label>
      <span
        v-if="request.questions.length > 1"
        class="assistant-question-number"
        :title="t('第 {0} 题，共 {1} 题', [pending.step + 1, request.questions.length])"
        :aria-label="t('第 {0} 题，共 {1} 题', [pending.step + 1, request.questions.length])"
      >{{ pending.step + 1 }} / {{ request.questions.length }}</span>
    </div>
    <div ref="body" class="assistant-question-body panel-scrollbar">
      <div v-if="question.options?.length" class="assistant-question-options" role="radiogroup" :aria-label="question.question">
        <label
          v-for="option in question.options"
          :key="option"
          class="assistant-question-option"
          :class="{ 'is-selected': !customSelected && pending.values[pending.step] === option }"
        >
          <span class="assistant-question-radio-wrap">
            <input
              type="radio"
              :name="request.id"
              :value="option"
              :checked="!customSelected && pending.values[pending.step] === option"
              :disabled="pending.submitting"
              @change="selectOption(option)"
            />
            <span class="assistant-question-radio" aria-hidden="true" />
          </span>
          <span>{{ option }}</span>
        </label>
      </div>
      <div
        class="assistant-question-custom"
        :class="{ 'is-selected': customSelected }"
        @click="focusCustom"
      >
        <span class="assistant-question-radio-wrap">
          <input
            type="radio"
            :name="request.id"
            :aria-label="t('自定义回答')"
            :checked="customSelected"
            :disabled="pending.submitting"
            @click.stop
            @change="focusCustom"
          />
          <span class="assistant-question-radio" aria-hidden="true" />
        </span>
        <textarea
          :id="`answer-${request.id}`"
          ref="input"
          v-model="customAnswer"
          :disabled="pending.submitting"
          :placeholder="t('或者，请描述你的要求……')"
          maxlength="4000"
          rows="1"
          @focus="selectCustom()"
          @input="updateCustom()"
          @keydown.ctrl.enter.prevent="advance()"
          @keydown.meta.enter.prevent="advance()"
        />
      </div>
    </div>
    <div class="assistant-question-actions">
      <button
        v-if="pending.step > 0"
        type="button"
        class="assistant-question-prev"
        :disabled="pending.submitting"
        @click="pending.step--"
      >
        <ChevronLeft :size="13" aria-hidden="true" />
        <span>{{ t('上一题') }}</span>
      </button>
      <button
        type="button"
        class="assistant-question-skip"
        :disabled="pending.submitting"
        @click="advance(true)"
      >{{ t('跳过') }}</button>
      <button
        class="assistant-question-send"
        :aria-label="isLastStep ? t('提交回答') : t('下一题')"
        :disabled="pending.submitting"
      >
        <LoaderCircle v-if="pending.submitting" :size="12" class="spinning" aria-hidden="true" />
        <span>{{ pending.submitting ? t('正在提交') : isLastStep ? t('发送') : t('下一题') }}</span>
        <ArrowUp v-if="!pending.submitting && isLastStep" :size="13" :stroke-width="2.25" aria-hidden="true" />
        <ArrowRight v-else-if="!pending.submitting" :size="13" :stroke-width="2" aria-hidden="true" />
      </button>
    </div>
  </form>
  <div v-else-if="request.status === 'answered'" class="assistant-user-answers" role="group" :aria-label="t('你的回答')">
    <div v-for="(item, index) in request.questions" :key="item.id">
      <p>{{ item.question }}</p>
      <div>{{ request.answers?.[index]?.answer ?? t('（已跳过）') }}</div>
    </div>
  </div>
  <p v-else class="assistant-question-cancelled">{{ request.status === 'pending' ? t('正在准备问题…') : t('这组问题已停止，未提交回答。') }}</p>
</template>

<style scoped>
@layer components {
.assistant-question-card {
  --assistant-question-bg: var(--paper);
  --assistant-question-line: color-mix(in srgb, var(--line) 70%, var(--paper));
  display: flex;
  flex-direction: column;
  min-height: 0;
  margin: 0;
  padding: 11px 8px 8px;
  border: 1px solid var(--assistant-question-line);
  border-radius: calc(var(--assistant-dock-radius, calc(var(--radius-card, 10px) + 12px)) - 4px);
  background: var(--assistant-question-bg);
  box-shadow: 0 2px 6px -2px rgb(0 0 0 / 6%);
  transition:
    border-color var(--motion-base) var(--ease-standard),
    box-shadow var(--motion-base) var(--ease-standard);
}

.assistant-question-card:focus-within {
  border-color: color-mix(in srgb, var(--line) 100%, var(--paper));
  box-shadow: 0 4px 14px -6px rgb(0 0 0 / 10%);
}

.assistant-question-heading {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 8px;
  margin-bottom: 6px;
  font-size: 12.5px;
  line-height: 18px;
}

.assistant-question-heading label {
  flex: 1;
  min-width: 0;
  color: var(--text);
  font-weight: 500;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.assistant-question-number {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  height: 17px;
  padding: 0 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text) 7%, transparent);
  color: var(--muted);
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.assistant-question-body {
  min-height: 0;
  margin-right: -4px;
  padding-right: 4px;
  overflow: auto;
  overscroll-behavior: contain;
}

.assistant-question-options {
  display: grid;
  gap: 2px;
  margin-bottom: 2px;
}

.assistant-question-option,
.assistant-question-custom {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  min-height: 30px;
  padding: 6px 8px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 18px;
  overflow-wrap: anywhere;
  transition:
    background-color var(--motion-quick) var(--ease-standard),
    color var(--motion-quick) var(--ease-standard),
    transform var(--motion-quick) var(--ease-standard);
}

.assistant-question-option {
  cursor: pointer;
}

.assistant-question-custom {
  cursor: text;
}

.assistant-question-option:hover:not(:has(input:disabled)),
.assistant-question-custom:hover:not(:has(textarea:disabled)) {
  background: color-mix(in srgb, var(--text) 4%, transparent);
  color: var(--text);
}

.assistant-question-option:active:not(:has(input:disabled)) {
  transform: scale(0.992);
}

.assistant-question-option.is-selected,
.assistant-question-custom.is-selected {
  background: color-mix(in srgb, var(--text) 5.5%, transparent);
  color: var(--text);
}

.assistant-question-custom:focus-within {
  background: color-mix(in srgb, var(--text) 5.5%, transparent);
}

.assistant-question-radio-wrap {
  position: relative;
  display: inline-grid;
  place-items: center;
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  margin: 2px 0;
}

.assistant-question-radio-wrap input[type="radio"] {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

.assistant-question-radio {
  display: grid;
  place-items: center;
  width: 14px;
  height: 14px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--muted) 38%, transparent);
  pointer-events: none;
  transition:
    background-color var(--motion-quick) var(--ease-standard),
    box-shadow var(--motion-quick) var(--ease-standard);
}

.assistant-question-radio::after {
  content: '';
  display: block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--paper);
  transform: scale(0);
  transition: transform var(--motion-quick) var(--ease-spring-smooth, var(--ease-standard));
}

.assistant-question-option:hover .assistant-question-radio-wrap input:not(:checked, :disabled) + .assistant-question-radio,
.assistant-question-custom:hover .assistant-question-radio-wrap input:not(:checked, :disabled) + .assistant-question-radio {
  box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--text) 52%, transparent);
}

.assistant-question-radio-wrap input:checked + .assistant-question-radio {
  background: var(--text);
  box-shadow: none;
}

.assistant-question-radio-wrap input:checked + .assistant-question-radio::after {
  transform: scale(1);
}

.assistant-question-option:has(input:focus-visible),
.assistant-question-custom:has(input:focus-visible) {
  box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--text) 24%, transparent);
}

.assistant-question-card textarea {
  display: block;
  width: 100%;
  min-width: 0;
  min-height: 18px;
  max-height: 96px;
  resize: none;
  border: 0;
  border-radius: 0;
  padding: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  caret-color: var(--text);
  font: inherit;
  line-height: 18px;
}

.assistant-question-card textarea::placeholder {
  color: var(--muted);
  opacity: 0.68;
}

.assistant-question-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  min-height: 26px;
  margin-top: 7px;
  padding: 0 3px;
}

.assistant-question-prev,
.assistant-question-skip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  color: var(--muted);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  transition:
    background-color var(--motion-quick) var(--ease-standard),
    color var(--motion-quick) var(--ease-standard);
}

.assistant-question-prev {
  padding-left: 5px;
  color: var(--text-secondary);
}

.assistant-question-prev:hover:not(:disabled),
.assistant-question-skip:hover:not(:disabled) {
  background: var(--surface);
  color: var(--text);
}

.assistant-question-skip {
  margin-left: auto;
}

.assistant-question-send {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  height: 25px;
  padding: 0 10px 0 11px;
  border: 0;
  border-radius: 999px;
  background: var(--text);
  color: var(--paper);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  transition:
    background-color var(--motion-quick) var(--ease-standard),
    color var(--motion-quick) var(--ease-standard),
    transform var(--motion-quick) var(--ease-spring-smooth, var(--ease-standard));
}

.assistant-question-send:hover:not(:disabled) {
  background: var(--text-secondary);
}

.assistant-question-send:active:not(:disabled) {
  transform: scale(0.95);
}

.assistant-question-send:disabled {
  background: color-mix(in srgb, var(--text) 14%, var(--paper));
  color: var(--paper);
  opacity: 1;
}

.assistant-question-card button:focus-visible {
  outline: 2px solid var(--green);
  outline-offset: 2px;
}

.assistant-user-answers {
  width: fit-content;
  max-width: 88%;
  margin: 14px 0 14px auto;
  padding: 12px 16px;
  border-radius: 20px;
  background: var(--surface);
  color: var(--text);
  font-size: 13.5px;
  line-height: 1.65;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.assistant-user-answers > div + div {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--line) 75%, transparent);
}

.assistant-user-answers p {
  margin: 0 0 3px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
}

.assistant-question-cancelled {
  color: var(--muted);
  font-size: 12px;
}

@media (prefers-reduced-motion: reduce) {
  .assistant-question-card,
  .assistant-question-option,
  .assistant-question-custom,
  .assistant-question-radio,
  .assistant-question-radio::after,
  .assistant-question-prev,
  .assistant-question-skip,
  .assistant-question-send {
    transition: none;
  }

  .assistant-question-option:active:not(:has(input:disabled)),
  .assistant-question-send:active:not(:disabled) {
    transform: none;
  }
}
}
</style>
