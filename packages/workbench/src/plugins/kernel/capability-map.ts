// SPDX-License-Identifier: Apache-2.0
import {
  TANO_PERMISSION_TO_CAPABILITY,
  type PluginPermission,
  type TanoPermissionCapabilityName,
} from '@tano.page/protocol';

/** Base unprivileged runtime capability shared by all Plugin V2 sandbox modules. */
export const TANO_RUNTIME_CAPABILITY = 'tano.runtime' as const;

/**
 * Host-bound marker capability granting workspace-mutating host dispatches
 * (write-effect assistant tools and UI-tree actions). Withheld at kernel binding time
 * when a personal-scope module runs in a `personalCodePolicy: 'read-only'` workspace.
 */
export const TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY = 'tano.workspace.writeEffect' as const;

/** Capability name provided by each active Plugin V2 sandbox module for host-to-plugin dispatch. */
export function tanoPluginDispatchCapability(pluginId: string): string {
  return `tano.plugin.dispatch.${pluginId}`;
}

export type PluginRpcCapabilityName = TanoPermissionCapabilityName | typeof TANO_RUNTIME_CAPABILITY;

export type PluginRpcMethodEffect = 'read' | 'write' | 'interactive';

export interface PluginRpcCapabilityRoute {
  /** Legacy Plugin V2 RPC method name (e.g. 'documents.frontmatter.update'). */
  readonly rpcMethod: string;
  /** Target `@tano.page/kernel` capability name (e.g. 'tano.documents.write' or 'tano.runtime'). */
  readonly capability: PluginRpcCapabilityName;
  /** Valid kernel sandbox method name on that capability (`isSandboxMethod`). */
  readonly method: string;
  /** Equivalent legacy PluginPermission (undefined for unprivileged base `tano.runtime` methods). */
  readonly permission?: PluginPermission;
  /** Method effect category for kernel capability staging & interactive timeout budgets. */
  readonly effect: PluginRpcMethodEffect;
}

/**
 * Exact 1:1 mapping of every permission-gated Plugin V2 RPC method (formerly `permissions` in
 * `plugins/host.ts`) to its equivalent `@tano.page/kernel` `tano.*` capability.
 * No method may be omitted or widened relative to the legacy `permissions` table.
 */
