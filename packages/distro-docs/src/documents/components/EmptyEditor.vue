<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue';
import { getActivePinia } from 'pinia';
import { animate } from 'motion/mini';
import { canAnimate, springEasing } from '@tano.page/editor/motion';
import {
  CalendarDays,
  CornerDownLeft,
  Ellipsis,
  FileSearch,
  FileText,
  GitFork,
  Globe,
  Mail,
  Plus,
  Puzzle,
  Search,
  Sparkles,
  SquarePen,
  Table2,
  Terminal,
  X,
} from 'lucide-vue-next';
import {
  isDataTableFilePath,
  isMarkdown,
  isWorkspaceInternalPath,
  type FileEntry,
} from '@tano.page/protocol';
import { t } from '@tano.page/workbench/i18n';
import { vEnterStagger, type WorkbenchCommand } from '@tano.page/workbench/shell-workbench';
import { useWorkbenchContributions } from '@tano.page/workbench/protocol-registry';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { shortcutKeys, shortcutLabel } from '@tano.page/workbench/shortcuts';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { PERSONAL_SPACE_ID, getActiveUnifiedSpace } from '@tano.page/workspace/workspace/mounts';
import { useAssistantStore } from '../../assistant/store';
import { openAssistantPage } from '../../assistant/context/navigation';
import { useBrowserStore } from '../../browser/store';
import {
  BROWSER_VIEW_ID,
  browserTabId,
  getBrowserSearchEngine,
  resolveBrowserInput,
} from '../../browser/types';
import { useTerminalStore } from '../../terminal/store';
import { TERMINAL_VIEW_ID, terminalTabId } from '../../terminal/types';
import { MAIL_TAB_ID } from '../../mail/types';
import {
  compactDisplayDir,
  deduplicateWorkspaceFiles,
  detectLauncherInputIntent,
  fileTitleOf,
  formatLauncherTime,
  scoreFileSearchMatch,
} from './launcher-utils';

const props = defineProps<{ createDisabled?: boolean; tabId?: string }>();
const emit = defineEmits<{ create: []; open: []; search: [query?: string] }>();

const activePinia = getActivePinia();
const store = activePinia ? useWorkspaceStore(activePinia) : undefined;
const assistant = activePinia ? useAssistantStore(activePinia) : undefined;
const browser = activePinia ? useBrowserStore(activePinia) : undefined;
const terminal = activePinia ? useTerminalStore(activePinia) : undefined;
const contributions = activePinia ? useWorkbenchContributions(activePinia) : undefined;
const workbenchShell = inject(workbenchShellKey, null);

const query = ref('');
const selectedIndex = ref(0);
const recentSelectedIndex = ref(-1);
const moreMenuOpen = ref(false);
const searchInput = ref<HTMLInputElement>();
const launcherRoot = ref<HTMLElement>();
const markSlot = ref<HTMLElement>();
const markEl = ref<HTMLElement>();
const actionsRow = ref<HTMLElement>();
const moreWrap = ref<HTMLElement>();

const dataTablesEnabled = computed(() => Boolean(contributions?.get('fileHandlers', 'data-tables')));

const openFileIds = computed(() => {
  const ids = new Set<string>();
  for (const tab of store?.tabs ?? []) {
    if (tab.id.startsWith('table:')) {
      const rest = tab.id.slice('table:'.length);
      const colon = rest.indexOf(':');
      ids.add(colon >= 0 ? rest.slice(0, colon) : rest);
    } else if (tab.document) {
      ids.add(tab.document.id);
    } else {
      ids.add(tab.id);
    }
  }
  return ids;
});

const dirtyFileIds = computed(() => {
  const ids = new Set<string>();
  if (!store) return ids;
  for (const doc of store.documents) {
    if (store.dirty(doc)) ids.add(doc.id);
  }
  return ids;
});

const recentOpenedMap = computed<Record<string, number>>(() => store?.recentOpened ?? {});

const workspaceFiles = computed<FileEntry[]>(() => {
  const rawFiles = (store?.workspace?.files ?? []).filter(
    (file) =>
      file.kind === 'file' &&
      (isMarkdown(file.path) || (dataTablesEnabled.value && isDataTableFilePath(file.path))) &&
      !isWorkspaceInternalPath(file.path),
  );
  const mounts =
    store?.workspace?.id === PERSONAL_SPACE_ID
      ? (getActiveUnifiedSpace()?.listMounts() ?? [])
      : [];
  const files = deduplicateWorkspaceFiles(rawFiles, mounts);
  const opened = recentOpenedMap.value;
  return files.sort((a, b) => {
    const dirtyDiff = Number(dirtyFileIds.value.has(b.id)) - Number(dirtyFileIds.value.has(a.id));
    if (dirtyDiff) return dirtyDiff;
    const openedA = opened[a.id] ?? 0;
    const openedB = opened[b.id] ?? 0;
    if (openedA !== openedB) return openedB - openedA;
    const openDiff = Number(openFileIds.value.has(b.id)) - Number(openFileIds.value.has(a.id));
    if (openDiff) return openDiff;
    return b.modified - a.modified || a.path.localeCompare(b.path, 'zh-CN');
  });
});

