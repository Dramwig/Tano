<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import { computed, ref } from 'vue';
import { ArrowUpRight, CircleArrowUp, CircleCheck, Download, ExternalLink, Info, LoaderCircle, RefreshCw, RotateCw, ShieldAlert, TriangleAlert } from 'lucide-vue-next';
import type { SettingsSnapshot } from '@tano.page/workbench/settings/settings-window';
import { openExternalUrl } from '@tano.page/workspace/files/attachments';
import { useUpdatesStore } from '../store';
import { resolveUpdateView, type UpdateAction, type UpdateAdvisorySource } from '../update-view';

const props = withDefaults(defineProps<{
  /** Current app version; falls back to the native updater status. */
  version?: string;
  /** False on hosts without a native updater (web, mobile): only the advisory is shown. */
  updater?: boolean;
  advisory?: UpdateAdvisorySource;
  remote?: boolean;
  remoteState?: SettingsSnapshot['updates'];
}>(), { updater: true });
const emit = defineEmits<{ activate: [] }>();
const updates = props.updater ? useUpdatesStore() : undefined;
const state = computed(() => (props.updater ? props.remoteState ?? updates?.state : undefined));
const version = computed(() => props.version || state.value?.status?.currentVersion || '');
const view = computed(() => resolveUpdateView({ version: version.value, updater: state.value, advisory: props.advisory?.current }));
const externalError = ref('');
const actionError = computed(() => state.value?.error || '');
const notesUrl = computed(() => {
  const url = props.advisory?.current?.releaseNotesUrl;
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) return parsed.href;
    } catch { /* fall back to the public release list */ }
  }
  return 'https://github.com/Dramwig/Tano/releases';
});
const showNotes = computed(() => !!view.value?.nextVersion && !view.value.actions.some(action => action.kind === 'open-release'));
const progressStyle = computed(() => {
  const value = view.value?.progress?.value;
  return value === undefined ? undefined : { width: `${Math.round(value * 1000) / 10}%` };
});

async function openUrl(url: string) {
  externalError.value = '';
  try { await openExternalUrl(url); }
  catch (error) { externalError.value = String(error); }
}
function openManualRelease(url: string | null | undefined) {
  if (!url || !/^https:\/\/github\.com\/Dramwig\/Tano\/releases\/tag\/core-v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(url)) {
    externalError.value = t('Local 发行版链接无效');
    return;
  }
  void openUrl(url);
}
function openDownloads() {
  const status = state.value?.status;
  const localUrl = 'https://tano.page/zh-cn/download/#local';
  const storeUrl = 'https://apps.microsoft.com/detail/9P3925SGRTB0';
  const url = status?.channel === 'microsoft-store' && status.downloadUrl === storeUrl
    ? storeUrl
    : status?.downloadUrl === localUrl
      ? localUrl
      : 'https://tano.page/zh-cn/download/';
  void openUrl(url);
}
function run(action: UpdateAction) {
  if (view.value?.busy) return;
  externalError.value = '';
  switch (action.kind) {
    case 'open-release': openManualRelease(state.value?.candidate?.manualUrl); return;
    case 'open-downloads': openDownloads(); return;
  }
  if (props.remote) { emit('activate'); return; }
  if (action.kind === 'download') void updates?.download();
  else if (action.kind === 'install') void updates?.install();
  else {
    void updates?.check();
    void props.advisory?.check();
  }
}
</script>

<template>
  <div v-if="view" class="update-status" :data-tone="view.tone" :aria-busy="view.busy">
    <span class="update-status-icon" aria-hidden="true">
      <LoaderCircle v-if="view.busy" :size="18" class="update-spinner" />
      <CircleCheck v-else-if="view.tone === 'ok'" :size="18" />
      <CircleArrowUp v-else-if="view.tone === 'info'" :size="18" />
      <TriangleAlert v-else-if="view.tone === 'warn'" :size="18" />
      <ShieldAlert v-else-if="view.tone === 'danger'" :size="18" />
      <Info v-else :size="18" />
    </span>
    <div class="update-status-copy">
      <h4 role="status" aria-live="polite">{{ view.title }}</h4>
      <p class="update-status-detail">{{ view.detail }}</p>
      <div v-if="view.progress" class="update-progress">
        <span
          class="update-progress-track"
          :class="{ indeterminate: !progressStyle }"
          role="progressbar"
          :aria-label="view.title"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="view.progress.value === undefined ? undefined : Math.round(view.progress.value * 100)"
        ><span :style="progressStyle" /></span>
        <span class="update-progress-text">{{ view.progress.text }}</span>
      </div>
      <p v-if="actionError" class="update-error" role="alert">{{ actionError }}</p>
      <p v-if="externalError" class="update-error" role="alert">{{ externalError }}</p>
      <button v-if="showNotes" type="button" class="update-notes-link" @click="openUrl(notesUrl)">
        {{ t('查看更新说明') }}<ArrowUpRight :size="12" aria-hidden="true" />
      </button>
    </div>
    <div v-if="view.actions.length" class="update-status-actions">
      <button
        v-for="action in view.actions"
        :key="action.kind"
        type="button"
        class="update-button"
        :class="{ primary: action.primary }"
        :data-action="action.kind"
        :disabled="view.busy"
        @click="run(action)"
      >
        <Download v-if="action.kind === 'download'" :size="14" />
        <RotateCw v-else-if="action.kind === 'install'" :size="14" />
        <ExternalLink v-else-if="action.kind === 'open-release' || action.kind === 'open-downloads'" :size="13" />
        <RefreshCw v-else :size="14" />
        <span>{{ action.label }}</span>
      </button>
    </div>
    <p v-if="view.notice" class="update-notice" :data-tone="view.notice.tone">
      <ShieldAlert v-if="view.notice.tone === 'danger'" :size="14" aria-hidden="true" />
      <TriangleAlert v-else :size="14" aria-hidden="true" />
      <span>{{ view.notice.text }}</span>
    </p>
  </div>
