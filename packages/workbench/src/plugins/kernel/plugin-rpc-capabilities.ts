// SPDX-License-Identifier: Apache-2.0
import type { CapabilityCaller } from '@tano.page/kernel';
import {
  TANO_SDK_CAPABILITY_DESCRIPTORS,
  parsePluginAiRequest,
  parsePluginEditorDecorations,
  parsePluginFrontmatterPatch,
  parsePluginJson,
  parsePluginStatusBarItem,
  parsePluginUiConfirmOptions,
  parsePluginUiPickOptions,
  parsePluginUiPromptOptions,
  parsePluginUiToastOptions,
  parsePluginView,
  parsePluginConnectionRequest,
  pluginConnectionOrigin,
  pluginKey,
  pluginRecord,
  pluginStorageLimit,
  pluginText,
  PluginError,
  resolvePluginSettingsWithDefaults,
  TANO_PLUGIN_API_VERSION,
  validateAgainstPluginJsonSchema,
  validateSettingValue,
  type ExecutablePluginManifest,
  type PluginHostEnvironment,
  type PluginJson,
  type PluginUiBundle,
  type Workspace,
  type WorkspacePersonalPluginPolicy,
} from '@tano.page/protocol';
import { patchFrontmatterMarkdown, readFrontmatterData } from '@tano.page/protocol/frontmatter';
import { canManageWorkspaceSettings } from '../../settings/registry';
import type {
  CapabilityBridge,
} from '../../kernel-host/factory/capability-bridge';
import type {
  TanoSdkCapabilityImpl,
  TanoSdkMethodMap,
  TanoSdkRuntimeMethodEffects,
} from '../../kernel-host/kernel/tano-sdk-capabilities';
import { PluginPackageCache, fetchPluginText } from '../catalog/packages';
import { applyPluginTextEdits } from '../runtime/data';
import { parseViewHeader } from '../runtime/view-header';
import type { PluginAccess, PluginRuntimeServices, PluginRuntimeState } from '../host';
import {
  TANO_RUNTIME_CAPABILITY,
  capabilityMethodEffects,
  routesForCapability,
  type PluginRpcCapabilityName,
} from './capability-map';

export interface PluginKernelSessionView {
  readonly manifest: ExecutablePluginManifest;
  readonly integrity: string;
  readonly workspaceId: string;
  readonly controller: AbortController;
  readonly state: PluginRuntimeState;
  readonly reads: Map<string, unknown>;
  readonly storage: string;
  readonly ui?: Record<string, PluginUiBundle>;
  readonly scope?: 'system' | 'workspace' | 'user';
  readonly personalCodePolicy?: WorkspacePersonalPluginPolicy;
  readonly pathScopes?: string[];
  settings: Record<string, unknown>;
  settingsSubscribed: boolean;
  activeDialog: boolean;
  activeAiCall: boolean;
  readonly registeredServices: Set<string>;
  serviceCallDepth: number;
}

export interface PluginRpcCapabilitiesHost {
  getSession(pluginId: string): PluginKernelSessionView | undefined;
  assertSession(session: PluginKernelSessionView): void;
  publish(): void;
  getWorkspace(): Workspace | null;
  getAccess(): PluginAccess;
  getServices(): PluginRuntimeServices;
  getStorage(): Pick<Storage, 'getItem' | 'setItem'>;
  getHostEnvironment(): PluginHostEnvironment;
  getHostCapabilities(): string[];
  resolveHostMode(): 'demo' | 'web' | 'local';
  ensureActivated(pluginId: string): Promise<void>;
  invokeCrossPluginService(
    callerSession: PluginKernelSessionView,
    targetId: string,
    serviceName: string,
    payload: PluginJson,
  ): Promise<unknown>;
  getCapabilityBridge?(): CapabilityBridge | undefined;
}

