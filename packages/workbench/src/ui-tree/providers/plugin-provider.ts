// SPDX-License-Identifier: Apache-2.0
import type { PluginViewNode } from '@tano/protocol';
import { UiTreeError, type UiActionDescriptor, type UiTreeNode } from '@tano/protocol/ui-tree';
import type { UiTreeSubtreeProvider } from '../registry';

export interface PluginViewSnapshotForUiTree {
  pluginId: string;
  viewId: string;
  instanceId: string;
  status: string;
  tree?: PluginViewNode;
  hasUiTreeProvider?: boolean;
}

export interface PluginUiTreeProviderDeps {
  getPluginView(tabId: string): PluginViewSnapshotForUiTree | undefined;
  triggerPluginAction(
    pluginId: string,
    instanceId: string,
    viewId: string,
    action: string,
    values?: Record<string, string>,
  ): Promise<void> | void;
  queryCustomUiTree?(pluginId: string, viewId: string): Promise<unknown[]>;
  executeCustomUiTreeAction?(
    pluginId: string,
    viewId: string,
    localNodeId: string,
    action: string,
    args: Record<string, unknown>,
  ): Promise<{ message?: string } | void>;
}

const MAX_PLUGIN_NODES = 100;
const PLUGIN_NODE_PREFIX = ':pv:';
const CUSTOM_PLUGIN_NODE_PREFIX = ':cpv:';
const VALID_ACTION_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Sanitizes custom AUTP nodes returned by an untrusted v2 plugin Worker:
 * - Forces namespaced IDs (`<mountNodeId>:cpv:<safeId>`)
 * - Forces `untrustedSource = pluginId`
 * - Elevates any non-`read` action risk to at least `confirm` so plugins cannot
 *   silently bypass human review.
 */
function sanitizeCustomPluginNodes(
  rawNodes: unknown[],
  options: {
    mountNodeId: string;
    pluginId: string;
    viewId: string;
    counter: { value: number };
    customLookup: Map<string, { pluginId: string; viewId: string; localNodeId: string }>;
  },
  depth = 0,
): UiTreeNode[] {
  if (depth > 6) return [];
  const result: UiTreeNode[] = [];
  for (const item of rawNodes) {
    if (options.counter.value >= MAX_PLUGIN_NODES) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawId = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `node-${options.counter.value + 1}`;
    const rawKind = typeof rec.kind === 'string' && rec.kind.trim() ? rec.kind.trim() : 'item';
    const idx = ++options.counter.value;
    const safeLocal = rawId.replace(/[^a-zA-Z0-9._:/-]/g, '_').slice(0, 60);
    const namespacedId = `${options.mountNodeId}${CUSTOM_PLUGIN_NODE_PREFIX}${idx}_${safeLocal}`;
    options.customLookup.set(namespacedId, {
      pluginId: options.pluginId,
      viewId: options.viewId,
      localNodeId: rawId,
    });

    let safeState: Record<string, string | number | boolean | null> | undefined;
    if (rec.state && typeof rec.state === 'object' && !Array.isArray(rec.state)) {
      const entries = Object.entries(rec.state as Record<string, unknown>)
        .slice(0, 12)
        .filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v))
        .map(([k, v]) => [k.slice(0, 40), typeof v === 'string' ? v.slice(0, 120) : v] as const);
      if (entries.length) safeState = Object.fromEntries(entries) as Record<string, string | number | boolean | null>;
    }

    let safeActions: UiActionDescriptor[] | undefined;
    if (Array.isArray(rec.actions)) {
      const parsed: UiActionDescriptor[] = [];
      for (const act of rec.actions.slice(0, 10)) {
        if (!act || typeof act !== 'object' || Array.isArray(act)) continue;
        const a = act as Record<string, unknown>;
        if (typeof a.name !== 'string' || !VALID_ACTION_NAME_RE.test(a.name)) continue;
        const rawRisk = a.risk;
        const enforcedRisk =
          rawRisk === 'read' ? 'read' : rawRisk === 'destructive' ? 'destructive' : 'confirm';
        parsed.push({
          name: a.name,
          description:
            typeof a.description === 'string' && a.description.trim()
              ? a.description.trim().slice(0, 200)
              : `插件「${options.pluginId}」动作 ${a.name}`,
          risk: enforcedRisk,
          ...(a.paramsSchema && typeof a.paramsSchema === 'object' && !Array.isArray(a.paramsSchema)
            ? { paramsSchema: a.paramsSchema as Record<string, unknown> }
            : {}),
        });
      }
      if (parsed.length) safeActions = parsed;
    }

    const children = Array.isArray(rec.children)
      ? sanitizeCustomPluginNodes(rec.children, options, depth + 1)
      : [];

    result.push({
      id: namespacedId,
      kind: rawKind.includes(':') ? rawKind : `plugin:${rawKind}`,
      ...(typeof rec.label === 'string' && rec.label ? { label: rec.label.slice(0, 120) } : {}),
      ...(safeState ? { state: safeState } : {}),
      ...(safeActions ? { actions: safeActions } : {}),
      ...(children.length ? { children } : {}),
      untrustedSource: options.pluginId,
    });
  }
  return result;
}

/**
 * Projects a v2 plugin's declarative `PluginViewNode` tree into sandboxed AUTP
 * nodes (tagged with `untrustedSource: pluginId`). Button nodes automatically
 * expose a `trigger_action` action guarded with `risk: 'confirm'`.
 */
