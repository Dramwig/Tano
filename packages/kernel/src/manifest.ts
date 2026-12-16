// SPDX-License-Identifier: Apache-2.0
import { KERNEL_ABI_VERSION, type ModuleManifest } from './types.js';
import { copyCapabilityConfig } from './modules/capability-config.js';

const moduleId = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
const origins = new Set(['factory', 'user', 'workspace', 'community']);

function copyNames(names: readonly string[] | undefined, field: string) {
  if (names === undefined) return undefined;
  if (!Array.isArray(names)) throw new Error(`Invalid manifest ${field}: expected an array`);
  const copy = [...names];
  if (copy.some(name => typeof name !== 'string' || !name.trim()) || new Set(copy).size !== copy.length) {
    throw new Error(`Invalid manifest ${field}: expected unique, non-empty names`);
  }
  return Object.freeze(copy);
}

export function validateManifest(manifest: ModuleManifest): ModuleManifest {
  if (!manifest || typeof manifest !== 'object') throw new Error('Missing module manifest');
  const { id, version, abi, origin, domain } = manifest;
  if (typeof id !== 'string' || !moduleId.test(id)) throw new Error(`Invalid module id: ${id}`);
  if (abi !== KERNEL_ABI_VERSION) throw new Error(`Unsupported kernel ABI for ${id}: ${abi}`);
  if (domain !== 'trusted' && domain !== 'sandboxed') throw new Error(`Invalid execution domain for ${id}: ${domain}`);
  if (!origins.has(origin)) throw new Error(`Invalid module origin for ${id}: ${origin}`);
  if (typeof version !== 'string' || !version.trim()) throw new Error(`Missing version for ${id}`);

  const { requires } = manifest;
  if (requires !== undefined) {
    if (!Array.isArray(requires) || [...requires].some(requirement => !requirement ||
      (requirement.optional !== undefined && typeof requirement.optional !== 'boolean') ||
      (requirement.apiVersion !== undefined && (!Number.isInteger(requirement.apiVersion) || requirement.apiVersion < 1)))) {
      throw new Error('Invalid manifest requires: expected capability requirements');
    }
    copyNames(requires.map(requirement => requirement.name), 'requires');
    for (const requirement of requires) {
      if (requirement.intercepts !== undefined) {
        copyNames(requirement.intercepts, `requires[${requirement.name}].intercepts`);
      }
    }
  }
  const provides = copyNames(manifest.provides, 'provides');
  const surfaces = copyNames(manifest.surfaces, 'surfaces');
  return Object.freeze({
    id, version, abi, origin, domain,
    ...(requires && { requires: Object.freeze(requires.map(requirement => {
      const { name, optional, apiVersion, intercepts } = requirement;
      return Object.freeze({
        name,
        ...(optional !== undefined && { optional }),
        ...(apiVersion !== undefined && { apiVersion }),
        ...(intercepts !== undefined && { intercepts: Object.freeze([...intercepts]) }),
        ...(Object.hasOwn(requirement, 'config') && { config: copyCapabilityConfig(requirement.config) }),
      });
    })) }),
    ...(provides && { provides }),
    ...(surfaces && { surfaces }),
  });
}
