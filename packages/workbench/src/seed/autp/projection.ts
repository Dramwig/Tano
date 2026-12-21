// SPDX-License-Identifier: Apache-2.0
import { type UiTreeNode, type UiStatePrimitive } from '@tano.page/protocol/ui-tree';

const nodeFields = new Set(['id', 'kind', 'label', 'actions', 'state', 'children']);
const localId = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const identifier = /^[a-z][a-z0-9_]{0,63}$/;
const safeText = (value: unknown): value is string => typeof value === 'string' && value.length <= 256 &&
  !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value);

function check(value: unknown): asserts value {
  if (!value) throw new Error('AUTP 节点格式错误或超出配额');
}

function fields(raw: unknown): Record<string, unknown> {
  check(raw && typeof raw === 'object' && !Array.isArray(raw));
  return raw as Record<string, unknown>;
}

function state(raw: unknown) {
  const source = Object.entries(fields(raw));
  check(source.length <= 12);
  const result: Record<string, UiStatePrimitive> = {};
  for (const [key, value] of source) {
    check(/^[a-zA-Z][a-zA-Z0-9_]{0,47}$/.test(key) && !Object.hasOwn(Object.prototype, key));
    check(value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || safeText(value));
    result[key] = value;
  }
  return result;
}

/** Reconstruct every descriptor. Sandbox supplied IDs, action policy and trusted markers cannot escape the module. */
export function project(owner: string, input: unknown) {
  return projectNodes(owner, input, false);
}

// This projection is confined to the private viewer. Never publish it to AUTP.
export function projectPrivate(owner: string, input: unknown) {
  return projectNodes(owner, input, true);
}

function projectNodes(owner: string, input: unknown, privateView: boolean) {
  check(new TextEncoder().encode(JSON.stringify(input)).length <= 32768);
  const ids = new Set<string>();
  const actions = new Map<string, Set<string>>();
  function walk(nodes: unknown, depth: number): UiTreeNode[] {
    check(Array.isArray(nodes) && depth <= 7 && nodes.length <= 100);
    return nodes.map(raw => {
      const item = fields(raw);
      check(Object.keys(item).every(key => nodeFields.has(key)));
      const { id, kind, label, children } = item;
      check(typeof id === 'string' && localId.test(id) && !ids.has(id) && ids.size < 100);
      check(typeof kind === 'string' && identifier.test(kind));
      const paragraph = privateView && kind === 'text' && item.actions === undefined;
      check(label === undefined || safeText(label) ||
        (paragraph && typeof label === 'string' && label.length <= 256 && safeText(label.replace(/[\r\n\t]/g, ' '))));
      ids.add(id);
      const names = new Set<string>();
      actions.set(id, names);
      const descriptors = item.actions ?? [];
      check(Array.isArray(descriptors) && descriptors.length <= 8);
      return {
        id: 'seed:' + owner + ':' + id, kind: 'plugin:' + kind, untrustedSource: owner,
        ...(label !== undefined && { label }),
        ...(item.state !== undefined && { state: state(item.state) }),
        actions: descriptors.map(name => {
          check(typeof name === 'string' && identifier.test(name) && !names.has(name));
          names.add(name);
          return {
            name, description: owner + ' / ' + id + ' / ' + name, risk: 'confirm' as const,
            paramsSchema: { type: 'object', additionalProperties: false, properties: { value: { type: 'string', maxLength: 4096 } } },
          };
        }),
        ...(children !== undefined && { children: walk(children, depth + 1) }),
      };
    });
  }
  return { nodes: walk(input, 1), actions, count: ids.size };
}
