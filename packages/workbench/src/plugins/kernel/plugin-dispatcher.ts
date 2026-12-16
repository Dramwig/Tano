// SPDX-License-Identifier: Apache-2.0
import {
  parsePluginJson,
  pluginAssistantContextMaxBytes,
  pluginRecord,
  validateAgainstPluginJsonSchema,
  type PluginJson,
} from '@tano.page/protocol';
import type { PluginUiTreeContext } from '@tano.page/protocol/plugin-sdk';
import type { SandboxInstance } from '@tano.page/kernel';
import {
  TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY,
  tanoPluginDispatchCapability,
} from './capability-map';
import type { PluginHostSession } from './session-projection';

export interface PluginDispatchRuntime {
  getSession(pluginId: string): PluginHostSession | undefined;
  assertSession(session: PluginHostSession): void;
  getInstance(pluginId: string): SandboxInstance | undefined;
  ensureActivated(pluginId: string): Promise<void>;
  stopSession(session: PluginHostSession, graceful?: boolean): void;
  log(session: PluginHostSession, level: 'info' | 'warn' | 'error', message: unknown): void;
  hasKernelCapability(pluginId: string, capability: string): boolean;
}

export async function callPluginKernelDispatch(
  runtime: PluginDispatchRuntime,
  session: PluginHostSession,
  kind: string,
  name: string,
  payload: unknown,
  timeoutMs: number,
  options?: { stopOnTimeout?: boolean; timeoutMessage?: string; extendForDialog?: boolean },
): Promise<unknown> {
  if (session.inFlightInvocations >= 32) throw new Error('插件操作过多，请稍后重试');
  runtime.assertSession(session);
  const instance = runtime.getInstance(session.manifest.id);
  if (!instance) throw new Error('插件尚未运行');

  session.inFlightInvocations++;
  const dispatchCap = tanoPluginDispatchCapability(session.manifest.id);
  const hardDeadline = Date.now() + (options?.extendForDialog ? 300_000 : timeoutMs);
  const rpcTimeout = options?.extendForDialog ? 300_000 : timeoutMs;

  try {
    return await new Promise<unknown>((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error('插件已停止'));
      };
      const arm = (): ReturnType<typeof setTimeout> =>
        setTimeout(() => {
          if (settled) return;
          if (
            options?.extendForDialog &&
            session.activeDialog &&
            Date.now() < hardDeadline &&
            !session.controller.signal.aborted
          ) {
            timer = arm();
            return;
          }
          settled = true;
          session.controller.signal.removeEventListener('abort', onAbort);
          const message = options?.timeoutMessage ?? '插件操作超时，已停止运行';
          if (options?.stopOnTimeout) {
            runtime.stopSession(session, false);
            session.state.status = 'error';
            session.state.message = message;
            runtime.log(session, 'error', message);
          }
          reject(new Error(message));
        }, timeoutMs);

      let timer = arm();
      session.controller.signal.addEventListener('abort', onAbort, { once: true });

      void instance.call(dispatchCap, 'invoke', [kind, name, payload], rpcTimeout).then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          session.controller.signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          session.controller.signal.removeEventListener('abort', onAbort);
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
  } finally {
    session.inFlightInvocations = Math.max(0, session.inFlightInvocations - 1);
  }
}

export async function invokePluginCrossService(
  runtime: PluginDispatchRuntime,
  callerSession: PluginHostSession,
  targetId: string,
  serviceName: string,
  payload: PluginJson,
): Promise<unknown> {
  let target = runtime.getSession(targetId);
  if (!target) throw new Error(`服务提供方插件 ${targetId} 未启用或未授权`);
  if (target.state.status === 'idle' || target.state.status === 'loading') {
    await runtime.ensureActivated(targetId);
    runtime.assertSession(callerSession);
    target = runtime.getSession(targetId);
    if (!target || target.state.status !== 'running') {
      throw new Error(`服务提供方插件 ${targetId} 激活失败`);
    }
  }
  if (target.inFlightInvocations >= 32) throw new Error('目标插件服务请求过多，请稍后重试');
  target.serviceCallDepth = Math.max(target.serviceCallDepth, callerSession.serviceCallDepth + 1);
  try {
    return await callPluginKernelDispatch(
      runtime,
      target,
      'service',
      serviceName,
      { args: payload, callerPluginId: callerSession.manifest.id },
      15000,
      { timeoutMessage: `跨插件服务 ${targetId}.${serviceName} 调用超时` },
    );
  } finally {
    target.serviceCallDepth = Math.max(0, target.serviceCallDepth - 1);
  }
}

