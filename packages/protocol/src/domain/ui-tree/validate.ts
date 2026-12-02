// SPDX-License-Identifier: MIT
import {
  type UiAccessLevel,
  type UiActionDescriptor,
  type UiActionRisk,
  type UiTreeDiff,
  UiTreeError,
  type UiTreeNode,
} from './types';

export const UI_TREE_LIMITS = {
  maxDepth: 8,
  defaultDepth: 4,
  maxNodes: 500,
  maxQueryLimit: 100,
  defaultQueryLimit: 20,
} as const;

const VALID_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,160}$/;
const VALID_ACTION_RE = /^[a-z][a-z0-9_]{0,63}$/;

export interface IndexedUiTree {
  root: UiTreeNode;
  byId: Map<string, UiTreeNode>;
  byRef: Map<string, UiTreeNode>;
  parentById: Map<string, string>;
  truncated: boolean;
}

/**
 * Validates, depth-prunes, assigns sequential ephemeral refs (`n1`, `n2`, ...),
 * and indexes a UiTreeNode hierarchy. Rejects cycles and malformed IDs.
 */
export function indexAndPruneUiTree(
  rawRoot: UiTreeNode,
  options: { maxDepth?: number; maxNodes?: number } = {},
): IndexedUiTree {
  const maxDepth = Math.max(0, Math.min(options.maxDepth ?? UI_TREE_LIMITS.defaultDepth, UI_TREE_LIMITS.maxDepth));
  const maxNodes = Math.max(1, Math.min(options.maxNodes ?? UI_TREE_LIMITS.maxNodes, UI_TREE_LIMITS.maxNodes));

  const byId = new Map<string, UiTreeNode>();
  const byRef = new Map<string, UiTreeNode>();
  const parentById = new Map<string, string>();
  const activeStack = new Set<UiTreeNode>();
  let refCounter = 0;
  let truncated = false;

  const cloneNode = (node: UiTreeNode, depth: number, parentId?: string): UiTreeNode => {
    if (activeStack.has(node)) {
      throw new UiTreeError('provider_error', `UI 树存在循环引用：${node.id}`);
    }
    if (!node.id || !VALID_ID_RE.test(node.id)) {
      throw new UiTreeError('provider_error', `无效的 UI 节点 ID：${String(node.id)}`);
    }
    if (byId.has(node.id)) {
      throw new UiTreeError('provider_error', `重复的 UI 节点 ID：${node.id}`);
    }
    if (!node.kind || typeof node.kind !== 'string') {
      throw new UiTreeError('provider_error', `UI 节点缺少有效 kind：${node.id}`);
    }
    if (node.actions) {
      for (const action of node.actions) {
        if (!VALID_ACTION_RE.test(action.name)) {
          throw new UiTreeError('provider_error', `无效的动作名称：${action.name}（节点 ${node.id}）`);
        }
      }
    }

    activeStack.add(node);
    const ref = `n${++refCounter}`;
    const cloned: UiTreeNode = {
      id: node.id,
      ref,
      kind: node.kind,
      ...(node.label !== undefined ? { label: node.label } : {}),
      ...(node.state ? { state: { ...node.state } } : {}),
      ...(node.actions?.length ? { actions: node.actions.map(a => ({ ...a })) } : {}),
      ...(node.visualFallback ? { visualFallback: true } : {}),
      ...(node.untrustedSource ? { untrustedSource: node.untrustedSource } : {}),
    };

    byId.set(cloned.id, cloned);
    byRef.set(ref, cloned);
    if (parentId) parentById.set(cloned.id, parentId);

    if (node.children?.length) {
      if (depth >= maxDepth) {
        cloned.hasMore = true;
      } else {
        const children: UiTreeNode[] = [];
        for (const child of node.children) {
          if (refCounter >= maxNodes) {
            cloned.hasMore = true;
            truncated = true;
            break;
          }
          children.push(cloneNode(child, depth + 1, cloned.id));
        }
        if (children.length) cloned.children = children;
      }
    } else if (node.hasMore) {
      cloned.hasMore = true;
    }

    activeStack.delete(node);
    return cloned;
  };

  const root = cloneNode(rawRoot, 0);
  return { root, byId, byRef, parentById, truncated };
}

