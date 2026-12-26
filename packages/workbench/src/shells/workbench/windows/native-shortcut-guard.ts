export const VIEW_SEARCH_EVENT = 'tano:view-search';

const OVERLAY_SELECTOR =
  '[aria-modal="true"], dialog[open], .settings-dialog, .command-palette, .search-modal';

const claimedGuardWindows = new WeakMap<Window, number>();
const installedGuardListeners = new WeakMap<
  Window,
  { count: number; listener: (event: KeyboardEvent) => void }
>();

function isVisibleElement(node: Element): node is HTMLElement {
  if (node.nodeType !== 1) return false;
  const el = node as HTMLElement;
  if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  const win = el.ownerDocument?.defaultView;
  if (win?.getComputedStyle) {
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function triggerSearchInContainer(container: ParentNode, targetWindow: Window): boolean {
  const handlers = [...container.querySelectorAll('[data-view-search-handler]')].filter(
    isVisibleElement,
  );
  for (const handler of handlers) {
    const CustomEventCtor =
      (targetWindow as Window & typeof globalThis).CustomEvent ?? CustomEvent;
    const dispatched = new CustomEventCtor(VIEW_SEARCH_EVENT, {
      bubbles: true,
      cancelable: true,
    });
    handler.dispatchEvent(dispatched);
    if (dispatched.defaultPrevented) return true;
  }

  const inputs = [...container.querySelectorAll('[data-view-search-input]')].filter(
    isVisibleElement,
  );
  for (const input of inputs) {
    const control = input as HTMLInputElement | HTMLTextAreaElement;
    if ('disabled' in control && control.disabled) continue;
    control.focus();
    control.select?.();
    return true;
  }

  return false;
}

function findPaneElement(doc: Document, paneId: string): Element | null {
  for (const candidate of doc.querySelectorAll('[data-pane-id]')) {
    if (candidate.getAttribute('data-pane-id') === paneId) return candidate;
  }
  return null;
}

/**
 * Routes a view-level search shortcut (e.g. Ctrl/Cmd+F) to the active surface's own
 * search box or custom search handler (`data-view-search-handler` / `data-view-search-input`).
 *
 * Resolution order:
 * 1. Topmost visible modal/dialog overlay (never falls through to panes behind a modal).
 * 2. Active pane container matching `activePaneId`.
 * 3. Whole document fallback (for standalone windows without pane containers).
 */
export function focusViewSearch(targetWindow: Window, activePaneId?: string): boolean {
  const doc = targetWindow.document;
  if (!doc) return false;

  const overlays = [...doc.querySelectorAll(OVERLAY_SELECTOR)].filter(isVisibleElement);
  if (overlays.length > 0) {
    return triggerSearchInContainer(overlays[overlays.length - 1]!, targetWindow);
  }

  if (activePaneId) {
    const pane = findPaneElement(doc, activePaneId);
    if (pane) return triggerSearchInContainer(pane, targetWindow);
  }

  return triggerSearchInContainer(doc, targetWindow);
}

export interface NativeShortcutGuardOptions {
  activePaneId?: string;
  /** Keep F5 / Mod+R reload working in dev builds unless explicitly disabled. */
  allowReload?: boolean;
}

function isDevEnvironment(): boolean {
  try {
    return Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
  } catch {
    return false;
  }
}

/**
 * Identifies unhandled browser/WebView2 native shortcuts that should not leak into
 * native browser UI (find bar, print preview, save-page dialog, downloads, caret browsing, etc.).
 */
export function shouldBlockNativeBrowserShortcut(
  event: KeyboardEvent,
  options?: Pick<NativeShortcutGuardOptions, 'allowReload'>,
): boolean {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;

  const key = event.key.toLowerCase();
  const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
  const ctrlOnly = event.ctrlKey && !event.metaKey && !event.altKey;
  const noMod = !event.ctrlKey && !event.metaKey && !event.altKey;

  // Native find-in-page floating card & find next/previous
  if (mod && !event.shiftKey && key === 'f') return true;
  if (mod && key === 'g') return true;
  if (noMod && key === 'f3') return true;
  // Native browser History (Ctrl+H on Windows/Linux; macOS Cmd+H is OS-level Hide App)
  if (ctrlOnly && !event.shiftKey && key === 'h') return true;

  // Native browser dialogs & chrome
  if (mod && !event.shiftKey && (key === 'p' || key === 's' || key === 'o' || key === 'j' || key === 'u')) {
    return true;
  }
  // Edge/WebView2 Caret Browsing confirmation dialog
  if (noMod && !event.shiftKey && key === 'f7') return true;

  // Native browser reload (blocked in production builds; allowed in dev by default)
  const allowReload = options?.allowReload ?? isDevEnvironment();
  if (!allowReload) {
    if (noMod && key === 'f5') return true;
    if (ctrlOnly && key === 'f5') return true;
    if (mod && key === 'r') return true;
  }

  return false;
}

/**
 * Fallback bubble-phase handler for unhandled native browser shortcuts.
 * For standalone windows without `useWorkbenchKeybindings`, Mod+F still routes to
 * any `[data-view-search-handler]` / `[data-view-search-input]` before preventing default.
 */
export function guardNativeBrowserShortcut(
  event: KeyboardEvent,
  options?: NativeShortcutGuardOptions,
): void {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  const key = event.key.toLowerCase();
  const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
  if (mod && !event.shiftKey && key === 'f') {
    const targetWindow = (event.currentTarget as Window | null) ?? event.view ?? window;
    focusViewSearch(targetWindow, options?.activePaneId);
    event.preventDefault();
    return;
  }
  if (shouldBlockNativeBrowserShortcut(event, options)) {
    event.preventDefault();
  }
}

/**
 * Claims ownership of the global native-shortcut guard on `targetWindow` (used by
 * `useWindowEventBridge` so workbench handlers run before fallback prevention).
 */
export function claimGlobalNativeShortcutGuard(targetWindow: Window): () => void {
  claimedGuardWindows.set(targetWindow, (claimedGuardWindows.get(targetWindow) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (claimedGuardWindows.get(targetWindow) ?? 1) - 1;
    if (next <= 0) claimedGuardWindows.delete(targetWindow);
    else claimedGuardWindows.set(targetWindow, next);
  };
}

/**
 * Installs a ref-counted fallback `keydown` listener on `targetWindow` for windows
 * without `useWindowEventBridge` (e.g. `DesktopWindow` standalone/settings/recovery windows).
 * Automatically yields when `claimGlobalNativeShortcutGuard` is active on the same window.
 */
export function installGlobalNativeShortcutGuard(targetWindow: Window): () => void {
  let entry = installedGuardListeners.get(targetWindow);
  if (!entry) {
    const listener = (event: KeyboardEvent) => {
      if ((claimedGuardWindows.get(targetWindow) ?? 0) > 0) return;
      guardNativeBrowserShortcut(event);
    };
    targetWindow.addEventListener('keydown', listener);
    entry = { count: 0, listener };
    installedGuardListeners.set(targetWindow, entry);
  }
  entry.count += 1;
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    const current = installedGuardListeners.get(targetWindow);
    if (!current) return;
    current.count -= 1;
    if (current.count <= 0) {
      targetWindow.removeEventListener('keydown', current.listener);
      installedGuardListeners.delete(targetWindow);
    }
  };
}
