// SPDX-License-Identifier: Apache-2.0
import type {
  CapabilityBinding,
  CapabilityConfig,
  CapabilityHandleFactory,
  Disposer,
  ModuleContext,
  ModuleManifest,
  StageReport,
} from '@tano.page/kernel';
import {
  TANO_DECLARATIVE_CAPABILITIES,
  TANO_EXTRA_RUNTIME_CAPABILITIES,
  TANO_SDK_CAPABILITY_DESCRIPTORS,
  parseObjectPlugin,
  parsePluginAppearance,
  parsePluginManifest,
  parsePluginPathScopes,
  pluginKey,
  pluginRecord,
  pluginText,
} from '@tano.page/protocol';

export const TANO_RUNTIME_BASE_CAPABILITY = 'tano.runtime' as const;

export type TanoSdkMethodMap = Record<string, (...args: unknown[]) => unknown>;
export type TanoSdkCapabilityImpl = TanoSdkMethodMap | CapabilityHandleFactory<TanoSdkMethodMap>;

export interface TanoSdkRuntimeMethodEffects {
  readonly reads?: readonly string[];
  readonly writes?: readonly string[];
  readonly interactive?: readonly string[];
  readonly events?: readonly string[];
}

export interface TanoSdkBindHandlers {
  onBind?(capability: string, moduleId: string, config: CapabilityConfig): Disposer | void;
  runtimeMethods?: Partial<Record<string, TanoSdkCapabilityImpl>>;
  runtimeEffects?: Partial<Record<string, TanoSdkRuntimeMethodEffects>>;
}

export const tanoSdkCapabilityNames: readonly string[] = [
  TANO_RUNTIME_BASE_CAPABILITY,
  ...TANO_SDK_CAPABILITY_DESCRIPTORS.map((descriptor) => descriptor.capability),
  ...Object.values(TANO_DECLARATIVE_CAPABILITIES),
];

function okReport(): StageReport {
  return { errors: [], warnings: [] };
}

function errorReport(location: string, error: unknown): StageReport {
  return {
    errors: [
      {
        code: 'tano_sdk_config',
        location,
        message: error instanceof Error ? error.message : String(error),
      },
    ],
    warnings: [],
  };
}

function validateWith(location: string, fn: () => unknown): StageReport {
  try {
    fn();
    return okReport();
  } catch (error) {
    return errorReport(location, error);
  }
}

function assertObjectConfig(config: CapabilityConfig, allowedKeys: readonly string[]): Record<string, unknown> {
  if (!pluginRecord(config)) throw new Error('能力配置必须是 JSON 对象');
  for (const key of Object.keys(config)) {
    if (!allowedKeys.includes(key)) throw new Error(`能力配置包含不支持的字段：${key}`);
  }
  return config;
}

function validateHttpsOrigins(origins: unknown): string[] {
  if (!Array.isArray(origins) || origins.length > 50) throw new Error('origins 必须是长度不超过 50 的数组');
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of origins) {
    if (!pluginText(raw, 250)) throw new Error('网络域名格式无效');
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error(`网络域名不是合法 URL：${raw}`);
    }
    if (url.protocol !== 'https:' || url.origin !== raw || url.username || url.password) {
      throw new Error(`网络域名必须为不含凭据与路径的 HTTPS origin：${raw}`);
    }
    if (seen.has(raw)) throw new Error(`网络域名重复：${raw}`);
    seen.add(raw);
    valid.push(raw);
  }
  return valid;
}

function validateNativeCommands(commands: unknown): string[] {
  if (!Array.isArray(commands) || commands.length > 50) throw new Error('commands 必须是长度不超过 50 的数组');
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const raw of commands) {
    if (!pluginKey(raw) || seen.has(raw)) throw new Error(`本机命令标识无效或重复：${String(raw)}`);
    seen.add(raw);
    valid.push(raw);
  }
  return valid;
}

function syntheticPluginId(manifest: ModuleManifest): string {
  // Kernel module IDs may contain dots (e.g. 'team.kpi'); Plugin V1/V2 IDs use lowercase/digits/hyphens.
  const normalized = manifest.id.replaceAll('.', '-').slice(0, 40);
  return /^[a-z][a-z0-9-]{0,39}$/.test(normalized) ? normalized : 'module';
}

