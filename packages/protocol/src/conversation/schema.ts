// SPDX-License-Identifier: Apache-2.0
/** A wire field supplies both a CSP-safe decoder and its portable JSON Schema. */
export interface Field<T> {
  schema: Record<string, unknown>;
  accepts(value: unknown): value is T;
}
export type Value<F> = F extends Field<infer T> ? T : never;
function field<T>(schema: Field<T>['schema'], check: (value: unknown) => boolean): Field<T> {
  return { schema, accepts: (value): value is T => check(value) };
}
export function string(maxLength: number, pattern?: RegExp) {
  return field<string>({ type: 'string', maxLength, ...(pattern && { pattern: pattern.source }) },
    v => typeof v === 'string' && [...v].length <= maxLength && (!pattern || pattern.test(v)));
}
export const integer = field<number>({ type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
  v => Number.isSafeInteger(v) && (v as number) >= 0);
export const flag = field<boolean>({ type: 'boolean' }, v => typeof v === 'boolean');
export function enumeration<const T extends readonly (number | string)[]>(...values: T) {
  return field<T[number]>({ enum: values }, v => values.some(option => option === v));
}
export function list<F extends Field<unknown>>(items: F, maxItems: number) {
  return field<Value<F>[]>({ type: 'array', items: items.schema, maxItems },
    v => Array.isArray(v) && v.length <= maxItems && v.every(x => items.accepts(x)));
}
export function object<T extends Record<string, Field<unknown>>>(fields: T) {
  const keys = Object.keys(fields);
  return field<{ [K in keyof T]: Value<T[K]> }>({
    type: 'object', properties: Object.fromEntries(keys.map(k => [k, fields[k].schema])),
    required: keys, additionalProperties: false,
  }, v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length &&
    keys.every(k => Object.hasOwn(v, k) && fields[k].accepts((v as Record<string, unknown>)[k])));
}
export function union<const T extends readonly Field<unknown>[]>(...options: T) {
  return field<Value<T[number]>>({ anyOf: options.map(o => o.schema) }, v => options.some(o => o.accepts(v)));
}
export type Json = null | number | boolean | string | Json[] | { [key: string]: Json };
export function isViewState(value: unknown): value is Json {
  try {
    const encoded = JSON.stringify(value, function (key, v) {
      const original = this[key];
      if (original && typeof original === 'object' && !Array.isArray(original) &&
          ![Object.prototype, null].includes(Object.getPrototypeOf(original))) throw new Error('Non-JSON object');
      if (['function', 'symbol', 'undefined', 'bigint'].includes(typeof v) ||
          (typeof v === 'number' && !Number.isFinite(v))) throw new Error('Non-JSON value');
      return v;
    });
    return new TextEncoder().encode(encoded).length <= 4096;
  } catch { return false; }
}
export const viewState = field<Json>({ $comment: 'Application limit: 4096 serialized UTF-8 bytes' }, isViewState);