const recentFiles = computed(() => workspaceFiles.value.slice(0, 6));

function findCommand(id: string): WorkbenchCommand | undefined {
  const resolved = (workbenchShell?.workbenchCommands as readonly WorkbenchCommand[] | undefined) ?? [];
  const raw = contributions?.entries('commands') ?? [];
  return (
    resolved.find((entry) => entry.id === id) ??
    raw.find(
      (entry): entry is WorkbenchCommand =>
        entry.id === id && 'run' in entry && typeof entry.run === 'function',
    )
  );
}

/** First raw binding (e.g. `Mod+O`) so tooltips format it per platform. */
function commandBinding(commandId: string): string {
  const binding = findCommand(commandId)?.shortcut;
  if (!binding) return '';
  return shortcutKeys(binding)[0] ?? '';
}

const newDocBinding = computed(() => commandBinding('workbench.new'));
const openFileBinding = computed(() => commandBinding('workbench.open'));
const searchShortcut = computed(() => {
  const binding = commandBinding('workbench.search');
  return binding ? shortcutLabel(binding).replaceAll(' + ', ' ') : '';
});

interface QuickAction {
  id: string;
  label: string;
  shortcut?: string;
  icon: Component;
  disabled?: boolean;
  accent?: boolean;
  run: () => unknown;
}

function conciseContributedLabel(entry: WorkbenchCommand): string {
  if (entry.id === 'terminal.new') return t('终端');
  if (entry.id === 'browser.new') return t('网页');
  return entry.label.replace(/^(打开|新建)/, '') || entry.label;
}

const primaryActions = computed<QuickAction[]>(() => {
  const actions: QuickAction[] = [
    {
      id: 'create',
      label: t('新建文档'),
      shortcut: newDocBinding.value || undefined,
      icon: SquarePen,
      disabled: props.createDisabled,
      run: () => emit('create'),
    },
  ];

  if (store && assistant?.available) {
    actions.push({
      id: 'assistant:chat',
      label: t('AI 助手'),
      icon: Sparkles,
      accent: true,
      disabled: assistant.loading,
      run: () => openAssistantPage(store, assistant, undefined, true),
    });
  }

  const calendarCmd = findCommand('workbench.calendar');
  if (calendarCmd && calendarCmd.available !== false) {
    actions.push({
      id: 'view:calendar',
      label: t('日历'),
      icon: CalendarDays,
      run: () => calendarCmd.run(),
    });
  }

  if (contributions?.get('views', MAIL_TAB_ID) && store) {
    actions.push({
      id: 'view:mail',
      label: t('邮箱'),
      icon: Mail,
      run: () => store.openViewTab(MAIL_TAB_ID),
    });
  }

  if (contributions) {
    const contributed = contributions
      .entries('commands')
      .filter(
        (entry): entry is WorkbenchCommand & { placement: 'new-tab'; icon?: Component } =>
          entry.placement === 'new-tab' && 'run' in entry && typeof entry.run === 'function',
      )
      .filter((entry) => entry.available !== false);
    for (const entry of contributed) {
      if (actions.length >= 6) break;
      actions.push({
        id: `cmd:${entry.id}`,
        label: conciseContributedLabel(entry),
        icon: entry.icon ?? Plus,
        run: () => entry.run(),
      });
    }
  }

  return actions;
});

const overflowActions = computed<QuickAction[]>(() => {
  const primaryIds = new Set(primaryActions.value.map((item) => item.id));
  const actions: QuickAction[] = [];

  const graphCmd = findCommand('workbench.graph');
  if (graphCmd && graphCmd.available !== false) {
    actions.push({
      id: 'view:graph',
      label: t('关系图谱'),
      icon: GitFork,
      run: () => graphCmd.run(),
    });
  }

  const pluginsCmd = findCommand('workbench.plugins');
  if (pluginsCmd && pluginsCmd.available !== false) {
    actions.push({
      id: 'view:plugins',
      label: t('插件市场'),
      icon: Puzzle,
      run: () => pluginsCmd.run(),
    });
  }

  if (contributions) {
    const contributed = contributions
      .entries('commands')
      .filter(
        (entry): entry is WorkbenchCommand & { placement: 'new-tab'; icon?: Component } =>
          entry.placement === 'new-tab' && 'run' in entry && typeof entry.run === 'function',
      )
      .filter((entry) => entry.available !== false);
    for (const entry of contributed) {
      const id = `cmd:${entry.id}`;
      if (primaryIds.has(id)) continue;
      actions.push({
        id,
        label: entry.label,
        icon: entry.icon ?? Plus,
        run: () => entry.run(),
      });
    }
  }

  return actions;
});

interface SearchHit {
  id: string;
  kind: 'file' | 'command' | 'fulltext' | 'browser' | 'terminal' | 'ai';
  label: string;
  detail?: string;
  shortcut?: string;
  icon: Component;
  run: () => unknown;
}

