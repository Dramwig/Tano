<script setup lang="ts">
import { useWindowContext } from '@tano.page/workbench/windows/context';
const { window, document } = useWindowContext();

import { vSurfaceMotion } from '@tano.page/editor/surface-motion';
import { resizeHeight, settleHeight } from '@tano.page/editor/motion';
import { t, uiLocale } from '@tano.page/workbench/i18n';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { AlertTriangle, CalendarDays, Check, ChevronLeft, ChevronRight, ListTodo, RefreshCw, Trash2, Unlink, X } from 'lucide-vue-next';
import { usePlanSyncStore } from '../sync/store';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { usePlanStore } from '../state/store';
import { parseCalendar } from '../sync/ical';
import type { ImportPreview } from '../sync/ical';
import { CONNECTION_COLORS, connectionColorCss, defaultConnectionColor, providers } from '../sync/types';
import type { Account, Collection, ConnectionColor, ProviderId, SyncKind } from '../sync/types';
import ModalBackdrop from '@tano.page/workbench/components/ModalBackdrop.vue';
import PlanProviderIcon from './PlanProviderIcon.vue';

const props = defineProps<{ initialKind: SyncKind }>();
const emit = defineEmits<{ close: [] }>();
const sync = usePlanSyncStore(), workspace = useWorkspaceStore(), plans = usePlanStore();
const kind = ref(props.initialKind), selectedProvider = ref<ProviderId>();
const provider = computed(() => providers.find(p => p.id === selectedProvider.value));
const providerChoices = computed(() => providers.filter(p => p.kinds.includes(kind.value)));
const account = ref<Account>(), collections = ref<Collection[]>([]), collectionId = ref('');
const label = ref(''), server = ref(''), username = ref(''), password = ref(''), clientId = ref(''), clientSecret = ref('');
const target = ref<'personal' | 'workspace'>(plans.defaultScope), direction = ref<'both' | 'pull'>('both');
const color = ref<ConnectionColor>(defaultConnectionColor(sync.connections.length));
const selectedWorkspaceId = ref(workspace.workspace?.id);
const working = ref(false), error = ref(''), message = ref('');
const file = ref<HTMLInputElement>(), fileName = ref(''), preview = ref<ImportPreview>(), selectedImports = ref(new Set<string>());
const shownConnections = computed(() => sync.connections.filter(c => c.kind === kind.value));
const activeConnections = computed(() =>
  shownConnections.value.filter(c => c.scope === 'personal' || c.workspaceId === workspace.workspace?.id),
);
const otherWorkspaceConnections = computed(() =>
  shownConnections.value.filter(c => c.scope === 'workspace' && c.workspaceId !== workspace.workspace?.id),
);
const isSharedWorkspace = computed(
  () => Boolean(workspace.isWeb || workspace.workspace?.remote),
);
const savedAccounts = computed(() => sync.accounts.filter(a => providerChoices.value.some(p => p.id === a.provider)));
const selectedCollection = computed(() => collections.value.find(c => c.id === collectionId.value));
const canWriteWorkspace = computed(() => plans.workspaceWritable && workspace.workspace?.id === selectedWorkspaceId.value);
watch(target, (value) => {
  if (value === 'workspace' && isSharedWorkspace.value) {
    direction.value = 'pull';
  }
});
const panel = ref<HTMLElement>();
const contentSizer = ref<HTMLElement>();
const contentInner = ref<HTMLElement>();
let sizeObserver: ResizeObserver | undefined;
let shownHeight = 0;
function observeContent(inner: HTMLElement | undefined) {
  sizeObserver?.disconnect();
  sizeObserver = undefined;
  shownHeight = 0;
  const box = contentSizer.value;
  if (!inner || !box || typeof ResizeObserver === 'undefined') return;
  sizeObserver = new ResizeObserver(() => {
    const cap = Math.max(180, Math.min(760, window.innerHeight * 0.9) - 52);
    const next = Math.min(inner.getBoundingClientRect().height, cap);
    if (!shownHeight || Math.abs(next - shownHeight) < 0.5) {
      shownHeight = next;
      return;
    }
    const from = box.getAnimations?.().length ? box.getBoundingClientRect().height : shownHeight;
    settleHeight(box);
    shownHeight = next;
    resizeHeight(box, from, next, { kind: 'smooth' });
  });
  sizeObserver.observe(inner);
}
watch(contentInner, observeContent, { flush: 'post' });
let previous: HTMLElement | null;
onMounted(async () => { previous = document.activeElement as HTMLElement; await nextTick(); panel.value?.focus(); });
onUnmounted(() => { sizeObserver?.disconnect(); previous?.isConnected && previous.focus(); });
function keyboard(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.stopPropagation(); if (!working.value) emit('close'); }
  if (event.key !== 'Tab' || !panel.value) return;
  const controls = [...panel.value.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary')].filter(e => e.getClientRects().length);
  if (event.shiftKey && (document.activeElement === controls[0] || document.activeElement === panel.value)) { event.preventDefault(); controls.at(-1)?.focus(); }
  else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
}
watch(kind, () => reset());
function reset() {
  selectedProvider.value = undefined;
  caldavPresetId.value = '';
  account.value = undefined;
  preview.value = undefined;
  collections.value = [];
  username.value = '';
  password.value = '';
  clientSecret.value = '';
  error.value = '';
  message.value = '';
  direction.value = target.value === 'workspace' && isSharedWorkspace.value ? 'pull' : 'both';
  color.value = defaultConnectionColor(sync.connections.length);
}
const FEISHU_PRESETS = [
  { id: 'feishu-cn', name: '飞书（中国版）', server: 'https://caldav.feishu.cn/', hint: '' },
  { id: 'lark-global', name: 'Lark（国际版）', server: 'https://caldav.larksuite.com/', hint: '' },
] as const;
const CALDAV_PRESETS = [
  { id: 'dingtalk', name: '钉钉日历', server: 'https://calendar.dingtalk.com/dav/', hint: '在钉钉日历设置 → 第三方日历同步中获取账号与密码。' },
  { id: 'qq', name: 'QQ 邮箱', server: 'https://dav.qq.com/', hint: '使用 QQ 邮箱地址与邮箱设置中生成的授权码。' },
  { id: 'netease163', name: '网易 163', server: 'https://dav.163.com/', hint: '使用 163 邮箱地址与客户端授权密码。' },
  { id: 'nextcloud', name: 'Nextcloud', server: 'https://cloud.example.com/remote.php/dav/', hint: '替换为你的 Nextcloud 实例地址，建议使用应用密码。' },
] as const;
const caldavPresetId = ref('');
const serverPresets = computed(() =>
  selectedProvider.value === 'caldav'
    ? CALDAV_PRESETS
    : selectedProvider.value === 'feishu'
      ? FEISHU_PRESETS
      : [],
);
const activeServerPreset = computed(() => serverPresets.value.find((p) => p.id === caldavPresetId.value));
function onServerPresetChange(event: Event) {
  const id = (event.target as HTMLSelectElement).value;
  caldavPresetId.value = id;
  const preset = serverPresets.value.find((p) => p.id === id);
  if (!preset) return;
  if (selectedProvider.value === 'caldav') label.value = preset.name;
  server.value = preset.server;
}
const OAUTH_PROVIDERS: readonly ProviderId[] = ['google', 'google_tasks', 'outlook', 'microsoft', 'dida365', 'ticktick'];
const isOAuthProvider = (id?: ProviderId) => Boolean(id && OAUTH_PROVIDERS.includes(id));
function chooseProvider(id: ProviderId) {
  reset(); selectedProvider.value = id; const p = provider.value!; label.value = p.name; server.value = p.server;
  clientId.value =
    id === 'google'
      ? import.meta.env.VITE_GOOGLE_CALENDAR_CLIENT_ID || ''
      : id === 'google_tasks'
        ? import.meta.env.VITE_GOOGLE_TASKS_CLIENT_ID || import.meta.env.VITE_GOOGLE_CALENDAR_CLIENT_ID || ''
        : id === 'outlook'
          ? import.meta.env.VITE_OUTLOOK_CALENDAR_CLIENT_ID || ''
          : id === 'microsoft'
            ? import.meta.env.VITE_MICROSOFT_TODO_CLIENT_ID || ''
            : id === 'dida365'
              ? import.meta.env.VITE_DIDA365_CLIENT_ID || ''
              : id === 'ticktick'
                ? import.meta.env.VITE_TICKTICK_CLIENT_ID || ''
                : '';
  selectedWorkspaceId.value = workspace.workspace?.id;
  caldavPresetId.value = id === 'feishu' ? 'feishu-cn' : '';
}
async function run(action: () => Promise<unknown>) {
  working.value = true; error.value = ''; message.value = '';
  try { await action(); } catch (e) { error.value = e instanceof Error ? e.message : String(e); }
  finally { working.value = false; }
}
async function selectAccount(value: Account) {
  reset(); selectedWorkspaceId.value = workspace.workspace?.id;
  selectedProvider.value = value.provider; account.value = value;
  collections.value = await sync.collections(value, kind.value);
  if (!collections.value.length) throw new Error(kind.value === 'todo' ? t('此账号未提供可用的任务清单，请确认服务支持 VTODO 或已有任务列表。') : t('此账号没有可用日历，请核对访问权限。'));
  collectionId.value = collections.value[0]!.id;
}
async function connect() {
  if (!provider.value || !sync.available) return;
  await run(async () => {
    let result: Account;
    if (isOAuthProvider(provider.value!.id)) {
      result = await sync.accountRequest('plan_account_oauth', {
        provider: provider.value!.id,
        label: label.value,
        clientId: clientId.value.trim(),
        clientSecret: clientSecret.value,
      });
    } else {
      const normalizedServer =
        provider.value!.id === 'ics'
          ? server.value.trim().replace(/^webcal:\/\//i, 'https://')
          : server.value.trim();
      result = await sync.accountRequest('plan_account_save', {
        account: { id: '', label: label.value, provider: provider.value!.id, server: normalizedServer },
        credentials:
          provider.value!.id === 'todoist'
            ? { accessToken: password.value }
            : provider.value!.id === 'ics'
              ? {}
              : { username: username.value, password: password.value },
      });
    }
    password.value = ''; clientSecret.value = '';
    await sync.refresh(); await selectAccount(result);
  });
}
async function enable() {
  await run(async () => {
    if (!account.value || !selectedCollection.value) return;
    if (target.value === 'workspace' && !canWriteWorkspace.value) throw new Error(t('工作区已切换，请重新选择目标'));
    const connectionId = await sync.addConnection({
      accountId: account.value.id, kind: kind.value, collection: selectedCollection.value,
      scope: target.value, ...(target.value === 'workspace' ? { workspaceId: selectedWorkspaceId.value, workspaceName: workspace.workspace?.name } : {}),
      direction: selectedCollection.value.writable ? direction.value : 'pull', enabled: true,
      uploadNew: false,
      color: color.value,
    });
    reset(); await sync.sync(connectionId); if (plans.view !== 'all') plans.view = target.value; message.value = t('连接已启用，首次同步完成。');
  });
}
async function readFile(event: Event) {
  const selected = (event.target as HTMLInputElement).files?.[0];
  if (!selected) return;
  await run(async () => {
    if (selected.size > 5_000_000) throw new Error(t('文件超过 5 MB，请分批导入'));
    reset(); fileName.value = selected.name;
    preview.value = parseCalendar(await selected.text(), kind.value);
    selectedImports.value = new Set(preview.value.items.filter(i => !i.value.archived).map(i => i.id));
    selectedWorkspaceId.value = workspace.workspace?.id;
  });
  (event.target as HTMLInputElement).value = '';
}
function toggleImport(id: string, checked: boolean) { if (checked) selectedImports.value.add(id); else selectedImports.value.delete(id); }
async function importFile() {
  await run(async () => {
    if (!preview.value) return;
    const result = await sync.importItems(preview.value.items.filter(i => selectedImports.value.has(i.id)), kind.value, target.value, selectedWorkspaceId.value);
    preview.value = undefined; message.value = t('已导入 {0} 条，跳过 {1} 条重复或取消的事项。', [result.imported, result.skipped]);
  });
}
const accountProvider = (id: string) => sync.accounts.find(a => a.id === id)?.provider ?? 'caldav';
const paletteFor = ref('');
const hasManaged = computed(() => activeConnections.value.length + otherWorkspaceConnections.value.length + savedAccounts.value.length > 0);
const inFlow = computed(() => Boolean(selectedProvider.value || preview.value));
const flowTitle = computed(() => preview.value ? fileName.value : provider.value ? t('连接 {0}', [provider.value.name]) : '');
const accountName = (id: string) => sync.accounts.find(a => a.id === id)?.label || t('账号不可用');
const time = (value?: string) => value ? new Date(value).toLocaleString(uiLocale.value, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : t('尚未同步');

</script>

<template>
  <Teleport :to="document.body">
    <ModalBackdrop v-surface-motion="'PlanConnectionsDialog:0'" class="plan-connections-backdrop" @close="!working && emit('close')">
      <section ref="panel" class="plan-connections" data-surface-role="dialog" role="dialog" aria-modal="true" :aria-label="t('日历与 Todo 连接')" tabindex="-1" @keydown="keyboard">
        <header class="connection-header">
          <div v-if="inFlow" class="connection-header-title">
            <button type="button" class="icon-button" :disabled="working" :aria-label="t('返回')" :data-tooltip="t('返回')" @click="reset"><ChevronLeft :size="16" /></button>
            <PlanProviderIcon :provider="preview ? 'file' : provider!.id" />
            <h2>{{ flowTitle }}</h2>
          </div>
          <div v-else class="connection-header-title">
            <h2>{{ t('日历与 Todo') }}</h2>
            <nav class="connection-tabs" :aria-label="t('同步类别')">
              <button type="button" :aria-pressed="kind === 'calendar'" :disabled="working" @click="kind = 'calendar'"><CalendarDays :size="13" />{{ t('日历') }}</button>
              <button type="button" :aria-pressed="kind === 'todo'" :disabled="working" @click="kind = 'todo'"><ListTodo :size="13" />Todo</button>
            </nav>
          </div>
          <button type="button" class="icon-button" :aria-label="t('关闭同步设置')" :data-tooltip="t('关闭')" :disabled="working" @click="emit('close')"><X :size="16" /></button>
        </header>
        <div ref="contentSizer" class="connection-sizer">
        <div ref="contentInner" class="connection-content">
          <p v-if="error || sync.loadError" class="connection-alert is-error" role="alert"><AlertTriangle :size="14" /><span>{{ error || sync.loadError }}</span></p>
          <p v-if="selectedProvider && sync.providerStrategyReady(selectedProvider) === false" class="connection-note" role="status">
            {{ t('此服务的同步策略未启用。可在设置的功能模块中启用，当前使用默认同步规则。') }}
          </p>
          <p v-if="message" class="connection-alert is-success" role="status"><Check :size="14" /><span>{{ message }}</span></p>
          <template v-if="!inFlow">
            <section v-if="activeConnections.length" class="connection-section" :aria-label="t('已连接的清单')">
              <h3>{{ t('已连接') }}</h3>
              <ul class="connection-list">
                <li v-for="(connection, idx) in activeConnections" :key="connection.id" class="connection-row" :class="{ 'is-off': !connection.enabled }">
                  <div class="connection-row-main">
                    <button
                      type="button"
                      class="connection-badge"
                      :style="{ '--swatch': connectionColorCss(sync.colorOfConnection(connection, idx)) }"
                      :aria-label="t('日历颜色')"
                      :data-tooltip="t('日历颜色')"
                      :aria-expanded="paletteFor === connection.id"
                      @click="paletteFor = paletteFor === connection.id ? '' : connection.id"
                    ><PlanProviderIcon :provider="accountProvider(connection.accountId)" /></button>
                    <div class="connection-row-text">
                      <strong>{{ connection.collection.name }}</strong>
                      <span>{{ accountName(connection.accountId) }} · {{ connection.scope === 'personal' ? t('个人') : connection.workspaceName }} · {{ connection.direction === 'both' ? t('双向') : t('仅接收') }}</span>
                      <span>{{ connection.enabled ? t('上次同步') : t('已暂停') }} · {{ time(connection.lastSync) }}</span>
                    </div>
                    <button type="button" class="icon-button" :class="{ 'is-spinning': sync.busy === connection.id }" :disabled="working || !!sync.busy" :aria-label="t('立即同步')" :data-tooltip="sync.busy === connection.id ? t('同步中…') : t('立即同步')" @click="run(() => sync.sync(connection.id))"><RefreshCw :size="14" /></button>
                    <button type="button" class="icon-button danger" :disabled="working || !!sync.busy" :aria-label="t('断开')" :data-tooltip="t('断开')" @click="run(() => sync.removeConnection(connection.id))"><Unlink :size="14" /></button>
                    <label class="connection-switch" :data-tooltip="t('自动同步')"><input type="checkbox" role="switch" :checked="connection.enabled" :disabled="!!sync.busy || working" :aria-label="t('{0} 自动同步', [connection.collection.name])" @change="run(() => sync.changeConnection(connection.id, ($event.target as HTMLInputElement).checked))" /><span aria-hidden="true" /></label>
                  </div>
                  <div v-if="paletteFor === connection.id" class="connection-palette is-inline" role="radiogroup" :aria-label="t('日历颜色')">
                    <button
                      v-for="swatch in CONNECTION_COLORS"
                      :key="swatch.id"
                      type="button"
                      class="connection-swatch"
                      :class="{ 'is-selected': sync.colorOfConnection(connection, idx) === swatch.id }"
                      :style="{ '--swatch': swatch.css }"
                      :aria-label="t('{0}色', [swatch.label])"
                      :aria-pressed="sync.colorOfConnection(connection, idx) === swatch.id"
                      :disabled="working || !!sync.busy"
                      @click="run(() => sync.setConnectionColor(connection.id, swatch.id))"
                    />
                  </div>
                  <p v-if="connection.error" class="connection-alert is-error is-inline"><AlertTriangle :size="14" /><span>{{ connection.error }}</span></p>
                  <details v-if="connection.conflicts.length" class="connection-conflicts"><summary>{{ connection.conflicts.length }} {{ t('条冲突待处理') }}</summary><article v-for="conflict in connection.conflicts" :key="conflict.remoteId"><strong>{{ conflict.local.name }}</strong><p>{{ conflict.reason }}</p><div class="conflict-versions"><div><small>{{ t('本地') }}</small><p>{{ conflict.local.name }}<br />{{ conflict.local.description }}<br />{{ conflict.local.start || conflict.local.date }} {{ conflict.local.completed ? t('已完成') : '' }}</p></div><div><small>{{ t('远端') }}</small><p>{{ conflict.remote.name }}<br />{{ conflict.remote.description }}<br />{{ conflict.remote.start || conflict.remote.date }} {{ conflict.remote.completed ? t('已完成') : '' }}</p></div></div><button :disabled="working || !!sync.busy" @click="run(() => sync.keepRemote(connection.id, conflict.remoteId))">{{ t('保留本地副本并接收远端版本') }}</button></article></details>
                </li>
              </ul>
              <p class="connection-note is-spaced">{{ t('自动同步在应用打开时每 5 分钟进行。断开连接保留已下载的本地事项。') }}</p>
            </section>
            <section v-if="otherWorkspaceConnections.length" class="connection-section" :aria-label="t('其他工作区的连接')">
              <h3>{{ t('其他工作区的连接') }}</h3>
              <ul class="connection-list">
                <li v-for="(connection, idx) in otherWorkspaceConnections" :key="connection.id" class="connection-row is-off">
                  <div class="connection-row-main">
                    <span class="connection-badge" :style="{ '--swatch': connectionColorCss(sync.colorOfConnection(connection, idx)) }"><PlanProviderIcon :provider="accountProvider(connection.accountId)" /></span>
                    <div class="connection-row-text">
                      <strong>{{ connection.collection.name }}</strong>
                      <span>{{ accountName(connection.accountId) }} · {{ connection.workspaceName || t('其他工作区') }} · {{ t('未打开 · 已暂停') }}</span>
                    </div>
                  </div>
                </li>
              </ul>
            </section>
            <section v-if="savedAccounts.length" class="connection-section">
              <h3>{{ t('已授权账号') }}</h3>
              <ul class="connection-list">
                <li v-for="a in savedAccounts" :key="a.id" class="connection-row">
                  <div class="connection-row-main">
                    <PlanProviderIcon :provider="a.provider" />
                    <div class="connection-row-text"><strong>{{ a.label }}</strong></div>
                    <button type="button" class="connection-link" :disabled="working || !!sync.busy" @click="run(() => selectAccount(a))">{{ t('选择清单') }}<ChevronRight :size="13" /></button>
                    <button type="button" class="icon-button danger" :disabled="working || !!sync.busy || sync.connections.some(c => c.accountId === a.id)" :aria-label="t('移除授权')" :data-tooltip="t('移除授权')" @click="run(() => sync.removeAccount(a.id))"><Trash2 :size="14" /></button>
                  </div>
                </li>
              </ul>
            </section>
            <section class="connection-section">
              <h3 v-if="hasManaged">{{ kind === 'calendar' ? t('添加日历') : t('添加任务清单') }}</h3>
              <div :key="kind" class="connection-providers">
                <button v-for="(p, index) in providerChoices" :key="p.id" type="button" class="connection-provider" :style="{ '--i': index }" :title="p.name" :disabled="!sync.available || working" @click="chooseProvider(p.id)">
                  <PlanProviderIcon :provider="p.id" />
                  <span class="connection-provider-name">{{ p.name }}</span>
                  <ChevronRight :size="15" class="connection-provider-chevron" />
                </button>
                <button type="button" class="connection-provider" :style="{ '--i': providerChoices.length }" :disabled="working" @click="file?.click()">
                  <PlanProviderIcon provider="file" />
                  <span class="connection-provider-name">{{ t('导入 .ics 文件') }}</span>
                  <ChevronRight :size="15" class="connection-provider-chevron" />
                </button>
              </div>
              <p v-if="!sync.available" class="connection-note is-spaced">{{ t('账号同步在桌面版中使用。当前可导入文件，数据仅保存在{0}。', [workspace.isDemo ? t('此浏览器') : t('当前设备')]) }}</p>
            </section>
          </template>
          <template v-else-if="preview">
            <p class="connection-hint">{{ kind === 'calendar' ? t('找到 {0} 条日历事件。', [preview.items.length]) : t('找到 {0} 条任务。', [preview.items.length]) }} {{ t('同一 UID 再次导入会跳过，文件导入不建立持续同步。') }}</p>
            <details v-if="preview.warnings.length || preview.ignored" class="connection-warnings"><summary>{{ preview.warnings.length }} {{ t('条提示 ·') }} {{ preview.ignored }} {{ t('条未纳入') }}</summary><p v-for="warning in preview.warnings" :key="warning">{{ warning }}</p></details>
            <label class="connection-check"><input type="checkbox" :checked="selectedImports.size === preview.items.length && preview.items.length > 0" @change="selectedImports = ($event.target as HTMLInputElement).checked ? new Set(preview.items.map(i => i.id)) : new Set()" />{{ t('全选（已选') }} {{ selectedImports.size }} {{ t('条）') }}</label>
            <div class="connection-preview"><label v-for="item in preview.items" :key="item.id"><input type="checkbox" :checked="selectedImports.has(item.id)" @change="toggleImport(item.id, ($event.target as HTMLInputElement).checked)" /><span><strong>{{ item.value.name }}</strong><small>{{ item.value.allDay ? t('全天 · ') : '' }}{{ item.value.date || (item.value.start ? new Date(item.value.start).toLocaleString(uiLocale) : t('未安排')) }}</small></span></label></div>
            <label class="connection-field">{{ t('保存到') }}<select v-model="target" :aria-label="t('保存到')"><option value="personal">{{ t('个人') }}</option><option value="workspace" :disabled="!canWriteWorkspace">{{ t('当前工作区 ·') }} {{ workspace.workspace?.name || t('未打开') }}</option></select></label>
            <div class="connection-form-footer"><button class="connection-primary" :disabled="working || !!sync.busy || !selectedImports.size || (target === 'workspace' && !canWriteWorkspace)" @click="importFile">{{ working ? t('正在导入…') : t('导入 {0} 条', [selectedImports.size]) }}</button></div>
          </template>
          <template v-else-if="provider">
            <p class="connection-hint">{{ provider.hint }}</p>
            <form v-if="!account" class="connection-form" @submit.prevent="connect">
              <div class="connection-field">
                <span>{{ t('连接名称') }}</span>
                <div class="connection-name-row">
                  <input v-model="label" required maxlength="80" autocomplete="off" :aria-label="t('连接名称')" />
                  <select
                    v-if="serverPresets.length"
                    class="connection-preset-select"
                    :value="caldavPresetId"
                    :aria-label="provider.id === 'feishu' ? t('服务区域') : t('快捷预设')"
                    @change="onServerPresetChange"
                  >
                    <option v-if="provider.id === 'caldav'" value="">{{ t('快捷预设') }}</option>
                    <option v-for="preset in serverPresets" :key="preset.id" :value="preset.id">{{ preset.name }}</option>
                  </select>
                </div>
                <p v-if="activeServerPreset?.hint" class="connection-note">{{ activeServerPreset.hint }}</p>
              </div>
              <template v-if="isOAuthProvider(provider.id)">
                <p class="connection-note">{{ t('当前构建需要配置自己的 OAuth 应用。') }}{{
                  provider.id === 'google'
                    ? t('使用 Google Cloud 的桌面应用客户端，并启用 Calendar API。')
                    : provider.id === 'google_tasks'
                      ? t('使用 Google Cloud 的桌面应用客户端，并启用 Tasks API。')
                      : provider.id === 'outlook'
                        ? t('使用 Microsoft Entra 公共客户端，允许个人/组织账号，配置桌面应用回调 http://localhost 并授予 Calendars.ReadWrite。')
                        : provider.id === 'microsoft'
                          ? t('使用 Microsoft Entra 公共客户端，允许个人账号，配置桌面应用回调 http://localhost 并授予 Tasks.ReadWrite。')
                          : provider.id === 'dida365'
                            ? t('在滴答清单开放平台创建应用，配置回调 http://127.0.0.1 并填写 Client ID 与 Client Secret。')
                            : t('在 TickTick Open API 平台创建应用，配置回调 http://127.0.0.1 并填写 Client ID 与 Client Secret。')
                }}</p>
                <label class="connection-field">{{ t('应用 Client ID') }}<input v-model="clientId" required autocomplete="off" /></label>
                <label v-if="['google', 'google_tasks', 'dida365', 'ticktick'].includes(provider.id)" class="connection-field">{{ ['dida365', 'ticktick'].includes(provider.id) ? 'Client Secret' : t('Client Secret（若应用提供）') }}<input v-model="clientSecret" type="password" :required="['dida365', 'ticktick'].includes(provider.id)" autocomplete="off" /></label>
              </template>
              <template v-else-if="provider.id === 'ics'">
                <label class="connection-field">{{ t('订阅地址（HTTPS 或 WebCal）') }}<input v-model="server" type="text" required placeholder="https://calendar.example.com/feed.ics" autocomplete="url" /></label>
                <p class="connection-note">{{ t('支持 https:// 或 webcal:// 链接，仅作只读定时拉取，不会向远端回写。') }}</p>
              </template>
              <template v-else>
                <template v-if="provider.id !== 'todoist'"><label class="connection-field">{{ t('服务器') }}<input v-model="server" type="url" required placeholder="https://calendar.example.com/" autocomplete="url" /></label><label class="connection-field">{{ provider.id === 'icloud' ? t('Apple 账号') : t('用户名') }}<input v-model="username" required autocomplete="username" /></label></template>
                <label class="connection-field">{{ provider.id === 'todoist' ? 'API Token' : provider.id === 'icloud' ? t('App 专用密码') : t('密码 / 应用密码') }}<input v-model="password" type="password" required autocomplete="new-password" /></label>
              </template>
              <p v-if="provider.id !== 'ics'" class="connection-note">{{ t('凭据保存在此设备的系统凭据库，不写入工作区文件。') }}</p>
              <div class="connection-form-footer"><span v-if="working">{{ isOAuthProvider(provider.id) ? t('请在浏览器完成授权…') : t('正在读取清单…') }}</span><button class="connection-primary" type="submit" :disabled="working || !!sync.busy">{{ isOAuthProvider(provider.id) ? t('在浏览器中授权') : provider.id === 'ics' ? t('验证并读取订阅') : t('连接并读取清单') }}</button></div>
            </form>
            <form v-else class="connection-form" @submit.prevent="enable">
              <label class="connection-field">{{ kind === 'calendar' ? t('选择日历') : t('选择任务清单') }}<select v-model="collectionId" required><option v-for="c in collections" :key="c.id" :value="c.id">{{ c.name }}{{ c.writable ? '' : t('（只读）') }}</option></select></label>
              <label class="connection-field">{{ t('保存到') }}<select v-model="target" :aria-label="t('保存到')"><option value="personal">{{ t('个人（独立云日历类别）') }}</option><option value="workspace" :disabled="!canWriteWorkspace">{{ t('当前工作区 ·') }} {{ workspace.workspace?.name || t('未打开') }}</option></select></label>
              <p v-if="target === 'workspace' && isSharedWorkspace" class="connection-warning" role="status">
                {{ t('此连接同步的事项将写入工作区文件，对所有工作区成员可见。协作工作区建议使用「仅接收」模式。') }}
              </p>
              <fieldset class="connection-direction"><legend>{{ t('同步方式') }}</legend><label><input v-model="direction" type="radio" value="both" :disabled="!selectedCollection?.writable" />{{ t('双向同步') }}</label><label><input v-model="direction" type="radio" value="pull" />{{ t('仅接收远端更新') }}</label></fieldset>
              <p v-if="target === 'workspace' && isSharedWorkspace && direction === 'both'" class="connection-warning" role="status">
                {{ t('请避免多名成员同时将同一个外部日历双向同步到此工作区，以免产生重复或冲突。') }}
              </p>
              <div class="connection-field">
                <span>{{ t('日历颜色') }}</span>
                <div class="connection-palette" role="radiogroup" :aria-label="t('日历颜色')">
                  <button
                    v-for="swatch in CONNECTION_COLORS"
                    :key="swatch.id"
                    type="button"
                    class="connection-swatch"
                    :class="{ 'is-selected': color === swatch.id }"
                    :style="{ '--swatch': swatch.css }"
                    :aria-label="t('{0}色', [swatch.label])"
                    :aria-pressed="color === swatch.id"
                    @click="color = swatch.id"
                  />
                </div>
              </div>
              <p class="connection-note">{{ t('本地其他内容不会自动上传；新建事件或任务时可直接选择保存到此日历/清单。重复事项在来源应用编辑；删除或归档不会自动永久删除另一端内容。日历读取过去一年至未来两年。') }}</p>
              <div class="connection-form-footer"><button class="connection-primary" type="submit" :disabled="working || !!sync.busy || !selectedCollection || (target === 'workspace' && !canWriteWorkspace)">{{ kind === 'calendar' ? t('启用日历同步') : t('启用 Todo 同步') }}</button></div>
            </form>
          </template>
          <input ref="file" type="file" accept=".ics,text/calendar" class="connection-file-input" :aria-label="t('选择 iCalendar 文件')" @change="readFile" />
        </div>
        </div>
      </section>
    </ModalBackdrop>
  </Teleport>
</template>

<style scoped>
@layer components {
.plan-connections-backdrop { z-index: 95; padding: 20px; }
.plan-connections { width: min(480px, 100%); max-height: min(760px, 90dvh); display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--line); border-radius: var(--radius-dialog, 14px); background: var(--paper); color: var(--text); box-shadow: var(--dialog-shadow, 0 24px 80px #00000026, 0 4px 16px #00000014); outline: none; }
.connection-header { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 12px 4px 20px; }
.connection-header-title { display: flex; align-items: center; gap: 10px; min-width: 0; }
.connection-header-title > .icon-button { margin-left: -8px; }
h2 { margin: 0; font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
h3 { margin: 0 0 10px; font-size: 12px; font-weight: 500; color: var(--muted); }
p { margin: 0; }
.connection-tabs { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: var(--hover); }
.connection-tabs button { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 9px; border-radius: 6px; color: var(--muted); font-size: 12px; transition: background-color var(--motion-quick, 140ms) var(--ease-standard), color var(--motion-quick, 140ms) var(--ease-standard), box-shadow var(--motion-quick, 140ms) var(--ease-standard); }
.connection-tabs button:not(:disabled):hover { color: var(--text); }
.connection-tabs button[aria-pressed='true'] { background: var(--paper); color: var(--text); box-shadow: 0 1px 2px #0000001a, 0 0 0 1px var(--line); }
.connection-sizer { flex: 1; min-height: 0; overflow-y: auto; }
.connection-content { padding: 10px 20px 20px; display: flex; flex-direction: column; gap: 18px; }
.connection-name-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
.connection-name-row input { flex: 1; min-width: 0; }
.connection-name-row .connection-preset-select { flex: 0 0 auto; width: auto; max-width: 44%; }
.connection-content > .connection-alert + .connection-alert { margin-top: -14px; }
.connection-note, .connection-hint { font-size: 12px; color: var(--muted); line-height: 1.7; }
.connection-hint { margin-bottom: -6px; }
.connection-note.is-spaced { margin-top: 10px; }
/* Provider picker — same rhythm as the mail provider grid. */
.connection-providers { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.connection-provider { --i: 0; display: flex; align-items: center; gap: 10px; height: 46px; padding: 0 10px; border: 1px solid var(--line); border-radius: var(--radius-card, 10px); background: var(--paper); color: var(--text); font-size: 13px; text-align: left; animation: tano-rise-in var(--motion-spring, 380ms) var(--ease-spring-smooth) both; animation-delay: calc(40ms + var(--i) * 28ms); transition: background-color var(--motion-quick, 140ms) var(--ease-standard), border-color var(--motion-quick, 140ms) var(--ease-standard), box-shadow var(--motion-base, 220ms) var(--ease-standard); }
.connection-provider :deep(.plan-provider-icon) { width: 26px; height: 26px; }
.connection-provider :deep(.plan-provider-icon img) { width: 20px; height: 20px; }
.connection-provider:not(:disabled):hover { background: var(--surface); border-color: var(--control-border); box-shadow: 0 2px 8px #0000000a; }
.connection-provider-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.connection-provider-chevron { flex-shrink: 0; color: var(--muted); opacity: 0; translate: -4px 0; transition: opacity var(--motion-quick, 140ms) var(--ease-standard), translate var(--motion-spring, 380ms) var(--ease-spring); }
.connection-provider:not(:disabled):is(:hover, :focus-visible) .connection-provider-chevron { opacity: 1; translate: 0 0; }
button:disabled { opacity: 0.5; cursor: not-allowed; }
/* Managed connections and accounts. */
.connection-list { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.connection-row { display: grid; gap: 10px; padding: 10px 10px 10px 10px; border: 1px solid var(--line); border-radius: var(--radius-card, 10px); transition: opacity var(--motion-quick, 140ms) var(--ease-standard); }
.connection-row-main { display: flex; align-items: center; gap: 10px; min-width: 0; }
.connection-row.is-off .connection-row-text, .connection-row.is-off .connection-badge { opacity: 0.6; }
.connection-row-text { flex: 1; min-width: 0; display: grid; gap: 2px; }
.connection-row-text strong { font-size: 13px; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.connection-row-text span { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.connection-row .icon-button { flex: none; width: 28px; height: 28px; }
.connection-row .icon-button.danger:not(:disabled):hover { color: #c24141; background: #c241410f; }
.connection-row .icon-button.is-spinning svg { animation: connection-spin 900ms linear infinite; }
@keyframes connection-spin { to { rotate: 360deg; } }
.connection-badge { position: relative; flex: none; display: inline-grid; padding: 0; border-radius: 8px; }
.connection-badge::after { content: ''; position: absolute; right: -3px; bottom: -3px; width: 10px; height: 10px; border-radius: 999px; background: var(--swatch); box-shadow: 0 0 0 2px var(--paper); }
button.connection-badge:hover::after { scale: 1.2; }
button.connection-badge { transition: scale var(--motion-quick, 140ms) var(--ease-standard); }
.connection-link { display: inline-flex; align-items: center; gap: 3px; height: 28px; padding: 0 8px; border-radius: 6px; color: var(--text-secondary); font-size: 12px; white-space: nowrap; }
.connection-link:not(:disabled):hover { background: var(--hover); color: var(--text); }
.connection-switch { position: relative; flex: none; display: inline-flex; margin-left: 4px; cursor: pointer; }
.connection-switch input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: inherit; }
.connection-switch span { width: 28px; height: 16px; border-radius: 999px; background: var(--control-border); transition: background-color var(--motion-quick, 140ms) var(--ease-standard); }
.connection-switch span::after { content: ''; display: block; width: 12px; height: 12px; margin: 2px; border-radius: 999px; background: #fff; box-shadow: 0 1px 2px #0003; transition: translate var(--motion-spring, 380ms) var(--ease-spring); }
.connection-switch input:checked + span { background: var(--green-fill); }
.connection-switch input:checked + span::after { translate: 12px 0; }
.connection-switch input:disabled + span { opacity: 0.5; }
.connection-switch input:focus-visible + span { outline: 2px solid var(--green); outline-offset: 2px; }
.connection-palette { display: flex; align-items: center; gap: 8px; }
.connection-palette.is-inline { padding: 2px 0 0 40px; animation: tano-fade-in var(--motion-base, 220ms) var(--ease-standard) both; }
.connection-swatch { width: 18px; height: 18px; border-radius: 999px; background: var(--swatch); border: 2px solid transparent; padding: 0; transition: scale var(--motion-quick, 140ms) var(--ease-standard); }
.connection-swatch:not(:disabled):hover { scale: 1.12; }
.connection-swatch.is-selected { box-shadow: 0 0 0 2px var(--paper), 0 0 0 4px var(--swatch); }
/* Alerts. */
.connection-alert { display: flex; align-items: flex-start; gap: 7px; padding: 9px 11px; border-radius: 8px; font-size: 12px; line-height: 1.6; }
.connection-alert > svg { flex-shrink: 0; margin-top: 2px; }
.connection-alert > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.connection-alert.is-error { background: #c5555510; color: #b14949; }
.connection-alert.is-success { background: color-mix(in srgb, var(--green) 9%, transparent); color: var(--green); }
.connection-alert.is-inline { margin-left: 40px; }
.connection-warning { padding: 9px 11px; border-radius: 8px; background: color-mix(in srgb, var(--warning, #d97706) 10%, transparent); color: var(--warning, #b45309); font-size: 12px; line-height: 1.6; }
/* Forms. */
.connection-form { display: grid; gap: 16px; }
.connection-field { display: grid; gap: 7px; font-size: 12px; color: var(--text-secondary); }
.connection-field input, .connection-field select { width: 100%; min-width: 0; height: 34px; padding: 6px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper); color: var(--text); font: inherit; font-size: 13px; transition: border-color var(--motion-quick, 140ms) var(--ease-standard); }
.connection-field input:hover, .connection-field select:hover { border-color: var(--control-border); }
.connection-direction { display: flex; gap: 22px; padding: 0; margin: 0; border: 0; font-size: 12px; color: var(--text-secondary); }
.connection-direction legend { margin-bottom: 9px; padding: 0; }
.connection-direction label { display: flex; align-items: center; gap: 6px; color: var(--text); }
.connection-check { display: flex; align-items: center; gap: 7px; font-size: 12px; line-height: 1.6; }
input[type='checkbox'], input[type='radio'] { accent-color: var(--green); }
.connection-form-footer { display: flex; justify-content: flex-end; align-items: center; gap: 12px; font-size: 12px; color: var(--muted); }
.connection-primary { height: 32px; padding: 0 16px; border-radius: 8px; color: var(--on-accent, white); background: var(--green-fill); font-size: 12px; font-weight: 500; transition: filter var(--motion-quick, 140ms) var(--ease-standard); }
.connection-primary:not(:disabled):hover { filter: brightness(1.06); }
.connection-preview { max-height: 260px; overflow: auto; margin: -8px 0 0; border: 1px solid var(--line); border-radius: var(--radius-card, 10px); }
.connection-preview label { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-bottom: 1px solid var(--line); }
.connection-preview label:last-child { border-bottom: 0; }
.connection-preview strong { font-size: 13px; font-weight: 500; }
.connection-preview small { display: block; color: var(--muted); font-size: 11px; margin-top: 3px; }
.connection-file-input { display: none; }
.connection-warnings, .connection-conflicts { font-size: 12px; line-height: 1.6; color: var(--muted); }
.connection-conflicts { margin-left: 40px; }
summary { cursor: pointer; }
.connection-conflicts article { margin: 10px 0; padding: 10px; border: 1px solid var(--line); border-radius: 8px; }
.connection-conflicts button { margin-top: 8px; color: var(--green); }
.conflict-versions { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 8px; }
.conflict-versions p { white-space: pre-wrap; overflow-wrap: anywhere; }
button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid var(--green); outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .connection-provider, .connection-palette.is-inline { animation: none; }
  .connection-row .icon-button.is-spinning svg { animation: none; }
}
@media (max-width: 560px) {
  .plan-connections-backdrop { padding: 12px; }
  .connection-header { flex-wrap: wrap; }
  .connection-content { padding: 14px 16px 18px; }
  .connection-providers { grid-template-columns: 1fr; }
}
}
</style>
