<script setup lang="ts">
import { inject } from 'vue';
import { t } from '../../../../i18n/i18n';
import { workbenchPrefsKey } from '../../../../shell/workbench-context';

// Keep live ARIA updates from re-rendering the sidebar's panels on every frame.
const prefs = inject(workbenchPrefsKey)!;
</script>

<template>
  <div
    class="sidebar-resize-handle"
    role="separator"
    :aria-label="t('调整侧栏宽度')"
    :data-tooltip="t('拖动调宽，向左拖到底收起')"
    :data-tooltip-shortcut="prefs.shortcuts.toggleSidebar"
    data-tooltip-anchor="pointer"
    data-tooltip-delay="700"
    aria-orientation="vertical"
    :aria-valuenow="prefs.sidebarWidth ?? prefs.defaultSidebarWidth()"
    :aria-valuemin="prefs.SIDEBAR_MIN_WIDTH"
    :aria-valuemax="prefs.sidebarWidthLimit()"
    tabindex="0"
    @pointerdown="prefs.startSidebarResize"
    @keydown="prefs.resizeSidebarWithKeyboard"
  />
</template>