const trimmedQuery = computed(() => query.value.trim());
const browserAvailable = computed(() => Boolean(store && browser && contributions?.get('views', BROWSER_VIEW_ID)));
const terminalAvailable = computed(() => Boolean(store && terminal && contributions?.get('views', TERMINAL_VIEW_ID)));
const inputIntent = computed(() =>
  detectLauncherInputIntent(trimmedQuery.value, browser?.searchEngineId),
);

async function runInTerminal(command: string) {
  if (!store || !terminal) return;
  const cwd = store.workspace && !store.workspace.remote ? store.workspace.path : undefined;
  const created = await terminal.createSession({ cwd });
  store.openResourceTab(terminalTabId(created.id));
  await terminal.write(created.id, `${command}\r`);
}

function openInBrowser(url: string) {
  if (!store || !browser) return;
  const created = browser.prepareSession({ url });
  store.openResourceTab(browserTabId(created.id));
}

const primarySearchHits = computed<SearchHit[]>(() => {
  const q = trimmedQuery.value;
  if (!q) return [];
  const intent = inputIntent.value;
  const hits: SearchHit[] = [];

  if (intent.kind === 'url' && browserAvailable.value) {
    hits.push({
      id: 'intent:browser-url',
      kind: 'browser',
      label: t('在浏览器中打开「{0}」', [intent.display]),
      detail: intent.url,
      icon: Globe,
      run: () => openInBrowser(intent.url),
    });
  } else if (intent.kind === 'shell' && terminalAvailable.value) {
    hits.push({
      id: 'intent:terminal-run',
      kind: 'terminal',
      label: t('在终端执行：{0}', [intent.command]),
      detail: t('终端'),
      icon: Terminal,
      run: () => runInTerminal(intent.command),
    });
  }

  // Explicit `$ cmd` / `> cmd` focuses purely on terminal execution without noisy file matches.
  if (intent.kind === 'shell' && intent.explicit) {
    return hits;
  }

  const terms = q.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const opened = recentOpenedMap.value;

  const rankedFiles = workspaceFiles.value
    .map((file) => ({ file, score: scoreFileSearchMatch(file, q) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const openDiff = (opened[b.file.id] ?? 0) - (opened[a.file.id] ?? 0);
      if (openDiff) return openDiff;
      return b.file.modified - a.file.modified || a.file.path.localeCompare(b.file.path, 'zh-CN');
    });

  for (const { file } of rankedFiles.slice(0, 6)) {
    hits.push({
      id: `file:${file.id}`,
      kind: 'file',
      label: fileTitleOf(file.path),
      detail: compactDisplayDir(file.path) || undefined,
      icon: isDataTableFilePath(file.path) ? Table2 : FileText,
      run: () => store?.openFile(file),
    });
  }

  const seenCommands = new Set<string>();
  const allCommands = [
    ...((workbenchShell?.workbenchCommands as readonly WorkbenchCommand[] | undefined) ?? []),
    ...(contributions?.entries('commands') ?? []),
  ];
  let cmdCount = 0;
  for (const cmd of allCommands) {
    if (!cmd || !('run' in cmd) || typeof cmd.run !== 'function') continue;
    if (seenCommands.has(cmd.id) || cmd.available === false) continue;
    seenCommands.add(cmd.id);
    const haystack = `${cmd.label} ${cmd.keywords ?? ''}`.toLocaleLowerCase();
    if (!terms.every((term) => haystack.includes(term))) continue;
    hits.push({
      id: `cmd:${cmd.id}`,
      kind: 'command',
      label: cmd.label,
      detail: t('命令'),
      icon: ('icon' in cmd && cmd.icon ? (cmd.icon as Component) : CornerDownLeft),
      run: () => cmd.run(),
    });
    cmdCount++;
    if (cmdCount >= 4) break;
  }

  return hits;
});

const footerSearchHits = computed<SearchHit[]>(() => {
  const q = trimmedQuery.value;
  if (!q) return [];
  const intent = inputIntent.value;
  // When input is already a clear URL or shell command, keep the dropdown focused
  // on that exact intent instead of cluttering it with generic fallback actions.
  if ((intent.kind === 'url' && browserAvailable.value) || (intent.kind === 'shell' && terminalAvailable.value)) {
    return [];
  }

  const hits: SearchHit[] = [
    {
      id: 'search:fulltext',
      kind: 'fulltext',
      label: t('在全部内容中搜索「{0}」', [q]),
      shortcut: searchShortcut.value || undefined,
      icon: FileSearch,
      run: () => emit('search', q),
    },
  ];

  if (browserAvailable.value) {
    const resolved = resolveBrowserInput(q, browser!.searchEngineId);
    if (resolved.ok && (resolved.kind === 'search' || resolved.kind === 'url')) {
      hits.push({
        id: 'browser:search',
        kind: 'browser',
        label: t('在浏览器中搜索「{0}」', [q]),
        detail: getBrowserSearchEngine(browser!.searchEngineId).label,
        icon: Globe,
        run: () => openInBrowser(resolved.url),
      });
    }
  }

  if (store && assistant?.available && !assistant.loading) {
    hits.push({
      id: 'ai:ask',
      kind: 'ai',
      label: t('问 AI：{0}', [q]),
      icon: Sparkles,
      run: async () => {
        openAssistantPage(store, assistant, undefined, true);
        assistant.prompt = q;
        await assistant.send();
      },
    });
  }

  return hits;
});

const allSearchHits = computed<SearchHit[]>(() => [
  ...primarySearchHits.value,
  ...footerSearchHits.value,
]);

function displayTimestamp(file: FileEntry): number {
  return recentOpenedMap.value[file.id] ?? file.modified;
}

async function runAction(run: () => unknown) {
  moreMenuOpen.value = false;
  try {
    await run();
  } catch (error) {
    store?.report(error);
  }
}

async function openRecent(file: FileEntry) {
  if (!store) return;
  try {
    await store.openFile(file);
  } catch (error) {
    store.report(error);
  }
}

function onQueryInput() {
  selectedIndex.value = 0;
  recentSelectedIndex.value = -1;
  moreMenuOpen.value = false;
}

async function onSearchKeydown(event: KeyboardEvent) {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    if (moreMenuOpen.value) {
      event.preventDefault();
      moreMenuOpen.value = false;
    } else if (query.value) {
      event.preventDefault();
      query.value = '';
      selectedIndex.value = 0;
    } else if (recentSelectedIndex.value >= 0) {
      event.preventDefault();
      recentSelectedIndex.value = -1;
    } else {
      searchInput.value?.blur();
    }
    return;
  }

  if (trimmedQuery.value) {
    const hits = allSearchHits.value;
    if (!hits.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      selectedIndex.value = (selectedIndex.value + 1) % hits.length;
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      selectedIndex.value = (selectedIndex.value - 1 + hits.length) % hits.length;
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = hits[selectedIndex.value] ?? hits[0];
      if (target) {
        query.value = '';
        selectedIndex.value = 0;
        await nextTick();
        await runAction(target.run);
      }
    }
    return;
  }

  // Empty search box: ↓ / ↑ navigates directly into the recent-opened list.
  const recent = recentFiles.value;
  if (!recent.length) return;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    recentSelectedIndex.value =
      recentSelectedIndex.value < 0 ? 0 : (recentSelectedIndex.value + 1) % recent.length;
  } else if (event.key === 'ArrowUp' && recentSelectedIndex.value >= 0) {
    event.preventDefault();
    recentSelectedIndex.value =
      recentSelectedIndex.value === 0 ? -1 : recentSelectedIndex.value - 1;
  } else if (event.key === 'Enter' && recentSelectedIndex.value >= 0) {
    event.preventDefault();
    const target = recent[recentSelectedIndex.value];
    recentSelectedIndex.value = -1;
    if (target) await openRecent(target);
  }
}

