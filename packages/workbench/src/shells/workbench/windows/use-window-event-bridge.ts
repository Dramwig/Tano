import { onBeforeUnmount, onMounted, watch, type Ref } from 'vue';
import { installInteractionMotion } from '../../../primitives/motion';
import { installOverlayScrollbars } from '../../../primitives/overlay-scrollbar';
import type { WindowEventBridgeStorePort } from '../../../shell/contracts/workbench-store';
import type { WindowContext } from './context';
import {
  claimGlobalContextMenuGuard,
  guardGlobalContextMenu,
  installGlobalContextMenuGuard,
} from './context-menu-guard';
import {
  claimGlobalNativeShortcutGuard,
  guardNativeBrowserShortcut,
  installGlobalNativeShortcutGuard,
} from './native-shortcut-guard';
import type { AuxiliaryEntry, useAuxiliaryWindows } from './manager';

export interface WindowEventBridgeDeps {
  store: WindowEventBridgeStorePort;
  auxiliaryWindows: ReturnType<typeof useAuxiliaryWindows>;
  mainWindow: WindowContext;
  activeWindow: Ref<WindowContext>;
  isAuxiliaryWindow: boolean;
  routeConfiguredEditorShortcut: (event: KeyboardEvent) => void;
  handleWorkbenchShortcut: (event: KeyboardEvent) => void;
  handlePageSearchShortcut: (event: KeyboardEvent) => void;
  keydown: (event: KeyboardEvent) => void;
  beforeUnload: (event: BeforeUnloadEvent) => void;
  outsideClick: (event: MouseEvent) => void;
  outsideContextMenu: (event: MouseEvent) => void;
  dismissFileContextMenu: () => void;
  closeDirectoryContextMenu: () => void;
  dismissBreadcrumbContextMenu?: () => void;
  dismissPageContextMenu: () => void;
  closeOutlineContextMenu: () => void;
  constrainSidebarToViewport: () => void;
  mobileVisibility: () => Promise<void>;
  mobileBack: (event: Event) => void;
}

