// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VIEW_SEARCH_EVENT,
  claimGlobalNativeShortcutGuard,
  focusViewSearch,
  guardNativeBrowserShortcut,
  installGlobalNativeShortcutGuard,
  shouldBlockNativeBrowserShortcut,
} from './native-shortcut-guard';

describe('native-shortcut-guard', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  describe('focusViewSearch', () => {
    it('focuses and selects the search input inside the active pane', () => {
      document.body.innerHTML = `
        <div data-pane-id="pane-1"><input id="i1" data-view-search-input value="first" /></div>
        <div data-pane-id="pane-2"><input id="i2" data-view-search-input value="second" /></div>
      `;
      const input2 = document.getElementById('i2') as HTMLInputElement;
      const selectSpy = vi.spyOn(input2, 'select');

      expect(focusViewSearch(window, 'pane-2')).toBe(true);
      expect(document.activeElement).toBe(input2);
      expect(selectSpy).toHaveBeenCalledTimes(1);
    });

    it('dispatches cancelable tano:view-search event to custom search handlers first', () => {
      document.body.innerHTML = `
        <div data-pane-id="pane-browser">
          <section data-view-search-handler id="browser-view"></section>
          <input id="fallback" data-view-search-input />
        </div>
      `;
      const handler = document.getElementById('browser-view')!;
      const listener = vi.fn((event: Event) => event.preventDefault());
      handler.addEventListener(VIEW_SEARCH_EVENT, listener);

      expect(focusViewSearch(window, 'pane-browser')).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(document.activeElement).not.toBe(document.getElementById('fallback'));
    });

    it('prioritizes topmost visible modal/overlay and does not fall through to background panes', () => {
      document.body.innerHTML = `
        <div data-pane-id="pane-1"><input id="bg" data-view-search-input /></div>
        <div role="dialog" aria-modal="true" id="modal-without-search"><button>OK</button></div>
      `;
      expect(focusViewSearch(window, 'pane-1')).toBe(false);
      expect(document.activeElement).not.toBe(document.getElementById('bg'));

      const settingsModal = document.createElement('div');
      settingsModal.className = 'settings-dialog';
      settingsModal.innerHTML = '<input id="settings-q" data-view-search-input value="theme" />';
      document.body.appendChild(settingsModal);

      expect(focusViewSearch(window, 'pane-1')).toBe(true);
      expect(document.activeElement).toBe(document.getElementById('settings-q'));
    });

    it('skips hidden or disabled search inputs', () => {
      document.body.innerHTML = `
        <div data-pane-id="pane-1">
          <input id="hidden-input" data-view-search-input hidden />
          <input id="disabled-input" data-view-search-input disabled />
          <input id="visible-input" data-view-search-input />
        </div>
      `;
      expect(focusViewSearch(window, 'pane-1')).toBe(true);
      expect(document.activeElement).toBe(document.getElementById('visible-input'));
    });
  });

  describe('shouldBlockNativeBrowserShortcut', () => {
    it('blocks native find, print, save, open, downloads, source, history, and caret browsing', () => {
      const blocked: KeyboardEventInit[] = [
        { key: 'f', ctrlKey: true },
        { key: 'f', metaKey: true },
        { key: 'g', ctrlKey: true },
        { key: 'G', ctrlKey: true, shiftKey: true },
        { key: 'F3' },
        { key: 'F3', shiftKey: true },
        { key: 'h', ctrlKey: true },
        { key: 'p', ctrlKey: true },
        { key: 's', ctrlKey: true },
        { key: 'o', ctrlKey: true },
        { key: 'j', ctrlKey: true },
        { key: 'u', ctrlKey: true },
        { key: 'F7' },
      ];
      for (const init of blocked) {
        const event = new KeyboardEvent('keydown', { cancelable: true, ...init });
        expect(shouldBlockNativeBrowserShortcut(event), JSON.stringify(init)).toBe(true);
      }
    });

    it('does not block standard editing shortcuts or Cmd+H on macOS', () => {
      const allowed: KeyboardEventInit[] = [
        { key: 'c', ctrlKey: true },
        { key: 'v', ctrlKey: true },
        { key: 'x', ctrlKey: true },
        { key: 'a', ctrlKey: true },
        { key: 'z', ctrlKey: true },
        { key: 'h', metaKey: true },
        { key: 'f', ctrlKey: true, shiftKey: true },
        { key: 'a' },
      ];
      for (const init of allowed) {
        const event = new KeyboardEvent('keydown', { cancelable: true, ...init });
        expect(shouldBlockNativeBrowserShortcut(event), JSON.stringify(init)).toBe(false);
      }
    });

    it('respects allowReload option for F5 and Ctrl/Cmd+R', () => {
      const f5 = new KeyboardEvent('keydown', { key: 'F5', cancelable: true });
      const ctrlR = new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, cancelable: true });
      expect(shouldBlockNativeBrowserShortcut(f5, { allowReload: false })).toBe(true);
      expect(shouldBlockNativeBrowserShortcut(ctrlR, { allowReload: false })).toBe(true);
      expect(shouldBlockNativeBrowserShortcut(f5, { allowReload: true })).toBe(false);
      expect(shouldBlockNativeBrowserShortcut(ctrlR, { allowReload: true })).toBe(false);
    });
  });

  describe('installGlobalNativeShortcutGuard & claimGlobalNativeShortcutGuard', () => {
    it('focuses view search and prevents default on Ctrl+F in standalone windows', () => {
      document.body.innerHTML = '<input id="standalone-search" data-view-search-input />';
      const stop = installGlobalNativeShortcutGuard(window);
      try {
        const event = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true });
        window.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(document.getElementById('standalone-search'));
      } finally {
        stop();
      }
    });

    it('yields to claimed guard when claimGlobalNativeShortcutGuard is active', () => {
      const stop = installGlobalNativeShortcutGuard(window);
      const release = claimGlobalNativeShortcutGuard(window);
      try {
        const event = new KeyboardEvent('keydown', { key: 'F3', cancelable: true });
        window.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      } finally {
        release();
        stop();
      }
    });

    it('guardNativeBrowserShortcut prevents default even when no view search input exists', () => {
      const event = new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, cancelable: true });
      guardNativeBrowserShortcut(event);
      expect(event.defaultPrevented).toBe(true);
    });
  });
});
