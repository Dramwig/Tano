// SPDX-License-Identifier: Apache-2.0
import {
  parsePluginPathScopes,
  type ExecutablePluginManifest,
  type PluginManifest,
  type PluginPermission,
} from '../plugins/extensions';

export type TanoCapabilityEffect = 'read' | 'write' | 'external' | 'interactive';

export const TANO_PERMISSION_TO_CAPABILITY = {
  'documents.read': 'tano.documents.read',
  'documents.write': 'tano.documents.write',
  'documents.move': 'tano.documents.move',
  'documents.trash': 'tano.documents.trash',
  'attachments.read': 'tano.attachments.read',
  'attachments.write': 'tano.attachments.write',
  'objects.read': 'tano.objects.read',
  'objects.write': 'tano.objects.write',
  'relations.read': 'tano.relations.read',
  'relations.write': 'tano.relations.write',
  storage: 'tano.storage',
  network: 'tano.network',
  connections: 'tano.connections',
  native: 'tano.native',
  ui: 'tano.ui',
  'ai.invoke': 'tano.ai',
} as const satisfies Record<PluginPermission, string>;

export type TanoPermissionCapabilityName = (typeof TANO_PERMISSION_TO_CAPABILITY)[PluginPermission];

export const EDITOR_INPUT_RULES_CAPABILITY = 'editor.input-rules' as const;

export const TANO_EXTRA_RUNTIME_CAPABILITIES = {
  automations: 'tano.automations',
} as const;

export const TANO_DECLARATIVE_CAPABILITIES = {
  objectTypes: 'tano.schema.object-types',
  relationTypes: 'tano.schema.relation-types',
  appearance: 'tano.appearance.theme',
  commands: 'tano.workbench.commands',
  views: 'tano.workbench.views',
  codeBlockRenderers: 'tano.editor.code-block-renderers',
  fileHandlers: 'tano.workbench.file-handlers',
  assistantExtensions: 'tano.assistant.extensions',
  settingsSchema: 'tano.settings.schema',
} as const;

export type TanoDeclarativeCapabilityName =
  (typeof TANO_DECLARATIVE_CAPABILITIES)[keyof typeof TANO_DECLARATIVE_CAPABILITIES];

export type TanoSdkCapabilityName =
  | TanoPermissionCapabilityName
  | (typeof TANO_EXTRA_RUNTIME_CAPABILITIES)[keyof typeof TANO_EXTRA_RUNTIME_CAPABILITIES]
  | TanoDeclarativeCapabilityName;

export interface TanoSdkCapabilityDescriptor {
  capability: TanoPermissionCapabilityName | (typeof TANO_EXTRA_RUNTIME_CAPABILITIES)['automations'];
  permission?: PluginPermission;
  effect: TanoCapabilityEffect;
  supportsPathScopes: boolean;
  label: string;
  description: string;
}

