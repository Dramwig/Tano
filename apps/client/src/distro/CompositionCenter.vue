<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue';
import {
  exportCompositionSelection, parseCompositionSelection, sandboxViewId,
  type CompositionSelection, type CompositionSession, type ProfileChange,
} from '@tano.page/workbench/distro/composition';

import type { SeedInstallation, SeedReview } from '@tano.page/workbench/seed';
import GeneratedModules from './GeneratedModules.vue';

const { session, installations, showSeedRecovery } = defineProps<{
  session: CompositionSession;
  installations: readonly SeedInstallation[];
  showSeedRecovery?: boolean;
}>();
const emit = defineEmits<{ review: [review: SeedReview]; openSeed: [] }>();
const { product, busy, error, open } = session;
const draft = shallowRef<CompositionSelection>(session.firstRun
  ? { ...session.selection, suites: (product.suites ?? []).filter(item => item.recommended).map(item => item.id) }
  : session.selection);
const name = ref('');
const showModules = ref(false);
const adopt = ref(false);
const imported = ref(false);
const choices = (product.suites ?? []).filter(item => !item.platforms || item.platforms.includes(session.context.platform));
const preview = computed(() => session.preview(draft.value, adopt.value));
const visible = computed(() => preview.value.modules.filter(item => item.available));
const modules = new Map(product.modules.map(item => [item.id, item]));
const label = (id: string) => modules.get(id)?.name ?? id;
const missing = computed(() => visible.value.filter(item => item.missing.length));
const candidates = computed(() => [...new Set(missing.value.flatMap(item =>
  item.missing.flatMap(key => item.possibleProviders[key] ?? [])))].filter(id => !visible.value.find(m => m.id === id)?.desired));
const homes = computed(() => [
  { id: 'view:modules', name: t('模块中心') },
  ...(preview.value.resolved.includes('tano.plans') ? [{ id: 'view:calendar', name: t('日历') }] : []),
  ...(preview.value.resolved.includes('tano.mail') ? [{ id: 'view:mail', name: t('邮箱') }] : []),
  ...(preview.value.resolved.includes('tano.assistant') ? [{ id: 'view:assistant', name: t('同页助手') }] : []),
  ...(preview.value.resolved.includes('tano.model-gateway-panel') ? [{ id: sandboxViewId('tano.model-gateway-panel', 'overview'), name: t('模型网关') }] : []),
]);
function toggle(id: string) {
  const selected = new Set(draft.value.suites);
  if (selected.has(id)) selected.delete(id); else selected.add(id);
  draft.value = { ...draft.value, suites: [...selected] };
  adopt.value = true;
}
function manual(id: string, value: string) {
  const selections = { ...draft.value.modules };
  if (value === 'follow') delete selections[id]; else selections[id] = value === 'on';
  draft.value = { ...draft.value, modules: selections };
}
function includeRequired() {
  for (const id of candidates.value) manual(id, 'on');
}
function setHome(event: Event) {
  draft.value = { ...draft.value, home: (event.target as HTMLSelectElement).value || undefined };
}
async function perform(action: () => Promise<unknown>) {
  try { await action(); } catch (cause) { error.value = String(cause); }
}
function change(action: ProfileChange) { void perform(() => session.apply(action, t('管理工作台档案'))); }
function create(copy: boolean) {
  const id = 'profile-' + crypto.randomUUID();
  const current = session.revision!.current;
  if (copy) change({ op: 'copy', id, from: current.id, name: name.value });
  else change({ op: 'create', id, name: name.value, selection: { version: 1, distroId: product.id, suites: [], modules: {} } });
}
function apply() {
  void perform(() => session.save(draft.value, imported.value ? t('导入档案选择') : t('应用套件与模块选择'), adopt.value));
}
function skip() {
  void perform(() => session.save({ version: 1, distroId: product.id, suites: [], modules: {} }, t('仅启用基座')));
}
// A later file, a local edit or a profile transition supersedes pending I/O.
const reading = ref(false);
let readVersion = 0;
function invalidateRead() {
  readVersion++;
  reading.value = false;
}
watch([draft, busy, open], invalidateRead, { flush: 'sync' });
onUnmounted(invalidateRead);
async function importFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file || busy.value) return;
  const version = ++readVersion;
  reading.value = true;
  try {
    const text = await file.text();
    if (version !== readVersion) return;
    const parsed = parseCompositionSelection(text, product.id);
    session.preview(parsed, true);
    draft.value = parsed;
    adopt.value = imported.value = true;
    error.value = '';
  } catch (cause) {
    if (version === readVersion) {
      error.value = t('导入失败，已保留导入前的草稿。') + ' ' + String(cause);
    }
  } finally {
    if (version === readVersion) reading.value = false;
  }
}
function exportFile() {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([exportCompositionSelection(session.selection)], { type: 'application/json' }));
  link.download = 'composition.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
</script>

