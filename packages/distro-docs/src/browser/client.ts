// SPDX-License-Identifier: Apache-2.0
import { nativeListen } from '@tano.page/workbench/platform/native-bridge';
import {
  BROWSER_STATE_EVENT,
  type BrowserBackend,
  type BrowserNativeInvoke,
  type BrowserSessionSummary,
  type BrowserStateEvent,
  type EdgeSamples,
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
    sampleEdge(id, instanceId) {
      return invoke<EdgeSamples | null>('browser_sample_edge', { id, instanceId });
    },
    reload(id) {
      return invoke<void>('browser_reload', { id });
    },
    history(id, direction) {
      return invoke<void>('browser_history', { id, direction });
    },
    setZoom(id, zoom) {
      return invoke<number>('browser_set_zoom', { id, zoom });
    },
    print(id) {
      return invoke<void>('browser_print', { id });
    },
    find(id, query, backwards = false) {
      return invoke<void>('browser_find', { id, query, backwards });
    },
    clearData(id) {
      return invoke<void>('browser_clear_data', id ? { id } : {});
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
