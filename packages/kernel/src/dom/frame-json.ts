// SPDX-License-Identifier: Apache-2.0
export type FrameJson = null | boolean | number | string | FrameJson[] | { [key: string]: FrameJson };
export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
export function parseFrameJson(value: unknown, limit = 128 * 1024): FrameJson {
  let nodes = 0;
  const visit = (item: unknown, depth: number): void => {
    if (++nodes > 10000 || depth > 24) throw new Error('Message exceeds node or depth limit');
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) return;
    if (Array.isArray(item)) { item.forEach(child => visit(child, depth + 1)); return; }
    if (isRecord(item) && Object.getPrototypeOf(item) === Object.prototype) { Object.values(item).forEach(child => visit(child, depth + 1)); return; }
    throw new Error('Message must contain JSON data');
  };
  visit(value, 0);
  const content = JSON.stringify(value);
  if (new TextEncoder().encode(content).length > limit) throw new Error('Message exceeds size limit');
  return JSON.parse(content);
}
