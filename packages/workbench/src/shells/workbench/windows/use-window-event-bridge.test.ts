// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, shallowReactive, shallowRef } from 'vue';
import type { WindowContext } from './context';
import type { AuxiliaryEntry, useAuxiliaryWindows } from './manager';
import { useWindowEventBridge } from './use-window-event-bridge';
import type { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';

function createFakeWindowContext(id: string): {
  context: WindowContext;
  target: EventTarget;
} {
  const target = new EventTarget();
  const fakeDoc = document.implementation.createHTMLDocument(id);
  const fakeWindow = Object.assign(target, {
    document: fakeDoc,
    closed: false,
  }) as unknown as Window;
  const context: WindowContext = {
    id,
    label: id === 'main' ? 'main' : `aux-${id}`,
    window: fakeWindow,
    document: fakeDoc,
    overlays: fakeDoc.body,
    native: undefined,
  };
  return { context, target };
}

function createAuxiliaryEntry(id: string, kind: AuxiliaryEntry['kind']) {
  const { context, target } = createFakeWindowContext(id);
  const entry: AuxiliaryEntry = {
    id,
    kind,
    aux: {
      window: context.window,
      document: context.document,
      mount: context.document.body,
      openMs: 0,
      stylesReady: Promise.resolve(),
      styles: () => 0,
      closed: new Promise<void>(() => {}),
      close: vi.fn(),
    },
    context,
    destroyed: false,
  };
  return { entry, target };
}

describe('useWindowEventBridge', () => {
  let app: ReturnType<typeof createApp> | undefined;

  afterEach(() => {
    app?.unmount();
    app = undefined;
  });

  function mountBridge() {
    const mainWindow: WindowContext = {
      id: 'main',
      label: 'main',
      window,
      document,
      overlays: document.body,
      native: undefined,
    };
    const activeWindow = shallowRef<WindowContext>(mainWindow);
    const entries = shallowReactive(new Map<string, AuxiliaryEntry>());
    const focusPane = vi.fn();
    const store = {
      windowLayouts: {
        main: { activePaneId: 'pane-main' },
        'tab-1': { activePaneId: 'pane-tab-1' },
      },
      focusPane,
    } as unknown as ReturnType<typeof useWorkspaceStore>;
    const auxiliaryWindows = { entries } as unknown as ReturnType<typeof useAuxiliaryWindows>;

    const routeConfiguredEditorShortcut = vi.fn();
    const handleWorkbenchShortcut = vi.fn();
    const handlePageSearchShortcut = vi.fn();
    const keydown = vi.fn();
    const outsideClick = vi.fn();
    const outsideContextMenu = vi.fn();
    const dismissPageContextMenu = vi.fn();
    const closeOutlineContextMenu = vi.fn();

    app = createApp({
      setup() {
        useWindowEventBridge({
          store,
          auxiliaryWindows,
          mainWindow,
          activeWindow,
          isAuxiliaryWindow: false,
          routeConfiguredEditorShortcut,
          handleWorkbenchShortcut,
          handlePageSearchShortcut,
          keydown,
          beforeUnload: vi.fn(),
          outsideClick,
          outsideContextMenu,
          dismissFileContextMenu: vi.fn(),
          closeDirectoryContextMenu: vi.fn(),
          dismissPageContextMenu,
          closeOutlineContextMenu,
          constrainSidebarToViewport: vi.fn(),
          mobileVisibility: vi.fn(async () => {}),
          mobileBack: vi.fn(),
        });
        return () => null;
      },
    });
    app.mount(document.createElement('div'));

    return {
      mainWindow,
      activeWindow,
      entries,
      focusPane,
      routeConfiguredEditorShortcut,
      handleWorkbenchShortcut,
      handlePageSearchShortcut,
      keydown,
      outsideClick,
      outsideContextMenu,
      dismissPageContextMenu,
      closeOutlineContextMenu,
    };
  }

  it.each(['devtools', 'settings', 'assistant'] as const)(
    'does not steal activeWindow or forward clicks/shortcuts from %s auxiliary windows',
    (kind) => {
      const env = mountBridge();
      const { entry, target } = createAuxiliaryEntry(`aux-${kind}`, kind);
      env.entries.set(entry.id, entry);

      target.dispatchEvent(new Event('focus'));
      target.dispatchEvent(new Event('pointerdown'));
      target.dispatchEvent(new MouseEvent('click'));
      target.dispatchEvent(new MouseEvent('contextmenu'));
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      target.dispatchEvent(new Event('scroll'));
      target.dispatchEvent(new Event('resize'));

      expect(env.activeWindow.value).toBe(env.mainWindow);
      expect(env.focusPane).not.toHaveBeenCalled();
      expect(env.outsideClick).not.toHaveBeenCalled();
      expect(env.outsideContextMenu).not.toHaveBeenCalled();
      expect(env.keydown).not.toHaveBeenCalled();
      expect(env.handleWorkbenchShortcut).not.toHaveBeenCalled();
      expect(env.handlePageSearchShortcut).not.toHaveBeenCalled();
      expect(env.routeConfiguredEditorShortcut).not.toHaveBeenCalled();
      expect(env.dismissPageContextMenu).not.toHaveBeenCalled();
      expect(env.closeOutlineContextMenu).not.toHaveBeenCalled();
    },
  );

  it('tracks activeWindow and forwards workbench events for tab auxiliary windows', () => {
    const env = mountBridge();
    const { entry, target } = createAuxiliaryEntry('tab-1', 'tab');
    env.entries.set(entry.id, entry);

    target.dispatchEvent(new Event('pointerdown'));
    expect(env.activeWindow.value).toBe(entry.context);
    expect(env.focusPane).toHaveBeenCalledWith('pane-tab-1');

    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(env.keydown).toHaveBeenCalledOnce();
    expect(env.handleWorkbenchShortcut).toHaveBeenCalledOnce();

    target.dispatchEvent(new MouseEvent('click'));
    expect(env.outsideClick).toHaveBeenCalledOnce();

    env.entries.delete(entry.id);
    expect(env.activeWindow.value).toBe(env.mainWindow);
  });

  it('guards unhandled chrome contextmenu events while running outsideContextMenu first and allowing inputs', () => {
    const env = mountBridge();
    const button = document.createElement('button');
    const input = document.createElement('input');
    input.type = 'text';
    document.body.append(button, input);
    let preventedDuringDismiss: boolean | undefined;
    env.outsideContextMenu.mockImplementation((event: MouseEvent) => {
      preventedDuringDismiss = event.defaultPrevented;
    });

    try {
      const buttonEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      button.dispatchEvent(buttonEvent);
      expect(preventedDuringDismiss).toBe(false);
      expect(buttonEvent.defaultPrevented).toBe(true);

      const inputEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      input.dispatchEvent(inputEvent);
      expect(inputEvent.defaultPrevented).toBe(false);

      // Auxiliary settings window suppresses chrome native menus without forwarding to main outsideContextMenu.
      const { entry: settingsEntry, target: settingsTarget } = createAuxiliaryEntry('aux-settings', 'settings');
      env.entries.set(settingsEntry.id, settingsEntry);
      const settingsEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      settingsTarget.dispatchEvent(settingsEvent);
      expect(settingsEvent.defaultPrevented).toBe(true);
    } finally {
      button.remove();
      input.remove();
    }
  });
});
