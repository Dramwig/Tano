/// <reference path="./worker-source.d.ts" />
import workerSource from './worker.js?raw';

export interface PluginSandbox {
  send(message: unknown): void;
  dispose(): void;
  gracefulDispose?(timeoutMs?: number): void;
}
export type PluginSandboxFactory = (source: string, receive: (message: unknown) => void, failed: (error: string) => void,
  options?: { workerPrelude?: string }) => PluginSandbox;

export { sandboxBootstrap } from '@tano/kernel/sandbox-glue';
import { workerFrame } from '@tano/kernel/dom';

export const createPluginSandbox: PluginSandboxFactory = (source, receive, failed, options) =>
  workerFrame(source, receive, failed, options?.workerPrelude ?? workerSource, '插件隔离运行时', '插件消息无法解码');
