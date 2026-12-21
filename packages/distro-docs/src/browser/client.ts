// SPDX-License-Identifier: Apache-2.0
import { nativeListen } from '@tano.page/workbench/platform/native-bridge';
import {
  BROWSER_STATE_EVENT,
  type BrowserBackend,
  type BrowserNativeInvoke,
  type BrowserSessionSummary,
  type BrowserStateEvent,
} from './types';

export function createNativeBrowserBackend(invoke: BrowserNativeInvoke): BrowserBackend {
  return {
    open(options) {
      return invoke<BrowserSessionSummary>('browser_open', options);
    },
    navigate(id, url) {
      return invoke<BrowserSessionSummary>('browser_navigate', { id, url });
    },
    setBounds(id, bounds, visible) {
      return invoke<void>('browser_set_bounds', {
        id,
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        visible,
      });
    },
    reload(id) {
      return invoke<void>('browser_reload', { id });
    },
    history(id, direction) {
      return invoke<void>('browser_history', { id, direction });
    },
    close(id) {
      return invoke<void>('browser_close', { id });
    },
    list() {
      return invoke<BrowserSessionSummary[]>('browser_list');
    },
    subscribe(listener) {
      return nativeListen<BrowserStateEvent>(BROWSER_STATE_EVENT, (event) => {
        listener(event.payload);
      });
    },
  };
}
