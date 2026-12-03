// SPDX-License-Identifier: Apache-2.0
import { createSandboxExecutor } from '@tano/kernel/dom';
import { createPluginUiSandbox } from '@tano/workbench/plugins/ui-sandbox';

export const clientSandboxExecutor = createSandboxExecutor({
  createView: createPluginUiSandbox, workerTitle: '插件隔离运行时', workerDecodeError: '插件消息无法解码',
});
