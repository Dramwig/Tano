// SPDX-License-Identifier: Apache-2.0

export interface BufferDescriptor {
  readonly id: string;
  readonly uri: string;
  readonly title?: string;
  readonly dirty: boolean;
  readonly conflict?: boolean;
}

export interface BufferConflictDescription {
  readonly summary: string;
  readonly detail?: string;
}

export type BufferFlushResult =
  | { readonly status: 'saved' }
  | { readonly status: 'conflict'; readonly summary: string; readonly detail?: string }
  | { readonly status: 'failed'; readonly reason: string }
  | { readonly status: 'cancelled' };

export interface BufferProviderContribution {
  readonly id: string;
  /** Optional resource scheme filter (e.g. ['file']) to narrow matching queries. */
  readonly schemes?: readonly string[];
  list(): readonly BufferDescriptor[];
  isDirty(uri?: string): boolean;
  flush(uri?: string): Promise<BufferFlushResult> | BufferFlushResult;
  describeConflict?(uri: string): BufferConflictDescription | undefined;
}

export interface BufferOrchestrationConflict {
  readonly providerId: string;
  readonly summary: string;
  readonly detail?: string;
}

export interface BufferOrchestrationFailure {
  readonly providerId: string;
  readonly reason: string;
}

export interface BufferOrchestrationOutcome {
  /** True only when all targeted dirty buffers flushed cleanly without conflict, failure, or cancellation. */
  readonly allow: boolean;
  readonly saved: readonly string[];
  readonly conflicts: readonly BufferOrchestrationConflict[];
  readonly failures: readonly BufferOrchestrationFailure[];
  readonly cancelled: readonly string[];
}

function matchesProviderScheme(provider: BufferProviderContribution, uri?: string): boolean {
  if (!uri || !provider.schemes?.length) return true;
  const separator = uri.indexOf(':');
  if (separator <= 0) return true;
  const scheme = uri.slice(0, separator);
  return provider.schemes.includes(scheme);
}

export function listWorkbenchBuffers(
  providers: readonly BufferProviderContribution[],
  uri?: string,
): readonly BufferDescriptor[] {
  const result: BufferDescriptor[] = [];
  for (const provider of providers) {
    if (!matchesProviderScheme(provider, uri)) continue;
    for (const item of provider.list()) {
      if (!uri || item.uri === uri || item.id === uri) result.push(item);
    }
  }
  return result;
}

export function hasDirtyWorkbenchBuffer(
  providers: readonly BufferProviderContribution[],
  uri?: string,
): boolean {
  for (const provider of providers) {
    if (!matchesProviderScheme(provider, uri)) continue;
    if (provider.isDirty(uri)) return true;
  }
  return false;
}

export function describeWorkbenchBufferConflict(
  providers: readonly BufferProviderContribution[],
  uri: string,
): BufferConflictDescription | undefined {
  for (const provider of providers) {
    if (!matchesProviderScheme(provider, uri)) continue;
    const conflict = provider.describeConflict?.(uri);
    if (conflict) return conflict;
  }
  return undefined;
}

/**
 * Orchestrates buffer flushing across all registered providers before closing a tab,
 * closing a window, quitting the app, or unloading a module. Never silently discards
 * dirty state or external-edit conflicts.
 */
export async function flushWorkbenchBuffers(
  providers: readonly BufferProviderContribution[],
  uri?: string,
): Promise<BufferOrchestrationOutcome> {
  const saved: string[] = [];
  const conflicts: BufferOrchestrationConflict[] = [];
  const failures: BufferOrchestrationFailure[] = [];
  const cancelled: string[] = [];

  for (const provider of providers) {
    if (!matchesProviderScheme(provider, uri)) continue;
    if (!provider.isDirty(uri)) continue;
    try {
      const outcome = await provider.flush(uri);
      if (outcome.status === 'saved') {
        saved.push(provider.id);
      } else if (outcome.status === 'conflict') {
        conflicts.push({
          providerId: provider.id,
          summary: outcome.summary,
          ...(outcome.detail ? { detail: outcome.detail } : {}),
        });
      } else if (outcome.status === 'cancelled') {
        cancelled.push(provider.id);
      } else {
        failures.push({ providerId: provider.id, reason: outcome.reason });
      }
    } catch (error) {
      failures.push({
        providerId: provider.id,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    allow: conflicts.length === 0 && failures.length === 0 && cancelled.length === 0,
    saved,
    conflicts,
    failures,
    cancelled,
  };
}