const visibleActionCount = ref(primaryActions.value.length);
const menuOverflowActions = computed<QuickAction[]>(() => [
  ...primaryActions.value.slice(visibleActionCount.value),
  ...overflowActions.value,
]);

let actionsObserver: ResizeObserver | undefined;

function measureActionsRow() {
  const row = actionsRow.value;
  if (!row) return;
  const rowWidth = row.clientWidth;
  if (!rowWidth) return;
  const buttons = [...row.querySelectorAll<HTMLButtonElement>('[data-launcher-action]')];
  const widths = buttons.map((button) => button.offsetWidth);
  const view = row.ownerDocument.defaultView;
  const gap = parseFloat(view ? view.getComputedStyle(row).columnGap : '6') || 0;
  const moreTrigger = moreWrap.value?.querySelector<HTMLButtonElement>('.launcher-more-trigger');
  const moreWidth = moreTrigger?.offsetWidth || 32;
  const hasBaseOverflow = overflowActions.value.length > 0;
  const totalPrimaryWidth =
    widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, widths.length - 1);

  let count = widths.length;
  if (hasBaseOverflow || totalPrimaryWidth > rowWidth) {
    const available = Math.max(0, rowWidth - moreWidth);
    let used = 0;
    count = 0;
    for (const buttonWidth of widths) {
      if (used + buttonWidth + gap > available) break;
      used += buttonWidth + gap;
      count++;
    }
  }

  if (count !== visibleActionCount.value) {
    const focusMoves = buttons.some(
      (button, index) => index >= count && button === row.ownerDocument.activeElement,
    );
    visibleActionCount.value = count;
    if (focusMoves) {
      moreMenuOpen.value = false;
    }
  }
  if (!menuOverflowActions.value.length && moreMenuOpen.value) {
    moreMenuOpen.value = false;
  }
}

function observeActionsRow() {
  actionsObserver?.disconnect();
  const row = actionsRow.value;
  if (!row) return;
  const ResizeObs = row.ownerDocument.defaultView?.ResizeObserver;
  if (ResizeObs) {
    actionsObserver ??= new ResizeObs(measureActionsRow);
    actionsObserver.observe(row);
    for (const button of row.querySelectorAll<HTMLButtonElement>('[data-launcher-action]')) {
      actionsObserver.observe(button);
    }
  }
  measureActionsRow();
}

