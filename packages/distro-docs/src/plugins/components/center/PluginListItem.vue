<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n';
import { Check, LoaderCircle, MoreHorizontal } from 'lucide-vue-next';
import type { PluginManifest } from '@tano.page/protocol';
import type { PluginInstallScope } from '@tano.page/workbench/plugins/workspace-plugins';
import PluginIcon from '../PluginIcon.vue';

withDefaults(
  defineProps<{
    plugin: PluginManifest;
    installed?: boolean;
    enabled?: boolean;
    scope?: PluginInstallScope;
    showState?: boolean;
    factoryToggle?: boolean;
    toggleDisabled?: boolean;
    clickable?: boolean;
    busy?: boolean;
    pending?: boolean;
    source?: string;
    iconUrl?: string;
    iconDarkUrl?: string;
    iconBackground?: string;
    compatible?: boolean;
    withdrawn?: boolean;
    updateVersion?: string;
    remote?: boolean;
    catalogId?: string;
  }>(),
  { clickable: true, compatible: true },
);
const emit = defineEmits<{ details: []; install: []; toggle: [enabled: boolean] }>();
</script>

<template>
  <article
    class="plugin-entry"
    :class="{ 'is-installed': installed, 'is-disabled': showState && installed && !enabled }"
    :aria-label="plugin.name"
    :data-plugin-catalog-id="catalogId"
  >
    <!-- The main button stretches over the whole card (see ::before) so the entire card opens details. -->
    <button
      v-if="clickable"
      class="entry-main"
      :aria-label="t('查看{0}详情', [plugin.name])"
      @click="emit('details')"
    >
      <PluginIcon
        :id="plugin.id"
        :src="iconUrl"
        :dark-src="iconDarkUrl"
        :background="iconBackground ?? plugin.iconBackground"
        compact
      />
      <span class="entry-copy">
        <span class="entry-title">
          <strong :title="plugin.name">{{ plugin.name }}</strong>
          <span v-if="source" class="entry-badge">{{ source }}</span>
          <span v-if="showState && installed && scope === 'user'" class="entry-badge">{{ t('全局') }}</span>
        </span>
        <span class="entry-description" :title="plugin.description">{{ plugin.description }}</span>
      </span>
    </button>
    <div v-else class="entry-main entry-main-static">
      <PluginIcon
        :id="plugin.id"
        :src="iconUrl"
        :dark-src="iconDarkUrl"
        :background="iconBackground ?? plugin.iconBackground"
        compact
      />
      <span class="entry-copy">
        <span class="entry-title">
          <strong :title="plugin.name">{{ plugin.name }}</strong>
        </span>
        <span class="entry-description" :title="plugin.description">{{ plugin.description }}</span>
      </span>
    </div>
    <div class="entry-side">
      <template v-if="factoryToggle">
        <button
          type="button"
          class="entry-switch"
          :class="{ on: Boolean(enabled) }"
          role="switch"
          :aria-checked="Boolean(enabled)"
          :aria-label="t(enabled ? '停用{0}' : '启用{0}', [plugin.name])"
          :data-autp-id="`market-builtin-toggle-${plugin.id}`"
          :disabled="busy || toggleDisabled"
          @click="emit('toggle', !enabled)"
        >
          <span />
        </button>
      </template>
      <template v-else>
        <span v-if="withdrawn" class="entry-state">{{ t('已撤回') }}</span>
        <span v-else-if="!compatible" class="entry-state">{{ t('不兼容') }}</span>
        <button v-else-if="updateVersion" type="button" class="entry-install" @click="emit('details')">
          {{ t('可更新 v{0}', [updateVersion]) }}
        </button>
        <span v-if="showState && installed" class="entry-state" :class="{ enabled }">{{
          enabled ? t('已启用') : t('已停用')
        }}</span>
        <span v-else-if="installed" class="entry-installed"><Check :size="13" :stroke-width="2" />{{ t('已安装') }}</span>
        <button
          v-if="installed && !updateVersion && !withdrawn && compatible"
          type="button"
          class="entry-action"
          :aria-label="t('管理{0}', [plugin.name])"
          :data-tooltip="t('管理{0}', [plugin.name])"
          @click="emit('details')"
        >
          <MoreHorizontal :size="17" :stroke-width="1.7" />
        </button>
        <button
          v-else-if="!installed && !withdrawn && compatible"
          type="button"
          class="entry-install"
          :data-autp-id="catalogId ? 'market-install-' + catalogId : undefined"
          :class="{ pending }"
          :disabled="busy"
          :aria-label="remote ? t('查看版本') : (pending ? t('正在安装') : t('安装')) + plugin.name"
          @click="emit('install')"
        >
          <LoaderCircle v-if="pending" class="entry-spinner" :size="13" aria-hidden="true" />
          <span>{{ remote ? t('查看版本') : pending ? t('正在安装') : t('安装') }}</span>
        </button>
      </template>
    </div>
  </article>