export function useWindowEventBridge(deps: WindowEventBridgeDeps) {
  const {
    store,
    auxiliaryWindows,
    mainWindow,
    activeWindow,
    isAuxiliaryWindow,
    routeConfiguredEditorShortcut,
    handleWorkbenchShortcut,
    handlePageSearchShortcut,
    keydown,
    beforeUnload,
    outsideClick,
    outsideContextMenu,
    dismissFileContextMenu,
    closeDirectoryContextMenu,
    dismissBreadcrumbContextMenu,
    dismissPageContextMenu,
    closeOutlineContextMenu,
    constrainSidebarToViewport,
    mobileVisibility,
    mobileBack,
  } = deps;

  const handleWindowContextMenu = (event: MouseEvent) => {
    outsideContextMenu(event);
    guardGlobalContextMenu(event);
  };
  const handleWindowKeydown = (event: KeyboardEvent) => {
    keydown(event);
    guardNativeBrowserShortcut(event, {
      activePaneId: store.windowLayouts[activeWindow.value.id]?.activePaneId,
    });
  };
  let releaseMainContextGuard: (() => void) | undefined;
  let releaseMainShortcutGuard: (() => void) | undefined;

  function bindAuxiliaryEvents(entry: AuxiliaryEntry) {
    const { context, kind } = entry;
    const stopInteractionMotion = installInteractionMotion(context.document);
    const stopScrollbars = installOverlayScrollbars(context.document);
    const stopMotion = () => { stopInteractionMotion(); stopScrollbars(); };
    // Tool/panel windows (AUTP DevTools, standalone Settings, standalone Assistant)
    // must not steal activeWindow or forward clicks/Escape into main workbench overlays.
    if (kind !== 'tab') {
      const stopContextGuard =
        kind === 'devtools' ? undefined : installGlobalContextMenuGuard(context.window);
      const stopShortcutGuard =
        kind === 'devtools' ? undefined : installGlobalNativeShortcutGuard(context.window);
      return () => {
        stopContextGuard?.();
        stopShortcutGuard?.();
        stopMotion();
        if (activeWindow.value === context) activeWindow.value = mainWindow;
      };
    }
    const releaseAuxContextGuard = claimGlobalContextMenuGuard(context.window);
    const releaseAuxShortcutGuard = claimGlobalNativeShortcutGuard(context.window);
    const focus = () => {
      activeWindow.value = context;
      const paneId = store.windowLayouts[context.id]?.activePaneId;
      if (paneId) store.focusPane(paneId);
    };
    const handlers: [string, EventListener, boolean][] = [
      ['focus', focus, true],
      ['pointerdown', focus, true],
      ['keydown', routeConfiguredEditorShortcut as EventListener, true],
      ['keydown', handleWorkbenchShortcut as EventListener, true],
      ['keydown', handlePageSearchShortcut as EventListener, true],
      ['keydown', handleWindowKeydown as EventListener, false],
      ['click', outsideClick as EventListener, false],
      ['contextmenu', handleWindowContextMenu as EventListener, false],
      ['scroll', dismissPageContextMenu, true],
      ['scroll', closeOutlineContextMenu, true],
      ['resize', dismissPageContextMenu, false],
      ['resize', closeOutlineContextMenu, false],
      ...(dismissBreadcrumbContextMenu
        ? [
            ['scroll', dismissBreadcrumbContextMenu, true] as [string, EventListener, boolean],
            ['resize', dismissBreadcrumbContextMenu, false] as [string, EventListener, boolean],
          ]
        : []),
    ];
    for (const [name, handler, capture] of handlers)
      context.window.addEventListener(name, handler, capture);
    return () => {
      for (const [name, handler, capture] of handlers)
        context.window.removeEventListener(name, handler, capture);
      releaseAuxContextGuard();
      releaseAuxShortcutGuard();
      stopMotion();
      if (activeWindow.value === context) activeWindow.value = mainWindow;
    };
  }

  const auxiliaryEventDisposers = new Map<string, () => void>();
  watch(
    () => [...auxiliaryWindows.entries.values()],
    (entries) => {
      for (const [id, dispose] of auxiliaryEventDisposers) {
        if (!entries.some((entry) => entry.id === id)) {
          dispose();
          auxiliaryEventDisposers.delete(id);
        }
      }
      for (const entry of entries) {
        if (!auxiliaryEventDisposers.has(entry.id))
          auxiliaryEventDisposers.set(entry.id, bindAuxiliaryEvents(entry));
      }
    },
    { immediate: true, flush: 'sync' },
  );

  const focusMain = () => {
    activeWindow.value = mainWindow;
    const paneId = store.windowLayouts.main.activePaneId;
    if (paneId) store.focusPane(paneId);
  };
  window.addEventListener('focus', focusMain);
  window.addEventListener('pointerdown', focusMain, true);

  onMounted(() => {
    releaseMainContextGuard = claimGlobalContextMenuGuard(mainWindow.window);
    releaseMainShortcutGuard = claimGlobalNativeShortcutGuard(mainWindow.window);
    window.addEventListener('keydown', handleWorkbenchShortcut, true);
    window.addEventListener('keydown', handleWindowKeydown);
    window.addEventListener('keydown', handlePageSearchShortcut, true);
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('click', outsideClick);
    window.addEventListener('contextmenu', handleWindowContextMenu);
    window.addEventListener('scroll', dismissFileContextMenu, true);
    window.addEventListener('scroll', closeDirectoryContextMenu, true);
    if (dismissBreadcrumbContextMenu) window.addEventListener('scroll', dismissBreadcrumbContextMenu, true);
    window.addEventListener('scroll', dismissPageContextMenu, true);
    window.addEventListener('scroll', closeOutlineContextMenu, true);
    window.addEventListener('resize', dismissFileContextMenu);
    window.addEventListener('resize', closeDirectoryContextMenu);
    if (dismissBreadcrumbContextMenu) window.addEventListener('resize', dismissBreadcrumbContextMenu);
    window.addEventListener('resize', dismissPageContextMenu);
    window.addEventListener('resize', closeOutlineContextMenu);
    if (!isAuxiliaryWindow) window.addEventListener('resize', constrainSidebarToViewport);
    document.addEventListener('visibilitychange', mobileVisibility);
    window.addEventListener('tano:back', mobileBack);
  });

  onBeforeUnmount(() => {
    releaseMainContextGuard?.();
    releaseMainContextGuard = undefined;
    releaseMainShortcutGuard?.();
    releaseMainShortcutGuard = undefined;
    window.removeEventListener('focus', focusMain);
    window.removeEventListener('pointerdown', focusMain, true);
    for (const dispose of auxiliaryEventDisposers.values()) dispose();
    auxiliaryEventDisposers.clear();
    window.removeEventListener('keydown', handleWorkbenchShortcut, true);
    window.removeEventListener('keydown', handleWindowKeydown);
    window.removeEventListener('keydown', handlePageSearchShortcut, true);
    window.removeEventListener('beforeunload', beforeUnload);
    window.removeEventListener('click', outsideClick);
    window.removeEventListener('contextmenu', handleWindowContextMenu);
    window.removeEventListener('scroll', dismissFileContextMenu, true);
    window.removeEventListener('scroll', closeDirectoryContextMenu, true);
    if (dismissBreadcrumbContextMenu) window.removeEventListener('scroll', dismissBreadcrumbContextMenu, true);
    window.removeEventListener('scroll', dismissPageContextMenu, true);
    window.removeEventListener('scroll', closeOutlineContextMenu, true);
    window.removeEventListener('resize', dismissFileContextMenu);
    window.removeEventListener('resize', closeDirectoryContextMenu);
    if (dismissBreadcrumbContextMenu) window.removeEventListener('resize', dismissBreadcrumbContextMenu);
    window.removeEventListener('resize', dismissPageContextMenu);
    window.removeEventListener('resize', closeOutlineContextMenu);
    window.removeEventListener('resize', constrainSidebarToViewport);
    document.removeEventListener('visibilitychange', mobileVisibility);
    window.removeEventListener('tano:back', mobileBack);
  });
}
