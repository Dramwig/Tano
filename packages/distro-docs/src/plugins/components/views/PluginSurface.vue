<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import { computed, ref, watch } from 'vue';
import type { PluginViewNode as ViewNode } from '@tano.page/protocol';
import type { PluginRuntimeState } from '@tano.page/workbench/plugins/host';
import type { PluginInteraction, PluginWorkbenchView } from '@tano.page/workbench/plugins/workbench';
import { vScrollFade } from '@tano.page/workbench/shell/layout/scroll-fade';
import PluginViewNode from './PluginViewNode.vue';
import PluginCustomView from './PluginCustomView.vue';

const props = defineProps<{ view: PluginWorkbenchView; workspaceId: string; runtime?: PluginRuntimeState;
  execute: (interaction: PluginInteraction) => Promise<void>; compact?: boolean; canAuthorize?: boolean; scrollFade?: boolean }>();
const emit = defineEmits<{ authorize: []; openDetails: [] }>();
const tree = computed(() => props.runtime?.views.find(view => view.id === props.view.id)?.tree);
const custom = computed(() => props.runtime?.views.find(view => view.id === props.view.id)?.custom);
const values = ref<Record<string, string>>({});
const error = ref('');
const pending = ref(false);
let generation = 0;
watch([() => props.workspaceId, () => props.view.key, () => props.runtime?.instanceId], () => {
  generation++; values.value = {}; error.value = ''; pending.value = false;
}, { immediate: true });
watch([tree, () => props.workspaceId, () => props.view.key, () => props.runtime?.instanceId], ([current]) => {
  const keys = new Set<string>();
  const visit = (node: ViewNode) => {
    if (node.type === 'input') { keys.add(node.key); values.value[node.key] ??= node.value; }
    if (node.type === 'stack') node.children.forEach(visit);
  };
  if (current) visit(current);
  for (const key of Object.keys(values.value)) if (!keys.has(key)) delete values.value[key];
}, { immediate: true });
async function action(action: string) {
  if (!props.runtime || props.runtime.status !== 'running' || pending.value) return;
  const current = generation;
  pending.value = true; error.value = '';
  try { await props.execute({ workspaceId: props.workspaceId, pluginId: props.view.pluginId, instanceId: props.runtime.instanceId,
    kind: 'action', name: props.view.id, payload: { action, values: { ...values.value } } }); }
  catch (cause) { if (current === generation) error.value = String(cause); }
  finally { if (current === generation) pending.value = false; }
}
</script>
<template>
  <section
    v-scroll-fade="Boolean(scrollFade) && !(view.layout === 'fill' && custom && runtime?.status === 'running')"
    class="plugin-surface"
    :class="{
      'plugin-surface-fill': view.layout === 'fill' && custom && runtime?.status === 'running',
      'plugin-surface-compact': compact,
      'plugin-surface-compact-custom': compact && custom && runtime?.status === 'running',
    }"
    :data-plugin="view.pluginId"
    :data-layout="view.layout ?? 'contained'"
    :aria-label="`${view.pluginName} · ${view.label}`"
  >
    <header><div><h2>{{ view.label }}</h2><span>{{ view.pluginName }}</span></div><span>{{ runtime ? { idle: t('待唤醒'), loading: t('加载中'), running: t('运行中'), blocked: t('等待授权或运行环境'), error: t('已停止') }[runtime.status] : t('未运行') }}</span></header>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="runtime?.message" :role="runtime.status === 'error' ? 'alert' : 'status'">{{ runtime.message }}</p>
    <PluginCustomView v-if="custom && runtime?.status === 'running'" :bundle="custom.bundle" :state="custom.state" :workspace-id="workspaceId" :plugin-id="view.pluginId" :instance-id="runtime.instanceId" :view-id="view.id" :fill="view.layout === 'fill'" :compact="compact" :execute="execute" />
    <PluginViewNode v-else-if="tree" :node="tree" :values="values" :disabled="pending || runtime?.status !== 'running'"
      @input="(key, value) => values[key] = value" @action="action" />
    <div v-else-if="runtime?.status === 'blocked' && canAuthorize" class="blocked-actions">
      <p class="empty">{{ t('确认此插件权限后即可在当前设备运行。') }}</p>
      <div class="blocked-buttons">
        <button type="button" class="surface-btn primary" @click="emit('authorize')">{{ t('信任并授权运行') }}</button>
        <button type="button" class="surface-btn secondary" @click="emit('openDetails')">{{ t('查看详情') }}</button>
      </div>
    </div>
    <p v-else class="empty">{{ runtime?.status === 'blocked' ? t('请在插件中心检查设备授权与运行环境。') : t('插件尚未提供此视图内容。') }}</p>
  </section>
</template>
<style scoped>
.plugin-surface { flex: 1; min-width: 0; min-height: 0; overflow: auto; padding: 20px; color: var(--text); font-size: 13px; }
.plugin-surface-compact { flex: 0 0 auto; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface, var(--paper)); }
.plugin-surface-compact > header { margin-bottom: 8px; }
.plugin-surface-compact h2 { font-size: 13px; font-weight: 600; margin: 0 0 2px; }
.plugin-surface-compact-custom { padding: 4px 2px; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; background: transparent; overflow: hidden; }
.plugin-surface-compact-custom > header { display: none; }
.plugin-surface-fill { display: flex; flex-direction: column; height: 100%; padding: 0; overflow: hidden; }
.plugin-surface-fill > header { display: none; }
header { display: flex; align-items: start; justify-content: space-between; gap: 12px; margin-bottom: 18px; }
h2 { font-size: 18px; margin: 0 0 4px; }
header span, .empty { color: var(--muted); font-size: 12px; }
.blocked-actions { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; }
.blocked-buttons { display: flex; flex-wrap: wrap; gap: 8px; }
.surface-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 32px; padding: 6px 14px; border-radius: 6px; font-size: 12px; font-weight: 500; cursor: pointer; }
.surface-btn.primary { background: var(--accent, var(--text)); color: var(--accent-contrast, var(--paper)); border: 1px solid transparent; }
.surface-btn.secondary { background: var(--paper); color: var(--text-secondary); border: 1px solid var(--line); }
p { overflow-wrap: anywhere; }
[role="alert"] { color: var(--danger, #b33); }
</style>