export const TANO_SDK_CAPABILITY_DESCRIPTORS: readonly TanoSdkCapabilityDescriptor[] = [
  {
    capability: 'tano.documents.read',
    permission: 'documents.read',
    effect: 'read',
    supportsPathScopes: true,
    label: '读取文档',
    description: '读取工作区 Markdown 文档列表、正文与属性',
  },
  {
    capability: 'tano.documents.write',
    permission: 'documents.write',
    effect: 'write',
    supportsPathScopes: true,
    label: '写入文档',
    description: '创建或修改工作区 Markdown 文档及 frontmatter 属性',
  },
  {
    capability: 'tano.documents.move',
    permission: 'documents.move',
    effect: 'write',
    supportsPathScopes: true,
    label: '移动文档',
    description: '重命名或移动工作区中的文档路径',
  },
  {
    capability: 'tano.documents.trash',
    permission: 'documents.trash',
    effect: 'write',
    supportsPathScopes: true,
    label: '删除文档',
    description: '将工作区文档移入回收站',
  },
  {
    capability: 'tano.attachments.read',
    permission: 'attachments.read',
    effect: 'read',
    supportsPathScopes: true,
    label: '读取附件',
    description: '读取工作区中的图片、PDF 等附件文件',
  },
  {
    capability: 'tano.attachments.write',
    permission: 'attachments.write',
    effect: 'write',
    supportsPathScopes: true,
    label: '写入附件',
    description: '向工作区写入允许扩展名的附件文件',
  },
  {
    capability: 'tano.objects.read',
    permission: 'objects.read',
    effect: 'read',
    supportsPathScopes: false,
    label: '读取对象',
    description: '查询工作区结构化对象记录',
  },
  {
    capability: 'tano.objects.write',
    permission: 'objects.write',
    effect: 'write',
    supportsPathScopes: false,
    label: '写入对象',
    description: '创建、更新或删除工作区对象记录',
  },
  {
    capability: 'tano.relations.read',
    permission: 'relations.read',
    effect: 'read',
    supportsPathScopes: false,
    label: '读取关系',
    description: '查询对象与文档之间的关联关系',
  },
  {
    capability: 'tano.relations.write',
    permission: 'relations.write',
    effect: 'write',
    supportsPathScopes: false,
    label: '写入关系',
    description: '创建或删除对象与文档之间的关联关系',
  },
  {
    capability: 'tano.storage',
    permission: 'storage',
    effect: 'write',
    supportsPathScopes: false,
    label: '私有存储',
    description: '读写归属本模块的隔离键值存储',
  },
  {
    capability: 'tano.network',
    permission: 'network',
    effect: 'external',
    supportsPathScopes: false,
    label: '网络请求',
    description: '向声明的 HTTPS 域名发起受控网络请求',
  },
  {
    capability: 'tano.connections',
    permission: 'connections',
    effect: 'external',
    supportsPathScopes: false,
    label: '外部连接',
    description: '通过宿主托管凭据调用已授权的外部服务连接',
  },
  {
    capability: 'tano.native',
    permission: 'native',
    effect: 'external',
    supportsPathScopes: false,
    label: '本机命令',
    description: '在桌面端调用显式声明的本机受控命令',
  },
  {
    capability: 'tano.ui',
    permission: 'ui',
    effect: 'interactive',
    supportsPathScopes: false,
    label: '界面交互',
    description: '渲染沙箱视图、状态栏项、编辑器装饰与交互弹窗',
  },
  {
    capability: 'tano.ai',
    permission: 'ai.invoke',
    effect: 'external',
    supportsPathScopes: false,
    label: '模型调用',
    description: '通过工作台模型网关执行文本或结构化补全',
  },
  {
    capability: 'tano.automations',
    effect: 'external',
    supportsPathScopes: false,
    label: '云端自动化',
    description: '声明需单独授权的服务端自动化入口',
  },
] as const;

const CAPABILITY_TO_PERMISSION = new Map<string, PluginPermission>(
  (Object.entries(TANO_PERMISSION_TO_CAPABILITY) as [PluginPermission, TanoPermissionCapabilityName][]).map(
    ([permission, capability]) => [capability, permission],
  ),
);

const DESCRIPTOR_BY_CAPABILITY = new Map<string, TanoSdkCapabilityDescriptor>(
  TANO_SDK_CAPABILITY_DESCRIPTORS.map((descriptor) => [descriptor.capability, descriptor]),
);

/** Structural match for `@tano.page/kernel` CapabilityRequirement without coupling protocol to kernel. */
export interface KernelCapabilityRequirement {
  name: string;
  optional?: boolean;
  config?: unknown;
}

export interface MappedKernelManifestSeed {
  id: string;
  version: string;
  abi: 1;
  origin: 'user' | 'workspace' | 'community';
  domain: 'sandboxed';
  requires: KernelCapabilityRequirement[];
  provides: string[];
}

export function pluginPermissionToKernelCapability(permission: PluginPermission): TanoPermissionCapabilityName {
  return TANO_PERMISSION_TO_CAPABILITY[permission];
}

export function kernelCapabilityToPluginPermission(capability: string): PluginPermission | null {
  return CAPABILITY_TO_PERMISSION.get(capability) ?? null;
}

export function tanoServiceCapabilityName(moduleId: string, serviceName: string): string {
  return `tano.service.${moduleId}.${serviceName}`;
}

export function getTanoSdkCapabilityDescriptor(capability: string): TanoSdkCapabilityDescriptor | undefined {
  return DESCRIPTOR_BY_CAPABILITY.get(capability);
}

function isExecutableManifest(manifest: PluginManifest): manifest is ExecutablePluginManifest {
  return manifest.manifestVersion === 2;
}

