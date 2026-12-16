// SPDX-License-Identifier: Apache-2.0
import { createSandboxExecutor } from '@tano.page/kernel/dom';
import { createKernelViewFrame } from './view-host';

export const clientSandboxExecutor = createSandboxExecutor({
  createView: createKernelViewFrame, workerTitle: '插件隔离运行时', workerDecodeError: '插件消息无法解码',
});
