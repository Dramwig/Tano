import { type PluginJson, type PluginUiBundle } from '@tano/protocol';
import { resolvedTheme, themeChangedEvent } from '../../appearance/theme';
import { uiSandboxBootstrap, uiSandboxHash, uiInnerBootstrap, uiInnerHash } from '@tano/kernel/sandbox-glue';
import clientSource from './ui-client.js?raw';

export { uiSandboxBootstrap, uiSandboxHash, uiInnerBootstrap, uiInnerHash };
export type { ViewProbeResult as PluginUiProbeResult, ViewFrame as PluginUiSandbox } from '@tano/kernel/dom';
import { viewFrame } from '@tano/kernel/dom';
export type PluginUiSandboxFactory = typeof createPluginUiSandbox;
export function createPluginUiSandbox(container: HTMLElement, bundle: PluginUiBundle, state: PluginJson,
  receive: (message: PluginJson) => Promise<void>, failed: (error: string) => void,
  diagnostic?: (level: string, message: string) => void,
  options?: { scriptsOnly?: boolean }) {
  return viewFrame(container, bundle, state, receive, failed, diagnostic, {
    scriptsOnly: options?.scriptsOnly ?? false, clientSource,
    theme: resolvedTheme, themeChangedEvent,
    copy: {
      title: '插件界面隔离容器', innerTitle: '插件自定义界面', navigation: '插件界面发生了未授权导航',
      closed: '插件界面已关闭', timeout: '插件界面加载超时', decode: '插件界面消息无法解码',
      rate: '插件界面消息超过资源限制', concurrency: '插件界面并发超过资源限制',
      initialization: '插件界面初始化超时', probe: '插件界面探针超时',
    },
  });
}
