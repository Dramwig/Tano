<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import type { gatewayConsumer } from './gateway-command';

const props = defineProps<{ client: ReturnType<typeof gatewayConsumer> }>();
const modal = ref<HTMLDialogElement>();
const alias = ref('');
const choices = ref<string[]>([]);
const question = ref('');
const answer = ref('');
const busy = ref(false);
let generation = 0;
function clear() {
  generation++;
  choices.value = [];
  alias.value = question.value = answer.value = '';
  busy.value = false;
}
function unavailable() { answer.value = t('模型网关不可用，请重新选择连接并检查本机授权。'); }
async function open() {
  if (modal.value?.open) return;
  clear();
  modal.value?.showModal();
  const current = generation;
  try {
    const aliases = await props.client.aliases();
    if (current === generation) choices.value = aliases;
  } catch { if (current === generation) unavailable(); }
}
async function submit(event: Event) {
  if (!event.isTrusted || busy.value || !alias.value || !question.value.trim()) return;
  const current = generation;
  busy.value = true;
  answer.value = '';
  try {
    const text = await props.client.ask(alias.value, question.value);
    if (current === generation) answer.value = text;
  } catch { if (current === generation) unavailable(); }
  finally { if (current === generation) busy.value = false; }
}
onBeforeUnmount(clear);
defineExpose({ open });
</script>

<template>
  <dialog ref="modal" @close="clear">
    <form @submit.prevent="submit">
      <h2>{{ t('通过模型网关提问') }}</h2>
      <p>{{ t('仅发送当前问题，使用 tano.agent-harness 的本机预算。关闭窗口不会撤回已发送的请求。') }}</p>
      <label>{{ t('别名') }}
        <select v-model="alias" :disabled="busy" required><option v-for="id of choices" :key="id">{{ id }}</option></select>
      </label>
      <textarea v-model="question" :aria-label="t('发送给助手')" :disabled="busy" maxlength="8192" required />
      <output aria-live="polite">{{ answer }}</output>
      <footer>
        <button type="button" @click="modal?.close()">{{ t('关闭') }}</button>
        <button type="submit" :disabled="busy || !question.trim() || !alias">{{ t('发送') }}</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
dialog { width: min(30rem, 85vw); color: inherit; border: 1px solid #8886; border-radius: 12px; padding: 1.5rem; }
form { display: grid; gap: 1rem; }
h2, p { margin: 0; }
select { margin-inline-start: .5rem; }
textarea { min-height: 8rem; resize: vertical; padding: .75rem; font: inherit; }
output { white-space: pre-wrap; max-height: 32vh; overflow: auto; overflow-wrap: anywhere; }
footer { display: flex; justify-content: end; gap: .75rem; }
</style>
