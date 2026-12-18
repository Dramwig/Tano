<script setup lang="ts">
import '@xterm/xterm/css/xterm.css';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Plus, RotateCw, Trash2 } from 'lucide-vue-next';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import type { WorkspacePane } from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n/i18n';
import { openExternalUrl } from '@tano.page/workbench/platform/native-bridge';
import { useWorkbenchStore } from '@tano.page/workbench/shell/contracts/workbench-store';
import { useWindowContext } from '@tano.page/workbench/windows/context';
import { useTerminalStore } from '../store';
import { parseTerminalSessionId, terminalTabId } from '../types';

const props = defineProps<{
  pane: WorkspacePane;
  tabId?: string;
  isAuxiliaryWindow?: boolean;
}>();

const { window: win, document: doc } = useWindowContext();
const terminalStore = useTerminalStore();
const workbenchStore = useWorkbenchStore<{
  readonly workspace: { readonly path?: string; readonly remote?: unknown } | null;
  openResourceTab?: (uri: string) => void;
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
  const bg = read('--surface', read('--bg', '#1e1e1e'));
  const fg = read('--text', '#d4d4d4');
  const accent = read('--accent', '#3b82f6');
  const muted = read('--muted', '#888888');
  return {
    background: bg,
    foreground: fg,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: 'rgba(59, 130, 246, 0.28)',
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

function clearTerminal() {
  term?.clear();
  term?.focus();
}

async function restartTerminal() {
  const id = sessionId.value;
  if (!id || !term) return;
  localError.value = '';
  term.reset();
  try {
    await terminalStore.restartSession(id, {
      cwd: session.value?.cwd || defaultCwd(),
      cols: term.cols || 80,
      rows: term.rows || 24,
    });
    term.focus();
  } catch (cause) {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  }
}

async function openAnotherTerminal() {
  try {
    const created = await terminalStore.createSession({ cwd: defaultCwd() });
    workbenchStore.openResourceTab?.(terminalTabId(created.id));
  } catch (cause) {
    localError.value = cause instanceof Error ? cause.message : String(cause);
  }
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
    <header class="tano-terminal-header">
      <div class="tano-terminal-meta">
        <span
          class="tano-terminal-status-dot"
          :class="{ 'is-running': session?.running }"
          :title="session?.running ? t('运行中') : t('已退出')"
          aria-hidden="true"
        />
        <span class="tano-terminal-shell">{{ session?.title || t('终端') }}</span>
        <span v-if="session?.cwd" class="tano-terminal-cwd" :title="session.cwd">
          {{ session.cwd }}
        </span>
        <span v-if="session && !session.running" class="tano-terminal-exit">
          {{ t('已退出（{0}）', [session.exitCode ?? 0]) }}
        </span>
      </div>
      <div class="tano-terminal-actions">
        <button
          type="button"
          class="icon-button tano-terminal-action"
          data-autp-id="terminal-clear"
          :aria-label="t('清空终端')"
          :data-tooltip="t('清空终端')"
          @click="clearTerminal"
        >
          <Trash2 :size="14" :stroke-width="1.7" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="icon-button tano-terminal-action"
          data-autp-id="terminal-restart"
          :aria-label="t('重启终端')"
          :data-tooltip="t('重启终端')"
          @click="restartTerminal"
        >
          <RotateCw :size="14" :stroke-width="1.7" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="icon-button tano-terminal-action"
          data-autp-id="terminal-new"
          :aria-label="t('新建终端')"
          :data-tooltip="t('新建终端')"
          @click="openAnotherTerminal"
        >
          <Plus :size="14" :stroke-width="1.8" aria-hidden="true" />
        </button>
      </div>
    </header>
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
  background: var(--surface, var(--bg));
  color: var(--text);
}

.tano-terminal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
  flex-shrink: 0;
}

.tano-terminal-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tano-terminal-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--muted);
  flex-shrink: 0;
}

.tano-terminal-status-dot.is-running {
  background: #22c55e;
}

.tano-terminal-shell {
  font-weight: 500;
  white-space: nowrap;
}

.tano-terminal-cwd {
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tano-terminal-exit {
  color: var(--muted);
  white-space: nowrap;
}

.tano-terminal-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.tano-terminal-action {
  width: 24px;
  height: 24px;
}

.tano-terminal-error {
  margin: 0;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--danger, #ef4444);
  border-bottom: 1px solid var(--border);
}

.tano-terminal-canvas {
  flex: 1;
  min-height: 0;
  padding: 8px 10px;
  overflow: hidden;
}

.tano-terminal-canvas :deep(.xterm) {
  height: 100%;
}
</style>
