// SPDX-License-Identifier: MIT
import {
  AUTP_PROTOCOL_VERSION,
  type UiActionDescriptor,
  type UiStatePrimitive,
  type UiTreeNode,
} from './types';

const DEFAULT_MAX_COMPACT_BYTES = 24_000;
const MAX_LABEL_CHARS = 120;
const MAX_STATE_VALUE_CHARS = 80;

function sanitizeInlineText(value: string, maxChars: number): string {
  const singleLine = value.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  const clipped = singleLine.length > maxChars ? `${singleLine.slice(0, maxChars - 1)}…` : singleLine;
  return clipped.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function formatStateValue(value: UiStatePrimitive): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const clean = value.replace(/[\r\n\t]+/g, ' ').trim();
  const clipped = clean.length > MAX_STATE_VALUE_CHARS ? `${clean.slice(0, MAX_STATE_VALUE_CHARS - 1)}…` : clean;
  if (/^[a-zA-Z0-9._:/-]+$/.test(clipped)) return clipped;
  return `"${sanitizeInlineText(clipped, MAX_STATE_VALUE_CHARS)}"`;
}

function formatActionToken(action: UiActionDescriptor, includeSchema: boolean): string {
  const suffix =
    action.risk === 'confirm'
      ? '!confirm'
      : action.risk === 'destructive'
        ? '!destructive'
        : '';
  if (!includeSchema || !action.paramsSchema) {
    return `${action.name}${suffix}`;
  }
  const props =
    action.paramsSchema &&
    typeof action.paramsSchema === 'object' &&
    'properties' in action.paramsSchema &&
    action.paramsSchema.properties &&
    typeof action.paramsSchema.properties === 'object'
      ? Object.keys(action.paramsSchema.properties as Record<string, unknown>)
      : [];
  const req = Array.isArray(action.paramsSchema.required)
    ? new Set(action.paramsSchema.required.filter((item): item is string => typeof item === 'string'))
    : new Set<string>();
  if (!props.length) return `${action.name}${suffix}`;
  const sig = props.map(key => (req.has(key) ? key : `${key}?`)).join(',');
  return `${action.name}(${sig})${suffix}`;
}

export interface CompactRenderOptions {
  revision: number;
  focusedNodeId?: string;
  includeActionSchemas?: boolean;
  maxBytes?: number;
}

export interface CompactRenderResult {
  text: string;
  truncated: boolean;
}

/**
 * Renders a UiTreeNode into AUTP's deterministic token-efficient compact DSL:
 *   # AUTP/0.1 rev=42 focus=tab:doc:f01abc
 *   [n1] app#workbench (context=workspace) [switch_context, toggle_sidebar]
 */
export function renderUiTreeCompact(
  root: UiTreeNode,
  options: CompactRenderOptions,
): CompactRenderResult {
  const maxBytes = Math.max(1024, Math.min(options.maxBytes ?? DEFAULT_MAX_COMPACT_BYTES, 128_000));
  const includeSchemas = !!options.includeActionSchemas;
  const encoder = new TextEncoder();

  const headerParts = [`# AUTP/${AUTP_PROTOCOL_VERSION}`, `rev=${options.revision}`];
  if (options.focusedNodeId) {
    headerParts.push(`focus=${options.focusedNodeId}`);
  }
  const lines: string[] = [headerParts.join(' ')];
  let byteCount = encoder.encode(lines[0]!).length + 1;
  let truncated = false;

  const visit = (node: UiTreeNode, depth: number) => {
    if (truncated) return;
    const indent = '  '.repeat(depth);
    const parts: string[] = [];
    if (node.ref) parts.push(`[${node.ref}]`);
    parts.push(`${node.kind}#${node.id}`);
    if (node.label !== undefined && node.label !== '') {
      parts.push(`"${sanitizeInlineText(node.label, MAX_LABEL_CHARS)}"`);
    }
    if (node.state) {
      const entries = Object.entries(node.state).filter(([, value]) => value !== undefined);
      if (entries.length) {
        parts.push(`(${entries.map(([key, value]) => `${key}=${formatStateValue(value)}`).join(', ')})`);
      }
    }
    if (node.actions?.length) {
      parts.push(`[${node.actions.map(action => formatActionToken(action, includeSchemas)).join(', ')}]`);
    }
    if (node.hasMore) parts.push('*hasMore');
    if (node.visualFallback) parts.push('*visual');
    if (node.untrustedSource) parts.push(`*untrusted:${sanitizeInlineText(node.untrustedSource, 40)}`);

    const line = `${indent}${parts.join(' ')}`;
    const lineBytes = encoder.encode(line).length + 1;
    if (byteCount + lineBytes > maxBytes) {
      truncated = true;
      lines.push(`${indent}... [truncated: compact byte budget (${maxBytes}B) reached; call ui.inspect with a narrower nodeId or smaller depth]`);
      return;
    }
    lines.push(line);
    byteCount += lineBytes;

    if (node.children?.length) {
      for (const child of node.children) {
        visit(child, depth + 1);
        if (truncated) return;
      }
    }
  };

  visit(root, 0);
  return { text: lines.join('\n'), truncated };
}