watch(
  [actionsRow, () => primaryActions.value.length, () => overflowActions.value.length],
  observeActionsRow,
  { flush: 'post' },
);

const MARK_HIDE_HEIGHT = 660;
const MARK_SHOW_HEIGHT = 700;
const MARK_INITIAL_HEIGHT = 680;
const MARK_HIDDEN_TRANSFORM = 'translateY(-8px) scale(0.86)';

let markVisible = true;
let markRevision = 0;
let markAnimations: ReturnType<typeof animate>[] = [];
let containerHeightObserver: ResizeObserver | undefined;

function cancelMarkAnimations() {
  for (const anim of markAnimations) anim.cancel();
  markAnimations = [];
}

function applyMarkRestState(slot: HTMLElement, mark: HTMLElement, visible: boolean) {
  if (visible) {
    slot.style.removeProperty('height');
    slot.style.removeProperty('opacity');
    mark.style.removeProperty('transform');
  } else {
    slot.style.height = '0px';
    slot.style.opacity = '0';
    mark.style.transform = MARK_HIDDEN_TRANSFORM;
  }
}

function setMarkVisible(visible: boolean, immediate = false) {
  if (!immediate && visible === markVisible) return;
  markVisible = visible;

  const slot = markSlot.value;
  const mark = markEl.value;
  if (!slot || !mark) return;

  const version = ++markRevision;
  const view = slot.ownerDocument.defaultView;
  const fromHeight = slot.getBoundingClientRect().height;
  const fromOpacity = view ? parseFloat(view.getComputedStyle(slot).opacity) : (visible ? 0 : 1);
  const computedTransform = view ? view.getComputedStyle(mark).transform : 'none';
  const fromTransform =
    computedTransform && computedTransform !== 'none'
      ? computedTransform
      : (visible ? MARK_HIDDEN_TRANSFORM : 'translateY(0px) scale(1)');

  cancelMarkAnimations();

  if (immediate || !canAnimate(slot)) {
    applyMarkRestState(slot, mark, visible);
    return;
  }

  let toHeight = 0;
  if (visible) {
    slot.style.height = 'auto';
    toHeight = slot.getBoundingClientRect().height || slot.scrollHeight;
  }

  if (Math.abs(toHeight - fromHeight) < 0.5) {
    applyMarkRestState(slot, mark, visible);
    return;
  }

  const ease = springEasing('smooth');
  const heightDuration = visible ? 0.36 : 0.28;
  const opacityDuration = visible ? 0.22 : 0.16;

  slot.style.height = `${fromHeight}px`;
  slot.style.opacity = `${Number.isFinite(fromOpacity) ? fromOpacity : (visible ? 0 : 1)}`;

  const animations = [
    animate(slot, { height: [`${fromHeight}px`, `${toHeight}px`] }, { duration: heightDuration, ease }),
    animate(
      slot,
      { opacity: [Number.isFinite(fromOpacity) ? fromOpacity : (visible ? 0 : 1), visible ? 1 : 0] },
      { duration: opacityDuration, ease: visible ? 'easeOut' : 'easeIn' },
    ),
    animate(
      mark,
      { transform: [fromTransform, visible ? 'translateY(0px) scale(1)' : MARK_HIDDEN_TRANSFORM] },
      { duration: heightDuration, ease },
    ),
  ];
  markAnimations = animations;

  void Promise.all(animations.map((anim) => anim.finished)).then(
    () => {
      if (version !== markRevision) return;
      cancelMarkAnimations();
      applyMarkRestState(slot, mark, visible);
    },
    () => {},
  );
}

function syncMarkVisibility(height: number, immediate = false) {
  if (!height) return;
  if (immediate) {
    setMarkVisible(height >= MARK_INITIAL_HEIGHT, true);
    return;
  }
  if (markVisible && height < MARK_HIDE_HEIGHT) {
    setMarkVisible(false);
  } else if (!markVisible && height > MARK_SHOW_HEIGHT) {
    setMarkVisible(true);
  }
}

function observeLauncherHeight() {
  containerHeightObserver?.disconnect();
  const root = launcherRoot.value;
  if (!root) return;
  const container = root.closest<HTMLElement>('.workspace-no-tabs') ?? root.parentElement;
  if (!container) return;

  syncMarkVisibility(container.clientHeight, true);

  const ResizeObs = container.ownerDocument.defaultView?.ResizeObserver;
  if (ResizeObs) {
    containerHeightObserver = new ResizeObs(() => {
      syncMarkVisibility(container.clientHeight);
    });
    containerHeightObserver.observe(container);
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!moreMenuOpen.value) return;
  const target = event.target as Node | null;
  if (target && moreWrap.value?.contains(target)) return;
  moreMenuOpen.value = false;
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  observeLauncherHeight();
  observeActionsRow();
  if (store?.consumeBlankTabFocus?.(props.tabId)) {
    void nextTick(() => searchInput.value?.focus());
  }
});

onBeforeUnmount(() => {
  markRevision++;
  cancelMarkAnimations();
  containerHeightObserver?.disconnect();
  actionsObserver?.disconnect();
  document.removeEventListener('pointerdown', onDocumentPointerDown, true);
});
</script>