/**
 * Evaluates whether an action of a given risk level may auto-execute, requires
 * human confirmation, or is denied under the caller's access level.
 */
export function evaluateUiActionPolicy(
  risk: UiActionRisk,
  access: UiAccessLevel,
): 'allow' | 'confirm' | 'deny' {
  if (access === 'read') {
    return risk === 'read' ? 'allow' : 'deny';
  }
  if (risk === 'read' || risk === 'reversible') {
    return 'allow';
  }
  // Both `confirm` and `destructive` actions never auto-execute silently.
  return 'confirm';
}

/**
 * Lightweight validation of action arguments against a JSON Schema subset
 * (`required` + primitive `type` checks on declared `properties`).
 */
export function validateActionArgs(
  action: UiActionDescriptor,
  args: Record<string, unknown> | undefined,
): void {
  const payload = args ?? {};
  const schema = action.paramsSchema;
  if (!schema || typeof schema !== 'object') return;

  const required = Array.isArray(schema.required)
    ? schema.required.filter((item): item is string => typeof item === 'string')
    : [];
  for (const key of required) {
    if (payload[key] === undefined || payload[key] === null) {
      throw new UiTreeError('invalid_args', `动作 ${action.name} 缺少必填参数：${key}`);
    }
  }

  const properties =
    schema.properties && typeof schema.properties === 'object'
      ? (schema.properties as Record<string, Record<string, unknown>>)
      : undefined;

  if (schema.additionalProperties === false && properties) {
    for (const key of Object.keys(payload)) {
      if (!Object.prototype.hasOwnProperty.call(properties, key)) {
        throw new UiTreeError('invalid_args', `动作 ${action.name} 不接受未知参数：${key}`);
      }
    }
  }

  if (!properties) return;
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined) continue;
    const propSchema = properties[key];
    if (!propSchema) continue;
    const expectedType = propSchema.type;
    if (expectedType === 'string' && typeof value !== 'string') {
      throw new UiTreeError('invalid_args', `参数 ${key} 必须为字符串`);
    }
    if (expectedType === 'boolean' && typeof value !== 'boolean') {
      throw new UiTreeError('invalid_args', `参数 ${key} 必须为布尔值`);
    }
    if (expectedType === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new UiTreeError('invalid_args', `参数 ${key} 必须为有限数字`);
    }
    if (expectedType === 'integer' && (typeof value !== 'number' || !Number.isInteger(value))) {
      throw new UiTreeError('invalid_args', `参数 ${key} 必须为整数`);
    }
    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(value)) {
      throw new UiTreeError('invalid_args', `参数 ${key} 取值不在允许范围内`);
    }
  }
}

function nodeFingerprint(node: UiTreeNode): string {
  return JSON.stringify({
    kind: node.kind,
    label: node.label ?? null,
    state: node.state ?? null,
    actions: (node.actions ?? []).map(a => `${a.name}:${a.risk}`),
    hasMore: !!node.hasMore,
  });
}

/**
 * Computes a concise structural diff between two indexed snapshots so `ui.act`
 * receipts tell the agent exactly what changed without a second `ui.inspect`.
 */
export function computeUiTreeDiff(
  before: { revision: number; focusedNodeId?: string; byId: Map<string, UiTreeNode> },
  after: { revision: number; focusedNodeId?: string; byId: Map<string, UiTreeNode> },
): UiTreeDiff {
  const addedIds: string[] = [];
  const removedIds: string[] = [];
  const updatedIds: string[] = [];

  for (const [id, afterNode] of after.byId.entries()) {
    const beforeNode = before.byId.get(id);
    if (!beforeNode) {
      addedIds.push(id);
    } else if (nodeFingerprint(beforeNode) !== nodeFingerprint(afterNode)) {
      updatedIds.push(id);
    }
  }
  for (const id of before.byId.keys()) {
    if (!after.byId.has(id)) {
      removedIds.push(id);
    }
  }

  const focusChanged =
    before.focusedNodeId !== after.focusedNodeId
      ? { from: before.focusedNodeId, to: after.focusedNodeId }
      : undefined;

  return {
    fromRevision: before.revision,
    toRevision: after.revision,
    addedIds,
    removedIds,
    updatedIds,
    ...(focusChanged ? { focusChanged } : {}),
  };
}
