// SPDX-License-Identifier: MIT
/**
 * Agent UI Tree Protocol (AUTP) v0.1 — Core Protocol Types.
 *
 * Framework-agnostic, transport-agnostic semantic UI tree and action contract
 * allowing pure-text LLM agents and external harnesses to perceive live application
 * state and invoke node-scoped semantic actions safely.
 */

export const AUTP_PROTOCOL_VERSION = '0.1' as const;

export type UiActionRisk = 'read' | 'reversible' | 'confirm' | 'destructive';

export type UiTreeFormat = 'compact' | 'json';

export type UiAccessLevel = 'read' | 'review' | 'write';

export type UiTreeErrorCode =
  | 'node_not_found'
  | 'action_not_supported'
  | 'invalid_args'
  | 'stale_revision'
  | 'confirmation_required'
  | 'access_denied'
  | 'provider_error'
  | 'host_unavailable'
  | 'capture_unavailable';

/** Core well-known semantic node kinds. Vendors and plugins may use `<namespace>:<kind>`. */
export const CORE_UI_NODE_KINDS = [
  'app',
  'sidebar',
  'nav_item',
  'window',
  'split',
  'pane',
  'document_tab',
  'table_tab',
  'view_tab',
  'plugin_tab',
  'modal_layer',
  'modal',
  'commands',
  'command',
  'section',
  'heading',
  'item',
  'status',
  'error',
] as const;

export type CoreUiNodeKind = (typeof CORE_UI_NODE_KINDS)[number];

export type UiStatePrimitive = string | number | boolean | null;

export interface UiActionDescriptor {
  /** Action identifier unique within the node (snake_case, e.g. `activate`, `split_right`). */
  name: string;
  /** Concise human/LLM-readable explanation of what this action does. */
  description: string;
  /** Risk classification enforced by the host policy engine. */
  risk: UiActionRisk;
  /** Optional JSON Schema (object) describing action arguments. */
  paramsSchema?: Record<string, unknown>;
}

export interface UiTreeNode {
  /** Stable hierarchical node ID (e.g. `pane:main:left`, `tab:doc:f01abc`, `plugin:kanban:board`). */
  id: string;
  /** Ephemeral short handle scoped to a specific `revision` (e.g. `n1`, `n2`). */
  ref?: string;
  /** Semantic kind: core kind or `<vendor>:<kind>`. */
  kind: string;
  /** Human-readable label. Hosts should sanitize/escape untrusted text. */
  label?: string;
  /** Concise key/value state (primitives only; never large document bodies). */
  state?: Record<string, UiStatePrimitive>;
  /** Actions currently legal on this node given live application state. */
  actions?: UiActionDescriptor[];
  /** Child nodes (omitted when truncated by depth or lazily loaded). */
  children?: UiTreeNode[];
  /** True when additional children exist and can be expanded via `ui.inspect({ nodeId })`. */
  hasMore?: boolean;
  /** Optional visual escape hatch: true when this node supports visual snapshot capture. */
  visualFallback?: boolean;
  /** Identifies untrusted provider origin (e.g. third-party plugin ID) for boundary wrapping. */
  untrustedSource?: string;
}

export interface UiTreeCapabilities {
  protocol: 'autp';
  protocolVersion: typeof AUTP_PROTOCOL_VERSION;
  formats: readonly UiTreeFormat[];
  supportsRefs: boolean;
  supportsDiff: boolean;
  supportsVisualFallback: boolean;
  supportsPlugins: boolean;
  hostName?: string;
  hostVersion?: string;
}

export interface UiInspectRequest {
  /** Root node ID or short ref to inspect; defaults to tree root. */
  nodeId?: string;
  /** Maximum depth to expand (default 4, max 8). */
  depth?: number;
  /** Output representation: `compact` (default, token-efficient) or `json`. */
  format?: UiTreeFormat;
  /** Include full `paramsSchema` on actions (default false in compact mode). */
  includeActionSchemas?: boolean;
  /** Optional maximum serialized byte budget for compact output (default 24_000). */
  maxBytes?: number;
}

export interface UiInspectResponse {
  protocol: 'autp';
  protocolVersion: typeof AUTP_PROTOCOL_VERSION;
  revision: number;
  focusedNodeId?: string;
  truncated?: boolean;
  root?: UiTreeNode;
  compact?: string;
}

export interface UiQueryRequest {
  /** Exact match on node `kind`. */
  kind?: string;
  /** Case-insensitive substring match on `label` or `id`. */
  labelContains?: string;
  /** Match nodes exposing an action with this name. */
  hasAction?: string;
  /** Maximum matches returned (default 20, max 100). */
  limit?: number;
}

export interface UiQueryMatch {
  id: string;
  ref?: string;
  kind: string;
  label?: string;
  parentId?: string;
  state?: Record<string, UiStatePrimitive>;
  actions?: string[];
  hasMore?: boolean;
  untrustedSource?: string;
}

export interface UiQueryResponse {
  protocol: 'autp';
  protocolVersion: typeof AUTP_PROTOCOL_VERSION;
  revision: number;
  matches: UiQueryMatch[];
  totalMatched: number;
  truncated: boolean;
}

export interface UiActRequest {
  /** Target node stable `id` or snapshot `ref` (using `ref` requires `expectedRevision`). */
  nodeId: string;
  /** Action name declared on the target node. */
  action: string;
  /** Optional structured arguments matching the action's `paramsSchema`. */
  args?: Record<string, unknown>;
  /** Optimistic concurrency check: fails with `stale_revision` if host revision moved. */
  expectedRevision?: number;
  /** Optional rationale displayed on confirmation cards and audit trails. */
  reason?: string;
}

export interface UiTreeDiff {
  fromRevision: number;
  toRevision: number;
  addedIds: string[];
  removedIds: string[];
  updatedIds: string[];
  focusChanged?: { from?: string; to?: string };
}

export interface UiActResponse {
  protocol: 'autp';
  protocolVersion: typeof AUTP_PROTOCOL_VERSION;
  ok: boolean;
  revision: number;
  status: 'executed' | 'confirmation_required' | 'denied';
  code?: UiTreeErrorCode;
  message?: string;
  /** Resolved stable node ID and action executed or requested. */
  nodeId?: string;
  action?: string;
  risk?: UiActionRisk;
  /** Structured tree diff so callers avoid a mandatory follow-up `ui.inspect`. */
  diff?: UiTreeDiff;
  /** Updated subtree for the affected node (or its parent if removed). */
  updatedNode?: UiTreeNode;
  updatedCompact?: string;
}

/** Optional visual escape-hatch request for nodes declaring `visualFallback: true`. */
export interface UiCaptureRequest {
  /** Target node stable `id` or snapshot `ref` (using `ref` requires `expectedRevision`). */
  nodeId: string;
  /** Optimistic concurrency check matching the latest `ui.inspect` revision. */
  expectedRevision?: number;
  /** Optional pixel padding around the node's bounding box (0–48). */
  padding?: number;
  /** Optional max output dimension in pixels (320–1600). */
  maxDimension?: number;
}

export interface UiCaptureResponse {
  protocol: 'autp';
  protocolVersion: typeof AUTP_PROTOCOL_VERSION;
  ok: boolean;
  revision: number;
  nodeId?: string;
  kind?: string;
  mime?: 'image/png' | 'image/jpeg';
  base64?: string;
  width?: number;
  height?: number;
  redacted?: boolean;
  code?: UiTreeErrorCode;
  message?: string;
}

export class UiTreeError extends Error {
  constructor(
    public readonly code: UiTreeErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'UiTreeError';
  }
}