export function projectPluginViewNodeToAutp(
  node: PluginViewNode,
  options: {
    mountNodeId: string;
    pluginId: string;
    counter: { value: number };
    actionByNodeId: Map<string, { pluginId: string; instanceId: string; viewId: string; action: string }>;
    instanceId: string;
    viewId: string;
  },
): UiTreeNode | null {
  if (options.counter.value >= MAX_PLUGIN_NODES) return null;
  const idx = ++options.counter.value;
  const id = `${options.mountNodeId}${PLUGIN_NODE_PREFIX}${idx}`;

  if (node.type === 'stack') {
    const children: UiTreeNode[] = [];
    for (const child of node.children) {
      const projected = projectPluginViewNodeToAutp(child, options);
      if (projected) children.push(projected);
    }
    return {
      id,
      kind: 'plugin:stack',
      untrustedSource: options.pluginId,
      ...(children.length ? { children } : {}),
    };
  }

  if (node.type === 'button') {
    options.actionByNodeId.set(id, {
      pluginId: options.pluginId,
      instanceId: options.instanceId,
      viewId: options.viewId,
      action: node.action,
    });
    return {
      id,
      kind: 'plugin:button',
      label: node.label,
      state: { pluginAction: node.action },
      untrustedSource: options.pluginId,
      actions: [
        {
          name: 'trigger_action',
          description: `触发插件「${options.pluginId}」按钮动作「${node.label}」(${node.action})`,
          risk: 'confirm',
          paramsSchema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              values: { type: 'object' },
            },
          },
        },
      ],
    };
  }

  if (node.type === 'input') {
    return {
      id,
      kind: 'plugin:input',
      label: node.label,
      state: { key: node.key, value: node.value },
      untrustedSource: options.pluginId,
    };
  }

  if (node.type === 'table') {
    return {
      id,
      kind: 'plugin:table',
      label: node.columns.slice(0, 4).join(' | '),
      state: { columns: node.columns.length, rows: node.rows.length },
      untrustedSource: options.pluginId,
    };
  }

  return {
    id,
    kind: `plugin:${node.type}`,
    label: node.text,
    untrustedSource: options.pluginId,
  };
}

/**
 * Layer 3 plugin extensibility bridge:
 * 1) If a v2 plugin explicitly registered `views.registerUiTreeProvider`, queries
 *    the isolated Worker and sanitizes its custom AUTP subtree.
 * 2) Otherwise automatically projects the plugin's declarative `PluginViewNode` tree.
 */
export function createPluginViewUiProvider(
  deps: PluginUiTreeProviderDeps,
): UiTreeSubtreeProvider {
  const actionByNodeId = new Map<
    string,
    { pluginId: string; instanceId: string; viewId: string; action: string }
  >();
  const customNodeLookup = new Map<
    string,
    { pluginId: string; viewId: string; localNodeId: string }
  >();

  return {
    id: 'core:plugin-views',
    matchNode: (node) => node.kind === 'plugin_tab',
    ownsNode: (nodeId) =>
      nodeId.includes(PLUGIN_NODE_PREFIX) || nodeId.includes(CUSTOM_PLUGIN_NODE_PREFIX),
    async provideChildren(mountNodeId) {
      const rawTabId = mountNodeId.startsWith('tab:') ? mountNodeId.slice('tab:'.length) : mountNodeId;
      const snapshot = deps.getPluginView(rawTabId);
      if (!snapshot) return [];

      if (snapshot.hasUiTreeProvider && deps.queryCustomUiTree) {
        const customRaw = await deps.queryCustomUiTree(snapshot.pluginId, snapshot.viewId);
        return sanitizeCustomPluginNodes(customRaw, {
          mountNodeId,
          pluginId: snapshot.pluginId,
          viewId: snapshot.viewId,
          counter: { value: 0 },
          customLookup: customNodeLookup,
        });
      }

      if (!snapshot.tree) {
        return [
          {
            id: `${mountNodeId}${PLUGIN_NODE_PREFIX}status`,
            kind: 'status',
            label: `插件视图（${snapshot.status}）`,
            state: { pluginId: snapshot.pluginId, viewId: snapshot.viewId, status: snapshot.status },
            untrustedSource: snapshot.pluginId,
          },
        ];
      }
      const projected = projectPluginViewNodeToAutp(snapshot.tree, {
        mountNodeId,
        pluginId: snapshot.pluginId,
        instanceId: snapshot.instanceId,
        viewId: snapshot.viewId,
        counter: { value: 0 },
        actionByNodeId,
      });
      return projected ? [projected] : [];
    },
    async executeAction(nodeId, action, args) {
      if (nodeId.includes(CUSTOM_PLUGIN_NODE_PREFIX)) {
        const custom = customNodeLookup.get(nodeId);
        if (!custom || !deps.executeCustomUiTreeAction) {
          throw new UiTreeError('node_not_found', `未找到自定义插件 UI 树节点：${nodeId}，请先重新 ui.inspect`);
        }
        const res = await deps.executeCustomUiTreeAction(
          custom.pluginId,
          custom.viewId,
          custom.localNodeId,
          action,
          args,
        );
        return { message: res?.message || `已执行插件「${custom.pluginId}」自定义 UI 动作 ${action}` };
      }

      if (action !== 'trigger_action') {
        throw new UiTreeError('action_not_supported', `插件节点 ${nodeId} 不支持动作 ${action}`);
      }
      const target = actionByNodeId.get(nodeId);
      if (!target) {
        throw new UiTreeError('node_not_found', `未找到插件动作节点：${nodeId}，请先重新 ui.inspect`);
      }
      const values =
        args.values && typeof args.values === 'object' && !Array.isArray(args.values)
          ? Object.fromEntries(
              Object.entries(args.values as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]),
            )
          : {};
      await deps.triggerPluginAction(
        target.pluginId,
        target.instanceId,
        target.viewId,
        target.action,
        values,
      );
      return { message: `已触发插件「${target.pluginId}」动作 ${target.action}` };
    },
  };
}