export const TANO_PERMISSION_GATED_RPC_ROUTES: readonly PluginRpcCapabilityRoute[] = [
  // tano.ui
  { rpcMethod: 'views.setHeader', capability: 'tano.ui', method: 'setHeader', permission: 'ui', effect: 'write' },
  { rpcMethod: 'views.renderCustom', capability: 'tano.ui', method: 'renderCustom', permission: 'ui', effect: 'write' },

  // tano.attachments.read / write
  { rpcMethod: 'attachments.read', capability: 'tano.attachments.read', method: 'read', permission: 'attachments.read', effect: 'read' },
  { rpcMethod: 'attachments.write', capability: 'tano.attachments.write', method: 'write', permission: 'attachments.write', effect: 'write' },

  // tano.documents.read
  { rpcMethod: 'documents.list', capability: 'tano.documents.read', method: 'list', permission: 'documents.read', effect: 'read' },
  { rpcMethod: 'documents.read', capability: 'tano.documents.read', method: 'read', permission: 'documents.read', effect: 'read' },
  { rpcMethod: 'documents.open', capability: 'tano.documents.read', method: 'open', permission: 'documents.read', effect: 'read' },
  { rpcMethod: 'documents.query', capability: 'tano.documents.read', method: 'query', permission: 'documents.read', effect: 'read' },
  { rpcMethod: 'documents.search', capability: 'tano.documents.read', method: 'search', permission: 'documents.read', effect: 'read' },
  { rpcMethod: 'documents.frontmatter.read', capability: 'tano.documents.read', method: 'frontmatterRead', permission: 'documents.read', effect: 'read' },
  { rpcMethod: 'editor.active', capability: 'tano.documents.read', method: 'editorActive', permission: 'documents.read', effect: 'read' },
  { rpcMethod: 'editor.setDecorations', capability: 'tano.documents.read', method: 'editorSetDecorations', permission: 'documents.read', effect: 'read' },
  { rpcMethod: 'editor.clearDecorations', capability: 'tano.documents.read', method: 'editorClearDecorations', permission: 'documents.read', effect: 'read' },

  // tano.documents.write
  { rpcMethod: 'documents.write', capability: 'tano.documents.write', method: 'write', permission: 'documents.write', effect: 'write' },
  { rpcMethod: 'documents.create', capability: 'tano.documents.write', method: 'create', permission: 'documents.write', effect: 'write' },
  { rpcMethod: 'documents.edit', capability: 'tano.documents.write', method: 'edit', permission: 'documents.write', effect: 'write' },
  { rpcMethod: 'documents.frontmatter.update', capability: 'tano.documents.write', method: 'frontmatterUpdate', permission: 'documents.write', effect: 'write' },
  { rpcMethod: 'editor.insert', capability: 'tano.documents.write', method: 'editorInsert', permission: 'documents.write', effect: 'write' },
  { rpcMethod: 'editor.replaceSelection', capability: 'tano.documents.write', method: 'editorReplaceSelection', permission: 'documents.write', effect: 'write' },

  // tano.documents.move / trash
  { rpcMethod: 'documents.move', capability: 'tano.documents.move', method: 'move', permission: 'documents.move', effect: 'write' },
  { rpcMethod: 'documents.trash', capability: 'tano.documents.trash', method: 'trash', permission: 'documents.trash', effect: 'write' },

  // tano.objects.read / write
  { rpcMethod: 'objects.query', capability: 'tano.objects.read', method: 'query', permission: 'objects.read', effect: 'read' },
  { rpcMethod: 'objects.list', capability: 'tano.objects.read', method: 'list', permission: 'objects.read', effect: 'read' },
  { rpcMethod: 'objects.read', capability: 'tano.objects.read', method: 'read', permission: 'objects.read', effect: 'read' },
  { rpcMethod: 'objects.create', capability: 'tano.objects.write', method: 'create', permission: 'objects.write', effect: 'write' },
  { rpcMethod: 'objects.update', capability: 'tano.objects.write', method: 'update', permission: 'objects.write', effect: 'write' },

  // tano.relations.read / write
  { rpcMethod: 'relations.query', capability: 'tano.relations.read', method: 'query', permission: 'relations.read', effect: 'read' },
  { rpcMethod: 'relations.list', capability: 'tano.relations.read', method: 'list', permission: 'relations.read', effect: 'read' },
  { rpcMethod: 'relations.add', capability: 'tano.relations.write', method: 'add', permission: 'relations.write', effect: 'write' },
  { rpcMethod: 'relations.remove', capability: 'tano.relations.write', method: 'remove', permission: 'relations.write', effect: 'write' },

  // tano.storage
  { rpcMethod: 'storage.get', capability: 'tano.storage', method: 'get', permission: 'storage', effect: 'read' },
  { rpcMethod: 'storage.set', capability: 'tano.storage', method: 'set', permission: 'storage', effect: 'write' },
  { rpcMethod: 'storage.remove', capability: 'tano.storage', method: 'remove', permission: 'storage', effect: 'write' },
  { rpcMethod: 'storage.usage', capability: 'tano.storage', method: 'usage', permission: 'storage', effect: 'read' },

  // tano.network / connections / native / ai
  { rpcMethod: 'network.get', capability: 'tano.network', method: 'get', permission: 'network', effect: 'write' },
  { rpcMethod: 'connections.request', capability: 'tano.connections', method: 'request', permission: 'connections', effect: 'write' },
  { rpcMethod: 'native.invoke', capability: 'tano.native', method: 'invoke', permission: 'native', effect: 'write' },
  { rpcMethod: 'ai.complete', capability: 'tano.ai', method: 'complete', permission: 'ai.invoke', effect: 'interactive' },
  { rpcMethod: 'ai.structured', capability: 'tano.ai', method: 'structured', permission: 'ai.invoke', effect: 'interactive' },
] as const;

/**
 * Unprivileged base Plugin V2 runtime RPC methods available to every executable plugin through
 * `tano.runtime` (still subject to manifest declaration checks such as declared commands/views/settings).
 */
