<script setup lang="ts">
import { t } from '../../../i18n/i18n';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { Component } from 'vue';
import { useWindowContext } from '../windows/context';
import { useWindowControlsLayer } from '../../../shell/window-controls-layer';

/** nativeControls: the OS draws the window buttons (macOS traffic lights). */
const props = defineProps<{ view?: Component; nativeControls?: boolean; title?: string }>();

const appWindow = useWindowContext().native!;
const maximized = ref(false);
const { controls, target: controlsTarget } = useWindowControlsLayer();
let unlistenResize: (() => void) | undefined;
let mounted = false;

async function refreshMaximized() {
  const value = await appWindow.isMaximized();
  if (mounted) maximized.value = value;
}

onMounted(async () => {
  mounted = true;
  await refreshMaximized();
  const unlisten = await appWindow.onResized(() => void refreshMaximized());
  if (mounted) unlistenResize = unlisten;
  else unlisten();
});

onBeforeUnmount(() => {
  mounted = false;
  unlistenResize?.();
});

function drag(event: MouseEvent) {
  if (event.button === 0 && event.detail === 1) void appWindow.startDragging();
}

async function toggleMaximize() {
  await appWindow.toggleMaximize();
  await refreshMaximized();
}
</script>

<template>
  <div class="desktop-window">
    <header class="desktop-window-titlebar">
      <div id="desktop-window-tab-slot" class="desktop-window-tab-slot" />
      <div
        class="desktop-window-drag"
        :title="t('拖动窗口')"
        @mousedown="drag"
        @dblclick="toggleMaximize"
      >
        <img src="../../../assets/tano-logo.svg" alt="" draggable="false" />
        <span v-if="props.title" class="desktop-window-title-text">{{ props.title }}</span>
      </div>
    </header>
    <Teleport v-if="controlsTarget && !props.nativeControls" :to="controlsTarget">
      <div ref="controls" popover="manual" class="desktop-window-actions" data-shell-window-actions :aria-label="t('窗口控制')" @click.stop @pointerdown.stop @keydown.stop>
        <button type="button" :aria-label="t('最小化')" :data-tooltip="t('最小化')" @click="appWindow.minimize()">
          <svg class="desktop-window-icon desktop-window-minimize-icon" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect y="4" width="10" height="1" rx="0.5" fill="currentColor" />
          </svg>
        </button>
        <button
          type="button"
          :aria-label="maximized ? t('还原窗口') : t('最大化')"
          :data-tooltip="maximized ? t('还原窗口') : t('最大化')"
          @click="toggleMaximize"
        >
          <svg
            v-if="maximized"
            class="desktop-window-icon desktop-window-restore-icon"
            width="10"
            height="10"
            viewBox="0 0 10 10"
            aria-hidden="true"
          >
            <path
              fill="currentColor"
              d="M2.09 1A1.5 1.5 0 0 1 3.5 0H7a3 3 0 0 1 3 3v3.5A1.5 1.5 0 0 1 9 7.91V3a2 2 0 0 0-2-2H2.09ZM1.5 2h5A1.5 1.5 0 0 1 8 3.5v5A1.5 1.5 0 0 1 6.5 10h-5A1.5 1.5 0 0 1 0 8.5v-5A1.5 1.5 0 0 1 1.5 2Zm0 1a.5.5 0 0 0-.5.5v5a.5.5 0 0 0 .5.5h5a.5.5 0 0 0 .5-.5v-5a.5.5 0 0 0-.5-.5h-5Z"
            />
          </svg>
          <svg
            v-else
            class="desktop-window-icon desktop-window-maximize-icon"
            width="10"
            height="10"
            viewBox="0 0 10 10"
            aria-hidden="true"
          >
            <path
              fill="currentColor"
              d="M1.5 0h7A1.5 1.5 0 0 1 10 1.5v7A1.5 1.5 0 0 1 8.5 10h-7A1.5 1.5 0 0 1 0 8.5v-7A1.5 1.5 0 0 1 1.5 0Zm0 1a.5.5 0 0 0-.5.5v7a.5.5 0 0 0 .5.5h7a.5.5 0 0 0 .5-.5v-7a.5.5 0 0 0-.5-.5h-7Z"
            />
          </svg>
        </button>
        <button
          class="desktop-window-close"
          type="button"
          :aria-label="t('关闭窗口')"
          :data-tooltip="t('关闭窗口')"
          @click="appWindow.close()"
        >
          <svg class="desktop-window-icon desktop-window-close-icon" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path
              fill="currentColor"
              d="M.853.147A.5.5 0 0 0 .147.853L4.293 5 .147 9.147a.5.5 0 0 0 .706.706L5 5.707l4.147 4.146a.5.5 0 0 0 .706-.706L5.707 5 9.853.853a.5.5 0 0 0-.706-.706L5 4.293.853.147Z"
            />
          </svg>
        </button>
      </div>
    </Teleport>
    <div class="desktop-window-content"><slot><component :is="view" v-if="view" /></slot></div>
  </div>
