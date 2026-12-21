<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import { ref, onBeforeUnmount } from 'vue';
import { nativeInvoke } from '@tano.page/workbench/platform/native-bridge';
type Status = {
  running: boolean; port: number | null; aliases: string[];
  connections: { id: string; health: string; protocol:string; reportedTokens:number; unreported:number }[]; clients: { id: string; remaining: number }[];
};
const props = defineProps<{ invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T> }>();
const dialog = ref<HTMLDialogElement>();
const error = ref('');
const busy = ref(false);
const status = ref<Status>();
const client = ref('');
const aliases = ref('coding');
const budget = ref(100000);
const localOnly = ref(false);
const issued = ref('');
const copied = ref('');
const location = ref('');
const keys = ref<Record<string, string>>({});
const sample = {
  port: 16870,
  connections: ['a', 'b'].map(id => ({
    id, protocol: 'chat', baseUrl: 'https://example.invalid/v1', model: 'model-name', provider: 'provider',
    pool: 'pool', context: 32768, tools: true, paid: true, budget: 100000,
  })),
  routes: [{ alias: 'coding', strategy: 'ordered', extraInputTokens: 0, allowPaid: false, allowCrossProvider: false,
    targets: [{ id: 'a', priority: 0, weight: 2 }, { id: 'b', priority: 0, weight: 1 }] }],
};
const settingsKey = 'tano.model-gateway.last-approved.v1';
const config = ref(JSON.stringify(sample, null, 2));
const ids = ref(['a', 'b']);
function review() {
  keys.value = {};
  try {
    const cfg = JSON.parse(config.value);
    ids.value = cfg.connections.map((entry: { id: string }) => entry.id)
      .filter((id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(id)).slice(0, 32);
    error.value = '';
  } catch { ids.value = []; error.value = t('请检查路由 JSON'); }
}
let active = true;
try {
  const previous = localStorage.getItem(settingsKey);
  if (previous) { config.value = previous; review(); }
} catch { /* Non-persistent storage. */ }
function clear() { issued.value = ''; keys.value = {}; copied.value = ''; }
async function copy(event: MouseEvent, value: string, label: string) {
  if (!event.isTrusted || !value || !dialog.value?.open) return;
  try {
    await navigator.clipboard.writeText(value);
    if (active && dialog.value?.open) copied.value = t('已复制{0}', [label]);
  } catch { error.value = t('无法使用剪贴板，请手动复制。'); }
}
onBeforeUnmount(() => { active = false; clear(); });
async function run(action: string, id = '') {
  if (busy.value) return;
  error.value = '';
  busy.value = true;
  copied.value = '';
  issued.value = '';
  try {
    if (action === 'tray') {
      clear();
      await nativeInvoke('window_hide_to_tray');
      dialog.value?.close();
      return;
    } else if (action === 'export' || action === 'restore') {
      location.value = await props.invoke<string>('model_gateway_client_config', {
        alias: aliases.value.split(',')[0].trim(), restore: action === 'restore',
      });
    } else if (action === 'issue_client') {
      const token = await props.invoke<string>('model_gateway_issue_client', {
        id: client.value, aliases: aliases.value.split(',').map(s => s.trim()), budget: budget.value, localOnly: localOnly.value,
      });
      if (active && dialog.value?.open) issued.value = token;
    } else if (action === 'configure') {
      const cfg = JSON.parse(config.value);
      const supplied = Object.fromEntries(Object.entries(keys.value).filter(([, value]) => !!value));
      keys.value = {};
      await props.invoke('model_gateway_configure', { config: cfg, keys: supplied });
      try { localStorage.setItem(settingsKey, JSON.stringify(cfg, null, 2)); }
      catch { error.value = t('连接已生效，但无法保留本机配置。'); }
    } else if (action !== 'status') await props.invoke('model_gateway_' + action, id ? { id } : {});
    status.value = await props.invoke<Status>('model_gateway_status');
  } catch (cause) { error.value = String(cause); }
  finally { busy.value = false; }
}
function open() {
  if (!dialog.value?.open) dialog.value?.showModal();
  void run('status');
}
defineExpose({ open });
</script>

<template>
  <button class="launcher" type="button" @click="open">{{ t('管理模型网关') }}</button>
  <dialog ref="dialog" :aria-label="t('管理模型网关')" @close="clear">
    <header><h2>{{ t('本机模型网关') }}</h2><button @click="dialog?.close()">{{ t('关闭') }}</button></header>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="copied" role="status">{{ copied }}</p>
    <fieldset :disabled="busy">
      <p>{{ status?.running ? t('正在监听') : t('监听已关闭') }} · {{ t('本机客户端可访问已授权的推理服务。') }}</p>
      <p>{{ t('停止监听会断开所有请求。再次授权监听后，本次运行签发的密钥仍然有效。若要永久失效，请撤销密钥。') }}</p>
      <p v-if="status?.port" class="copy">http://127.0.0.1:{{ status.port }}/v1 · {{ status.aliases.join('、') }}</p>
      <template v-if="status?.port">
        <button @click="copy($event, `http://127.0.0.1:${status.port}/v1`, t('地址'))">{{ t('复制地址') }}</button>
        <button v-for="alias in status.aliases" :key="alias" @click="copy($event, alias, t('别名'))">{{ t('复制别名 {0}', [alias]) }}</button>
      </template>
      <button v-if="status?.running" @click="run('stop')">{{ t('停止监听') }}</button>
      <button v-if="status?.running" @click="run('tray')">{{ t('保留监听并隐藏到托盘') }}</button>
      <button v-else :disabled="!status?.port" @click="run('start')">{{ t('授权并启动监听') }}</button>
      <details>
        <summary>{{ t('配置连接与路由') }}</summary>
        <p>{{ t('仅填写明确允许代理和共享额度的 API。地址须为 HTTPS，密钥单独填写。本次应用会重置预算并撤销已签发的客户端。') }}</p>
        <p>{{ t('protocol 仅支持同协议直连，填写 chat、responses 或 messages。未验证的 OAuth 订阅、托管工具及服务端会话不可用。重启后须重新授权配置和监听。') }}</p>
        <p>{{ t('按 priority 从小到大选择。策略可填 ordered、roundRobin 或 weighted。付费连接须显式打开 allowPaid，跨服务商兜底另需 allowCrossProvider 和更低优先级。') }}</p>
        <p>{{ t('若上游另计输入，请在路由的 extraInputTokens 中填写每次请求的额外预留量。默认值为 0。实际用量超过预留时，连接和客户端将暂停。') }}</p>
        <textarea :aria-label="t('路由 JSON')" v-model="config" rows="12" spellcheck="false" @change="review" />
        <label v-for="id in ids" :key="id">{{ t('{0} 的 API Key', [id]) }}
          <input type="password" autocomplete="new-password" v-model="keys[id]" :placeholder="t('留空使用此连接已保存的系统凭据')" />
        </label>
        <button @click="run('configure')">{{ t('检查并应用配置') }}</button>
      </details>
      <p v-for="item in status?.connections" :key="item.id">{{ item.id }} · {{ item.protocol }} · {{ item.health }}
        · {{ t('已上报 {0} Token · {1} 次未报告', [item.reportedTokens, item.unreported]) }}
        <button @click="run('revoke_connection', item.id)">{{ t('撤销连接并删除凭据') }}</button></p>
      <details>
        <summary>{{ t('签发本机客户端密钥') }}</summary>
        <p>{{ t('标识 tano.agent-harness 专供受信的内置 Agent 使用。只向已获授权的客户端分配预算。') }}</p>
        <label>{{ t('客户端标识') }}<input v-model="client" /></label>
        <label>{{ t('别名白名单，以英文逗号分隔') }}<input v-model="aliases" /></label>
        <label>{{ t('本次 Token 预算') }}<input v-model.number="budget" type="number" min="1" /></label>
        <label><input type="checkbox" v-model="localOnly" />{{ t('仅允许本机上游') }}</label>
        <button :disabled="!status?.port" @click="run('issue_client')">{{ t('确认签发') }}</button>
        <label v-if="issued">{{ t('仅展示一次，请复制到可信客户端') }}
          <input class="copy" type="password" autocomplete="off" readonly :value="issued" @focus="($event.target as HTMLInputElement).select()" />
          <button type="button" @click="copy($event, issued, t('本机密钥'))">{{ t('复制本机密钥') }}</button>
          <small>{{ t('剪贴板可能同步到其他设备，请使用后及时清除。') }}</small>
        </label>
      </details>
      <p v-for="item in status?.clients" :key="item.id">{{ item.id }} · {{ t('剩余 {0} Token', [item.remaining]) }}
        <button @click="run('revoke_client', item.id)">{{ t('撤销客户端密钥') }}</button></p>
      <details>
        <summary>{{ t('同页示例客户端') }}</summary>
        <p>{{ t('按白名单中的第一个别名配置本机示例脚本 gateway-harness.mjs。仅写入端口和别名，使用临时环境变量 TANO_GATEWAY_TOKEN 传入密钥。') }}</p>
        <button :disabled="!status?.port" @click="run('export')">{{ t('预览配置差异') }}</button>
        <button @click="run('restore')">{{ t('预览恢复') }}</button>
        <p class="copy">{{ location }}</p>
      </details>
    </fieldset>
  </dialog>
</template>
<style scoped>
.launcher { position:fixed; bottom:12px; right:92px; z-index:50 }
dialog { width:min(590px,92vw); max-height:82vh; padding:22px; background:Canvas; color:CanvasText; border:1px solid #8885; border-radius:15px; overflow:auto; font-size:14px; line-height:1.6 }
dialog::backdrop { background:#0005 }
header { display:flex; justify-content:space-between; align-items:center }
fieldset { padding:0; border:0; min-width:0 }
details { margin:16px 0 }
summary,button { cursor:pointer }
input,textarea,button { padding:8px; border-radius:8px; background:Canvas; color:CanvasText; border:1px solid #8887 }
textarea,input:not([type=checkbox]) { width:100%; box-sizing:border-box; display:block }
label { display:block; margin:12px 0 }
.copy,textarea,input { user-select:text; font-family:monospace }
[role=alert] { color:#c34835 }
</style>