export const TANO_BASE_RUNTIME_RPC_ROUTES: readonly PluginRpcCapabilityRoute[] = [
  { rpcMethod: 'context', capability: TANO_RUNTIME_CAPABILITY, method: 'context', effect: 'read' },
  { rpcMethod: 'hostInfo', capability: TANO_RUNTIME_CAPABILITY, method: 'hostInfo', effect: 'read' },
  { rpcMethod: 'settings.get', capability: TANO_RUNTIME_CAPABILITY, method: 'settingsGet', effect: 'read' },
  { rpcMethod: 'settings.set', capability: TANO_RUNTIME_CAPABILITY, method: 'settingsSet', effect: 'write' },
  { rpcMethod: 'settings.subscribed', capability: TANO_RUNTIME_CAPABILITY, method: 'settingsSubscribed', effect: 'write' },
  { rpcMethod: 'commands.register', capability: TANO_RUNTIME_CAPABILITY, method: 'commandsRegister', effect: 'write' },
  { rpcMethod: 'assistant.registerTool', capability: TANO_RUNTIME_CAPABILITY, method: 'assistantRegisterTool', effect: 'write' },
  { rpcMethod: 'assistant.registerContextProvider', capability: TANO_RUNTIME_CAPABILITY, method: 'assistantRegisterContextProvider', effect: 'write' },
  { rpcMethod: 'views.registerUiTreeProvider', capability: TANO_RUNTIME_CAPABILITY, method: 'viewsRegisterUiTreeProvider', effect: 'write' },
  { rpcMethod: 'views.unregisterUiTreeProvider', capability: TANO_RUNTIME_CAPABILITY, method: 'viewsUnregisterUiTreeProvider', effect: 'write' },
  { rpcMethod: 'services.register', capability: TANO_RUNTIME_CAPABILITY, method: 'servicesRegister', effect: 'write' },
  { rpcMethod: 'services.available', capability: TANO_RUNTIME_CAPABILITY, method: 'servicesAvailable', effect: 'read' },
  { rpcMethod: 'services.call', capability: TANO_RUNTIME_CAPABILITY, method: 'servicesCall', effect: 'interactive' },
  { rpcMethod: 'views.render', capability: TANO_RUNTIME_CAPABILITY, method: 'viewsRender', effect: 'write' },
  { rpcMethod: 'views.open', capability: TANO_RUNTIME_CAPABILITY, method: 'viewsOpen', effect: 'write' },
  { rpcMethod: 'ui.setStatusBar', capability: TANO_RUNTIME_CAPABILITY, method: 'uiSetStatusBar', effect: 'write' },
  { rpcMethod: 'ui.removeStatusBar', capability: TANO_RUNTIME_CAPABILITY, method: 'uiRemoveStatusBar', effect: 'write' },
  { rpcMethod: 'ui.toast', capability: TANO_RUNTIME_CAPABILITY, method: 'uiToast', effect: 'write' },
  { rpcMethod: 'ui.pick', capability: TANO_RUNTIME_CAPABILITY, method: 'uiPick', effect: 'interactive' },
  { rpcMethod: 'ui.prompt', capability: TANO_RUNTIME_CAPABILITY, method: 'uiPrompt', effect: 'interactive' },
  { rpcMethod: 'ui.confirm', capability: TANO_RUNTIME_CAPABILITY, method: 'uiConfirm', effect: 'interactive' },
  { rpcMethod: 'assets.list', capability: TANO_RUNTIME_CAPABILITY, method: 'assetsList', effect: 'read' },
  { rpcMethod: 'assets.read', capability: TANO_RUNTIME_CAPABILITY, method: 'assetsRead', effect: 'read' },
  { rpcMethod: 'notify', capability: TANO_RUNTIME_CAPABILITY, method: 'notify', effect: 'write' },
] as const;

export const ALL_TANO_PLUGIN_RPC_ROUTES: readonly PluginRpcCapabilityRoute[] = [
  ...TANO_PERMISSION_GATED_RPC_ROUTES,
  ...TANO_BASE_RUNTIME_RPC_ROUTES,
];

/** Write capabilities denied to personal-scope (`origin: 'user'`) modules when `personalCodePolicy === 'read-only'`. */
export const TANO_WORKSPACE_WRITE_CAPABILITIES: ReadonlySet<TanoPermissionCapabilityName> = new Set([
  TANO_PERMISSION_TO_CAPABILITY['attachments.write'],
  TANO_PERMISSION_TO_CAPABILITY['documents.write'],
  TANO_PERMISSION_TO_CAPABILITY['documents.move'],
  TANO_PERMISSION_TO_CAPABILITY['documents.trash'],
  TANO_PERMISSION_TO_CAPABILITY['objects.write'],
  TANO_PERMISSION_TO_CAPABILITY['relations.write'],
]);

/** Full capability set withheld at kernel binding time under `personalCodePolicy: 'read-only'`. */
export const TANO_READ_ONLY_DENIED_CAPABILITIES: ReadonlySet<string> = new Set<string>([
  ...TANO_WORKSPACE_WRITE_CAPABILITIES,
  TANO_WORKSPACE_WRITE_EFFECT_CAPABILITY,
]);

const ROUTE_BY_RPC_METHOD = new Map<string, PluginRpcCapabilityRoute>(
  ALL_TANO_PLUGIN_RPC_ROUTES.map((route) => [route.rpcMethod, route]),
);

const ROUTES_BY_CAPABILITY = new Map<PluginRpcCapabilityName, PluginRpcCapabilityRoute[]>();
for (const route of ALL_TANO_PLUGIN_RPC_ROUTES) {
  const list = ROUTES_BY_CAPABILITY.get(route.capability) ?? [];
  list.push(route);
  ROUTES_BY_CAPABILITY.set(route.capability, list);
}

export function resolvePluginRpcCapability(rpcMethod: string): PluginRpcCapabilityRoute | undefined {
  return ROUTE_BY_RPC_METHOD.get(rpcMethod);
}

export function routesForCapability(capability: PluginRpcCapabilityName): readonly PluginRpcCapabilityRoute[] {
  return ROUTES_BY_CAPABILITY.get(capability) ?? [];
}

export function capabilityMethodEffects(capability: PluginRpcCapabilityName): {
  reads: string[];
  writes: string[];
  interactive: string[];
} {
  const routes = routesForCapability(capability);
  const reads: string[] = [];
  const writes: string[] = [];
  const interactive: string[] = [];
  for (const route of routes) {
    if (route.effect === 'read') reads.push(route.method);
    else if (route.effect === 'interactive') {
      writes.push(route.method);
      interactive.push(route.method);
    } else {
      writes.push(route.method);
    }
  }
  return { reads, writes, interactive };
}