<template>
  <div
    ref="launcherRoot"
    v-enter-stagger="'.editor-empty-mark, .launcher-search-box, .launcher-actions-section, .launcher-recent'"
    class="editor-empty workbench-launcher"
  >
    <div ref="markSlot" class="launcher-mark-slot" aria-hidden="true">
      <div ref="markEl" class="editor-empty-mark launcher-mark" />
    </div>

    <div class="launcher-search-wrap">
      <div class="launcher-search-box">
        <Search class="launcher-search-icon" :size="16" :stroke-width="1.7" aria-hidden="true" />
        <input
          ref="searchInput"
          v-model="query"
          type="text"
          class="launcher-search-input"
          :placeholder="t('搜索文档、运行命令，或直接向 AI 提问…')"
          :aria-label="t('搜索文档、运行命令，或直接向 AI 提问')"
          autocomplete="off"
          spellcheck="false"
          @input="onQueryInput"
          @keydown="onSearchKeydown"
        />
        <button
          v-if="query"
          type="button"
          class="launcher-search-clear"
          :aria-label="t('清空搜索')"
          @click="query = ''; selectedIndex = 0; searchInput?.focus()"
        >
          <X :size="14" />
        </button>
      </div>

      <div
        v-if="trimmedQuery"
        class="launcher-search-results"
        role="listbox"
        :aria-label="t('搜索结果')"
      >
        <div v-if="primarySearchHits.length" class="launcher-search-group">
          <button
            v-for="(hit, index) in primarySearchHits"
            :key="hit.id"
            type="button"
            role="option"
            class="launcher-hit"
            :class="{ 'launcher-hit-selected': index === selectedIndex }"
            :aria-selected="index === selectedIndex"
            @pointermove="selectedIndex = index"
            @click="query = ''; selectedIndex = 0; runAction(hit.run)"
          >
            <component :is="hit.icon" class="launcher-hit-icon" :size="15" :stroke-width="1.65" aria-hidden="true" />
            <span class="launcher-hit-label">{{ hit.label }}</span>
            <span v-if="hit.detail" class="launcher-hit-detail">{{ hit.detail }}</span>
            <CornerDownLeft class="launcher-hit-enter" :size="13" aria-hidden="true" />
          </button>
        </div>

        <div
          v-if="footerSearchHits.length"
          class="launcher-search-group launcher-search-footer-group"
          :class="{ 'launcher-search-footer-separated': primarySearchHits.length > 0 }"
        >
          <button
            v-for="(hit, offset) in footerSearchHits"
            :key="hit.id"
            type="button"
            role="option"
            class="launcher-hit"
            :class="{
              'launcher-hit-selected': primarySearchHits.length + offset === selectedIndex,
              'launcher-hit-ai': hit.kind === 'ai',
            }"
            :aria-selected="primarySearchHits.length + offset === selectedIndex"
            @pointermove="selectedIndex = primarySearchHits.length + offset"
            @click="query = ''; selectedIndex = 0; runAction(hit.run)"
          >
            <component :is="hit.icon" class="launcher-hit-icon" :size="15" :stroke-width="1.65" aria-hidden="true" />
            <span class="launcher-hit-label">{{ hit.label }}</span>
            <kbd v-if="hit.shortcut" class="launcher-kbd">{{ hit.shortcut }}</kbd>
            <span v-else-if="hit.detail" class="launcher-hit-footer-detail">{{ hit.detail }}</span>
            <CornerDownLeft v-else class="launcher-hit-enter" :size="13" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>

    <template v-if="!trimmedQuery">
      <section class="launcher-section launcher-actions-section" :aria-label="t('快捷入口')">
        <nav ref="actionsRow" class="launcher-actions-row" :aria-label="t('工作台操作')">
          <button
            v-for="(action, index) in primaryActions"
            :key="action.id"
            type="button"
            data-launcher-action
            class="launcher-action-pill"
            :class="{
              'launcher-action-accent': action.accent,
              'is-overflowed': index >= visibleActionCount,
            }"
            :aria-hidden="index >= visibleActionCount || undefined"
            :tabindex="index >= visibleActionCount ? -1 : undefined"
            :disabled="action.disabled"
            :data-tooltip="action.shortcut ? action.label : undefined"
            :data-tooltip-shortcut="action.shortcut"
            @click="runAction(action.run)"
          >
            <component :is="action.icon" class="launcher-action-icon" :size="14" :stroke-width="1.75" aria-hidden="true" />
            <span>{{ action.label }}</span>
          </button>

          <div
            ref="moreWrap"
            class="launcher-more-wrap"
            :class="{ 'is-overflowed': !menuOverflowActions.length }"
          >
            <button
              type="button"
              class="launcher-action-pill launcher-more-trigger"
              :aria-label="t('更多入口')"
              :aria-expanded="moreMenuOpen"
              :aria-hidden="!menuOverflowActions.length || undefined"
              :tabindex="menuOverflowActions.length ? undefined : -1"
              aria-haspopup="menu"
              @click="moreMenuOpen = !moreMenuOpen"
            >
              <Ellipsis :size="15" :stroke-width="1.8" aria-hidden="true" />
            </button>
            <div v-if="moreMenuOpen && menuOverflowActions.length" class="launcher-more-menu" role="menu" :aria-label="t('更多入口')">
              <button
                v-for="item in menuOverflowActions"
                :key="item.id"
                type="button"
                role="menuitem"
                class="launcher-more-item"
                :disabled="item.disabled"
                @click="runAction(item.run)"
              >
                <component :is="item.icon" :size="14" :stroke-width="1.7" aria-hidden="true" />
                <span>{{ item.label }}</span>
              </button>
            </div>
          </div>
        </nav>
      </section>

      <section v-if="recentFiles.length" class="launcher-section launcher-recent" :aria-label="t('最近打开')">
        <header class="launcher-section-header">
          <span class="launcher-section-title">{{ t('最近打开') }}</span>
          <button
            type="button"
            class="launcher-section-more"
            :data-tooltip="openFileBinding ? t('全部文件') : undefined"
            :data-tooltip-shortcut="openFileBinding || undefined"
            @click="$emit('open')"
          >
            {{ t('全部文件') }}
          </button>
        </header>
        <div class="launcher-recent-list" role="listbox" :aria-label="t('最近打开')">
          <button
            v-for="(file, index) in recentFiles"
            :key="file.id"
            type="button"
            role="option"
            class="launcher-recent-item"
            :class="{ 'launcher-recent-item-selected': index === recentSelectedIndex }"
            :aria-selected="index === recentSelectedIndex"
            :data-tooltip="file.path"
            @pointermove="recentSelectedIndex = index"
            @pointerleave="recentSelectedIndex = -1"
            @click="openRecent(file)"
          >
            <component
              :is="isDataTableFilePath(file.path) ? Table2 : FileText"
              class="launcher-recent-icon"
              :size="15"
              :stroke-width="1.65"
              aria-hidden="true"
            />
            <span class="launcher-recent-name">{{ fileTitleOf(file.path) }}</span>
            <span v-if="compactDisplayDir(file.path)" class="launcher-recent-path">
              {{ compactDisplayDir(file.path) }}
            </span>
            <span
              v-if="dirtyFileIds.has(file.id)"
              class="launcher-recent-dot"
              :aria-label="t('有未保存的修改')"
              :data-tooltip="t('有未保存的修改')"
            />
            <span v-else-if="openFileIds.has(file.id)" class="launcher-recent-meta">
              {{ t('已打开') }}
            </span>
            <span v-else class="launcher-recent-meta">
              {{ formatLauncherTime(displayTimestamp(file)) }}
            </span>
          </button>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
