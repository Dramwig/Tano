// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, PluginUiBundle } from '@tano.page/protocol';
import { viewFrame, type ViewFrame, type ViewProbeResult } from '@tano.page/kernel/dom';
import {
  sandboxBootstrap,
  uiSandboxBootstrap,
  uiSandboxHash,
  uiInnerBootstrap,
  uiInnerHash,
} from '@tano.page/kernel/sandbox-glue';
import { resolvedTheme, themeChangedEvent } from '../../appearance/theme';
import { createOverlayLayout, createViewOverlay } from '../sandbox-workbench/overlay';
import clientSource from './tano-view-client.js?raw';

export { sandboxBootstrap, uiSandboxBootstrap, uiSandboxHash, uiInnerBootstrap, uiInnerHash };
export type { ViewFrame as KernelViewFrame, ViewProbeResult as KernelViewProbeResult };
/** @deprecated Use `KernelViewFrame` / `KernelViewProbeResult` from `@tano.page/workbench/kernel-host/view-host`. */
export type { ViewFrame as PluginUiSandbox, ViewProbeResult as PluginUiProbeResult };
/** @deprecated Use `createKernelViewFrame` from `@tano.page/workbench/kernel-host/view-host`. */
export const createPluginUiSandbox = createKernelViewFrame;

const overlayLayouts = new WeakMap<Document, ReturnType<typeof createOverlayLayout>>();

function getOverlayLayout(doc: Document) {
  let layout = overlayLayouts.get(doc);
  if (!layout) {
    layout = createOverlayLayout(doc);
    overlayLayouts.set(doc, layout);
  }
  return layout;
}

/**
 * Creates a sandboxed `@tano.page/kernel/dom` `viewFrame` configured with Tano theme bridging and
 * localized diagnostics. Owned by `kernel-host` so `plugins/` never constructs raw iframes.
 */
export function createKernelViewFrame(
  container: HTMLElement,
  bundle: PluginUiBundle,
  state: PluginJson,
  receive: (message: PluginJson) => Promise<void>,
  failed: (error: string) => void,
  diagnostic?: (level: string, message: string) => void,
  options?: { scriptsOnly?: boolean },
): ViewFrame {
  return viewFrame(container, bundle, state, receive, failed, diagnostic, {
    scriptsOnly: options?.scriptsOnly ?? false,
    clientSource,
    theme: resolvedTheme,
    themeChangedEvent,
    copy: {
      title: '插件界面隔离容器',
      innerTitle: '插件自定义界面',
      navigation: '插件界面发生了未授权导航',
      closed: '插件界面已关闭',
      timeout: '插件界面加载超时',
      decode: '插件界面消息无法解码',
      rate: '插件界面消息超过资源限制',
      concurrency: '插件界面并发超过资源限制',
      initialization: '插件界面初始化超时',
      probe: '插件界面探针超时',
    },
  });
}

export interface OverlayKernelViewOptions {
  overlayId: string;
  title: string;
  scriptsOnly?: boolean;
}

/**
 * Mounts a sandboxed module view using the kernel's overlay scheme (`createViewOverlay` +
 * `createOverlayLayout`) whenever `#app .app-shell` is mounted, ensuring tab drags, split-pane
 * resizing, and floating menus/popovers are never occluded or swallowed by the iframe.
 * Falls back to direct `createKernelViewFrame` mounting in isolated fixtures without `.app-shell`.
 */
export function mountOverlayKernelView(
  anchorContainer: HTMLElement,
  bundle: PluginUiBundle,
  state: PluginJson,
  receive: (message: PluginJson) => Promise<void>,
  failed: (error: string) => void,
  diagnostic?: (level: string, message: string) => void,
  options?: OverlayKernelViewOptions,
): ViewFrame {
  const doc = anchorContainer.ownerDocument;
  const hasAppShell = Boolean(doc.querySelector('#app .app-shell'));
  const supportsAtomicMove = typeof (anchorContainer as HTMLElement & { moveBefore?: unknown }).moveBefore === 'function';

  if (!hasAppShell || !options?.overlayId) {
    return createKernelViewFrame(anchorContainer, bundle, state, receive, failed, diagnostic, {
      scriptsOnly: options?.scriptsOnly,
    });
  }

  const layout = getOverlayLayout(doc);
  const unregisterAnchor = layout.registerAnchorElement(options.overlayId, anchorContainer);
  const overlay = createViewOverlay(doc, options.overlayId, options.title, () => '');

  // When running in browsers that support atomic moveBefore, `layout.track` parks the overlay
  // inside the anchor element cleanly; in jsdom/older engines without moveBefore, mount inside
  // the anchor container with the same isolated overlay wrapper & drag pointer-events suspension.
  if (!supportsAtomicMove) {
    anchorContainer.append(overlay.element);
  }
  const tracked = layout.track(options.overlayId, overlay);
  tracked.setActive(true);

  const frame = createKernelViewFrame(overlay.element, bundle, state, receive, failed, diagnostic, {
    scriptsOnly: options.scriptsOnly,
  });

  let disposed = false;
  return {
    update(nextState) {
      frame.update(nextState);
    },
    probe: frame.probe ? (timeoutMs) => frame.probe!(timeoutMs) : undefined,
    dispose() {
      if (disposed) return;
      disposed = true;
      frame.dispose();
      tracked.dispose();
      unregisterAnchor();
    },
  };
}