</template>

<style scoped>
.catalog-icon { width: 34px; height: 34px; flex: none; object-fit: contain; border-radius: 8px; }
.entry-badge { max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.plugin-entry {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  min-height: 88px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--paper);
  transition:
    border-color var(--motion-quick) var(--ease-standard),
    box-shadow var(--motion-base) var(--ease-standard);
}
.plugin-entry:hover {
  border-color: var(--control-border);
  box-shadow: 0 6px 20px -12px rgb(0 0 0 / 18%);
}
.plugin-entry:has(.entry-main:focus-visible) {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.entry-main {
  display: flex;
  align-items: center;
  gap: 14px;
  flex: 1;
  min-width: 0;
  padding: 0;
  text-align: left;
  background: transparent;
}
.entry-main::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
}
.entry-main:focus-visible {
  outline: none;
}
.entry-main :deep(.plugin-icon) {
  transition: transform var(--motion-base) var(--ease-standard);
}
.plugin-entry:hover .entry-main :deep(.plugin-icon) {
  transform: translateY(-1px);
}
.is-disabled .entry-main :deep(.plugin-icon) {
  opacity: 0.5;
  filter: grayscale(1);
}
.entry-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.entry-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.entry-title strong {
  overflow: hidden;
  color: var(--text);
  font-size: 13.5px;
  font-weight: 500;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.entry-badge {
  flex: none;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--surface);
  color: var(--muted);
  font-size: 10.5px;
  line-height: 17px;
}
.entry-description {
  display: -webkit-box;
  overflow: hidden;
  color: var(--muted);
  font-size: 12px;
  line-height: 18px;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}
/* Controls sit above the stretched card button. */
.entry-side {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  flex: none;
  gap: 6px;
}
.entry-installed {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--muted);
  font-size: 12px;
}
.entry-action {
  display: grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: 8px;
  color: var(--muted);
}
.entry-action:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}
.entry-install {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 56px;
  height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.entry-install:hover:not(:disabled) {
  background: var(--selected);
}
.entry-install.pending {
  color: var(--muted);
  opacity: 1;
}
.entry-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  color: var(--muted);
  font-size: 11.5px;
}
.entry-state::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--switch-off);
}
.entry-state.enabled {
  color: var(--text-secondary);
}
.entry-state.enabled::before {
  background: var(--brand-green);
}
.entry-main-static::before {
  display: none;
}
.entry-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 34px;
  height: 20px;
  padding: 2px;
  border-radius: 999px;
  background: var(--switch-off);
  transition: background var(--motion-quick) var(--ease-standard);
}
.entry-switch.on {
  background: var(--brand-green);
}
.entry-switch span {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--paper);
  transition: transform var(--motion-quick) var(--ease-standard);
}
.entry-switch.on span {
  transform: translateX(14px);
}
.entry-switch:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.entry-spinner {
  animation: plugin-loading 1s linear infinite;
}
@keyframes plugin-loading {
  to {
    transform: rotate(360deg);
  }
}
@media (max-width: 480px) {
  .plugin-entry {
    gap: 8px;
    padding: 12px;
  }
  .entry-main {
    gap: 11px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .entry-spinner {
    animation: none;
  }
  .plugin-entry:hover .entry-main :deep(.plugin-icon) {
    transform: none;
  }
}
</style>