@layer components {
/* Fixed top (not margin:auto) so the search box never jumps while typing or
   when the recent list changes length; 16vh + mark lands it at the same
   optical position (~1/3 height) as the old vertically-centred layout. */
.workbench-launcher {
  --launcher-gap: clamp(12px, calc((100cqh - 480px) * 0.04), 20px);
  width: min(580px, 100%);
  margin: clamp(0px, calc((100vh - 600px) * 0.45), 160px) auto auto;
  margin-top: clamp(0px, calc((100cqh - 560px) * 0.45), 160px);
  gap: var(--launcher-gap);
  padding: 0 0 clamp(16px, calc((100cqh - 480px) * 0.1), 36px);
}

.launcher-mark-slot {
  display: flex;
  justify-content: center;
  flex: none;
  overflow: hidden;
  /* Cancel the flex gap below the slot; the inner mark carries the spacing so
     collapsing height to 0px removes both logo and gap without snapping. */
  margin-bottom: calc(-1 * var(--launcher-gap));
  will-change: height, opacity;
}

.launcher-mark {
  width: 48px;
  margin-bottom: calc(var(--launcher-gap) + 2px);
  opacity: 0.85;
  transform-origin: center bottom;
  will-change: transform;
}

.launcher-search-wrap {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.launcher-search-box {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 46px;
  padding: 0 12px 0 16px;
  border: 1px solid color-mix(in srgb, var(--line) 92%, transparent);
  border-radius: 12px;
  background: var(--paper);
  color: var(--muted);
  box-shadow: 0 1px 2px rgb(0 0 0 / 3%), 0 6px 20px rgb(0 0 0 / 3%);
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}

.launcher-search-box:hover {
  border-color: color-mix(in srgb, var(--text) 16%, var(--line));
}

.launcher-search-box:focus-within {
  border-color: color-mix(in srgb, var(--green-fill, var(--accent)) 52%, var(--line));
  box-shadow:
    0 0 0 3px color-mix(in srgb, var(--green-fill, var(--accent)) 12%, transparent),
    0 4px 16px rgb(0 0 0 / 5%);
}

.launcher-search-icon {
  flex: none;
  color: var(--muted);
  transition: color 0.16s ease;
}

.launcher-search-box:focus-within .launcher-search-icon {
  color: var(--text-secondary);
}

.launcher-search-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 14px;
}

.launcher-search-input::placeholder {
  color: var(--muted);
}

.launcher-search-clear {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  color: var(--muted);
}

.launcher-search-clear:hover {
  background: var(--hover);
  color: var(--text);
}

.launcher-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border: 1px solid var(--line);
  border-radius: 5px;
  background: var(--surface);
  color: var(--muted);
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}