export function pluginManifestToKernelRequirements(
  manifest: PluginManifest,
  options?: { pathScopes?: readonly string[] },
): { requires: KernelCapabilityRequirement[]; provides: string[] } {
  const pathScopes = options?.pathScopes ? parsePluginPathScopes(options.pathScopes) : undefined;
  const requires: KernelCapabilityRequirement[] = [];
  const provides: string[] = [];

  // 1. Declarative schema & appearance metadata (V1 & V2)
  if (manifest.objectTypes.length > 0) {
    requires.push({
      name: TANO_DECLARATIVE_CAPABILITIES.objectTypes,
      config: { objectTypes: manifest.objectTypes },
    });
  }
  if (manifest.relationTypes.length > 0) {
    requires.push({
      name: TANO_DECLARATIVE_CAPABILITIES.relationTypes,
      config: { relationTypes: manifest.relationTypes },
    });
  }
  if (manifest.appearance) {
    requires.push({
      name: TANO_DECLARATIVE_CAPABILITIES.appearance,
      config: { appearance: manifest.appearance },
    });
  }

  if (!isExecutableManifest(manifest)) {
    return { requires, provides };
  }

  // 2. Runtime SDK permissions -> tano.* capabilities (preserving pathScopes, origins, native commands)
  for (const permission of manifest.permissions) {
    const capability = pluginPermissionToKernelCapability(permission);
    const descriptor = DESCRIPTOR_BY_CAPABILITY.get(capability);
    let config: Record<string, unknown> | undefined;

    if (descriptor?.supportsPathScopes && pathScopes?.length) {
      config = { pathScopes: [...pathScopes] };
    } else if (permission === 'network' && manifest.networkOrigins.length > 0) {
      config = { origins: [...manifest.networkOrigins] };
    } else if (permission === 'connections' && manifest.networkOrigins.length > 0) {
      config = { origins: [...manifest.networkOrigins] };
    } else if (permission === 'native' && manifest.nativeCommands.length > 0) {
      config = { commands: [...manifest.nativeCommands] };
    }

    requires.push(config ? { name: capability, config } : { name: capability });
  }

  // 3. Declarative workbench / editor / assistant / settings contributions
  if (manifest.commands.length > 0 || manifest.slashCommands?.length) {
    requires.push({
      name: TANO_DECLARATIVE_CAPABILITIES.commands,
      config: {
        commands: manifest.commands,
        ...(manifest.slashCommands?.length ? { slashCommands: manifest.slashCommands } : {}),
      },
    });
  }
  if (manifest.views.length > 0) {
    requires.push({
      name: TANO_DECLARATIVE_CAPABILITIES.views,
      config: { views: manifest.views },
    });
  }
  if (manifest.codeBlockRenderers?.length) {
    requires.push({
      name: TANO_DECLARATIVE_CAPABILITIES.codeBlockRenderers,
      config: { codeBlockRenderers: manifest.codeBlockRenderers },
    });
  }
  if (manifest.fileHandlers?.length) {
    requires.push({
      name: TANO_DECLARATIVE_CAPABILITIES.fileHandlers,
      config: { fileHandlers: manifest.fileHandlers },
    });
  }
  if (
    manifest.assistantToolGroups?.length ||
    manifest.assistantTools?.length ||
    manifest.assistantContextProviders?.length ||
    manifest.assistantSkills?.length ||
    manifest.memoryProvider
  ) {
    requires.push({
      name: TANO_DECLARATIVE_CAPABILITIES.assistantExtensions,
      config: {
        ...(manifest.assistantToolGroups?.length ? { toolGroups: manifest.assistantToolGroups } : {}),
        ...(manifest.assistantTools?.length ? { tools: manifest.assistantTools } : {}),
        ...(manifest.assistantContextProviders?.length
          ? { contextProviders: manifest.assistantContextProviders }
          : {}),
        ...(manifest.assistantSkills?.length ? { skills: manifest.assistantSkills } : {}),
        ...(manifest.memoryProvider ? { memoryProvider: manifest.memoryProvider } : {}),
      },
    });
  }
  if (manifest.settingsSchema?.length) {
    requires.push({
      name: TANO_DECLARATIVE_CAPABILITIES.settingsSchema,
      config: { fields: manifest.settingsSchema },
    });
  }
  if (manifest.inputRules?.length) {
    requires.push({
      name: EDITOR_INPUT_RULES_CAPABILITY,
      optional: true,
      config: { rules: manifest.inputRules },
    });
  }

  // 4. Server automations (cloud capability)
  if (manifest.automations?.length) {
    requires.push({
      name: TANO_EXTRA_RUNTIME_CAPABILITIES.automations,
      config: { automations: manifest.automations },
    });
  }

  // 5. Cross-module services
  for (const dep of manifest.usesServices ?? []) {
    requires.push({
      name: tanoServiceCapabilityName(dep.pluginId, dep.service),
      ...(dep.optional ? { optional: true } : {}),
    });
  }
  for (const service of manifest.services ?? []) {
    provides.push(tanoServiceCapabilityName(manifest.id, service.name));
  }

  return { requires, provides };
}