export async function invokePluginServiceFromTrusted(
  runtime: PluginDispatchRuntime,
  callerModuleId: string,
  targetId: string,
  serviceName: string,
  payload: PluginJson,
  timeoutMs = 15000,
): Promise<unknown> {
  let target = runtime.getSession(targetId);
  if (!target || target.state.status === 'blocked' || target.state.status === 'error') {
    throw new Error(`服务提供方插件 ${targetId} 未启用或未授权`);
  }
  const serviceDef = target.manifest.services?.find((item) => item.name === serviceName);
  if (!serviceDef) {
    throw new Error(`插件 ${targetId} 未声明服务 ${serviceName}`);
  }
  if (serviceDef.parameters) {
    validateAgainstPluginJsonSchema(payload, serviceDef.parameters);
  }
  if (target.state.status === 'idle' || target.state.status === 'loading') {
    await runtime.ensureActivated(targetId);
    target = runtime.getSession(targetId);
    if (!target || target.state.status !== 'running') {
      throw new Error(`服务提供方插件 ${targetId} 激活失败`);
    }
  }
  if (target.inFlightInvocations >= 32) throw new Error('目标插件服务请求过多，请稍后重试');
  const raw = await callPluginKernelDispatch(
    runtime,
    target,
    'service',
    serviceName,
    { args: payload, callerPluginId: callerModuleId },
    timeoutMs,
    { timeoutMessage: `跨执行域服务 ${targetId}.${serviceName} 调用超时` },
  );
  const result = parsePluginJson(raw ?? null, 64 * 1024);
  if (serviceDef.returns) {
    validateAgainstPluginJsonSchema(result, serviceDef.returns);
  }
  return result;
}

export async function invokePluginCommandOrMessage(
  runtime: PluginDispatchRuntime,
  pluginId: string,
  kind: 'command' | 'action' | 'message' | 'diagnostic',
  name: string,
  payload?: unknown,
  instanceId?: string,
): Promise<void> {
  let session = runtime.getSession(pluginId);
  if (!session) throw new Error('插件尚未运行');
  if (instanceId && session.state.instanceId !== instanceId) {
    throw new Error('插件运行版本已变化，请重新打开界面');
  }
  if ((session.state.status === 'idle' || session.state.status === 'loading') && kind !== 'diagnostic') {
    await runtime.ensureActivated(pluginId);
    session = runtime.getSession(pluginId);
    if (!session || (instanceId && session.state.instanceId !== instanceId)) {
      throw new Error('插件运行版本已变化，请重新打开界面');
    }
  }
  if (session.state.status !== 'running') throw new Error('插件尚未运行');
  const hasUiTarget =
    session.state.views.some((view) => view.id === name && view.custom) ||
    (!!session.ui &&
      Object.hasOwn(session.ui, name) &&
      !!session.manifest.codeBlockRenderers?.some((r) => r.view === name));
  if (kind === 'diagnostic') {
    if (!hasUiTarget || !pluginRecord(payload) || typeof payload.message !== 'string') {
      throw new Error('插件界面日志无效');
    }
    if (Date.now() - session.windowStart > 1000) {
      session.windowStart = Date.now();
      session.calls = 0;
    }
    if (++session.calls > 200) throw new Error('插件日志超过速率限制');
    runtime.log(
      session,
      payload.level === 'warn' ? 'warn' : payload.level === 'error' ? 'error' : 'info',
      `[界面 ${name}] ${payload.message.slice(0, 1400)}`,
    );
    return;
  }
  if (kind === 'message') {
    if (!hasUiTarget) throw new Error('插件界面已关闭');
    payload = parsePluginJson(payload, 16 * 1024);
  }
  await callPluginKernelDispatch(runtime, session, kind, name, payload, 30000, {
    stopOnTimeout: true,
    timeoutMessage: '插件操作超时，已停止运行',
    extendForDialog: true,
  });
}

export async function invokePluginAssistantTool(
  runtime: PluginDispatchRuntime,
  pluginId: string,
  toolName: string,
  args: Record<string, unknown>,
  context: { workspaceId: string; activeFileId?: string },
): Promise<PluginJson> {
  let session = runtime.getSession(pluginId);
  if (!session) throw new Error('插件尚未运行');
  const definition = session.manifest.assistantTools?.find((item) => item.name === toolName);
  if (!definition) throw new Error('助手工具没有在插件清单中声明');
  validateAgainstPluginJsonSchema(args, definition.parameters);
  if (session.state.status === 'idle' || session.state.status === 'loading') {
    await runtime.ensureActivated(pluginId);
    session = runtime.getSession(pluginId);
    if (!session) throw new Error('插件运行实例已失效');
  }
  if (session.state.status !== 'running') throw new Error(session.state.message || '插件尚未运行');
  if (definition.effect === 'write' && !runtime.hasKernelCapability(pluginId, TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY)) {
    throw new Error('此工作区管理员策略仅允许个人代码插件只读访问');
  }
  const raw = await callPluginKernelDispatch(
    runtime,
    session,
    'assistant-tool',
    toolName,
    { args, context },
    30000,
    { timeoutMessage: '插件助手工具执行超时' },
  );
  return parsePluginJson(raw ?? null, 32 * 1024);
}

