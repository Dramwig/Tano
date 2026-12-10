// SPDX-License-Identifier: Apache-2.0
import type { ModuleManifest } from '../types.js';
import { MODULES_CAPABILITY } from '../modules/index.js';
import { isSandboxMethod, SANDBOX_LIMITS, type SandboxExecutorLimits } from '../sandbox/index.js';
import { kernelWorkerSource, packetsSource } from './sources.js';

/**
 * Assemble the classic Worker prelude. `interactive` lists, by capability name, the
 * declared methods that may wait for a person's decision (`SandboxHost.interactive`).
 */
export function createKernelWorkerPrelude(
  manifest: ModuleManifest,
  interactive: Readonly<Record<string, readonly string[]>> = {},
  limitsOverride?: SandboxExecutorLimits,
): string {
  const identity = { id: manifest.id, version: manifest.version };
  const privileged = manifest.requires?.some(requirement => requirement.name === MODULES_CAPABILITY) ?? false;
  const declared = new Set(manifest.requires?.map(requirement => requirement.name));
  const waits = Object.fromEntries(Object.entries(interactive)
    .filter(([name, methods]) => declared.has(name) && Array.isArray(methods))
    .map(([name, methods]) => [name, methods.filter(isSandboxMethod)]));
  const effectiveLimits = limitsOverride
    ? {
        ...SANDBOX_LIMITS,
        ...(limitsOverride.messageBytes !== undefined && { messageBytes: limitsOverride.messageBytes }),
        ...(limitsOverride.concurrent !== undefined && { concurrent: limitsOverride.concurrent }),
        ...(limitsOverride.callsPerSecond !== undefined && { callsPerSecond: limitsOverride.callsPerSecond }),
        ...(limitsOverride.approvalMs !== undefined && { approvalMs: limitsOverride.approvalMs }),
        ...(limitsOverride.rpcMs !== undefined && { rpcMs: limitsOverride.rpcMs }),
      }
    : SANDBOX_LIMITS;
  return `(() => {
const limits = ${JSON.stringify(effectiveLimits)};
const manifest = ${JSON.stringify(identity)};
const canTransferPackages = ${privileged};
const interactive = ${JSON.stringify(waits)};
${packetsSource.replace(/^export /m, '')}
${kernelWorkerSource}
})();`;
}
