// SPDX-License-Identifier: Apache-2.0
import { getActivePinia, type Pinia } from 'pinia';
import type { AssistantProposal, AssistantRequest } from '@tano/protocol';

export type TrustedAssistantToolOutcome =
  | { kind: 'result'; data: unknown; attachments?: undefined }
  | { kind: 'proposal'; proposal: AssistantProposal };

export interface TrustedAssistantToolExecutionContext {
  readonly workspaceId: string;
  readonly runId: string;
  readonly readOnly: boolean;
  readonly signal: AbortSignal;
}

export interface TrustedAssistantToolsProvider {
  /** Deferred tool group ID (e.g. `'git'`). */
  readonly id: string;
  /** Extension proposal namespace handled by this provider (e.g. `'tano.git'`). */
  readonly namespace: string;
  /** Short group summary shown in the deferred tool catalog. */
  readonly summary: string;
  /** Lists tool schemas currently available for the workspace. */
  listTools(context: { workspaceReadOnly: boolean; inline: boolean; background: boolean }): NonNullable<AssistantRequest['tools']>;
  /** Returns a localized display label for a tool name belonging to this provider. */
  toolLabel?(name: string): string | undefined;
  /** Executes a read tool directly or returns a write proposal for user confirmation. */
  executeTool(
    name: string,
    args: Record<string, unknown>,
    context: TrustedAssistantToolExecutionContext,
  ): Promise<TrustedAssistantToolOutcome>;
  /** Applies an approved extension proposal belonging to this provider's namespace. */
  applyProposal?(
    action: string,
    payload: unknown,
    proposal: AssistantProposal,
  ): Promise<{ before: string; after: string; hash: string; fileId: string }>;
}

export interface TrustedAssistantToolsRegistry {
  register(provider: TrustedAssistantToolsProvider): () => void;
  list(): readonly TrustedAssistantToolsProvider[];
  findByNamespace(namespace: string): TrustedAssistantToolsProvider | undefined;
  resolveToolLabel(name: string): string | undefined;
}

export function createTrustedAssistantToolsRegistry(): TrustedAssistantToolsRegistry {
  const providers = new Map<string, TrustedAssistantToolsProvider>();

  return {
    register(provider) {
      providers.set(provider.id, provider);
      return () => {
        if (providers.get(provider.id) === provider) {
          providers.delete(provider.id);
        }
      };
    },
    list() {
      return [...providers.values()];
    },
    findByNamespace(namespace) {
      for (const provider of providers.values()) {
        if (provider.namespace === namespace) return provider;
      }
      return undefined;
    },
    resolveToolLabel(name) {
      for (const provider of providers.values()) {
        const label = provider.toolLabel?.(name);
        if (label) return label;
      }
      return undefined;
    },
  };
}

const registries = new WeakMap<Pinia, TrustedAssistantToolsRegistry>();

export function useTrustedAssistantTools(
  explicitPinia?: Pinia | null,
): TrustedAssistantToolsRegistry {
  const pinia = explicitPinia ?? getActivePinia();
  if (!pinia) {
    throw new Error('模块助手工具注册表需要 Pinia 实例');
  }
  let registry = registries.get(pinia);
  if (!registry) {
    registry = createTrustedAssistantToolsRegistry();
    registries.set(pinia, registry);
  }
  return registry;
}

export function resolveTrustedAssistantTools(
  explicitPinia?: Pinia | null,
): TrustedAssistantToolsRegistry | undefined {
  const pinia = explicitPinia ?? getActivePinia();
  return pinia ? registries.get(pinia) : undefined;
}