export async function queryPluginAssistantContext(
  runtime: PluginDispatchRuntime,
  pluginId: string,
  providerId: string,
  query: string,
  context: { workspaceId: string; activeFileId?: string },
): Promise<{ title: string; content: string; metadata?: PluginJson }> {
  let session = runtime.getSession(pluginId);
  if (!session) throw new Error('插件尚未运行');
  const definition = session.manifest.assistantContextProviders?.find((item) => item.id === providerId);
  if (!definition) throw new Error('助手上下文提供者没有在插件清单中声明');
  if (session.state.status === 'idle' || session.state.status === 'loading') {
    await runtime.ensureActivated(pluginId);
    session = runtime.getSession(pluginId);
    if (!session) throw new Error('插件运行实例已失效');
  }
  if (session.state.status !== 'running') throw new Error(session.state.message || '插件尚未运行');
  const raw = await callPluginKernelDispatch(
    runtime,
    session,
    'assistant-context',
    providerId,
    { query: query.slice(0, 500), context },
    10000,
    { timeoutMessage: '插件上下文读取超时' },
  );
  const maxBytes = Math.min(definition.maxBytes ?? pluginAssistantContextMaxBytes, pluginAssistantContextMaxBytes);
  let title = definition.label;
  let content = '';
  let metadata: PluginJson | undefined;
  if (typeof raw === 'string') {
    content = raw;
  } else if (pluginRecord(raw) && typeof raw.content === 'string') {
    if (typeof raw.title === 'string' && raw.title.trim()) title = raw.title.trim().slice(0, 80);
    content = raw.content;
    if (raw.metadata !== undefined) metadata = parsePluginJson(raw.metadata, 4096);
  } else {
    throw new Error('插件上下文返回值无效');
  }
  const encoded = new TextEncoder().encode(content);
  if (encoded.length > maxBytes) {
    content =
      new TextDecoder('utf-8', { fatal: false }).decode(encoded.subarray(0, maxBytes)) +
      '\n...[已按上下文上限截断]';
  }
  return { title, content, ...(metadata !== undefined ? { metadata } : {}) };
}

function sanitizeUiTreeContext(context?: PluginUiTreeContext): PluginJson | undefined {
  if (!context) return undefined;
  const bounded: PluginUiTreeContext = {
    ...context,
    ...(typeof context.source === 'string' && context.source.length > 20_000
      ? { source: context.source.slice(0, 20_000) }
      : {}),
  };
  return parsePluginJson(bounded, 32 * 1024);
}

export async function queryPluginUiTreeNodes(
  runtime: PluginDispatchRuntime,
  pluginId: string,
  viewId: string,
  context?: PluginUiTreeContext,
): Promise<unknown[]> {
  const session = runtime.getSession(pluginId);
  if (!session || session.state.status !== 'running') return [];
  const view = session.state.views.find((item) => item.id === viewId);
  if (!view?.hasUiTreeProvider) return [];
  const safeContext = sanitizeUiTreeContext(context);
  const raw = await callPluginKernelDispatch(
    runtime,
    session,
    'ui-tree-provide',
    viewId,
    safeContext ? { context: safeContext } : {},
    2000,
    { timeoutMessage: '插件 UI 树读取超时' },
  );
  const parsed = parsePluginJson(raw ?? [], 64 * 1024);
  return Array.isArray(parsed) ? parsed : [];
}

export async function executePluginUiTreeActionDispatch(
  runtime: PluginDispatchRuntime,
  pluginId: string,
  viewId: string,
  nodeId: string,
  action: string,
  args: Record<string, unknown>,
  context?: PluginUiTreeContext,
): Promise<{ message?: string }> {
  const session = runtime.getSession(pluginId);
  if (!session || session.state.status !== 'running') throw new Error(session?.state.message || '插件尚未运行');
  if (!runtime.hasKernelCapability(pluginId, TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY)) {
    throw new Error('此工作区管理员策略仅允许个人代码插件只读访问');
  }
  const view = session.state.views.find((item) => item.id === viewId);
  if (!view?.hasUiTreeProvider) throw new Error('插件视图未注册自定义 UI 树提供者');
  const safeArgs = parsePluginJson(args ?? {}, 16 * 1024);
  const safeContext = sanitizeUiTreeContext(context);
  const raw = await callPluginKernelDispatch(
    runtime,
    session,
    'ui-tree-act',
    viewId,
    { nodeId, action, args: safeArgs, ...(safeContext ? { context: safeContext } : {}) },
    10000,
    { timeoutMessage: '插件 UI 树动作执行超时' },
  );
  if (pluginRecord(raw) && typeof raw.message === 'string') {
    return { message: raw.message.slice(0, 300) };
  }
  return {};
}
