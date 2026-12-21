// SPDX-License-Identifier: Apache-2.0
/**
 * Shell-independent AUTP module subtree roots (ADR 0007 S6 / ADR 0006 E8.3).
 *
 * Every module receives a stable root node ID (`module:<moduleId>`) independent
 * of shell layout paths, region IDs, or screen coordinates, so acceptance tests
 * targeting a module's AUTP subtree pass identically across factory shells,
 * alternative shells, and headless mode.
 */
import type { UiTreeNode } from '@tano.page/protocol/ui-tree';
import type { UiTreeRootProvider, UiTreeSubtreeProvider } from './registry';

export const MODULE_AUTP_ROOT_PREFIX = 'module:' as const;

export function moduleAutpRootId(moduleId: string): string {
  return `${MODULE_AUTP_ROOT_PREFIX}${moduleId}`;
}

export interface ModuleAutpProviderSpec {
  readonly moduleId: string;
  readonly name?: string;
  provideNodes(): Promise<UiTreeNode[]> | UiTreeNode[];
  executeAction?: UiTreeSubtreeProvider['executeAction'];
}

export function createModuleAutpSubtreeProvider(
  spec: ModuleAutpProviderSpec,
): UiTreeSubtreeProvider {
  const rootId = moduleAutpRootId(spec.moduleId);
  return {
    id: `module-root:${spec.moduleId}`,
    mountNodeId: rootId,
    ownsNode: (nodeId: string) => nodeId === rootId || nodeId.startsWith(`${rootId}/`) || nodeId.startsWith(`${spec.moduleId}:`),
    provideChildren: () => spec.provideNodes(),
    ...(spec.executeAction ? { executeAction: spec.executeAction } : {}),
  };
}

/**
 * Builds a shell-neutral AUTP root containing stable `module:<id>` roots for
 * all registered modules, plus an optional shell layout container node.
 * Works identically in factory shell, alternative shell, and headless modes.
 */
export function createShellIndependentRootProvider(options: {
  readonly hostVersion: string;
  readonly getShellId: () => string | null;
  readonly listModuleIds: () => readonly string[];
}): UiTreeRootProvider {
  return {
    hostName: 'tano-substrate',
    hostVersion: options.hostVersion,
    supportsVisualFallback: false,
    buildRoot() {
      const shellId = options.getShellId();
      const moduleNodes: UiTreeNode[] = options.listModuleIds().map((moduleId) => ({
        id: moduleAutpRootId(moduleId),
        kind: 'section',
        label: moduleId,
        actions: [],
        children: [],
      }));
      return {
        root: {
          id: 'root',
          kind: 'workbench',
          label: shellId ? `Tano (${shellId})` : 'Tano (headless)',
          actions: [],
          children: [
            {
              id: 'shell:layout',
              kind: 'section',
              label: shellId ?? 'headless',
              actions: [],
              children: [],
            },
            {
              id: 'modules:root',
              kind: 'section',
              label: 'modules',
              actions: [],
              children: moduleNodes,
            },
          ],
        },
      };
    },
    executeAction() {
      // Module-scoped actions are dispatched by module subtree providers.
    },
  };
}
