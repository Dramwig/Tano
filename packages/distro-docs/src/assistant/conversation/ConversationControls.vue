<!-- // SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { t } from '@tano.page/workbench/i18n/i18n';
import { resolveAssistantExtension, useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import ChangeDiff from '@tano.page/workbench/shell/components/diff/ChangeDiff.vue';
import AssistantChangeList from '../components/proposals/AssistantChangeList.vue';
import { useAssistantStore } from '../store';
import type { ConversationChrome } from './host';

const props = defineProps<{ chrome: ConversationChrome }>();
const assistant = useAssistantStore();
const runtime = useWorkbenchRuntime();
const waiting = ref(false);
const restoring = ref(false);
const error = ref('');
const dialog = ref<HTMLDialogElement>();
const pending = computed(() => props.chrome.dialog.value);
const card = computed(() => pending.value && resolveAssistantExtension(runtime)?.proposalCard?.(pending.value.proposal));
const before = computed(() => pending.value?.proposal.preview?.before ?? pending.value?.proposal.base ?? '');
const after = computed(() => pending.value?.proposal.preview?.after ?? pending.value?.proposal.content ?? '');
async function choose(event: Event) {
  const input = event.target as HTMLSelectElement;
  if (input.value === 'factory') { props.chrome.select(false); return; }
  if (props.chrome.version.value) { props.chrome.select(true); return; }
  waiting.value = true;
  try { await props.chrome.enable(); } catch (e) { error.value = String(e); }
  finally { waiting.value = false; input.value = props.chrome.selected.value ? 'agent' : 'factory'; }
}
function cancel() { pending.value?.finish(false); restoring.value = false; error.value = ''; }
async function restore() {
  restoring.value = false;
  try { await props.chrome.restore(); } catch (e) { error.value = String(e); }
}
watch(() => !!pending.value || restoring.value || !!error.value, async opened => {
  await nextTick();
  if (opened && !dialog.value?.open) dialog.value?.showModal();
  else if (!opened) dialog.value?.close();
});
onBeforeUnmount(cancel);
</script>
<template>
  <select :aria-label="t('对话界面')" :value="chrome.selected.value ? 'agent' : 'factory'" :disabled="waiting" @change="choose">
    <option value="factory">{{ t('出厂界面') }}</option>
    <option value="agent">{{ chrome.version.value ? 'agent.chat ' + chrome.version.value : t('启用可改写的对话界面') }}</option>
  </select>
  <button v-if="chrome.version.value" type="button" class="icon-button" :aria-label="t('恢复出厂对话界面')" :title="t('恢复出厂对话界面')" @click="restoring = true">↶</button>
  <Teleport to="body">
    <dialog ref="dialog" class="conversation-dialog" aria-labelledby="conversation-dialog-title" @cancel.prevent="cancel">
      <template v-if="pending">
        <h2 id="conversation-dialog-title">{{ pending.action === 'details' ? t('提案详情') : pending.action === 'apply' ? t('确认采纳提案') : t('确认撤销提案') }}</h2>
        <strong>{{ pending.proposal.path }}</strong><p>{{ pending.proposal.reason }}</p>
        <template v-if="pending.action === 'details'">
          <component :is="card.component" v-if="card" :proposal="pending.proposal" :busy="assistant.busy || assistant.applying"
            @review="assistant.review" @reject="assistant.reject" @undo="assistant.undo" />
          <AssistantChangeList v-else default-open :proposals="[pending.proposal]" :busy="assistant.busy || assistant.applying"
            @review="assistant.review" @reject="assistant.reject" @undo="assistant.undo" @verify="assistant.verify" />
        </template>
        <ChangeDiff v-else :before="pending.action === 'undo' ? after : before" :after="pending.action === 'undo' ? before : after" />
        <footer><button autofocus @click="cancel">{{ pending.action === 'details' ? t('关闭') : t('拒绝') }}</button>
          <button v-if="pending.action !== 'details'" @click="pending.finish(true)">{{ t('确认') }}</button></footer>
      </template>
      <template v-else-if="restoring">
        <h2 id="conversation-dialog-title">{{ t('恢复出厂对话界面') }}</h2><p>{{ t('卸载当前对话视图，保留会话与模块版本历史。') }}</p>
        <footer><button autofocus @click="cancel">{{ t('取消') }}</button><button @click="restore">{{ t('确认恢复') }}</button></footer>
      </template>
      <template v-else><h2 id="conversation-dialog-title">{{ t('对话界面') }}</h2><p>{{ error }}</p><button @click="cancel">{{ t('关闭') }}</button></template>
    </dialog>
  </Teleport>
</template>
<style scoped>
select { max-width: 10em; font: inherit; color: inherit; border: 1px solid var(--line); background: var(--paper); border-radius: 5px; }
.conversation-dialog { width: min(560px, 90vw); max-height: 80vh; overflow: auto; background: var(--paper); color: var(--text); border: 1px solid var(--line); border-radius: 12px; padding: 20px; }
footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
</style>