.launcher-search-results {
  display: flex;
  flex-direction: column;
  padding: 6px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--paper);
  box-shadow: 0 8px 28px rgb(0 0 0 / 8%);
}

.launcher-search-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.launcher-search-footer-separated {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid color-mix(in srgb, var(--line) 72%, transparent);
}

.launcher-hit {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 8px;
  color: var(--text);
  font-size: 13px;
  text-align: left;
}

.launcher-hit-selected,
.launcher-hit:hover {
  background: var(--hover);
}

.launcher-hit-icon {
  flex: none;
  color: var(--muted);
}

.launcher-hit-ai .launcher-hit-icon {
  color: var(--green-fill, var(--text-secondary));
}

.launcher-hit-label {
  flex: none;
  max-width: 62%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.launcher-search-footer-group .launcher-hit-label {
  flex: 1;
  max-width: none;
}

.launcher-hit-detail {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-size: 12px;
  opacity: 0.78;
}

.launcher-hit-footer-detail {
  flex: none;
  color: var(--muted);
  font-size: 11.5px;
  opacity: 0.78;
}

.launcher-hit-enter {
  margin-left: auto;
  flex: none;
  color: var(--muted);
  opacity: 0;
}

.launcher-hit-selected .launcher-hit-enter {
  opacity: 1;
}

.launcher-section {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.launcher-actions-section {
  margin-top: -4px;
}

.launcher-actions-row {
  position: relative;
  display: flex;
  flex-wrap: nowrap;
  justify-content: center;
  align-items: center;
  gap: 6px;
}

.launcher-actions-row > .is-overflowed {
  position: absolute;
  top: 0;
  left: 0;
  width: max-content;
  visibility: hidden;
  pointer-events: none;
}

.launcher-action-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: color-mix(in srgb, var(--surface) 78%, transparent);
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}

.launcher-action-pill:hover:not(:disabled) {
  background: var(--paper);
  border-color: var(--line);
  color: var(--text);
  box-shadow: 0 1px 4px rgb(0 0 0 / 4%);
}

.launcher-action-pill:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.launcher-action-icon {
  flex: none;
  color: var(--muted);
  transition: color 0.14s ease;
}

.launcher-action-pill:hover:not(:disabled) .launcher-action-icon {
  color: var(--text-secondary);
}

.launcher-action-accent .launcher-action-icon {
  color: var(--green-fill, var(--text-secondary));
}

.launcher-more-wrap {
  position: relative;
}

.launcher-more-trigger {
  width: 32px;
  padding: 0;
  justify-content: center;
}

.launcher-more-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 30;
  min-width: 144px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--paper);
  box-shadow: 0 8px 24px rgb(0 0 0 / 10%);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.launcher-more-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border-radius: 7px;
  color: var(--text-secondary);
  font-size: 12.5px;
  text-align: left;
  white-space: nowrap;
}

.launcher-more-item:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.launcher-more-item > svg {
  flex: none;
  color: var(--muted);
}

.launcher-recent {
  margin-top: clamp(8px, calc((100cqh - 520px) * 0.1), 24px);
}

.launcher-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 8px 2px;
}

.launcher-section-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.01em;
}

.launcher-section-more {
  padding: 3px 8px;
  border-radius: 6px;
  color: var(--muted);
  font-size: 12px;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.launcher-section-more:hover {
  background: var(--hover);
  color: var(--text-secondary);
}

.launcher-recent-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.launcher-recent-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 8px;
  color: var(--text);
  font-size: 13px;
  text-align: left;
  transition: background-color 0.12s ease;
}

.launcher-recent-item-selected,
.launcher-recent-item:hover {
  background: var(--surface);
}

.launcher-recent-icon {
  flex: none;
  color: var(--muted);
  opacity: 0.85;
}

.launcher-recent-item-selected .launcher-recent-icon,
.launcher-recent-item:hover .launcher-recent-icon {
  color: var(--text-secondary);
  opacity: 1;
}

.launcher-recent-name {
  flex: none;
  max-width: 48%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  /* 450, not 500: Inter digits (2024-02-13) turn heavy at 500 next to CJK. */
  font-weight: 450;
}

.launcher-recent-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-size: 12px;
  opacity: 0.72;
}

.launcher-recent-meta {
  margin-left: auto;
  padding-left: 12px;
  flex: none;
  color: var(--muted);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.launcher-recent-dot {
  margin-left: auto;
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-secondary);
}

@media (max-width: 700px) {
  .workbench-launcher {
    --launcher-gap: 16px;
    margin-top: clamp(0px, calc((100cqh - 520px) * 0.2), 32px);
  }
  .launcher-mark {
    width: 40px;
  }
  .launcher-recent-path {
    display: none;
  }
}
}
</style>