function readCallerPathScopes(caller: CapabilityCaller, capability: string): string[] | undefined {
  const req = caller.manifest.requires?.find((item) => item.name === capability);
  const cfg = req?.config;
  if (pluginRecord(cfg) && Array.isArray(cfg.pathScopes)) {
    const scopes = cfg.pathScopes.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
    if (scopes.length) return scopes;
  }
  return undefined;
}

function readCallerStringListConfig(
  caller: CapabilityCaller,
  capability: string,
  field: 'origins' | 'commands',
  fallback: readonly string[],
): readonly string[] {
  const req = caller.manifest.requires?.find((item) => item.name === capability);
  const cfg = req?.config;
  if (pluginRecord(cfg) && Array.isArray(cfg[field])) {
    return (cfg[field] as unknown[]).filter((entry): entry is string => typeof entry === 'string');
  }
  return fallback;
}

function rememberSnapshot(session: PluginKernelSessionView, kind: string, value: unknown) {
  if (!pluginRecord(value) || typeof value.hash !== 'string') return;
  session.reads.set(`${kind}:${String(value.id)}:${value.hash}`, value);
  if (session.reads.size > 32) session.reads.delete(session.reads.keys().next().value!);
}

/**
 * Builds the `runtimeMethods` + `runtimeEffects` maps registered into
 * `provideTanoSdkCapabilities(ctx, { runtimeMethods, runtimeEffects })`.
 * Every `tano.*` capability uses `forCaller(caller)` so kernel capability checks,
 * per-capability `config` (`pathScopes`, `origins`, `commands`), and `personalCodePolicy`
 * are enforced directly at the capability handle layer.
 */
