<script setup lang="ts">
import '@xterm/xterm/css/xterm.css';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import type { WorkspacePane } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n';
import { openExternalUrl } from '@tano.page/workbench/platform/native-bridge';
import { useWorkbenchStore } from '@tano.page/workbench/protocol-registry';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import { useTerminalStore } from '../store';
import { parseTerminalSessionId } from '../types';

const props = defineProps<{
  pane: WorkspacePane;
  tabId?: string;
  isAuxiliaryWindow?: boolean;
}>();

const { window: win, document: doc } = useWindowContext();
const terminalStore = useTerminalStore();
const workbenchStore = useWorkbenchStore<{
  readonly workspace: { readonly path?: string; readonly remote?: unknown } | null;
}>();

const effectiveTabId = computed(() => props.tabId || props.pane.activeId);
const sessionId = computed(() => parseTerminalSessionId(effectiveTabId.value) ?? '');
const session = computed(() => (sessionId.value ? terminalStore.sessions[sessionId.value] : undefined));
const isActive = computed(() => props.pane.activeId === effectiveTabId.value);
const hostEl = ref<HTMLElement | null>(null);
const localError = ref('');

let term: XTerm | undefined;
let fitAddon: FitAddon | undefined;
let unsubscribeOutput: (() => void) | undefined;
let resizeObserver: ResizeObserver | undefined;
let themeObserver: MutationObserver | undefined;
let fitTimer: number | undefined;

function readThemePalette() {
  const styles = win.getComputedStyle(doc.documentElement);
  const read = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
  const bg = read('--paper', read('--workbench-front', '#ffffff'));
  const fg = read('--text', '#d4d4d4');
  const accent = read('--accent', '#3b82f6');
  const muted = read('--muted', '#888888');
  const scrollbarThumb = read('--scrollbar-thumb', '#d3d2ce');
  const scrollbarHover = read('--scrollbar-thumb-hover', '#787774');
  return {
    background: bg,
    foreground: fg,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: 'rgba(59, 130, 246, 0.28)',
    scrollbarSliderBackground: scrollbarThumb,
    scrollbarSliderHoverBackground: scrollbarHover,
    scrollbarSliderActiveBackground: scrollbarHover,
    black: '#1f2328',
    brightBlack: muted,
  };
}

function readMonoFontFamily() {
  const styles = win.getComputedStyle(doc.documentElement);
  return (
    styles.getPropertyValue('--font-mono').trim() ||
    '"JetBrains Mono", "Cascadia Code", Consolas, "Courier New", monospace'
  );
}

function defaultCwd(): string | undefined {
  const ws = workbenchStore.workspace;
  if (!ws || ws.remote) return undefined;
  return ws.path || undefined;
}

function scheduleFit() {
  if (!isActive.value || !fitAddon || !term || !hostEl.value) return;
  if (fitTimer !== undefined) win.clearTimeout(fitTimer);
  fitTimer = win.setTimeout(() => {
    fitTimer = undefined;
    if (!fitAddon || !term || !hostEl.value || hostEl.value.clientWidth === 0 || hostEl.value.clientHeight === 0) {
      return;
    }
    try {
      fitAddon.fit();
      if (sessionId.value && term.cols > 0 && term.rows > 0) {
        void terminalStore.resize(sessionId.value, term.cols, term.rows).catch(() => {});
      }
    } catch {
      // Ignore layout races while hidden or animating.
    }
  }, 40);
}

async function attachSession(id: string) {
  if (!id || !term) return;
  unsubscribeOutput?.();
  unsubscribeOutput = undefined;
  localError.value = '';

  const existing = terminalStore.sessions[id];
  if (existing && existing.replayChunks.length > 0) {
    for (const chunk of existing.replayChunks) {
      term.write(chunk);
    }
  }

  unsubscribeOutput = terminalStore.subscribeOutput(id, (bytes) => {
    term?.write(bytes);
  });

  if (!existing) {
    try {
      await terminalStore.ensureSession(id, {
        cwd: defaultCwd(),
        cols: term.cols || 80,
        rows: term.rows || 24,
      });
    } catch (cause) {
      localError.value = cause instanceof Error ? cause.message : String(cause);
    }
  }
  scheduleFit();
}

