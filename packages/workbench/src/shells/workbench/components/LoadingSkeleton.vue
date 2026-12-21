<script setup lang="ts">
import { t } from '../../../i18n/i18n';
import { startupSkeleton } from '../../../shell/startup-skeleton';
import '../../../styles/overlays/loading-skeleton.css';
withDefaults(defineProps<{ variant?: 'shell' | 'document' | 'editor' | 'list' | 'tree' | 'spreadsheet'; rows?: number; label?: string }>(), { variant: 'list', rows: 4 });
</script>

<template>
  <div
    class="loading-skeleton"
    :class="`loading-skeleton-${variant}`"
    :data-preview-kind="variant === 'spreadsheet' ? 'spreadsheet' : undefined"
    role="status"
    aria-busy="true"
    :aria-label="label || t('正在加载…')"
  >
    <div v-if="variant === 'shell'" class="loading-skeleton-shell-content" v-html="startupSkeleton" />
    <div v-else-if="variant === 'tree'" class="tano-skeleton-tree" aria-hidden="true">
      <div v-for="row in rows" :key="row" class="tano-skeleton-tree-row">
        <span class="tano-skeleton-bar tano-skeleton-icon" />
        <span class="tano-skeleton-tree-label"><span class="tano-skeleton-bar" /></span>
      </div>
    </div>
    <div v-else :class="`tano-skeleton-${variant}`" aria-hidden="true"><span v-for="row in rows" :key="row" class="tano-skeleton-bar" /></div>
  </div>
</template>

<style scoped>
.loading-skeleton { color: var(--text, #252820); }
.loading-skeleton-shell, .loading-skeleton-shell-content { display: flex; flex: 1; min-height: 0; width: 100%; }
.loading-skeleton-shell { min-height: 100%; }
.loading-skeleton-document { flex: 1; }
</style>
