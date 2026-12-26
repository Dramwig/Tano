<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, ref } from 'vue';
import { t } from '@tano.page/workbench/i18n';
import { pluginCatalogIndexUrl } from '@tano.page/workbench/plugins/catalog';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import PluginDialog from '../components/PluginDialog.vue';

const props = defineProps<{ loading: readonly string[] }>();
const emit = defineEmits<{ close: []; refresh: [sourceId: string] }>();
const store = useWorkspaceStore();
const url = ref('');
const label = ref('');
const error = ref('');
const validUrl = computed(() => {
  try { return pluginCatalogIndexUrl(url.value.trim()); } catch { return undefined; }
});
const results = computed(() => new Map(store.loadedPluginCatalogs.map(entry => [entry.source.id, entry])));
function mutate(action: () => void) {
  error.value = '';
  try { action(); } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
}
function add() {
  if (!validUrl.value) return;
  mutate(() => {
    const source = store.addCatalogSource(validUrl.value!, label.value);
    url.value = '';
    label.value = '';
    emit('refresh', source.id);
  });
}
function toggle(id: string, enabled: boolean) {
  mutate(() => {
    store.toggleCatalogSource(id, enabled);
    if (enabled) emit('refresh', id);
  });
}
</script>

<template>
  <PluginDialog :title="t('目录源')" @close="emit('close')">
    <p v-if="!store.catalogSources.length">{{ t('尚未配置在线插件目录。') }}</p>
    <ul v-else class="sources">
      <li v-for="source in store.catalogSources" :key="source.id">
        <strong>{{ source.kind === 'official' ? t(source.label) : source.label }}</strong>
        <code>{{ source.url }}</code>
        <small v-if="props.loading.includes(source.id)" role="status">{{ t('正在加载…') }}</small>
        <small v-else-if="results.get(source.id)?.error" class="source-error" role="alert">{{ results.get(source.id)?.error }}</small>
        <small v-else-if="results.get(source.id)?.catalog">{{ t('{0} 个版本', [results.get(source.id)!.catalog!.releases.length]) }}</small>
        <small v-else-if="!source.enabled">{{ t('已停用') }}</small>
        <div class="source-actions">
          <label v-if="source.kind === 'custom'">
            <input type="checkbox" :checked="source.enabled" @change="toggle(source.id, ($event.target as HTMLInputElement).checked)" />
            {{ t('已启用') }}
          </label>
          <button type="button" class="pc-button pc-secondary" :disabled="!source.enabled || props.loading.includes(source.id)"
            @click="emit('refresh', source.id)">{{ t('刷新目录') }}</button>
          <button v-if="source.kind === 'custom'" type="button" class="pc-button pc-secondary"
            @click="mutate(() => store.removeCatalogSource(source.id))">{{ t('移除') }}</button>
        </div>
      </li>
    </ul>
    <form class="source-form" @submit.prevent="add">
      <h3>{{ t('添加自定义目录源') }}</h3>
      <p>{{ t('目录源仅保存在此设备。安装代码插件后需要另行授权。') }}</p>
      <label>{{ t('目录地址') }}<input v-model="url" type="url" maxlength="2048" required placeholder="https://example.com/index.json" /></label>
      <small v-if="url && !validUrl" class="source-error" role="status">{{ t('请输入无凭据、查询参数或片段的 HTTPS /index.json 地址。') }}</small>
      <label>{{ t('名称（选填）') }}<input v-model="label" maxlength="100" /></label>
      <p v-if="error" class="source-error" role="alert">{{ error }}</p>
      <button type="submit" class="pc-button pc-primary" :disabled="!validUrl">{{ t('添加目录源') }}</button>
    </form>
  </PluginDialog>
</template>

<style scoped>
.sources, .source-form, .sources li { display: grid; gap: 8px; }
.sources { list-style: none; padding: 0; }
.sources li { padding: 10px 0; border-bottom: 1px solid var(--line); }
.sources code { overflow-wrap: anywhere; }
.source-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.source-form label { display: grid; gap: 4px; }
.source-form input { padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; }
.source-form button { justify-self: start; }
.source-error { color: var(--danger); }
</style>
