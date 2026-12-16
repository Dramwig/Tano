import { computed, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue';

export const ASSISTANT_SIDEBAR_MIN_WIDTH = 300;
export const ASSISTANT_SIDEBAR_MAX_WIDTH = 720;
export const ASSISTANT_SIDEBAR_COLLAPSE_WIDTH = ASSISTANT_SIDEBAR_MIN_WIDTH - 120;
export const ASSISTANT_SIDEBAR_WORKSPACE_MIN_WIDTH = 320;
export const ASSISTANT_SIDEBAR_WIDTH_PREFERENCE_KEY = 'tano.preference.assistantSidebarWidth';

export function defaultAssistantSidebarWidth(viewportWidth: number): number {
  if (viewportWidth <= 1100) return 360;
  return Math.max(360, Math.min(480, Math.round(viewportWidth * 0.32)));
}

export function assistantSidebarWidthLimit(availableWidth: number): number {
  return Math.max(
    ASSISTANT_SIDEBAR_MIN_WIDTH,
    Math.min(ASSISTANT_SIDEBAR_MAX_WIDTH, Math.floor(availableWidth - ASSISTANT_SIDEBAR_WORKSPACE_MIN_WIDTH)),
  );
}

export function clampAssistantSidebarWidth(width: number, availableWidth: number): number {
  return Math.max(
    ASSISTANT_SIDEBAR_MIN_WIDTH,
    Math.min(assistantSidebarWidthLimit(availableWidth), Math.round(width)),
  );
}

export interface AssistantSidebarResizeOptions {
  window: Window;
  document: Document;
  panel: Ref<HTMLElement | undefined>;
  enabled: ComputedRef<boolean>;
  opened: ComputedRef<boolean>;
  setOpened: (opened: boolean) => void;
  onStart?: () => void;
  onFinish?: () => void;
}

function readSavedAssistantSidebarWidth(win: Window): number | null {
  try {
    const raw = win.localStorage.getItem(ASSISTANT_SIDEBAR_WIDTH_PREFERENCE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    if (
      Number.isInteger(parsed) &&
      parsed >= ASSISTANT_SIDEBAR_MIN_WIDTH &&
      parsed <= ASSISTANT_SIDEBAR_MAX_WIDTH
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function saveAssistantSidebarWidth(win: Window, width: number | null) {
  try {
    if (width === null) {
      win.localStorage.removeItem(ASSISTANT_SIDEBAR_WIDTH_PREFERENCE_KEY);
    } else {
      win.localStorage.setItem(ASSISTANT_SIDEBAR_WIDTH_PREFERENCE_KEY, String(width));
    }
  } catch {
    // Preference still applies for this session when storage is unavailable.
  }
}

export function useAssistantSidebarResize(options: AssistantSidebarResizeOptions) {
  const { window: win, document: doc, panel, enabled, opened, setOpened, onStart, onFinish } = options;

  const sidebarWidth = ref<number | null>(null);
  const resizingSidebar = ref(false);
  let preferredWidth: number | null = null;
  let snapRestoreWidth: number | null = null;

  let activePointerId: number | null = null;
  let captureElement: HTMLElement | null = null;
  let startX = 0;
  let startWidth = 0;
  let parentObserver: ResizeObserver | undefined;
  let observedParent: HTMLElement | null = null;

  function availableWidth(): number {
    const parentWidth = panel.value?.parentElement?.getBoundingClientRect().width ?? 0;
    return parentWidth > 0 ? parentWidth : win.innerWidth;
  }

  function widthLimit(): number {
    return assistantSidebarWidthLimit(availableWidth());
  }

  function defaultWidth(): number {
    return defaultAssistantSidebarWidth(win.innerWidth);
  }

  function currentWidth(): number {
    const measured = panel.value?.getBoundingClientRect().width ?? 0;
    if (measured > 0) return Math.round(measured);
    return sidebarWidth.value ?? defaultWidth();
  }

  function applyWidth(width: number, preservePreference = false) {
    const requested = Math.round(width);
    const clamped = clampAssistantSidebarWidth(requested, availableWidth());
    sidebarWidth.value = clamped;
    preferredWidth = preservePreference ? requested : clamped;
  }

  function resetWidth() {
    sidebarWidth.value = null;
    preferredWidth = null;
    snapRestoreWidth = null;
    saveAssistantSidebarWidth(win, null);
  }

  function constrainToContainer() {
    if (preferredWidth !== null) {
      applyWidth(preferredWidth, true);
    }
  }

  const saved = readSavedAssistantSidebarWidth(win);
  if (saved !== null) {
    applyWidth(saved, true);
  }

  const sidebarWidthStyle = computed((): Record<string, string> =>
    enabled.value && sidebarWidth.value !== null
      ? { '--assistant-sidebar-width': `${sidebarWidth.value}px` }
      : {},
  );

  const ariaValueNow = computed(() => sidebarWidth.value ?? defaultWidth());

  function detachListeners() {
    win.removeEventListener('pointermove', onPointerMove);
    win.removeEventListener('pointerup', onPointerEnd);
    win.removeEventListener('pointercancel', onPointerEnd);
    captureElement?.removeEventListener('lostpointercapture', onPointerEnd);
  }

  function endResize(persist: boolean) {
    if (activePointerId === null) return;
    const pointerId = activePointerId;
    const target = captureElement;
    activePointerId = null;
    captureElement = null;
    resizingSidebar.value = false;
    doc.documentElement.classList.remove('assistant-sidebar-resizing');
    detachListeners();
    if (target?.hasPointerCapture?.(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
    if (persist) {
      const widthToSave = snapRestoreWidth ?? sidebarWidth.value;
      if (widthToSave !== null) {
        saveAssistantSidebarWidth(win, Math.round(widthToSave));
      }
    }
    onFinish?.();
  }

  function onPointerMove(event: PointerEvent) {
    if (event.pointerId !== activePointerId) return;
    const rawWidth = startWidth + (startX - event.clientX);
    if (rawWidth <= ASSISTANT_SIDEBAR_COLLAPSE_WIDTH) {
      snapRestoreWidth = startWidth;
      setOpened(false);
    } else if (opened.value || rawWidth >= ASSISTANT_SIDEBAR_MIN_WIDTH) {
      snapRestoreWidth = null;
      if (!opened.value) setOpened(true);
      applyWidth(rawWidth);
    }
  }

  function onPointerEnd(event: PointerEvent) {
    if (event.pointerId !== activePointerId) return;
    endResize(true);
  }

  function startSidebarResize(event: PointerEvent) {
    if (!enabled.value || event.button !== 0) return;
    event.preventDefault();
    onStart?.();
    const handle = event.currentTarget as HTMLElement | null;
    handle?.focus?.({ preventScroll: true });
    activePointerId = event.pointerId;
    startX = event.clientX;
    startWidth = currentWidth();
    resizingSidebar.value = true;
    doc.documentElement.classList.add('assistant-sidebar-resizing');
    // Capture on the parent flex container when available so snapping the panel
    // closed does not break pointer capture before the user releases the button.
    captureElement = panel.value?.parentElement ?? handle;
    captureElement?.setPointerCapture?.(event.pointerId);
    win.addEventListener('pointermove', onPointerMove);
    win.addEventListener('pointerup', onPointerEnd);
    win.addEventListener('pointercancel', onPointerEnd);
    captureElement?.addEventListener('lostpointercapture', onPointerEnd);
  }

  function cancelSidebarResize() {
    endResize(false);
  }

  function resizeSidebarWithKeyboard(event: KeyboardEvent) {
    if (!enabled.value) return;
    const width = sidebarWidth.value ?? currentWidth();
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      resetWidth();
      return;
    }
    const nextWidth =
      event.key === 'ArrowLeft'
        ? width + 10
        : event.key === 'ArrowRight'
          ? width - 10
          : event.key === 'Home'
            ? ASSISTANT_SIDEBAR_MIN_WIDTH
            : event.key === 'End'
              ? widthLimit()
              : null;
    if (nextWidth === null) return;
    event.preventDefault();
    applyWidth(nextWidth);
    if (sidebarWidth.value !== null) {
      saveAssistantSidebarWidth(win, sidebarWidth.value);
    }
  }

  function syncParentObserver() {
    const parent = enabled.value ? panel.value?.parentElement ?? null : null;
    if (parent === observedParent) return;
    parentObserver?.disconnect();
    parentObserver = undefined;
    observedParent = parent;
    const Observer = (win as Window & typeof globalThis).ResizeObserver;
    if (!parent || typeof Observer === 'undefined') return;
    parentObserver = new Observer(() => constrainToContainer());
    parentObserver.observe(parent);
    constrainToContainer();
  }

  watch(opened, (isOpen) => {
    if (isOpen && snapRestoreWidth !== null) {
      applyWidth(snapRestoreWidth);
      snapRestoreWidth = null;
    }
  });

  watch([panel, enabled], () => {
    if (!enabled.value && resizingSidebar.value) {
      cancelSidebarResize();
    }
    syncParentObserver();
  }, { flush: 'post', immediate: true });

  onBeforeUnmount(() => {
    cancelSidebarResize();
    parentObserver?.disconnect();
    parentObserver = undefined;
    observedParent = null;
  });

  return {
    sidebarWidth,
    resizingSidebar,
    sidebarWidthStyle,
    ariaValueNow,
    widthLimit,
    startSidebarResize,
    cancelSidebarResize,
    resizeSidebarWithKeyboard,
    resetWidth,
    constrainToContainer,
  };
}
