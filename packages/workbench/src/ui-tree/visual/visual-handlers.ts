// SPDX-License-Identifier: Apache-2.0
import { nativeInvoke } from '../../platform/native-bridge';
import type { UiTreeCaptureHandler, UiTreeVisualStateProvider } from '../registry';
import {
  captureWorkbenchSnapshot,
  cropAndCompressPngBase64,
  type NativeWindowCaptureFn,
} from './visual-capture';
import {
  inspectUiNodeVisualState,
  inspectWorkbenchVisualState,
  type WorkbenchWindowDescriptor,
} from './visual-inspector';

export function createNativeWindowCaptureFn(): NativeWindowCaptureFn {
  return async request => {
    const raw = await nativeInvoke<{ windowLabel: string; mime: string; base64: string }>(
      'window_capture_snapshot',
      { windowLabel: request.windowLabel ?? null },
    );
    const processed = await cropAndCompressPngBase64(raw.base64, {
      rect: request.rect,
      devicePixelRatio: request.devicePixelRatio,
      maxDimension: request.maxDimension,
    });
    return {
      windowLabel: raw.windowLabel,
      mime: processed.mime,
      base64: processed.base64,
      width: processed.width,
      height: processed.height,
    };
  };
}

export function createDefaultUiCaptureHandler(options: {
  getSafeMode?: () => boolean;
  getAllowVisualCapture?: () => boolean;
  captureNativeWindow?: NativeWindowCaptureFn;
} = {}): UiTreeCaptureHandler {
  const captureNativeWindow = options.captureNativeWindow ?? createNativeWindowCaptureFn();
  return async (node, opts) => {
    const directEl =
      opts.element && opts.element.isConnected && node.id !== 'workbench' && node.kind !== 'window'
        ? opts.element
        : null;
    const captureToken = directEl ? `autp-cap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` : '';
    if (directEl) directEl.setAttribute('data-autp-capture-target', captureToken);
    try {
      const target = directEl
        ? ({ granularity: 'component', selector: `[data-autp-capture-target="${captureToken}"]` } as const)
        : node.id === 'workbench'
          ? ({ granularity: 'workspace' } as const)
          : node.kind === 'window'
            ? ({ granularity: 'window', windowLabel: 'main' } as const)
            : node.kind === 'sidebar'
              ? ({ granularity: 'component', region: 'sidebar' } as const)
              : node.kind === 'modal'
                ? ({ granularity: 'component', region: 'dialog' } as const)
                : node.kind === 'heading' && node.label
                  ? ({
                      granularity: 'document-section',
                      locator: { by: 'heading', text: node.label, includeSubsections: true },
                      preserveScroll: true,
                    } as const)
                  : node.kind === 'plugin_tab'
                    ? ({ granularity: 'component', region: 'plugin-view', pluginViewKey: node.id.replace(/^tab:/, '') } as const)
                    : node.id.startsWith('tab:')
                      ? ({ granularity: 'tab', tabId: node.id.replace(/^tab:/, ''), activateIfInactive: true } as const)
                      : ({ granularity: 'workspace' } as const);
      const captured = await captureWorkbenchSnapshot(
        {
          target,
          ...(typeof opts.padding === 'number' ? { padding: opts.padding } : {}),
          ...(typeof opts.maxDimension === 'number' ? { maxDimension: opts.maxDimension } : {}),
        },
        {
          safeMode: options.getSafeMode?.() ?? false,
          allowVisualCapture: options.getAllowVisualCapture?.() ?? true,
          supportsImageAttachments: true,
          captureNativeWindow,
        },
      );
      if (!captured.attachment) {
        throw new Error(captured.metadata.note || '未能获取节点视觉快照附件');
      }
      return {
        mime: captured.attachment.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png',
        base64: captured.attachment.data,
        width: Math.round(captured.metadata.rect?.width ?? 0),
        height: Math.round(captured.metadata.rect?.height ?? 0),
        redacted: true,
      };
    } finally {
      if (directEl) directEl.removeAttribute('data-autp-capture-target');
    }
  };
}

export function createDefaultUiVisualStateProvider(options: {
  nativeDesktop?: boolean;
  getSafeMode?: () => boolean;
  getHiddenSidebarItems?: () => readonly string[];
  getSidebarOrder?: () => readonly string[];
  getScopedCss?: () => string | undefined;
  listWindows?: () => Promise<WorkbenchWindowDescriptor[]>;
} = {}): UiTreeVisualStateProvider {
  const listWindows =
    options.listWindows ??
    (options.nativeDesktop
      ? () => nativeInvoke<WorkbenchWindowDescriptor[]>('window_list_descriptors')
      : undefined);

  return async ({ node, element }) => {
    if (node && node.id !== 'workbench' && node.kind !== 'window') {
      return inspectUiNodeVisualState({
        node,
        element,
        hiddenSidebarItems: options.getHiddenSidebarItems?.(),
        sidebarOrder: options.getSidebarOrder?.(),
      });
    }
    return inspectWorkbenchVisualState({
      safeMode: options.getSafeMode?.() ?? false,
      hiddenSidebarItems: options.getHiddenSidebarItems?.(),
      sidebarOrder: options.getSidebarOrder?.(),
      scopedCss: options.getScopedCss?.(),
      includeSidebar: true,
      includeEditor: true,
      includePluginViews: true,
      includeWindows: true,
      listWindows,
    });
  };
}
