// SPDX-License-Identifier: Apache-2.0
import type { ModuleManifest } from '../types.js';
import { MODULES_CAPABILITY } from '../modules/index.js';
import { SANDBOX_LIMITS } from '../sandbox/index.js';
import { kernelWorkerSource, packetsSource } from './sources.js';

export function createKernelWorkerPrelude(manifest: ModuleManifest): string {
  const identity = { id: manifest.id, version: manifest.version };
  const privileged = manifest.requires?.some(requirement => requirement.name === MODULES_CAPABILITY) ?? false;
  return `(() => {
const limits = ${JSON.stringify(SANDBOX_LIMITS)};
const manifest = ${JSON.stringify(identity)};
const canTransferPackages = ${privileged};
${packetsSource.replace(/^export /m, '')}
${kernelWorkerSource}
})();`;
}
