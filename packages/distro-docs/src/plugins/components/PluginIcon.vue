<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import researchSvg from '../../assets/plugins/research.svg?raw';
import readingSvg from '../../assets/plugins/reading.svg?raw';
import extensionSvg from '../../assets/plugins/extension.svg?raw';
import presentationSvg from '../../assets/plugins/presentation-preview.svg?raw';
import wordSvg from '../../assets/plugins/word-preview.svg?raw';
import excalidrawSvg from '../../assets/plugins/excalidraw.svg?raw';
import typesetSvg from '../../assets/plugins/typeset.svg?raw';
import mindMapSvg from '../../assets/plugins/mind-map.svg?raw';
import periodicNotesSvg from '../../assets/plugins/periodic-notes.svg?raw';
import chartsSvg from '../../assets/plugins/charts.svg?raw';
import zoteroCitationsSvg from '../../assets/plugins/zotero-citations.svg?raw';
import kanbanSvg from '../../assets/plugins/kanban.svg?raw';
import taskInsightsSvg from '../../assets/plugins/task-insights.svg?raw';
import githubImporterSvg from '../../assets/plugins/github-importer.svg?raw';
import dailyReportSvg from '../../assets/plugins/daily-report.svg?raw';
import themePaperSvg from '../../assets/plugins/theme-paper.svg?raw';
import themeTideSvg from '../../assets/plugins/theme-tide.svg?raw';
import themeContrastSvg from '../../assets/plugins/theme-contrast.svg?raw';
import themeLayoutsSvg from '../../assets/plugins/theme-layouts.svg?raw';
import materialIconThemeSvg from '../../assets/plugins/material-icon-theme.svg?raw';
import vscodeIconsSvg from '../../assets/plugins/vscode-icons.svg?raw';

interface PluginIconEntry {
  src: string;
  darkSrc?: string;
  /** Optional tile background (solid color, CSS gradient, or `'transparent'`); defaults to `#ffffff`. */
  background?: string;
}

const DEFAULT_BACKGROUND = '#ffffff';
const THEME_CHANGED_EVENT = 'tano-theme-changed';
const svgDataUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
const extensionIcon = svgDataUrl(extensionSvg);

const props = defineProps<{
  id: string;
  compact?: boolean;
  size?: number;
  src?: string;
  darkSrc?: string;
  background?: string;
}>();

const icons = new Map<string, PluginIconEntry>([
  ['research', { src: svgDataUrl(researchSvg) }],
  ['reading', { src: svgDataUrl(readingSvg) }],
  ['presentation-preview', { src: svgDataUrl(presentationSvg) }],
  ['word-preview', { src: svgDataUrl(wordSvg) }],
  ['excalidraw', { src: svgDataUrl(excalidrawSvg) }],
  ['typeset', { src: svgDataUrl(typesetSvg) }],
  ['mind-map', { src: svgDataUrl(mindMapSvg) }],
  ['periodic-notes', { src: svgDataUrl(periodicNotesSvg) }],
  ['charts', { src: svgDataUrl(chartsSvg) }],
  ['zotero-citations', { src: svgDataUrl(zoteroCitationsSvg) }],
  ['kanban', { src: svgDataUrl(kanbanSvg) }],
  ['task-insights', { src: svgDataUrl(taskInsightsSvg) }],
  ['github-importer', { src: svgDataUrl(githubImporterSvg), background: '#18181b' }],
  ['daily-report', { src: svgDataUrl(dailyReportSvg) }],
  ['theme-paper', { src: svgDataUrl(themePaperSvg), background: '#f7efe2' }],
  ['theme-tide', { src: svgDataUrl(themeTideSvg), background: 'linear-gradient(145deg, #38bdf8, #0284c7)' }],
  ['theme-contrast', { src: svgDataUrl(themeContrastSvg) }],
  ['theme-layouts', { src: svgDataUrl(themeLayoutsSvg) }],
  ['material-icon-theme', { src: svgDataUrl(materialIconThemeSvg) }],
  ['vscode-icons', { src: svgDataUrl(vscodeIconsSvg), background: 'linear-gradient(145deg, #2563eb, #1d4ed8)' }],
]);

const readDarkTheme = () =>
  typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
const isDark = ref(readDarkTheme());
const syncTheme = () => {
  isDark.value = readDarkTheme();
};
onMounted(() => {
  syncTheme();
  window.addEventListener(THEME_CHANGED_EVENT, syncTheme);
});
onBeforeUnmount(() => {
  window.removeEventListener(THEME_CHANGED_EVENT, syncTheme);
});

const entry = computed<PluginIconEntry>(() => icons.get(props.id) ?? { src: extensionIcon });
const icon = computed(() => {
  const light = props.src || entry.value.src;
  const dark = props.darkSrc || (!props.src ? entry.value.darkSrc : undefined);
  return isDark.value && dark ? dark : light;
});
const isRemote = computed(() => /^https:\/\//i.test(icon.value));
const resolvedBackground = computed(() => props.background ?? entry.value.background ?? DEFAULT_BACKGROUND);
const isTransparent = computed(() => resolvedBackground.value === 'transparent');
const hasCustomBackground = computed(
  () => !isTransparent.value && Boolean(props.background ?? entry.value.background),
);
const tileStyle = computed(() => ({
  ...(props.size === undefined ? {} : { width: `${props.size}px`, height: `${props.size}px` }),
  background: resolvedBackground.value,
}));
</script>

<template>
  <span
    class="plugin-icon"
    :class="{ compact, 'has-bg': hasCustomBackground, 'is-transparent': isTransparent }"
    :style="tileStyle"
    aria-hidden="true"
  >
    <img
      :src="icon"
      alt=""
      width="128"
      height="128"
      draggable="false"
      :loading="isRemote ? 'lazy' : undefined"
      :crossorigin="isRemote ? 'anonymous' : undefined"
      :referrerpolicy="isRemote ? 'no-referrer' : undefined"
    />
  </span>
</template>

<style scoped>
.plugin-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 56px;
  height: 56px;
  border-radius: 24%;
  background: #ffffff;
  border: 1px solid rgb(15 23 42 / 7%);
  box-shadow:
    0 1px 2px rgb(15 23 42 / 5%),
    0 2px 5px rgb(15 23 42 / 3%);
  overflow: hidden;
}
.plugin-icon.has-bg {
  border-color: rgb(15 23 42 / 10%);
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 14%),
    0 1px 2px rgb(15 23 42 / 8%);
}
.plugin-icon.is-transparent {
  border-color: transparent;
  box-shadow: none;
}
.plugin-icon img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  user-select: none;
}
.plugin-icon.compact {
  width: 40px;
  height: 40px;
}
</style>