onMounted(async () => {
  if (!hostEl.value) return;
  term = new XTerm({
    cursorBlink: true,
    fontFamily: readMonoFontFamily(),
    fontSize: 13,
    lineHeight: 1.35,
    scrollback: 5000,
    theme: readThemePalette(),
  });
  fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.loadAddon(
    new WebLinksAddon((_event, uri) => {
      void openExternalUrl(uri).catch(() => {});
    }),
  );
  term.open(hostEl.value);

  term.onData((data) => {
    const id = sessionId.value;
    if (!id) return;
    void terminalStore.write(id, data).catch((cause) => {
      localError.value = cause instanceof Error ? cause.message : String(cause);
    });
  });

  term.onTitleChange((title) => {
    const id = sessionId.value;
    if (id && title.trim()) {
      terminalStore.setTitle(id, title.trim());
    }
  });

  resizeObserver = new ResizeObserver(() => scheduleFit());
  resizeObserver.observe(hostEl.value);

  themeObserver = new MutationObserver(() => {
    if (!term) return;
    term.options.theme = readThemePalette();
    term.options.fontFamily = readMonoFontFamily();
  });
  themeObserver.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class', 'style'],
  });

  await nextTick();
  scheduleFit();
  if (sessionId.value) {
    await attachSession(sessionId.value);
    if (isActive.value) term.focus();
  }
});

watch(isActive, (active) => {
  if (!active) return;
  scheduleFit();
  void nextTick(() => term?.focus());
});

onBeforeUnmount(() => {
  if (fitTimer !== undefined) win.clearTimeout(fitTimer);
  unsubscribeOutput?.();
  resizeObserver?.disconnect();
  themeObserver?.disconnect();
  term?.dispose();
  term = undefined;
  fitAddon = undefined;
});
</script>

<template>
  <section
    class="tano-terminal-view"
    data-autp-id="terminal-view"
    :aria-label="session ? `${t('集成终端')} ${session.title}` : t('集成终端')"
  >
    <p v-if="localError || terminalStore.error" class="tano-terminal-error" role="alert">
      {{ localError || terminalStore.error }}
    </p>
    <div ref="hostEl" class="tano-terminal-canvas" @mousedown="term?.focus()" />
  </section>
</template>

<style scoped>
.tano-terminal-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: transparent;
  border-top-left-radius: var(--workspace-pane-surface-radius, 0px);
  overflow: hidden;
  color: var(--text);
}

.tano-terminal-error {
  margin: 0;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--danger, #ef4444);
  border-bottom: 1px solid var(--line, var(--border));
}

.tano-terminal-canvas {
  flex: 1;
  min-height: 0;
  padding: 0;
  background: var(--paper, var(--workbench-front, #ffffff));
  overflow: hidden;
  --tano-scrollbar: none;
}

.tano-terminal-canvas :deep(.xterm) {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding: 8px 0 8px 12px;
}

.tano-terminal-canvas :deep(.xterm .xterm-viewport) {
  background-color: transparent !important;
  overflow: hidden !important;
}

.tano-terminal-canvas :deep(.xterm .xterm-scrollable-element) {
  width: 100%;
  height: 100%;
}

.tano-terminal-canvas :deep(.xterm .xterm-scrollable-element > .scrollbar.vertical) {
  --scrollbar-thumb-active-color: color-mix(in srgb, var(--scrollbar-thumb-hover) 45%, var(--scrollbar-thumb));
  width: var(--scrollbar-hit, 12px) !important;
  right: 0 !important;
  background: transparent !important;
}

.tano-terminal-canvas :deep(.xterm .xterm-scrollable-element > .scrollbar.vertical.visible) {
  transition: opacity var(--motion-quick, 140ms) var(--ease-standard, ease-out);
}

.tano-terminal-canvas :deep(.xterm .xterm-scrollable-element > .scrollbar.vertical.invisible.fade) {
  transition: opacity 320ms var(--ease-exit, ease-in) 120ms;
}

.tano-terminal-canvas :deep(.xterm .xterm-scrollable-element > .scrollbar.vertical > .slider) {
  left: calc(var(--scrollbar-hit, 12px) - var(--scrollbar-edge, 2px) - var(--scrollbar-thumb-rest, 4px)) !important;
  width: var(--scrollbar-thumb-rest, 4px) !important;
  min-height: 24px;
  border-radius: 999px;
  background: var(--scrollbar-thumb) !important;
  transition:
    width var(--motion-quick, 140ms) var(--ease-standard, ease-out),
    left var(--motion-quick, 140ms) var(--ease-standard, ease-out),
    background-color var(--motion-quick, 140ms) var(--ease-standard, ease-out);
}

.tano-terminal-canvas :deep(.xterm .xterm-scrollable-element > .scrollbar.vertical:hover > .slider),
.tano-terminal-canvas :deep(.xterm .xterm-scrollable-element > .scrollbar.vertical > .slider.active) {
  left: calc(var(--scrollbar-hit, 12px) - var(--scrollbar-edge, 2px) - var(--scrollbar-thumb-active, 8px)) !important;
  width: var(--scrollbar-thumb-active, 8px) !important;
  background: var(--scrollbar-thumb-active-color) !important;
}
</style>