export function pluginManifestToKernelManifest(
  manifest: PluginManifest,
  options?: { origin?: 'user' | 'workspace' | 'community'; pathScopes?: readonly string[] },
): MappedKernelManifestSeed {
  const { requires, provides } = pluginManifestToKernelRequirements(manifest, {
    pathScopes: options?.pathScopes,
  });
  return {
    id: manifest.id,
    version: manifest.version,
    abi: 1,
    origin: options?.origin ?? 'user',
    domain: 'sandboxed',
    requires,
    provides,
  };
}

export function summarizeTanoCapabilities(requires: readonly KernelCapabilityRequirement[]): string[] {
  const summaries: string[] = [];
  for (const req of requires) {
    const desc = DESCRIPTOR_BY_CAPABILITY.get(req.name);
    const cfg = req.config && typeof req.config === 'object' ? (req.config as Record<string, unknown>) : undefined;
    if (desc) {
      if (Array.isArray(cfg?.pathScopes) && cfg.pathScopes.length > 0) {
        summaries.push(`${desc.label}（限定目录：${(cfg.pathScopes as string[]).join('、')}）`);
      } else if (Array.isArray(cfg?.origins) && cfg.origins.length > 0) {
        summaries.push(`${desc.label}（允许域名：${(cfg.origins as string[]).join('、')}）`);
      } else if (Array.isArray(cfg?.commands) && cfg.commands.length > 0) {
        summaries.push(`${desc.label}（命令：${(cfg.commands as string[]).join('、')}）`);
      } else if (Array.isArray(cfg?.automations) && cfg.automations.length > 0) {
        summaries.push(`${desc.label}（${cfg.automations.length} 个入口）`);
      } else {
        summaries.push(`${desc.label}：${desc.description}`);
      }
      continue;
    }
    switch (req.name) {
      case TANO_DECLARATIVE_CAPABILITIES.objectTypes: {
        const count = Array.isArray(cfg?.objectTypes) ? cfg.objectTypes.length : 0;
        summaries.push(`注册 ${count} 种对象类型`);
        break;
      }
      case TANO_DECLARATIVE_CAPABILITIES.relationTypes: {
        const count = Array.isArray(cfg?.relationTypes) ? cfg.relationTypes.length : 0;
        summaries.push(`注册 ${count} 种关系类型`);
        break;
      }
      case TANO_DECLARATIVE_CAPABILITIES.appearance:
        summaries.push('注册主题配色、字体或文件图标主题');
        break;
      case TANO_DECLARATIVE_CAPABILITIES.commands: {
        const cmdCount = Array.isArray(cfg?.commands) ? cfg.commands.length : 0;
        const slashCount = Array.isArray(cfg?.slashCommands) ? cfg.slashCommands.length : 0;
        summaries.push(`注册 ${cmdCount} 个命令${slashCount ? `与 ${slashCount} 个斜杠命令` : ''}`);
        break;
      }
      case TANO_DECLARATIVE_CAPABILITIES.views: {
        const count = Array.isArray(cfg?.views) ? cfg.views.length : 0;
        summaries.push(`注册 ${count} 个沙箱视图`);
        break;
      }
      case TANO_DECLARATIVE_CAPABILITIES.codeBlockRenderers: {
        const count = Array.isArray(cfg?.codeBlockRenderers) ? cfg.codeBlockRenderers.length : 0;
        summaries.push(`注册 ${count} 个代码块渲染器`);
        break;
      }
      case TANO_DECLARATIVE_CAPABILITIES.fileHandlers: {
        const count = Array.isArray(cfg?.fileHandlers) ? cfg.fileHandlers.length : 0;
        summaries.push(`注册 ${count} 个文件打开器`);
        break;
      }
      case TANO_DECLARATIVE_CAPABILITIES.assistantExtensions:
        summaries.push('向助手贡献工具、上下文提供者、技能或记忆提供者');
        break;
      case TANO_DECLARATIVE_CAPABILITIES.settingsSchema:
        summaries.push('声明模块设置表单项');
        break;
      case EDITOR_INPUT_RULES_CAPABILITY: {
        const count = Array.isArray(cfg?.rules) ? cfg.rules.length : 0;
        summaries.push(`注册 ${count} 条编辑器输入规则（纯声明式数据）`);
        break;
      }
      default:
        if (req.name.startsWith('tano.service.')) {
          summaries.push(`调用模块服务 ${req.name.slice('tano.service.'.length)}${req.optional ? '（可选）' : ''}`);
        } else {
          summaries.push(`声明能力 ${req.name}`);
        }
        break;
    }
  }
  return summaries;
}
