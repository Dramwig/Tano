// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  TANO_PERMISSION_TO_CAPABILITY,
  kernelCapabilityToPluginPermission,
  type PluginPermission,
} from '@tano.page/protocol';

function isValidKernelSandboxMethod(name: string): boolean {
  return (
    /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name) &&
    name !== 'constructor' &&
    name !== 'then' &&
    name !== 'prototype'
  );
}
import {
  ALL_TANO_PLUGIN_RPC_ROUTES,
  TANO_BASE_RUNTIME_RPC_ROUTES,
  TANO_PERMISSION_GATED_RPC_ROUTES,
  TANO_RUNTIME_CAPABILITY,
  TANO_WORKSPACE_WRITE_CAPABILITIES,
  resolvePluginRpcCapability,
} from './capability-map';

/**
 * Frozen snapshot of the legacy `permissions` table from `packages/workbench/src/plugins/host.ts`
 * prior to M6b Phase 2. Every entry must map 1:1 to an equivalent `@tano.page/kernel` capability with
 * zero omissions and zero permission widening.
 */
const LEGACY_HOST_PERMISSIONS: Record<string, PluginPermission> = {
  'views.setHeader': 'ui',
  'attachments.read': 'attachments.read',
  'attachments.write': 'attachments.write',
  'views.renderCustom': 'ui',
  'documents.list': 'documents.read',
  'documents.read': 'documents.read',
  'documents.open': 'documents.read',
  'documents.write': 'documents.write',
  'documents.create': 'documents.write',
  'documents.move': 'documents.move',
  'documents.trash': 'documents.trash',
  'documents.query': 'documents.read',
  'documents.search': 'documents.read',
  'documents.edit': 'documents.write',
  'documents.frontmatter.read': 'documents.read',
  'documents.frontmatter.update': 'documents.write',
  'editor.active': 'documents.read',
  'editor.insert': 'documents.write',
  'editor.replaceSelection': 'documents.write',
  'editor.setDecorations': 'documents.read',
  'editor.clearDecorations': 'documents.read',
  'objects.query': 'objects.read',
  'relations.query': 'relations.read',
  'objects.list': 'objects.read',
  'objects.read': 'objects.read',
  'objects.create': 'objects.write',
  'objects.update': 'objects.write',
  'relations.list': 'relations.read',
  'relations.add': 'relations.write',
  'relations.remove': 'relations.write',
  'storage.get': 'storage',
  'storage.set': 'storage',
  'network.get': 'network',
  'native.invoke': 'native',
  'storage.remove': 'storage',
  'storage.usage': 'storage',
  'connections.request': 'connections',
  'ai.complete': 'ai.invoke',
  'ai.structured': 'ai.invoke',
};

const LEGACY_WRITE_PERMISSIONS: readonly PluginPermission[] = [
  'attachments.write',
  'documents.write',
  'documents.move',
  'documents.trash',
  'objects.write',
  'relations.write',
];

describe('Plugin V2 RPC -> @tano.page/kernel capability mapping parity', () => {
  it('maps every legacy host.ts permission entry 1:1 to an equivalent kernel capability without omission or widening', () => {
    const legacyMethods = Object.keys(LEGACY_HOST_PERMISSIONS).sort();
    const gatedMethods = TANO_PERMISSION_GATED_RPC_ROUTES.map((route) => route.rpcMethod).sort();
    expect(gatedMethods).toEqual(legacyMethods);

    for (const [rpcMethod, expectedPermission] of Object.entries(LEGACY_HOST_PERMISSIONS)) {
      const route = resolvePluginRpcCapability(rpcMethod);
      expect(route, `missing route for ${rpcMethod}`).toBeDefined();
      expect(route!.permission).toBe(expectedPermission);
      expect(route!.capability).toBe(TANO_PERMISSION_TO_CAPABILITY[expectedPermission]);
      expect(kernelCapabilityToPluginPermission(route!.capability)).toBe(expectedPermission);
      expect(isValidKernelSandboxMethod(route!.method), `invalid sandbox method ${route!.method}`).toBe(true);
    }
  });

  it('keeps unprivileged base runtime methods disjoint from permission-gated methods and valid for kernel RPC', () => {
    const gated = new Set(TANO_PERMISSION_GATED_RPC_ROUTES.map((route) => route.rpcMethod));
    const seenCapMethod = new Set<string>();

    for (const route of TANO_BASE_RUNTIME_RPC_ROUTES) {
      expect(gated.has(route.rpcMethod)).toBe(false);
      expect(route.capability).toBe(TANO_RUNTIME_CAPABILITY);
      expect(route.permission).toBeUndefined();
      expect(isValidKernelSandboxMethod(route.method)).toBe(true);
    }

    for (const route of ALL_TANO_PLUGIN_RPC_ROUTES) {
      const key = `${route.capability}.${route.method}`;
      expect(seenCapMethod.has(key), `duplicate kernel method ${key}`).toBe(false);
      seenCapMethod.add(key);
    }
  });

  it('matches the exact set of legacy writePermissions blocked under read-only personalCodePolicy', () => {
    const expectedWriteCaps = new Set(LEGACY_WRITE_PERMISSIONS.map((perm) => TANO_PERMISSION_TO_CAPABILITY[perm]));
    expect(TANO_WORKSPACE_WRITE_CAPABILITIES).toEqual(expectedWriteCaps);
  });
});
