<script setup lang="ts">
/*
 * Attaches Tano's overlay scrollbar to a page-level scroll element rendered
 * elsewhere (document panes, data tables, metadata panel) with a label and a
 * keyboard-focusable track. The bars live inside the scroll element, so this
 * component renders nothing itself. Behaviour and styling live in
 * @tano.page/editor/overlay-scrollbar and styles/scrollbars.css.
 */
import { createOverlayScrollbar } from '@tano.page/editor/overlay-scrollbar';
import { t } from '@tano.page/workbench/i18n/i18n';
import { watch } from 'vue';

const props = defineProps<{ scrollElement?: HTMLElement }>();

watch(() => props.scrollElement, (element, _, cleanup) => {
  if (!element) return;
  const bars = createOverlayScrollbar(element, { axis: 'y', label: t('文档滚动条'), focusable: true });
  cleanup(() => bars.destroy());
}, { immediate: true, flush: 'post' });
</script>

<template>
  <!-- Bars are mounted inside the scroll element. -->
</template>
