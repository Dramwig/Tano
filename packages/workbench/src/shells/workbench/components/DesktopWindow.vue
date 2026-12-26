<script setup lang="ts">
import { t } from '../../../i18n/i18n';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { Component } from 'vue';
import { useWindowContext } from '../windows/context';
import { installGlobalContextMenuGuard } from '../windows/context-menu-guard';
import { installGlobalNativeShortcutGuard } from '../windows/native-shortcut-guard';
import { useWindowControlsLayer } from '../../../shell/window-controls-layer';

/** nativeControls: the OS draws the window buttons (macOS traffic lights). */
const props = defineProps<{ view?: Component; nativeControls?: boolean; title?: string }>();

const windowContext = useWindowContext();
const appWindow = windowContext.native!;
const maximized = ref(false);
const { controls, target: controlsTarget } = useWindowControlsLayer();
let unlistenResize: (() => void) | undefined;
let stopContextGuard: (() => void) | undefined;
let stopShortcutGuard: (() => void) | undefined;
let mounted = false;

async function refreshMaximized() {
  const value = await appWindow.isMaximized();
  if (mounted) maximized.value = value;
}

onMounted(async () => {
  mounted = true;
  stopContextGuard = installGlobalContextMenuGuard(windowContext.window);
  stopShortcutGuard = installGlobalNativeShortcutGuard(windowContext.window);
  await refreshMaximized();
  const unlisten = await appWindow.onResized(() => void refreshMaximized());
  if (mounted) unlistenResize = unlisten;
  else unlisten();
});

onBeforeUnmount(() => {
  mounted = false;
  stopContextGuard?.();
  stopContextGuard = undefined;
  stopShortcutGuard?.();
  stopShortcutGuard = undefined;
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
          <svg
            class="desktop-window-icon desktop-window-minimize-icon"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M3 8h10" />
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
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect x="2.5" y="5.5" width="8" height="8" rx="1.75" />
            <path d="M5.5 5.5V4.25A1.75 1.75 0 0 1 7.25 2.5h4.5A1.75 1.75 0 0 1 13.5 4.25v4.5a1.75 1.75 0 0 1-1.75 1.75H10.5" />
          </svg>
          <svg
            v-else
            class="desktop-window-icon desktop-window-maximize-icon"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <rect x="3" y="3" width="10" height="10" rx="2" />
          </svg>
        </button>
        <button
          class="desktop-window-close"
          type="button"
          :aria-label="t('关闭窗口')"
          :data-tooltip="t('关闭窗口')"
          @click="appWindow.close()"
        >
          <svg
            class="desktop-window-icon desktop-window-close-icon"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M3.75 3.75 12.25 12.25M12.25 3.75 3.75 12.25" />
          </svg>
        </button>
      </div>
    </Teleport>
    <div class="desktop-window-content"><slot><component :is="view" v-if="view" /></slot></div>
  </div>
</template>

<style>
@layer components {
:root {
  --desktop-window-controls-width: 112px;
}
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
  padding-right: var(--desktop-window-controls-width, 112px);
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
  width: var(--desktop-window-controls-width, 112px);
  height: var(--workbench-tabbar-height);
  margin: 0;
  padding: 0 8px;
  border: 0;
  border-radius: 0;
  overflow: visible;
  background: transparent;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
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
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  transition: background-color 120ms ease, color 120ms ease;
}
.desktop-window-actions button:hover {
  background: color-mix(in srgb, var(--text) 8%, transparent);
  color: var(--text);
}
.desktop-window-actions button:focus-visible {
  outline-offset: -2px;
}
.desktop-window-actions .desktop-window-close:hover {
  background: #d92d20;
  color: #fff;
}
.desktop-window-icon {
  display: block;
  width: 16px;
  height: 16px;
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
  padding-right: var(--desktop-window-controls-width, 112px);
}
/* Round each page surface below its tab strip (the surface is a real element, so menus are not clipped). */
.workspace-native-tabs { --workspace-pane-surface-radius: 8px; }
[data-window-drag] {
  cursor: grab;
  user-select: none;
}
[data-window-drag]:active {
  cursor: grabbing;
}
[data-window-drag] :where(
  select,
  .desktop-tab,
  .breadcrumb,
  .topbar-right > *,
  .dropdown,
  .button-visibility-menu
) {
  cursor: default;
}
[data-window-drag] :where(
  button,
  a,
  [role='button'],
  [role='menuitem'],
  [role='menuitemcheckbox'],
  [role='tab']
) {
  cursor: pointer;
}
[data-window-drag] :where(button:disabled, [aria-disabled='true']) {
  cursor: default;
}
[data-window-drag] :where(input, textarea, [contenteditable='true']) {
  cursor: text;
}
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