export function createTanoSdkRuntimeCapabilities(host: PluginRpcCapabilitiesHost): {
  runtimeMethods: Partial<Record<string, TanoSdkCapabilityImpl>>;
  runtimeEffects: Partial<Record<string, TanoSdkRuntimeMethodEffects>>;
} {
  async function executeRpc(
    caller: CapabilityCaller,
    capability: PluginRpcCapabilityName,
    rpcMethod: string,
    rawParams: unknown,
  ): Promise<unknown> {
    const session = host.getSession(caller.manifest.id);
    if (!session) throw new Error('插件运行实例已失效');
    host.assertSession(session);
    caller.signal.throwIfAborted();

    const params = pluginRecord(rawParams) ? rawParams : {};
    const workspaceId = session.workspaceId;
    const services = host.getServices();
    const storage = host.getStorage();
    const access = host.getAccess();

    // Note: personalCodePolicy === 'read-only' is enforced at kernel binding time (write capabilities
    // are never bound to personal-scope modules in read-only workspaces), so no call-time write table
    // lookup is needed here.

    // ---- Base unprivileged runtime methods (`tano.runtime`) ----
    if (rpcMethod === 'context') {
      const effectiveSettings = services.settings
        ? (services.settings.get(session.manifest.id, session.manifest.settingsSchema) as Record<string, unknown>)
        : resolvePluginSettingsWithDefaults(session.settings, session.manifest.settingsSchema);
      return {
        workspaceId,
        pluginId: session.manifest.id,
        settings: effectiveSettings,
      };
    }
    if (rpcMethod === 'settings.get') {
      const key = params.key;
      if (key !== undefined && typeof key !== 'string') {
        throw new PluginError('INVALID_ARGUMENT', '设置键必须为字符串');
      }
      if (services.settings) {
        return services.settings.get(session.manifest.id, session.manifest.settingsSchema, key);
      }
      const all = resolvePluginSettingsWithDefaults(session.settings, session.manifest.settingsSchema);
      return key === undefined ? all : all[key];
    }
    if (rpcMethod === 'settings.set') {
      const key = params.key;
      if (typeof key !== 'string' || !key) {
        throw new PluginError('INVALID_ARGUMENT', '设置键必须为非空字符串');
      }
      const schema = session.manifest.settingsSchema;
      const field = schema?.find((item) => item.key === key);
      if (!field) {
        throw new PluginError('PERMISSION_DENIED', `只能修改插件清单中已声明的设置项：${key}`);
      }
      const validation = validateSettingValue(
        {
          key: `plugin.${session.manifest.id}.${field.key}`,
          type: field.type,
          options: field.options,
          min: field.min,
          max: field.max,
          step: field.step,
          required: field.required,
        },
        params.value,
      );
      if (!validation.ok) {
        throw new PluginError('INVALID_ARGUMENT', validation.error);
      }
      const effectiveScope =
        session.scope === 'user' && field.scope === 'workspace'
          ? 'user'
          : (field.scope ?? (session.scope === 'user' ? 'user' : 'workspace'));
      if (
        effectiveScope === 'workspace' &&
        (!canManageWorkspaceSettings({
          mode: host.resolveHostMode(),
          workspace: host.getWorkspace(),
        }) ||
          (session.scope === 'user' && session.personalCodePolicy === 'read-only'))
      ) {
        throw new PluginError('settings_forbidden', `当前无权限修改工作区级插件设置：${key}`);
      }
      if (services.settings) {
        await services.settings.set(session.manifest.id, schema, key, validation.value);
      }
      session.settings = { ...session.settings, [key]: validation.value };
      return null;
    }
    if (rpcMethod === 'settings.subscribed') {
      session.settingsSubscribed = true;
      return null;
    }
    if (rpcMethod === 'hostInfo') {
      const env = host.getHostEnvironment();
      return {
        coreVersion: env.coreVersion,
        apiVersion: TANO_PLUGIN_API_VERSION,
        platform: env.platform,
        capabilities: host.getHostCapabilities(),
      };
    }
    if (rpcMethod === 'commands.register') {
      const command = session.manifest.commands.find((item) => item.id === params.id);
      if (!command) throw new Error('命令没有在清单中声明');
      if (!session.state.commands.some((item) => item.id === command.id)) session.state.commands.push(command);
      host.publish();
      return null;
    }
    if (rpcMethod === 'assistant.registerTool') {
      const tool = session.manifest.assistantTools?.find((item) => item.name === params.name);
      if (!tool) throw new Error('助手工具没有在清单中声明');
      const list = session.state.assistantTools ?? [];
      if (!list.some((item) => item.name === tool.name)) session.state.assistantTools = [...list, tool];
      host.publish();
      return null;
    }
    if (rpcMethod === 'assistant.registerContextProvider') {
      const provider = session.manifest.assistantContextProviders?.find((item) => item.id === params.id);
      if (!provider) throw new Error('助手上下文提供者没有在清单中声明');
      const list = session.state.assistantContextProviders ?? [];
      if (!list.some((item) => item.id === provider.id)) session.state.assistantContextProviders = [...list, provider];
      host.publish();
      return null;
    }
    if (rpcMethod === 'views.registerUiTreeProvider' || rpcMethod === 'views.unregisterUiTreeProvider') {
      const viewId = String(params.id ?? '');
      const viewDef = session.manifest.views.find((item) => item.id === viewId);
      if (!viewDef) throw new Error('视图没有在清单中声明');
      const existing = session.state.views.find((item) => item.id === viewId);
      const registered = rpcMethod === 'views.registerUiTreeProvider';
      if (existing) {
        existing.hasUiTreeProvider = registered;
      } else if (registered) {
        session.state.views.push({ ...viewDef, hasUiTreeProvider: true });
      }
      host.publish();
      return null;
    }
    if (rpcMethod === 'services.register') {
      const serviceDef = session.manifest.services?.find((item) => item.name === params.name);
      if (!serviceDef) throw new Error('插件服务没有在清单中声明');
      session.registeredServices.add(serviceDef.name);
      return null;
    }
    if (rpcMethod === 'services.available') {
      const targetId = String(params.pluginId ?? '');
      const serviceName = String(params.service ?? '');
      const declaredDep = session.manifest.usesServices?.some(
        (dep) => dep.pluginId === targetId && dep.service === serviceName,
      );
      if (!declaredDep) throw new Error('目标插件服务未在清单 usesServices 中声明');
      const target = host.getSession(targetId);
      if (target && (target.state.status === 'running' || target.state.status === 'idle')) {
        return !!target.manifest.services?.some((item) => item.name === serviceName);
      }
      const bridge = host.getCapabilityBridge?.();
      if (bridge?.isTrustedCapabilityAvailableForSandbox(targetId, serviceName)) {
        return true;
      }
      return false;
    }
    if (rpcMethod === 'services.call') {
      const targetId = String(params.pluginId ?? '');
      const serviceName = String(params.service ?? '');
      const declaredDep = session.manifest.usesServices?.some(
        (dep) => dep.pluginId === targetId && dep.service === serviceName,
      );
      if (!declaredDep) throw new Error('目标插件服务未在清单 usesServices 中声明');
      if (targetId === session.manifest.id) throw new Error('不能通过跨插件服务总线递归调用自身');
      if (session.serviceCallDepth >= 4) throw new Error('跨插件服务调用深度超过限制（可能存在循环依赖）');
      const target = host.getSession(targetId);
      if (target) {
        if (target.state.status === 'blocked' || target.state.status === 'error') {
          throw new Error(`服务提供方插件 ${targetId} 未启用或未授权`);
        }
        const serviceDef = target.manifest.services?.find((item) => item.name === serviceName);
        if (!serviceDef) throw new Error(`插件 ${targetId} 未声明服务 ${serviceName}`);
        const payload = parsePluginJson(params.payload ?? null, 64 * 1024);
        if (serviceDef.parameters) {
          validateAgainstPluginJsonSchema(payload, serviceDef.parameters);
        }
        const raw = await host.invokeCrossPluginService(session, targetId, serviceName, payload);
        host.assertSession(session);
        const result = parsePluginJson(raw ?? null, 64 * 1024);
        if (serviceDef.returns) {
          validateAgainstPluginJsonSchema(result, serviceDef.returns);
        }
        return result;
      }
      const bridge = host.getCapabilityBridge?.();
      if (bridge) {
        const result = await bridge.callTrustedCapabilityFromSandbox(
          {
            moduleId: session.manifest.id,
            origin: session.scope ?? 'user',
            ...(session.pathScopes ? { pathScopes: session.pathScopes } : {}),
          },
          targetId,
          serviceName,
          (params.payload ?? null) as PluginJson,
        );
        host.assertSession(session);
        return result;
      }
      throw new Error(`服务提供方插件 ${targetId} 未启用或未授权`);
    }
    if (rpcMethod === 'views.render') {
      const definition = session.manifest.views.find((item) => item.id === params.id);
      if (!definition) throw new Error('视图没有在清单中声明');
      const tree = parsePluginView(params.tree);
      const previous = session.state.views.find((view) => view.id === definition.id);
      session.state.views = [
        ...session.state.views.filter((view) => view.id !== definition.id),
        { ...definition, header: previous?.header, tree },
      ];
      host.publish();
      return null;
    }
    if (rpcMethod === 'views.open') {
      const definition = session.manifest.views.find((item) => item.id === params.id);
      if (!definition) throw new Error('视图没有在清单中声明');
      return access.call('views.open', { pluginId: session.manifest.id, viewId: definition.id }, () =>
        host.assertSession(session),
      );
    }
    if (rpcMethod === 'ui.setStatusBar') {
      const item = parsePluginStatusBarItem(params.item);
      if (item.command && !session.manifest.commands.some((cmd) => cmd.id === item.command))
        throw new Error('状态栏绑定的命令没有在清单中声明');
      const existing = session.state.statusBar ?? [];
      const next = [...existing.filter((row) => row.id !== item.id), item];
      if (next.length > 4) throw new Error('单个插件最多只能注册 4 个状态栏项');
      session.state.statusBar = next;
      host.publish();
      return null;
    }
    if (rpcMethod === 'ui.removeStatusBar') {
      if (!pluginKey(params.id)) throw new Error('插件状态栏项 ID 无效');
      session.state.statusBar = (session.state.statusBar ?? []).filter((row) => row.id !== params.id);
      host.publish();
      return null;
    }
    if (rpcMethod === 'ui.toast') {
      const toast = parsePluginUiToastOptions(params);
      session.state.message = toast.message;
      host.publish();
      await access
        .call(
          'ui.toast',
          { pluginId: session.manifest.id, pluginName: session.manifest.name, message: toast.message, tone: toast.tone },
          () => host.assertSession(session),
        )
        .catch(() => {});
      return null;
    }
    if (rpcMethod === 'ui.pick' || rpcMethod === 'ui.prompt' || rpcMethod === 'ui.confirm') {
      const parsedOptions =
        rpcMethod === 'ui.pick'
          ? parsePluginUiPickOptions(params.options)
          : rpcMethod === 'ui.prompt'
            ? parsePluginUiPromptOptions(params.options)
            : parsePluginUiConfirmOptions(params.options);
      if (session.activeDialog) throw new Error('已有进行中的交互弹窗，请等待用户完成');
      session.activeDialog = true;
      try {
        const answer = await access.call(
          rpcMethod,
          {
            pluginId: session.manifest.id,
            pluginName: session.manifest.name,
            instanceId: session.state.instanceId,
            options: parsedOptions,
            signal: session.controller.signal,
          },
          () => host.assertSession(session),
        );
        host.assertSession(session);
        if (rpcMethod === 'ui.confirm') return Boolean(answer);
        return typeof answer === 'string' ? answer : null;
      } finally {
        session.activeDialog = false;
      }
    }
    if (rpcMethod === 'assets.list') {
      const cache = new PluginPackageCache(storage);
      return cache.listBinaryAssets(session.integrity);
    }
    if (rpcMethod === 'assets.read') {
      if (typeof params.path !== 'string' || !params.path.trim()) {
        throw new Error('插件资产路径无效');
      }
      const cache = new PluginPackageCache(storage);
      const asset = await cache.getBinaryAsset(session.integrity, params.path);
      if (!asset) throw new Error(`插件包中不存在资产：${params.path}`);
      return asset;
    }
    if (rpcMethod === 'notify') {
      if (!pluginText(params.message, 1000)) throw new Error('插件通知无效');
      session.state.message = params.message;
      host.publish();
      return null;
    }

    // ---- Permission-gated capabilities ----
    if (rpcMethod === 'views.setHeader') {
      const definition = session.manifest.views.find((item) => item.id === params.id);
      if (!definition) throw new Error('视图没有在清单中声明');
      const header = parseViewHeader(parsePluginJson(params.header, 8192));
      const previous = session.state.views.find((view) => view.id === definition.id);
      session.state.views = [
        ...session.state.views.filter((view) => view.id !== definition.id),
        { ...previous, ...definition, header },
      ];
      host.publish();
      return null;
    }
    if (rpcMethod === 'views.renderCustom') {
      const definition = session.manifest.views.find((item) => item.id === params.id);
      const bundle =
        definition && session.ui && Object.hasOwn(session.ui, definition.id) ? session.ui[definition.id] : undefined;
      if (!definition || !bundle) throw new Error('插件包没有提供此视图的界面');
      const state = parsePluginJson(params.state);
      const previous = session.state.views.find((view) => view.id === definition.id);
      session.state.views = [
        ...session.state.views.filter((view) => view.id !== definition.id),
        { ...previous, ...definition, custom: { bundle, state } },
      ];
      host.publish();
      return null;
    }
    if (rpcMethod.startsWith('storage.')) {
      const data = JSON.parse(storage.getItem(session.storage) ?? '{}');
      if (!pluginRecord(data)) throw new Error('插件本机状态损坏，原数据已保留');
      if (rpcMethod === 'storage.usage') {
        return { used: new TextEncoder().encode(JSON.stringify(data)).length, limit: pluginStorageLimit };
      }
      if (!pluginKey(params.key)) throw new Error('插件存储键无效');
      if (rpcMethod === 'storage.get') return Object.hasOwn(data, params.key) ? data[params.key] : null;
      if (rpcMethod === 'storage.remove') delete data[params.key];
      else data[params.key] = parsePluginJson(params.value ?? null, pluginStorageLimit);
      const content = JSON.stringify(data);
      if (new TextEncoder().encode(content).length > pluginStorageLimit) {
        throw new Error('插件本机状态不能超过 256 KiB');
      }
      try {
        storage.setItem(session.storage, content);
      } catch {
        throw new Error('设备存储空间不足，插件本机状态未写入');
      }
      return null;
    }
    if (rpcMethod === 'connections.request') {
      const allowedOrigins = readCallerStringListConfig(
        caller,
        'tano.connections',
        'origins',
        session.manifest.networkOrigins,
      );
      const origin = pluginConnectionOrigin(params.origin);
      if (!allowedOrigins.includes(origin)) throw new Error('此连接来源未在插件清单中声明');
      if (!services.connections) throw new Error('当前产品尚未提供插件凭据连接');
      const result = await services.connections.request(
        { workspaceId, pluginId: session.manifest.id, integrity: session.integrity, signal: session.controller.signal },
        origin,
        parsePluginConnectionRequest(params.request),
      );
      host.assertSession(session);
      return parsePluginJson(result, 300 * 1024);
    }
    if (rpcMethod === 'network.get') {
      const allowedOrigins = readCallerStringListConfig(
        caller,
        'tano.network',
        'origins',
        session.manifest.networkOrigins,
      );
      if (!pluginText(params.url, 2048)) throw new Error('网络地址无效');
      const url = new URL(params.url);
      if (url.protocol !== 'https:' || url.username || url.password || !allowedOrigins.includes(url.origin)) {
        throw new Error('此网络来源未经授权');
      }
      return fetchPluginText(
        url.href,
        AbortSignal.any([session.controller.signal, AbortSignal.timeout(15000)]),
        256 * 1024,
      );
    }
    if (rpcMethod === 'native.invoke') {
      const allowedCommands = readCallerStringListConfig(
        caller,
        'tano.native',
        'commands',
        session.manifest.nativeCommands,
      );
      const command = String(params.command);
      if (!allowedCommands.includes(command)) {
        throw new Error('此本机命令不可用');
      }
      const gitQueryKind =
        command === 'git.status'
          ? 'status'
          : command === 'git.diff'
            ? 'diff'
            : command === 'git.log'
              ? 'log'
              : undefined;
      const bridge = host.getCapabilityBridge?.();
      if (gitQueryKind && bridge?.isTrustedCapabilityAvailableForSandbox('git', 'query')) {
        const rawArgs = params.args ?? {};
        if (!pluginRecord(rawArgs)) {
          throw new Error('Git 查询参数无效');
        }
        if (gitQueryKind === 'status' && Object.keys(rawArgs).length > 0) {
          throw new Error('Git 状态查询不接受参数');
        }
        const payload = { kind: gitQueryKind, ...rawArgs } as PluginJson;
        const result = await bridge.callTrustedCapabilityFromSandbox(
          {
            moduleId: session.manifest.id,
            origin: session.scope ?? 'user',
            ...(session.pathScopes ? { pathScopes: session.pathScopes } : {}),
          },
          'git',
          'query',
          payload,
        );
        host.assertSession(session);
        return parsePluginJson(result, 300 * 1024);
      }
      if (!services.native || !Object.hasOwn(services.native, command)) {
        throw new Error('此本机命令不可用');
      }
      const result = await services.native[command](params.args, {
        workspaceId,
        pluginId: session.manifest.id,
        integrity: session.integrity,
        signal: session.controller.signal,
      });
      host.assertSession(session);
      return parsePluginJson(result, 300 * 1024);
    }
    if (rpcMethod === 'ai.complete' || rpcMethod === 'ai.structured') {
      const request =
        rpcMethod === 'ai.structured'
          ? parsePluginAiRequest(params.request, true)
          : parsePluginAiRequest(params.request, false);
      if (session.activeAiCall) throw new Error('插件已有进行中的 AI 推理请求，请等待完成');
      session.activeAiCall = true;
      try {
        const result = await access.call(
          rpcMethod,
          {
            pluginId: session.manifest.id,
            pluginName: session.manifest.name,
            request,
            signal: AbortSignal.any([session.controller.signal, AbortSignal.timeout(60_000)]),
          },
          () => host.assertSession(session),
        );
        host.assertSession(session);
        return parsePluginJson(result, 256 * 1024);
      } finally {
        session.activeAiCall = false;
      }
    }
    if (rpcMethod === 'editor.setDecorations') {
      if (!pluginText(params.fileId, 80)) throw new Error('目标文档 ID 无效');
      const items = parsePluginEditorDecorations(params.decorations);
      for (const item of items) {
        if (item.command && !session.manifest.commands.some((cmd) => cmd.id === item.command)) {
          throw new Error('插件装饰绑定的命令没有在清单中声明');
        }
      }
      const next = { ...(session.state.decorations ?? {}) };
      if (!items.length) delete next[params.fileId];
      else {
        next[params.fileId] = items;
        if (Object.keys(next).length > 20) throw new Error('单个插件最多同时装饰 20 篇文档');
      }
      session.state.decorations = Object.keys(next).length ? next : undefined;
      host.publish();
      return null;
    }
    if (rpcMethod === 'editor.clearDecorations') {
      if (params.fileId !== undefined) {
        if (!pluginText(params.fileId, 80)) throw new Error('目标文档 ID 无效');
        if (session.state.decorations) {
          const next = { ...session.state.decorations };
          delete next[params.fileId];
          session.state.decorations = Object.keys(next).length ? next : undefined;
        }
      } else {
        session.state.decorations = undefined;
      }
      host.publish();
      return null;
    }

    // ---- Workspace-router backed capabilities (documents.*, editor.*, attachments.*, objects.*, relations.*) ----
    let effectiveMethod = rpcMethod;
    let effectiveParams: Record<string, unknown> = params;
    if (effectiveMethod === 'editor.insert' || effectiveMethod === 'editor.replaceSelection') {
      if (typeof effectiveParams.text !== 'string' || effectiveParams.text.length > 200 * 1024) {
        throw new Error('编辑器插入文本无效或超过 200 KB 限制');
      }
      effectiveParams = { text: effectiveParams.text };
    }
    const frontmatterRead = effectiveMethod === 'documents.frontmatter.read';
    let frontmatterWriteData: Record<string, unknown> | undefined;
    if (frontmatterRead) {
      effectiveMethod = 'documents.read';
    }
    if (
      effectiveMethod === 'documents.write' ||
      effectiveMethod === 'documents.edit' ||
      effectiveMethod === 'documents.frontmatter.update' ||
      effectiveMethod === 'documents.move' ||
      effectiveMethod === 'documents.trash' ||
      effectiveMethod === 'objects.update'
    ) {
      const key = `${effectiveMethod.startsWith('documents') ? 'document' : 'object'}:${String(
        effectiveParams.fileId ?? (pluginRecord(effectiveParams.object) ? effectiveParams.object.id : ''),
      )}:${String(effectiveParams.baseHash)}`;
      const base = session.reads.get(key);
      if (!base) throw new Error('请先读取目标内容，再使用返回的版本摘要修改');
      effectiveParams = { ...effectiveParams, base };
      if (effectiveMethod === 'documents.edit') {
        if (!pluginRecord(base) || typeof base.content !== 'string') throw new Error('编辑基线无效');
        effectiveParams = { ...effectiveParams, content: applyPluginTextEdits(base.content, effectiveParams.edits) };
        effectiveMethod = 'documents.write';
      } else if (effectiveMethod === 'documents.frontmatter.update') {
        if (!pluginRecord(base) || typeof base.content !== 'string') throw new Error('编辑基线无效');
        const patch = parsePluginFrontmatterPatch(effectiveParams.patch);
        const patchedContent = patchFrontmatterMarkdown(base.content, patch);
        frontmatterWriteData = readFrontmatterData(patchedContent).data;
        effectiveParams = { ...effectiveParams, content: patchedContent };
        effectiveMethod = 'documents.write';
      }
    }
    if (
      effectiveMethod.endsWith('.query') ||
      effectiveMethod === 'documents.search' ||
      effectiveMethod === 'attachments.read'
    ) {
      effectiveParams = { ...effectiveParams, queryScope: session.state.instanceId };
    }
    const pathScopes = readCallerPathScopes(caller, capability);
    if (
      pathScopes?.length &&
      (effectiveMethod.startsWith('documents.') ||
        effectiveMethod.startsWith('editor.') ||
        effectiveMethod.startsWith('attachments.'))
    ) {
      effectiveParams = { ...effectiveParams, pathScopes };
    }

    const result = await access.call(effectiveMethod, effectiveParams, () => host.assertSession(session));
    host.assertSession(session);
    if (effectiveMethod === 'documents.read') {
      rememberSnapshot(session, 'document', result);
      if (frontmatterRead && pluginRecord(result) && typeof result.content === 'string') {
        const parsed = readFrontmatterData(result.content);
        return {
          id: result.id,
          hasFrontmatter: parsed.hasFrontmatter,
          data: parsed.data,
          hash: result.hash,
        };
      }
    }
    if (frontmatterWriteData !== undefined && pluginRecord(result)) {
      return { ...result, data: frontmatterWriteData };
    }
    if (effectiveMethod === 'objects.read') rememberSnapshot(session, 'object', result);
    if (effectiveMethod === 'objects.list' && Array.isArray(result)) {
      result.forEach((value) => rememberSnapshot(session, 'object', value));
    }
    if (effectiveMethod === 'objects.query' && pluginRecord(result) && Array.isArray(result.items)) {
      result.items.forEach((value) => rememberSnapshot(session, 'object', value));
    }
    return result;
  }

  const capabilitiesToRegister: PluginRpcCapabilityName[] = [
    TANO_RUNTIME_CAPABILITY,
    ...(TANO_SDK_CAPABILITY_DESCRIPTORS.filter((d) => d.permission !== undefined).map(
      (d) => d.capability,
    ) as PluginRpcCapabilityName[]),
  ];

  const runtimeMethods: Partial<Record<string, TanoSdkCapabilityImpl>> = {};
  const runtimeEffects: Partial<Record<string, TanoSdkRuntimeMethodEffects>> = {};

  for (const capability of capabilitiesToRegister) {
    const routes = routesForCapability(capability);
    runtimeEffects[capability] = capabilityMethodEffects(capability);
    runtimeMethods[capability] = {
      forCaller(caller: CapabilityCaller): TanoSdkMethodMap {
        const methods: TanoSdkMethodMap = {};
        for (const route of routes) {
          methods[route.method] = (params: unknown) => executeRpc(caller, capability, route.rpcMethod, params);
        }
        return methods;
      },
    };
  }

  return { runtimeMethods, runtimeEffects };
}