function syntheticSemver(version: string): string {
  return /^\d+\.\d+\.\d+$/.test(version) ? version : '1.0.0';
}

function makeBinding(
  capability: string,
  validateFn: (config: CapabilityConfig, manifest: ModuleManifest) => void,
  describeFn: (config: CapabilityConfig, manifest: ModuleManifest) => readonly string[],
  handlers?: TanoSdkBindHandlers,
): CapabilityBinding {
  return {
    validate(config, manifest) {
      return validateWith(capability, () => validateFn(config, manifest));
    },
    describe(config, manifest) {
      return describeFn(config, manifest);
    },
    bind(moduleId, config) {
      const dispose = handlers?.onBind?.(capability, moduleId, config);
      return typeof dispose === 'function' ? dispose : () => {};
    },
  };
}

/**
 * Registers all `tano.*` runtime and declarative capabilities onto a trusted kernel module context
 * so sandboxed modules (user, workspace, or migrated Plugin V2 packages) are validated during
 * staging and described in Simplified Chinese during kernel approval.
 */
export function provideTanoSdkCapabilities(ctx: ModuleContext, handlers?: TanoSdkBindHandlers): void {
  // 0. Base unprivileged runtime capability shared by Plugin V2 / Tano sandboxed modules
  const runtimeImpl = handlers?.runtimeMethods?.[TANO_RUNTIME_BASE_CAPABILITY] ?? {};
  const runtimeEffects = handlers?.runtimeEffects?.[TANO_RUNTIME_BASE_CAPABILITY];
  const runtimeEvents = runtimeEffects?.events ?? ['settings.changed', 'changed'];
  ctx.provide(TANO_RUNTIME_BASE_CAPABILITY, runtimeImpl, {
    ...(runtimeEffects?.reads?.length ? { reads: runtimeEffects.reads } : {}),
    ...(runtimeEffects?.writes?.length ? { writes: runtimeEffects.writes } : {}),
    ...(runtimeEffects?.interactive?.length ? { interactive: runtimeEffects.interactive } : {}),
    ...(runtimeEvents.length ? { events: runtimeEvents } : {}),
    documentation: { description: '基础运行时上下文、设置读写、资产读取、命令/视图登记与宿主交互接口' },
  });

  // 1. Runtime SDK capabilities (all 16 PluginPermission mappings + tano.automations)
  for (const descriptor of TANO_SDK_CAPABILITY_DESCRIPTORS) {
    const impl = handlers?.runtimeMethods?.[descriptor.capability] ?? {};
    const customEffects = handlers?.runtimeEffects?.[descriptor.capability];
    const isFactory = typeof (impl as CapabilityHandleFactory<TanoSdkMethodMap>).forCaller === 'function';
    const staticKeys = isFactory ? [] : Object.keys(impl);
    let binding: CapabilityBinding | undefined;

    if (descriptor.supportsPathScopes) {
      binding = makeBinding(
        descriptor.capability,
        (config) => {
          const obj = assertObjectConfig(config, ['pathScopes']);
          if (obj.pathScopes !== undefined) parsePluginPathScopes(obj.pathScopes);
        },
        (config) => {
          const obj = pluginRecord(config) ? config : {};
          const scopes = Array.isArray(obj.pathScopes) ? (obj.pathScopes as string[]) : [];
          return scopes.length
            ? [`${descriptor.label}（限定目录：${scopes.join('、')}）`]
            : [`${descriptor.label}：${descriptor.description}`];
        },
        handlers,
      );
    } else if (descriptor.capability === 'tano.network' || descriptor.capability === 'tano.connections') {
      binding = makeBinding(
        descriptor.capability,
        (config) => {
          const obj = assertObjectConfig(config, ['origins']);
          if (obj.origins !== undefined) validateHttpsOrigins(obj.origins);
        },
        (config) => {
          const obj = pluginRecord(config) ? config : {};
          const origins = Array.isArray(obj.origins) ? (obj.origins as string[]) : [];
          return origins.length
            ? [`${descriptor.label}（允许域名：${origins.join('、')}）`]
            : [`${descriptor.label}：${descriptor.description}`];
        },
        handlers,
      );
    } else if (descriptor.capability === 'tano.native') {
      binding = makeBinding(
        descriptor.capability,
        (config) => {
          const obj = assertObjectConfig(config, ['commands']);
          validateNativeCommands(obj.commands);
        },
        (config) => {
          const obj = pluginRecord(config) ? config : {};
          const commands = Array.isArray(obj.commands) ? (obj.commands as string[]) : [];
          return commands.length
            ? [`${descriptor.label}（命令：${commands.join('、')}）`]
            : [`${descriptor.label}：${descriptor.description}`];
        },
        handlers,
      );
    } else if (descriptor.capability === TANO_EXTRA_RUNTIME_CAPABILITIES.automations) {
      binding = makeBinding(
        descriptor.capability,
        (config, manifest) => {
          const obj = assertObjectConfig(config, ['automations']);
          parsePluginManifest({
            manifestVersion: 2,
            apiVersion: 1,
            id: syntheticPluginId(manifest),
            name: manifest.id,
            version: syntheticSemver(manifest.version),
            description: '',
            objectTypes: [],
            relationTypes: [],
            permissions: [],
            networkOrigins: [],
            nativeCommands: [],
            commands: [],
            views: [],
            automations: obj.automations,
          });
        },
        (config) => {
          const obj = pluginRecord(config) ? config : {};
          const list = Array.isArray(obj.automations) ? obj.automations : [];
          return [`声明 ${list.length} 个云端自动化入口（需单独授权后生效）`];
        },
        handlers,
      );
    }

    const reads = customEffects?.reads ?? (descriptor.effect === 'read' ? staticKeys : undefined);
    const writes =
      customEffects?.writes ??
      (descriptor.effect === 'write' || descriptor.effect === 'external' ? staticKeys : undefined);
    const interactive =
      customEffects?.interactive ?? (descriptor.effect === 'interactive' ? staticKeys : undefined);

    const defaultEvents =
      descriptor.capability === 'tano.documents.read' ||
      descriptor.capability === 'tano.objects.read' ||
      descriptor.capability === 'tano.relations.read'
        ? ['changed']
        : undefined;
    const events = customEffects?.events ?? defaultEvents;

    ctx.provide(descriptor.capability, impl, {
      ...(reads?.length ? { reads } : {}),
      ...(writes?.length ? { writes } : {}),
      ...(interactive?.length ? { interactive } : {}),
      ...(events?.length ? { events } : {}),
      ...(binding ? { binding } : {}),
      documentation: { description: `${descriptor.label}：${descriptor.description}` },
    });
  }

  // 2. Declarative metadata bindings
  const registerDeclarative = (
    name: string,
    description: string,
    validateFn: (config: CapabilityConfig, manifest: ModuleManifest) => void,
    describeFn: (config: CapabilityConfig, manifest: ModuleManifest) => readonly string[],
  ) => {
    ctx.provide(
      name,
      {},
      {
        binding: makeBinding(name, validateFn, describeFn, handlers),
        documentation: { description },
      },
    );
  };

  registerDeclarative(
    TANO_DECLARATIVE_CAPABILITIES.objectTypes,
    '声明工作区结构化对象类型定义',
    (config, manifest) => {
      const obj = assertObjectConfig(config, ['objectTypes']);
      if (!Array.isArray(obj.objectTypes) || obj.objectTypes.length === 0) {
        throw new Error('objectTypes 必须是非空数组');
      }
      parseObjectPlugin(
        JSON.stringify({
          manifestVersion: 1,
          id: syntheticPluginId(manifest),
          name: manifest.id,
          version: syntheticSemver(manifest.version),
          description: '',
          objectTypes: obj.objectTypes,
          relationTypes: [],
        }),
      );
    },
    (config) => {
      const obj = pluginRecord(config) ? config : {};
      const list = Array.isArray(obj.objectTypes) ? obj.objectTypes : [];
      return [`注册 ${list.length} 种对象类型`];
    },
  );

  registerDeclarative(
    TANO_DECLARATIVE_CAPABILITIES.relationTypes,
    '声明工作区对象与文档关系类型定义',
    (config, manifest) => {
      const obj = assertObjectConfig(config, ['relationTypes']);
      if (!Array.isArray(obj.relationTypes) || obj.relationTypes.length === 0) {
        throw new Error('relationTypes 必须是非空数组');
      }
      const declaredObjectTypes = manifest.requires?.find(
        (req) => req.name === TANO_DECLARATIVE_CAPABILITIES.objectTypes,
      )?.config;
      const objectTypes =
        pluginRecord(declaredObjectTypes) && Array.isArray(declaredObjectTypes.objectTypes)
          ? declaredObjectTypes.objectTypes
          : [];
      parseObjectPlugin(
        JSON.stringify({
          manifestVersion: 1,
          id: syntheticPluginId(manifest),
          name: manifest.id,
          version: syntheticSemver(manifest.version),
          description: '',
          objectTypes,
          relationTypes: obj.relationTypes,
        }),
      );
    },
    (config) => {
      const obj = pluginRecord(config) ? config : {};
      const list = Array.isArray(obj.relationTypes) ? obj.relationTypes : [];
      return [`注册 ${list.length} 种关系类型`];
    },
  );

  registerDeclarative(
    TANO_DECLARATIVE_CAPABILITIES.appearance,
    '声明工作台外观主题、字体与文件图标主题',
    (config) => {
      const obj = assertObjectConfig(config, ['appearance']);
      parsePluginAppearance(obj.appearance);
    },
    () => ['注册主题配色、字体或文件图标主题'],
  );

  registerDeclarative(
    TANO_DECLARATIVE_CAPABILITIES.commands,
    '声明工作台命令面板与编辑器斜杠命令入口',
    (config, manifest) => {
      const obj = assertObjectConfig(config, ['commands', 'slashCommands']);
      parsePluginManifest({
        manifestVersion: 2,
        apiVersion: 1,
        id: syntheticPluginId(manifest),
        name: manifest.id,
        version: syntheticSemver(manifest.version),
        description: '',
        objectTypes: [],
        relationTypes: [],
        permissions: [],
        networkOrigins: [],
        nativeCommands: [],
        commands: obj.commands ?? [],
        ...(obj.slashCommands !== undefined ? { slashCommands: obj.slashCommands } : {}),
        views: [],
      });
    },
    (config) => {
      const obj = pluginRecord(config) ? config : {};
      const cmds = Array.isArray(obj.commands) ? obj.commands.length : 0;
      const slash = Array.isArray(obj.slashCommands) ? obj.slashCommands.length : 0;
      return [`注册 ${cmds} 个命令${slash ? `与 ${slash} 个斜杠命令` : ''}`];
    },
  );

  registerDeclarative(
    TANO_DECLARATIVE_CAPABILITIES.views,
    '声明多视图沙箱面板与标签页入口',
    (config, manifest) => {
      const obj = assertObjectConfig(config, ['views']);
      if (!Array.isArray(obj.views) || obj.views.length === 0) {
        throw new Error('views 必须是非空数组');
      }
      parsePluginManifest({
        manifestVersion: 2,
        apiVersion: 1,
        id: syntheticPluginId(manifest),
        name: manifest.id,
        version: syntheticSemver(manifest.version),
        description: '',
        objectTypes: [],
        relationTypes: [],
        permissions: ['ui'],
        networkOrigins: [],
        nativeCommands: [],
        commands: [],
        views: obj.views,
      });
    },
    (config) => {
      const obj = pluginRecord(config) ? config : {};
      const list = Array.isArray(obj.views) ? obj.views : [];
      return [`注册 ${list.length} 个沙箱视图`];
    },
  );

  registerDeclarative(
    TANO_DECLARATIVE_CAPABILITIES.codeBlockRenderers,
    '声明围栏代码块自定义沙箱渲染器',
    (config, manifest) => {
      const obj = assertObjectConfig(config, ['codeBlockRenderers']);
      const viewsConfig = manifest.requires?.find((req) => req.name === TANO_DECLARATIVE_CAPABILITIES.views)?.config;
      const views = pluginRecord(viewsConfig) && Array.isArray(viewsConfig.views) ? viewsConfig.views : [];
      parsePluginManifest({
        manifestVersion: 2,
        apiVersion: 1,
        id: syntheticPluginId(manifest),
        name: manifest.id,
        version: syntheticSemver(manifest.version),
        description: '',
        objectTypes: [],
        relationTypes: [],
        permissions: ['ui'],
        networkOrigins: [],
        nativeCommands: [],
        commands: [],
        views,
        codeBlockRenderers: obj.codeBlockRenderers,
      });
    },
    (config) => {
      const obj = pluginRecord(config) ? config : {};
      const list = Array.isArray(obj.codeBlockRenderers) ? obj.codeBlockRenderers : [];
      return [`注册 ${list.length} 个代码块渲染器`];
    },
  );

  registerDeclarative(
    TANO_DECLARATIVE_CAPABILITIES.fileHandlers,
    '声明附件预览器或复合后缀 Markdown 编辑器',
    (config, manifest) => {
      const obj = assertObjectConfig(config, ['fileHandlers']);
      const viewsConfig = manifest.requires?.find((req) => req.name === TANO_DECLARATIVE_CAPABILITIES.views)?.config;
      const views = pluginRecord(viewsConfig) && Array.isArray(viewsConfig.views) ? viewsConfig.views : [];
      const cmdsConfig = manifest.requires?.find((req) => req.name === TANO_DECLARATIVE_CAPABILITIES.commands)?.config;
      const commands = pluginRecord(cmdsConfig) && Array.isArray(cmdsConfig.commands) ? cmdsConfig.commands : [];
      parsePluginManifest({
        manifestVersion: 2,
        apiVersion: 1,
        id: syntheticPluginId(manifest),
        name: manifest.id,
        version: syntheticSemver(manifest.version),
        description: '',
        objectTypes: [],
        relationTypes: [],
        permissions: ['documents.read', 'attachments.read', 'ui'],
        networkOrigins: [],
        nativeCommands: [],
        commands,
        views,
        fileHandlers: obj.fileHandlers,
      });
    },
    (config) => {
      const obj = pluginRecord(config) ? config : {};
      const list = Array.isArray(obj.fileHandlers) ? obj.fileHandlers : [];
      return [`注册 ${list.length} 个文件打开器`];
    },
  );

  registerDeclarative(
    TANO_DECLARATIVE_CAPABILITIES.assistantExtensions,
    '声明助手工具、上下文提供者、技能与长期记忆提供者',
    (config, manifest) => {
      const obj = assertObjectConfig(config, ['toolGroups', 'tools', 'contextProviders', 'skills', 'memoryProvider']);
      if (
        !obj.toolGroups &&
        !obj.tools &&
        !obj.contextProviders &&
        !obj.skills &&
        !obj.memoryProvider
      ) {
        throw new Error('assistantExtensions 至少需要声明一项助手扩展');
      }
      parsePluginManifest({
        manifestVersion: 2,
        apiVersion: 1,
        id: syntheticPluginId(manifest),
        name: manifest.id,
        version: syntheticSemver(manifest.version),
        description: '',
        objectTypes: [],
        relationTypes: [],
        permissions: [],
        networkOrigins: [],
        nativeCommands: [],
        commands: [],
        views: [],
        ...(obj.toolGroups !== undefined ? { assistantToolGroups: obj.toolGroups } : {}),
        ...(obj.tools !== undefined ? { assistantTools: obj.tools } : {}),
        ...(obj.contextProviders !== undefined ? { assistantContextProviders: obj.contextProviders } : {}),
        ...(obj.skills !== undefined ? { assistantSkills: obj.skills } : {}),
        ...(obj.memoryProvider !== undefined ? { memoryProvider: obj.memoryProvider } : {}),
      });
    },
    () => ['向助手贡献工具、上下文提供者、技能或记忆提供者'],
  );

  registerDeclarative(
    TANO_DECLARATIVE_CAPABILITIES.settingsSchema,
    '声明模块配置表单项',
    (config, manifest) => {
      const obj = assertObjectConfig(config, ['fields']);
      parsePluginManifest({
        manifestVersion: 2,
        apiVersion: 1,
        id: syntheticPluginId(manifest),
        name: manifest.id,
        version: syntheticSemver(manifest.version),
        description: '',
        objectTypes: [],
        relationTypes: [],
        permissions: [],
        networkOrigins: [],
        nativeCommands: [],
        commands: [],
        views: [],
        settingsSchema: obj.fields,
      });
    },
    (config) => {
      const obj = pluginRecord(config) ? config : {};
      const list = Array.isArray(obj.fields) ? obj.fields : [];
      return [`声明 ${list.length} 个模块设置项`];
    },
  );
}
