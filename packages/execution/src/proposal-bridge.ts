// SPDX-License-Identifier: Apache-2.0
import {
  validateArtifactRelativePath,
  type ExecutionArtifact,
  type ExecutionReceipt,
} from '@tano.page/protocol/execution';

export type ArtifactWriteOutcome =
  | { readonly status: 'written'; readonly path: string; readonly newHash: string }
  | { readonly status: 'conflict'; readonly path: string; readonly conflictPath: string; readonly reason: string }
  | { readonly status: 'saved-app-data'; readonly path: string; readonly storageKey: string }
  | { readonly status: 'rejected'; readonly path: string; readonly reason: string };

/**
 * Port to the host workspace conditional write pipeline (`writeIfMatch`).
 * Omitted in workspace-less distros, where artifacts degrade cleanly to app-data storage.
 */
export interface ExecutionWorkspaceWriter {
  writeIfMatch(
    relativePath: string,
    bytes: Uint8Array,
    expectedBaseHash?: string,
  ): Promise<
    | { readonly status: 'written'; readonly newHash: string }
    | { readonly status: 'conflict'; readonly conflictPath: string; readonly reason: string }
  >;
}

/**
 * App-data fallback storage for artifacts when no file workspace is active.
 */
export interface ExecutionAppDataArtifactStore {
  save(jobId: string, relativePath: string, bytes: Uint8Array): Promise<string>;
  get?(storageKey: string): Promise<Uint8Array | undefined>;
}

/**
 * Optional provenance recorder hooked to `tano.objects` (ADR 0004 E5 & Q4).
 */
export interface ExecutionProvenanceRecorder {
  recordRun(input: {
    readonly receipt: ExecutionReceipt;
    readonly adoptedPaths: readonly string[];
  }): Promise<{ readonly objectId: string }>;
}

export interface AdoptArtifactsRequest {
  readonly receipt: ExecutionReceipt;
  readonly selectedPaths: readonly string[];
  readonly expectedHashes?: Readonly<Record<string, string | undefined>>;
  readonly recordProvenance?: boolean;
  readonly readArtifactBytes: (relativePath: string) => Promise<Uint8Array>;
}

export interface AdoptArtifactsResult {
  readonly outcomes: readonly ArtifactWriteOutcome[];
  readonly provenanceObjectId?: string;
}

export function createMemoryArtifactStore(): ExecutionAppDataArtifactStore & {
  readonly entries: ReadonlyMap<string, Uint8Array>;
} {
  const map = new Map<string, Uint8Array>();
  return {
    entries: map,
    async save(jobId, relativePath, bytes) {
      const key = `execution/jobs/${jobId}/artifacts/${relativePath}`;
      map.set(key, new Uint8Array(bytes));
      return key;
    },
    async get(storageKey) {
      return map.get(storageKey);
    },
  };
}

export function createExecutionArtifactBridge(options: {
  readonly workspaceWriter?: ExecutionWorkspaceWriter;
  readonly appDataStore?: ExecutionAppDataArtifactStore;
  readonly provenanceRecorder?: ExecutionProvenanceRecorder;
} = {}) {
  const appDataStore = options.appDataStore ?? createMemoryArtifactStore();

  return {
    async adopt(request: AdoptArtifactsRequest): Promise<AdoptArtifactsResult> {
      const byPath = new Map<string, ExecutionArtifact>(
        request.receipt.artifacts.map((item) => [item.relativePath, item]),
      );
      const outcomes: ArtifactWriteOutcome[] = [];
      const adoptedPaths: string[] = [];

      for (const relPath of request.selectedPaths) {
        const validation = validateArtifactRelativePath(relPath);
        if (!validation.ok) {
          outcomes.push({
            status: 'rejected',
            path: relPath,
            reason: validation.errors.join('; '),
          });
          continue;
        }
        const artifact = byPath.get(relPath);
        if (!artifact) {
          outcomes.push({
            status: 'rejected',
            path: relPath,
            reason: `Artifact not found in receipt: ${relPath}`,
          });
          continue;
        }

        const bytes = await request.readArtifactBytes(relPath);
        if (options.workspaceWriter) {
          const expectedBaseHash = request.expectedHashes?.[relPath];
          const res = await options.workspaceWriter.writeIfMatch(relPath, bytes, expectedBaseHash);
          if (res.status === 'written') {
            outcomes.push({ status: 'written', path: relPath, newHash: res.newHash });
            adoptedPaths.push(relPath);
          } else {
            outcomes.push({
              status: 'conflict',
              path: relPath,
              conflictPath: res.conflictPath,
              reason: res.reason,
            });
          }
        } else {
          const storageKey = await appDataStore.save(request.receipt.jobId, relPath, bytes);
          outcomes.push({ status: 'saved-app-data', path: relPath, storageKey });
          adoptedPaths.push(relPath);
        }
      }

      let provenanceObjectId: string | undefined;
      if (request.recordProvenance && options.provenanceRecorder && adoptedPaths.length > 0) {
        const recorded = await options.provenanceRecorder.recordRun({
          receipt: request.receipt,
          adoptedPaths,
        });
        provenanceObjectId = recorded.objectId;
      }

      return { outcomes, ...(provenanceObjectId ? { provenanceObjectId } : {}) };
    },
  };
}
