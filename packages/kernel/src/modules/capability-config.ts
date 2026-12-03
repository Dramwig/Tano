// SPDX-License-Identifier: Apache-2.0
import type { CapabilityConfig } from '../types.js';

export const MAX_CAPABILITY_CONFIG_BYTES = 16 * 1024;
const MAX_CONFIG_DEPTH = 48;

/** Copy JSON data before it crosses from a draft into a durable manifest. */
export function copyCapabilityConfig(input: unknown): CapabilityConfig {
  const encoder = new TextEncoder();
  const ancestors = new Set<object>();
  let remaining = MAX_CAPABILITY_CONFIG_BYTES;
  function count(bytes: number) {
    remaining -= bytes;
    if (remaining < 0) throw new Error(`Capability config exceeds ${MAX_CAPABILITY_CONFIG_BYTES} bytes`);
  }
  function countString(value: string) {
    if (value.length > remaining) count(value.length);
    count(encoder.encode(JSON.stringify(value)).length);
  }
  function visit(value: unknown, depth: number): CapabilityConfig {
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      count(JSON.stringify(value).length);
      return value;
    }
    if (typeof value === 'string') {
      countString(value);
      return value;
    }
    if (!value || typeof value !== 'object' || depth >= MAX_CONFIG_DEPTH || ancestors.has(value)) {
      throw new Error('Capability config must be finite JSON data');
    }
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        count(2 + Math.max(0, value.length - 1));
        return Object.freeze(Array.from({ length: value.length }, (_, index) => visit(dataProperty(value, String(index)), depth + 1)));
      }
      const prototype: unknown = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) throw new Error('Capability config requires plain JSON objects');
      const keys = Object.keys(value);
      count(2 + keys.length + Math.max(0, keys.length - 1));
      return Object.freeze(Object.fromEntries(keys.map(key => {
        countString(key);
        return [key, visit(dataProperty(value, key), depth + 1)];
      })));
    } finally {
      ancestors.delete(value);
    }
  }
  return visit(input, 0);
}

function dataProperty(object: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new Error('Capability config requires JSON data properties');
  return descriptor.value;
}