<template>
  <Teleport to="body">
    <div class="composition-backdrop">
      <section class="center" role="dialog" aria-modal="true" :aria-label="t('套件与模块')">
        <header>
          <div><small>{{ t('同页') }} / {{ session.firstRun ? t('初次使用') : session.revision?.current.name }}</small>
            <h1>{{ session.firstRun ? t('选择你的工作台') : t('套件与模块') }}</h1></div>
          <button v-if="!session.firstRun" :disabled="busy" @click="open = false">{{ t('关闭') }}</button>
        </header>
        <div class="body">
          <p v-if="session.context.platform === 'web'">{{ t('浏览器演示 · 选择仅保存在当前浏览器。') }}</p>
          <p v-if="session.revision?.current.upgradeSnapshot && !adopt">{{ t('已保留升级前的功能。选择套件后，可先预览变化再应用。') }}</p>
          <details v-if="!session.firstRun && session.revision">
            <summary>{{ t('切换与管理档案') }}</summary>
            <div class="tools">
              <button v-for="p in session.revision.document.profiles" :key="p.id" :disabled="p.id === session.revision.current.id || busy"
                @click="change({ op: 'switch', id: p.id })">{{ p.name }}</button>
              <button v-if="session.revision.document.previousHash" @click="change({ op: 'rollback', hash: session.revision.document.previousHash })">{{ t('回到上个版本') }}</button>
            </div>
            <div class="tools">
              <input v-model.trim="name" :aria-label="t('档案名称')" :placeholder="t('档案名称')" />
              <button :disabled="!name || busy" @click="create(false)">{{ t('新建') }}</button>
              <button :disabled="!name || busy" @click="create(true)">{{ t('复制') }}</button>
              <button :disabled="!name || busy" @click="change({ op: 'rename', id: session.revision.current.id, name })">{{ t('重命名') }}</button>
              <button @click="exportFile">{{ t('导出选择') }}</button>
            </div>
          </details>
          <details><summary>{{ t('导入档案') }}</summary><input type="file" accept=".json" :disabled="busy" @change="importFile" /></details>
          <nav>
            <button :aria-pressed="!showModules" @click="showModules = false">{{ t('套件') }}</button>
            <button :aria-pressed="showModules" @click="showModules = true">{{ t('单个模块') }}</button>
          </nav>
          <div v-if="!showModules" class="cards">
            <button v-for="suite in choices" :key="suite.id" type="button" :aria-pressed="draft.suites.includes(suite.id)" @click="toggle(suite.id)">
              <span class="card-head">
                <strong>{{ t(suite.name) }}</strong>
                <span class="card-check" aria-hidden="true">{{ draft.suites.includes(suite.id) ? '✓' : '' }}</span>
              </span>
              <span class="card-desc">{{ t(suite.description ?? '') }}</span>
            </button>
          </div>
          <template v-else>
            <label v-for="item in visible" :key="item.id" class="module">
              <span>{{ label(item.id) }} · {{ modules.get(item.id)?.origin ?? 'factory' }}
                <small>{{ item.sources.map(s => s.kind === 'suite' ? t(choices.find(c => c.id === s.id)?.name ?? s.id) : ({ manual: t('手动'), base: t('基座'), seed: t('种子'), upgrade: t('升级保留'), generated: t('Agent 生成') })[s.kind]).join('、') || t('未选择') }}
                · {{ item.actual ?? t('尚未加载') }}</small>
              </span>
              <select :disabled="session.context.baseModules?.includes(item.id) && item.desired" :value="draft.modules[item.id] === undefined ? 'follow' : draft.modules[item.id] ? 'on' : 'off'"
                @change="manual(item.id, ($event.target as HTMLSelectElement).value)">
                <option value="follow">{{ t('跟随套件') }}</option><option value="on">{{ t('手动开') }}</option><option v-if="!session.context.baseModules?.includes(item.id)" value="off">{{ t('手动关') }}</option>
              </select>
            </label>
          </template>
          <GeneratedModules v-if="showModules" :records="installations" :session="session" :busy="busy" :choices="preview.installations"
            @prefer="manual" @review="emit('review', $event)" />
          <label class="module">{{ t('首页') }}
            <select :value="draft.home ?? ''" @change="setHome">
              <option value="">{{ t('自动选择') }}</option>
              <option v-if="draft.home && !homes.some(home => home.id === draft.home)" :value="draft.home">
                {{ draft.home }}
              </option>
              <option v-for="home in homes" :key="home.id" :value="home.id">{{ home.name }}</option>
            </select>
          </label>
          <section class="diff" aria-live="polite">
            <p v-for="item in preview.installations.filter(i => i.preference !== i.previousPreference)" :key="item.id">
              {{ item.id }} · {{ t('只记录偏好') }} · {{ item.preference === undefined ? t('跟随种子') : item.preference ? t('希望启用') : t('希望停用') }}
            </p>
            <p v-if="preview.enable.length">{{ t('启用') }} · {{ preview.enable.map(label).join('、') }}</p>
            <p v-if="preview.disable.length">{{ t('停用') }} · {{ preview.disable.map(label).join('、') }}</p>
            <p v-if="!preview.enable.length && !preview.disable.length">{{ t('当前没有模块启停变化。') }}</p>
            <p v-if="preview.absentModules.length || preview.absentSuites.length">{{ t('当前设备缺席') }} · {{ [...preview.absentModules, ...preview.absentSuites].join('、') }}</p>
            <p v-for="item in missing" :key="item.id">{{ t('{0} 等待 {1}', [label(item.id), item.missing.join('、')]) }}</p>
            <button v-if="candidates.length" @click="includeRequired">{{ t('同时启用 {0}', [candidates.map(label).join('、')]) }}</button>
          </section>
        </div>
        <footer>
          <p v-if="error" role="alert">{{ error }}</p>
          <button v-if="showSeedRecovery && !session.firstRun" type="button" class="ghost" data-seed-recovery @click="emit('openSeed')">{{ t('种子工作台与恢复') }}</button>
          <button v-if="session.pendingRefresh.value" :disabled="busy" @click="session.retryRefresh()">{{ t('重新载入档案') }}</button>
          <button v-if="session.firstRun" :disabled="busy" @click="skip">{{ t('跳过') }}</button>
          <button class="primary" :disabled="busy || reading" @click="apply">{{ busy ? t('正在处理…') : t('预览并应用') }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.composition-backdrop { position: fixed; inset: 0; z-index: 5000; background: rgba(15, 16, 18, 0.32); backdrop-filter: blur(2px); display: grid; place-items: center; }
.center { width: min(680px, 94vw); max-height: 88vh; background: var(--paper); color: var(--text); border: 1px solid var(--control-border); border-radius: 14px; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.16); display: flex; flex-direction: column; overflow: hidden; }
.body { overflow-y: auto; padding: 16px 24px 20px; display: flex; flex-direction: column; gap: 12px; }
header, footer, nav, .tools, .module { display: flex; gap: 8px; align-items: center; }
header { padding: 18px 24px 14px; justify-content: space-between; border-bottom: 1px solid var(--line); }
footer { padding: 14px 24px; border-top: 1px solid var(--line); justify-content: flex-end; background: var(--surface); }
nav { display: inline-flex; align-self: flex-start; gap: 4px; padding: 3px; border-radius: 9px; background: var(--surface); border: 1px solid var(--line); margin: 4px 0 2px; }
nav button { border: 0; background: transparent; padding: 5px 12px; border-radius: 6px; font-size: 12.5px; color: var(--muted); }
nav button[aria-pressed="true"] { background: var(--paper); color: var(--text); font-weight: 500; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08); }
.tools { flex-wrap: wrap; margin: 10px 0 2px; }
h1 { margin: 2px 0 0; font-size: 19px; font-weight: 600; letter-spacing: -0.3px; }
details { border: 1px solid var(--line); border-radius: 10px; background: var(--surface); padding: 8px 12px; }
summary { cursor: pointer; font-size: 13px; font-weight: 500; color: var(--text); }
small, .card-desc { display: block; color: var(--muted); font-size: 12px; line-height: 1.55; }
button, select, input { cursor: pointer; font: inherit; font-size: 12.5px; color: var(--text); background: var(--paper); border: 1px solid var(--control-border); padding: 6px 12px; border-radius: 8px; transition: background .14s ease, border-color .14s ease; }
input { cursor: text; }
button:hover:not(:disabled) { background: var(--hover); }
button:disabled { opacity: 0.45; cursor: not-allowed; }
.primary { background: var(--green-fill); border-color: var(--green-fill); color: var(--paper); font-weight: 500; }
.primary:hover:not(:disabled) { background: var(--green-fill-hover); border-color: var(--green-fill-hover); }
.ghost { margin-right: auto; background: transparent; border-color: transparent; color: var(--muted); }
.ghost:hover:not(:disabled) { background: var(--hover); color: var(--text); }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 10px; }
.cards button { text-align: left; padding: 14px 16px; border: 1px solid var(--line); border-radius: 10px; background: var(--paper); display: flex; flex-direction: column; gap: 6px; }
.cards button:hover:not(:disabled) { border-color: var(--control-border); background: var(--surface); }
.cards button[aria-pressed="true"] { border-color: var(--green-fill); background: var(--surface); box-shadow: inset 0 0 0 1px var(--green-fill); }
.card-head { display: flex; align-items: center; justify-content: space-between; width: 100%; gap: 8px; }
.card-head strong { font-size: 13.5px; font-weight: 600; color: var(--text); }
.card-check { width: 18px; height: 18px; border-radius: 999px; border: 1px solid var(--control-border); display: inline-grid; place-items: center; font-size: 11px; color: var(--paper); background: transparent; flex-shrink: 0; }
.cards button[aria-pressed="true"] .card-check { background: var(--green-fill); border-color: var(--green-fill); }
.module { justify-content: space-between; padding: 10px 0; border-bottom: 1px solid var(--line); font-size: 13px; }
.diff { font-size: 12.5px; line-height: 1.6; color: var(--muted); padding: 10px 14px; border-radius: 10px; background: var(--surface); border: 1px solid var(--line); }
.diff p { margin: 2px 0; }
[role=alert] { color: var(--danger); margin: 0 auto 0 0; font-size: 12.5px; }
</style>
