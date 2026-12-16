// SPDX-License-Identifier: Apache-2.0

export interface ParsedResourceUri {
  readonly raw: string;
  readonly scheme: string;
  readonly body: string;
}

export interface ResourceSchemeContribution {
  /** Unique registration identifier (usually the scheme name, e.g. 'view', 'file', 'board'). */
  readonly id: string;
  /** Lowercase URI scheme without trailing colon, e.g. 'view', 'file', 'plugin'. */
  readonly scheme: string;
  /** Optional human-readable label for diagnostics and module management. */
  readonly label?: string;
  /** Optional scheme-specific body validator; defaults to generic safe-body validation. */
  readonly validate?: (body: string, uri: string) => boolean;
  /** Whether tabs using this scheme should be restored from persisted sessions (defaults to true). */
  readonly restorable?: boolean;
}

export interface ResolvedResourceUri {
  readonly parsed: ParsedResourceUri;
  readonly contribution: ResourceSchemeContribution;
}

const SCHEME_RE = /^[a-z][a-z0-9-]{0,23}$/;
const MAX_RESOURCE_URI_LEN = 256;

function hasUnsafeBodyChars(body: string): boolean {
  if (!body || body.includes('..') || body.includes('\\')) return true;
  for (let index = 0; index < body.length; index += 1) {
    const code = body.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Parses a workbench resource URI (`<scheme>:<body>`).
 * Returns `null` when the string is not a valid syntactically safe resource URI.
 */
export function parseResourceUri(uri: string): ParsedResourceUri | null {
  if (typeof uri !== 'string' || !uri || uri.length > MAX_RESOURCE_URI_LEN) return null;
  const separator = uri.indexOf(':');
  if (separator <= 0) return null;
  const scheme = uri.slice(0, separator);
  const body = uri.slice(separator + 1);
  if (!SCHEME_RE.test(scheme) || hasUnsafeBodyChars(body)) return null;
  return { raw: uri, scheme, body };
}

export function isValidResourceUri(uri: string): boolean {
  return parseResourceUri(uri) !== null;
}

export function formatResourceUri(scheme: string, body: string): string {
  const uri = `${scheme}:${body}`;
  if (!isValidResourceUri(uri)) {
    throw new Error(`无效的资源 URI：${uri}`);
  }
  return uri;
}

export function resolveResourceUri(
  schemes: readonly ResourceSchemeContribution[],
  uri: string,
): ResolvedResourceUri | undefined {
  const parsed = parseResourceUri(uri);
  if (!parsed) return undefined;
  const contribution = schemes.find((entry) => entry.scheme === parsed.scheme);
  if (!contribution) return undefined;
  if (contribution.validate && !contribution.validate(parsed.body, uri)) return undefined;
  return { parsed, contribution };
}