</template>

<style>
@layer components {
.desktop-window {
  --desktop-titlebar-height: var(--workbench-tabbar-height);
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100dvh;
  min-height: 0;
  overflow: hidden;
  background: var(--paper);
}
.desktop-window-titlebar {
  position: absolute;
  top: 0;
  right: 0;
  z-index: 10;
  display: flex;
  align-items: stretch;
  height: var(--desktop-titlebar-height);
  left: 0;
  background: var(--workbench-back);
  color: var(--text-secondary);
  user-select: none;
  padding-right: 138px;
  transition: left 240ms ease;
}
.desktop-window-titlebar::after {
  content: '';
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  border-bottom: 0;
  pointer-events: none;
}
.desktop-window:has(.app-shell.workspace-empty) .desktop-window-titlebar::after,
.desktop-window:has(.workspace-native-tabs) .desktop-window-titlebar::after {
  display: none;
}
.desktop-window:has(.app-shell.workspace-empty) .desktop-window-titlebar {
  background: transparent;
  box-shadow: none;
}
.desktop-window:has(.app-shell.workspace-empty) .desktop-window-drag img {
  display: none;
}
.desktop-window:has(.app-shell:not(.sidebar-hidden)) .desktop-window-titlebar {
  left: var(--sidebar-width);
}
.desktop-window:has(.app-shell.sidebar-resizing) .desktop-window-titlebar {
  transition: none;
}
.desktop-window:has(.desktop-window-tab-slot .desktop-tab-strip, .workspace-native-tabs) .sidebar-header-actions {
  /* Keep the last action center 16px before the sidebar divider. */
  margin-inline-end: -5px;
}
.desktop-window:has(.desktop-window-tab-slot .desktop-tab-strip, .workspace-native-tabs) .sidebar-header-actions .icon-button {
  flex-basis: 28px;
  width: 28px;
  height: 26px;
}
.desktop-window-tab-slot > .desktop-sidebar-toggle-hidden + .desktop-tab-navigation:has(.icon-button) {
  /* Match the action center with 14px half-width + 2px inset after the divider. */
  padding-inline-start: 2px;
}
.desktop-window:has(.app-shell:not(.sidebar-hidden)) .workspace-native-tabs .workspace-pane-tabbar:is(:first-child, .workspace-pane-tabbar-at-start, .workspace-pane-tabbar-preview-left) .desktop-tab-navigation:has(.icon-button) {
  padding-inline-start: 2px;
}
.desktop-window-tab-slot:has(.desktop-tab-strip) {
  display: flex;
  flex: 0 1 auto;
  min-width: 0;
  max-width: calc(100% - 52px);
}
.desktop-sidebar-toggle {
  display: grid;
  place-items: center;
  flex: 0 0 28px;
  width: 28px;
  height: 26px;
  align-self: center;
  margin-inline-start: 6px;
  overflow: hidden;
  padding: 0;
  color: var(--text-secondary);
  transition: flex-basis 240ms ease, width 240ms ease, margin-inline-start 240ms ease;
}
.desktop-sidebar-toggle-hidden {
  flex-basis: 0;
  width: 0;
  margin-inline-start: 0;
}
.desktop-window-drag {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  padding-left: 12px;
  font-size: 12px;
  cursor: grab;
}
.desktop-window-title-text {
  font-weight: 600;
  color: var(--ink, currentColor);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.desktop-window-drag:active {
  cursor: grabbing;
}
.desktop-window:has(.desktop-tab-strip) .desktop-window-drag {
  min-width: 52px;
  padding-left: 16px;
}
.desktop-window:has(.desktop-tab-strip) .desktop-window-drag img {
  display: none;
}
.desktop-window-drag img {
  width: 15px;
  height: 15px;
  pointer-events: none;
}
.desktop-window-actions {
  position: fixed;
  inset: 0 0 auto auto;
  width: 138px;
  height: calc(var(--workbench-tabbar-height) - 1px);
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  overflow: visible;
  background: transparent;
  color: var(--text-secondary);
  display: flex;
  align-items: stretch;
  flex-shrink: 0;
}
.desktop-window-actions:not(:popover-open) {
  display: none;
}
/* Settings paint the whole window. The titlebar sits above that surface. */
:root:has(.settings-windowed) .desktop-window-titlebar {
  background: transparent;
}
/* The assistant window has no separate title strip: its own heading carries
   the title, drag area and the native controls in a single row. */
.desktop-window:has(.assistant-windowed-shell) {
  --desktop-titlebar-height: 44px;
}
.desktop-window:has(.assistant-windowed-shell) .desktop-window-titlebar {
  display: none;
}
:root:has(.assistant-windowed-shell) .desktop-window-actions {
  height: 44px;
}
.desktop-window-content > .assistant-windowed-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--paper);
}
.desktop-window-actions button {
  display: grid;
  place-items: center;
  width: 46px;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--text-secondary);
}
.desktop-window-actions button:hover {
  background: color-mix(in srgb, var(--text) 7%, transparent);
}
.desktop-window-actions .desktop-window-close:hover {
  background: #d92d20;
  color: #fff;
}
.desktop-window-icon {
  display: block;
  width: 10px;
  height: 10px;
  flex-shrink: 0;
}
.desktop-window-content {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.desktop-window-content > .app-shell {
  height: 100%;
  min-height: 0;
}
.desktop-window-content > .app-shell .main-column {
  --inspector-top: calc(var(--desktop-titlebar-height) + var(--topbar-height) + 44px + 16px);
  padding-top: var(--desktop-titlebar-height);
}
.desktop-window-content > .app-shell.workspace-empty .main-column {
  padding-top: 0;
}
/* Each pane owns its title strip. Only the native window controls float above
   the top-right strip; blank space in those strips remains a drag handle. */
.desktop-window:has(.workspace-native-tabs) .desktop-window-titlebar {
  z-index: 30;
  background: transparent;
  box-shadow: none;
  pointer-events: none;
}
.desktop-window:has(.workspace-native-tabs) .desktop-window-tab-slot,
.desktop-window:has(.workspace-native-tabs) .desktop-window-drag {
  display: none;
}
.desktop-window-content > .app-shell:has(.workspace-native-tabs) .main-column {
  padding-top: 0;
}
.workspace-native-tabs .workspace-pane-top-right > .workspace-tabbar {
  padding-right: 138px;
}
/* Round each page surface below its tab strip (the surface is a real element, so menus are not clipped). */
.workspace-native-tabs { --workspace-pane-surface-radius: 8px; }
.workspace-window-drag {
  flex: 1 0 24px;
  min-width: 24px;
  cursor: grab;
}
.workspace-window-drag:active {
  cursor: grabbing;
}
.desktop-window-content > .app-shell .topbar {
  padding-inline: 6px 20px;
}
.desktop-window-content > .app-shell .breadcrumb > svg {
  color: var(--muted);
}
.desktop-window-content > .app-shell .breadcrumb-workspace {
  color: var(--text-secondary);
}
.desktop-window-content > .web-entry {
  min-height: 100%;
  height: 100%;
  overflow-y: auto;
  padding-top: 70px;
}
@media (max-width: 700px) {
  .desktop-window-content > .app-shell .assistant-panel {
    top: var(--desktop-titlebar-height);
  }
}
}
</style>
