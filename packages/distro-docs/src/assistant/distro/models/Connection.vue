<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import { onBeforeUnmount, ref } from 'vue';
import { authorizeNativeModel, forgetNativeModel, type createSeedModelClient, type SeedModelConfig } from '@tano.page/workbench/seed/models';

const props = defineProps<{ client: ReturnType<typeof createSeedModelClient>; desktop: boolean; dispatch?: Parameters<typeof authorizeNativeModel>[2] }>();
const dialog = ref<HTMLDialogElement>();
const protocol = ref<SeedModelConfig['protocol']>('openai');
const baseUrl = ref('');
const model = ref('');
const key = ref<HTMLInputElement>();
const result = ref('');
const busy = ref(false);
let generation = 0;
function reset() {
  generation++;
  busy.value = false;
  if (key.value) key.value.value = '';
}
function revoke() {
  reset();
  props.client.revoke();
  result.value = t('已撤销本次授权');
}
async function submit(event: Event, forget = false) {
  if (!event.isTrusted || busy.value || !key.value) return;
  const config = { protocol: protocol.value, baseUrl: baseUrl.value, model: model.value };
  const secret = key.value.value;
  revoke();
  const attempt = generation;
  busy.value = true;
  try {
    if (props.desktop) {
      if (forget) {
        await forgetNativeModel(config, props.dispatch);
        result.value = t('已删除保存的密钥');
        return;
      }
      const transport = await authorizeNativeModel(config, secret, props.dispatch);
      if (generation !== attempt) { transport.revoke(); return; }
      props.client.authorizeDesktop(config, transport);
    } else {
      if (forget || !confirm(t('允许本次会话将模型请求发送至 {0}，模型 {1}？', [new URL(config.baseUrl).origin, config.model]))) return;
      props.client.authorizeBrowser(config, secret);
    }
    result.value = t('已授权本次会话，尚未验证上游');
  } catch {
    if (attempt === generation) result.value = t('未完成操作，请检查连接信息和授权');
  } finally { if (attempt === generation) busy.value = false; }
}
onBeforeUnmount(reset);
defineExpose({ open() {
  result.value = props.client.enabled ? t('已授权本次会话') : t('未授权');
  dialog.value?.showModal();
} });
</script>
<template>
  <dialog ref="dialog" :aria-label="t('模型连接')" @close="reset">
    <form autocomplete="off" @submit.prevent="submit($event)">
      <strong>{{ t('模型连接') }}</strong>
      <small>{{ desktop ? t('密钥保存在系统凭据库，留空可复用。授权最多 30 分钟或 12 次请求。') : t('浏览器演示，密钥仅在本次会话中使用。') }}</small>
      <label>{{ t('协议') }}<select v-model="protocol"><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option></select></label>
      <label>{{ t('服务地址') }}<input v-model="baseUrl" type="url" required placeholder="https://…/v1"></label>
      <label>{{ t('模型名') }}<input v-model="model" required></label>
      <label>{{ t('密钥') }}<input ref="key" type="password" :required="!desktop" autocomplete="off"></label>
      <output>{{ result }}</output>
      <footer>
        <button :disabled="busy">{{ t('授权') }}</button>
        <button type="button" @click="revoke">{{ t('撤销') }}</button>
        <button v-if="desktop" type="button" :disabled="busy" @click="submit($event, true)">{{ t('删除保存的密钥') }}</button>
        <button type="button" @click="dialog?.close()">{{ t('关闭') }}</button>
      </footer>
    </form>
  </dialog>
</template>
<style scoped>
dialog { width: min(420px, 90vw); background: var(--paper); color: var(--text); border: 1px solid var(--line); border-radius: 12px; padding: 24px; }
dialog::backdrop { background: #0005; }
form, label { display: grid; gap: 10px; }
input, select, button { border: 1px solid var(--line); padding: 7px; border-radius: 6px; }
footer { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