</template>

<style scoped>
.update-status {
  --update-tone: var(--muted);
  --update-tone-bg: var(--hover);
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) auto;
  align-items: start;
  column-gap: 14px;
  font-size: 12px;
  line-height: 1.6;
}
.update-status[data-tone='ok'] { --update-tone: var(--green); --update-tone-bg: color-mix(in srgb, var(--green) 11%, transparent); }
.update-status[data-tone='info'] { --update-tone: var(--green); --update-tone-bg: color-mix(in srgb, var(--green) 11%, transparent); }
.update-status[data-tone='warn'] { --update-tone: var(--warning, #b45309); --update-tone-bg: color-mix(in srgb, var(--warning, #b45309) 12%, transparent); }
.update-status[data-tone='danger'] { --update-tone: var(--danger, #b42336); --update-tone-bg: color-mix(in srgb, var(--danger, #b42336) 11%, transparent); }
.update-status-icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  color: var(--update-tone);
  background: var(--update-tone-bg);
}
.update-status-copy {
  min-width: 0;
  padding-top: 1px;
}
.update-status-copy h4 {
  margin: 0;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
}
.update-status-copy p {
  margin: 2px 0 0;
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.update-status-detail {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  white-space: pre-line;
}
.update-status-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 1px;
}
.update-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 32px;
  padding: 6px 12px;
  border: 1px solid var(--line);
  border-radius: 7px;
  color: var(--text);
  background: var(--paper);
  box-shadow: 0 1px 2px #18212b08;
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.update-button:hover:not(:disabled) { border-color: var(--control-border); }
.update-button.primary {
  border-color: var(--green-fill, var(--green));
  color: var(--on-accent, #fff);
  background: var(--green-fill, var(--green));
}
.update-button.primary:hover:not(:disabled) {
  border-color: var(--green-fill-hover, var(--green-hover));
  background: var(--green-fill-hover, var(--green-hover));
}
.update-button:disabled { cursor: default; opacity: .55; }
.update-button:focus-visible,
.update-notes-link:focus-visible { outline: 2px solid var(--green); outline-offset: 2px; }
.update-progress {
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 420px;
  margin-top: 8px;
}
.update-progress-track {
  position: relative;
  flex: 1;
  height: 4px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--hover);
}
.update-progress-track > span {
  position: absolute;
  inset: 0 auto 0 0;
  width: 0;
  border-radius: inherit;
  background: var(--green);
  transition: width .2s ease;
}
.update-progress-track.indeterminate > span {
  width: 35%;
  animation: update-indeterminate 1.3s ease-in-out infinite;
}
.update-progress-text {
  flex: none;
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.update-notes-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-top: 4px;
  padding: 0;
  border: 0;
  color: var(--text-secondary);
  background: transparent;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.update-notes-link:hover { color: var(--text); text-decoration: underline; text-underline-offset: 2px; }
.update-status .update-error { color: var(--warning, #b45309); }
.update-notice {
  grid-column: 2 / -1;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 12px 0 0;
  padding: 9px 12px;
  border-radius: 8px;
  color: var(--text-secondary);
  background: var(--update-notice-bg, color-mix(in srgb, var(--warning, #b45309) 9%, transparent));
  font-size: 12px;
  line-height: 1.6;
}
.update-notice > svg { flex: none; margin-top: 3px; color: var(--warning, #b45309); }
.update-notice[data-tone='danger'] { --update-notice-bg: color-mix(in srgb, var(--danger, #b42336) 8%, transparent); }
.update-notice[data-tone='danger'] > svg { color: var(--danger, #b42336); }
.update-spinner { animation: update-spin 1s linear infinite; }
@keyframes update-spin { to { transform: rotate(360deg); } }
@keyframes update-indeterminate {
  from { left: -35%; }
  to { left: 100%; }
}
@media (prefers-reduced-motion: reduce) {
  .update-spinner, .update-progress-track.indeterminate > span { animation: none; }
  .update-progress-track > span { transition: none; }
}
@media (max-width: 600px) {
  .update-status { grid-template-columns: 32px minmax(0, 1fr); row-gap: 10px; }
  .update-status-actions { grid-column: 2; justify-content: flex-start; }
}
</style>
