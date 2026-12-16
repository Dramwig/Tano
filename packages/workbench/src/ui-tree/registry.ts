// SPDX-License-Identifier: Apache-2.0
import {
  AUTP_PROTOCOL_VERSION,
  computeUiTreeDiff,
  evaluateUiActionPolicy,
  indexAndPruneUiTree,
  renderUiTreeCompact,
  UI_TREE_LIMITS,
  UiTreeError,
  validateActionArgs,
  type IndexedUiTree,
  type UiAccessLevel,
  type UiActRequest,
  type UiActResponse,
  type UiCaptureRequest,
  type UiCaptureResponse,
  type UiInspectRequest,
  type UiInspectResponse,
  type UiQueryMatch,
  type UiQueryRequest,
  type UiQueryResponse,
  type UiTreeCapabilities,
  type UiTreeNode,
} from '@tano.page/protocol/ui-tree';
import { UiNodeLiveRegistry } from './vue/live-registry';
import type { UiLiveRegistryLike } from './vue/types';

export interface UiTreeActionResult {
  message?: string;
}

/**
 * Composable subtree provider contract (Layer 3 extensibility hook).
 * Core views (document outline, data table views) and v2 plugins register
 * against a mount node ID to attach semantic children and node-scoped actions.
 */
export interface UiTreeSubtreeProvider {
  readonly id: string;
  /** Static mount node ID (exact match). Optional when `matchNode` is supplied. */
  readonly mountNodeId?: string;
  /** Dynamic matcher for families of nodes (e.g. every `document_tab` or `plugin_tab`). */
  matchNode?(node: UiTreeNode): boolean;
  /** Returns true if this provider owns executing actions on the given descendant nodeId. */
  ownsNode?(nodeId: string): boolean;
  /** Optional namespace prefix enforced by host for untrusted/plugin providers. */
  readonly untrustedSource?: string;
  provideChildren(mountNodeId: string, mountNode: UiTreeNode): Promise<UiTreeNode[]> | UiTreeNode[];
  executeAction?(
    nodeId: string,
    action: string,
    args: Record<string, unknown>,
  ): Promise<UiTreeActionResult | void> | UiTreeActionResult | void;
}

export interface UiTreeRootProvider {
  readonly hostName?: string;
  readonly hostVersion?: string;
  readonly supportsVisualFallback?: boolean;
  buildRoot(): { root: UiTreeNode; focusedNodeId?: string };
  executeAction(
    nodeId: string,
    action: string,
    args: Record<string, unknown>,
  ): Promise<UiTreeActionResult | void> | UiTreeActionResult | void;
}

export interface UiActOptions {
  access: UiAccessLevel;
  /** True only after explicit human confirmation (e.g. clicking Apply on a confirmation card). */
  allowConfirmed?: boolean;
}

export interface UiTreeCaptureOutput {
  mime: 'image/png' | 'image/jpeg';
  base64: string;
  width: number;
  height: number;
  redacted?: boolean;
}

export type UiTreeCaptureHandler = (
  node: UiTreeNode,
  options: { padding?: number; maxDimension?: number; element?: HTMLElement | null },
) => Promise<UiTreeCaptureOutput>;

export interface UiVisualStateRequest {
  nodeId?: string;
  expectedRevision?: number;
}

export interface UiVisualStateResponse {
  protocol: 'autp';
  protocolVersion: string;
  ok: boolean;
  revision: number;
  nodeId?: string;
  kind?: string;
  data?: unknown;
  code?: string;
  message?: string;
}

export type UiTreeVisualStateProvider = (options: {
  node?: UiTreeNode;
  element?: HTMLElement | null;
}) => Promise<unknown> | unknown;

/** Structural interface avoiding nominal private-field conflicts across monorepo symlinks. */
export interface UiTreeHostLike {
  capabilities(): UiTreeCapabilities;
  bumpRevision(): number;
  getRevision(): number;
  registerProvider(provider: UiTreeSubtreeProvider): () => void;
  setCaptureHandler(handler?: UiTreeCaptureHandler): () => void;
  setVisualStateProvider?(provider?: UiTreeVisualStateProvider): () => void;
  hasVisualStateProvider?(): boolean;
  getLiveRegistry?(): UiLiveRegistryLike;
  resolveNodeElement?(nodeId: string): HTMLElement | null;
  inspect(request?: UiInspectRequest): Promise<UiInspectResponse>;
  query(request?: UiQueryRequest): Promise<UiQueryResponse>;
  act(request: UiActRequest, options: UiActOptions): Promise<UiActResponse>;
  capture(request: UiCaptureRequest): Promise<UiCaptureResponse>;
  visualState?(request?: UiVisualStateRequest): Promise<UiVisualStateResponse>;
}

const PROVIDER_TIMEOUT_MS = 1500;

async function withTimeout<T>(promise: Promise<T> | T, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Provider 超时（>${ms}ms）`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class WorkbenchUiTreeHost implements UiTreeHostLike {
  private revision = 1;
  private lastBaseDigest?: {
    revision: number;
    digest: string;
  };
  private lastSnapshot?: {
    revision: number;
    focusedNodeId?: string;
    indexed: IndexedUiTree;
  };
  private readonly providers = new Map<string, UiTreeSubtreeProvider>();
  private readonly liveRegistry = new UiNodeLiveRegistry();
  private captureHandler?: UiTreeCaptureHandler;
  private visualStateProvider?: UiTreeVisualStateProvider;

  constructor(private readonly rootProvider: UiTreeRootProvider) {
    this.liveRegistry.onChange(() => {
      this.bumpRevision();
    });
  }

  getLiveRegistry(): UiLiveRegistryLike {
    return this.liveRegistry;
  }

  resolveNodeElement(nodeId: string): HTMLElement | null {
    return this.liveRegistry.resolveElement(nodeId);
  }

  capabilities(): UiTreeCapabilities {
    return {
      protocol: 'autp',
      protocolVersion: AUTP_PROTOCOL_VERSION,
      formats: ['compact', 'json'],
      supportsRefs: true,
      supportsDiff: true,
      supportsVisualFallback: !!this.captureHandler,
      supportsPlugins: true,
      ...(this.rootProvider.hostName ? { hostName: this.rootProvider.hostName } : {}),
      ...(this.rootProvider.hostVersion ? { hostVersion: this.rootProvider.hostVersion } : {}),
    };
  }

  setCaptureHandler(handler?: UiTreeCaptureHandler): () => void {
    this.captureHandler = handler;
    return () => {
      if (this.captureHandler === handler) {
        this.captureHandler = undefined;
      }
    };
  }

  setVisualStateProvider(provider?: UiTreeVisualStateProvider): () => void {
    this.visualStateProvider = provider;
    return () => {
      if (this.visualStateProvider === provider) {
        this.visualStateProvider = undefined;
      }
    };
  }

  hasVisualStateProvider(): boolean {
    return !!this.visualStateProvider;
  }

  bumpRevision(): number {
    this.revision += 1;
    return this.revision;
  }

  getRevision(): number {
    return this.revision;
  }

  registerProvider(provider: UiTreeSubtreeProvider): () => void {
    this.providers.set(provider.id, provider);
    this.bumpRevision();
    return () => {
      if (this.providers.get(provider.id) === provider) {
        this.providers.delete(provider.id);
        this.bumpRevision();
      }
    };
  }

  private async composeTree(
    expandTargetId?: string,
    expandLazyAria = false,
  ): Promise<{ root: UiTreeNode; focusedNodeId?: string }> {
    const built = this.rootProvider.buildRoot();
    let composedRoot = built.root;

    if (this.providers.size) {
      const allProviders = [...this.providers.values()];

      const matchingProviders = (node: UiTreeNode): UiTreeSubtreeProvider[] =>
        allProviders.filter(
          provider =>
            (provider.mountNodeId !== undefined && provider.mountNodeId === node.id) ||
            (provider.matchNode ? provider.matchNode(node) : false),
        );

      const attach = async (node: UiTreeNode): Promise<UiTreeNode> => {
        const mounted = matchingProviders(node);
        const children = node.children ? await Promise.all(node.children.map(attach)) : [];
        let hasMore = node.hasMore;

        if (mounted.length) {
          // Expand mounted subtree providers when explicitly inspecting that node/subtree or running ui.query.
          if (
            expandLazyAria ||
            expandTargetId === node.id ||
            (expandTargetId && expandTargetId.startsWith(`${node.id}:`))
          ) {
            for (const provider of mounted) {
              try {
                const extra = await withTimeout(provider.provideChildren(node.id, node), PROVIDER_TIMEOUT_MS);
                for (const item of extra) {
                  children.push(
                    provider.untrustedSource && !item.untrustedSource
                      ? { ...item, untrustedSource: provider.untrustedSource }
                      : item,
                  );
                }
              } catch (error) {
                children.push({
                  id: `${node.id}:provider-error:${provider.id}`,
                  kind: 'error',
                  label: error instanceof Error ? error.message : String(error),
                });
              }
            }
          } else {
            hasMore = true;
          }
        }

        return {
          ...node,
          ...(children.length ? { children } : {}),
          ...(hasMore ? { hasMore: true } : {}),
        };
      };

      composedRoot = await attach(composedRoot);
    }

    // Overlay & attach component-native live Vue nodes (`v-ui-node` / `useUiNode`) + Tier 0 ARIA/Portals.
    composedRoot = this.liveRegistry.mergeIntoTree(composedRoot, {
      supportsVisualFallback: !!this.captureHandler || !!this.rootProvider.supportsVisualFallback,
      expandTargetId,
      expandLazyAria,
    });

    return {
      root: composedRoot,
      focusedNodeId: built.focusedNodeId,
    };
  }

  private computeTreeDigest(root: UiTreeNode, focusedNodeId?: string): string {
    const parts: string[] = [focusedNodeId ?? ''];
    const walk = (node: UiTreeNode) => {
      parts.push(
        `${node.id}\u0001${node.kind}\u0001${node.label ?? ''}\u0001${node.state ? JSON.stringify(node.state) : ''}`,
      );
      for (const child of node.children ?? []) walk(child);
    };
    walk(root);
    return parts.join('\n');
  }

  /**
   * MVCC concurrency guard: detects out-of-band UI mutations (human clicks,
   * store updates, zero-JS portals opening/closing) and advances `revision`
   * before evaluating `expectedRevision` or reusing positional `ref`s.
   */
  private async syncExternalRevision(): Promise<{ root: UiTreeNode; focusedNodeId?: string }> {
    const base = await this.composeTree(undefined, false);
    const digest = this.computeTreeDigest(base.root, base.focusedNodeId);
    if (
      this.lastBaseDigest &&
      this.lastBaseDigest.digest !== digest &&
      this.lastBaseDigest.revision === this.revision
    ) {
      this.bumpRevision();
    }
    this.lastBaseDigest = { revision: this.revision, digest };
    return base;
  }

  private async captureFullSnapshot(expandTargetId?: string, expandLazyAria = false) {
    const base = await this.syncExternalRevision();
    let composed =
      !expandTargetId && !expandLazyAria
        ? base
        : await this.composeTree(expandTargetId, expandLazyAria);
    let indexed = indexAndPruneUiTree(composed.root, { maxDepth: UI_TREE_LIMITS.maxDepth });
    // If targeting a specific node (e.g. `data-autp-id` inside a lazy landmark) that wasn't
    // expanded yet, retry once with lazy ARIA expanded so direct targeting never misses.
    if (expandTargetId && !expandLazyAria && !/^n[1-9][0-9]*$/.test(expandTargetId) && !indexed.byId.has(expandTargetId)) {
      composed = await this.composeTree(expandTargetId, true);
      indexed = indexAndPruneUiTree(composed.root, { maxDepth: UI_TREE_LIMITS.maxDepth });
    }
    const snapshot = {
      revision: this.revision,
      focusedNodeId: composed.focusedNodeId,
      indexed,
    };
    this.lastSnapshot = snapshot;
    return snapshot;
  }

  private resolveTargetNode(
    nodeIdOrRef: string,
    snapshot: { revision: number; indexed: IndexedUiTree },
    expectedRevision?: number,
  ): UiTreeNode {
    const trimmed = nodeIdOrRef.trim();
    if (!trimmed) {
      throw new UiTreeError('invalid_args', '缺少有效的 nodeId');
    }
    if (/^n[1-9][0-9]*$/.test(trimmed)) {
      if (expectedRevision !== undefined && expectedRevision !== snapshot.revision) {
        throw new UiTreeError(
          'stale_revision',
          `界面版本已变更（期望 rev=${expectedRevision}，当前 rev=${snapshot.revision}），请重新 ui.inspect`,
        );
      }
      const byRef = snapshot.indexed.byRef.get(trimmed);
      if (byRef) return byRef;
    }
    const byId = snapshot.indexed.byId.get(trimmed);
    if (!byId) {
      throw new UiTreeError('node_not_found', `未找到 UI 节点：${trimmed}`);
    }
    return byId;
  }

  async inspect(request: UiInspectRequest = {}): Promise<UiInspectResponse> {
    const depth = Math.max(0, Math.min(request.depth ?? UI_TREE_LIMITS.defaultDepth, UI_TREE_LIMITS.maxDepth));
    const format = request.format ?? 'compact';

    const full = await this.captureFullSnapshot(request.nodeId);
    let targetRaw = full.indexed.root;
    if (request.nodeId) {
      targetRaw = this.resolveTargetNode(request.nodeId, full);
    }

    const pruned = indexAndPruneUiTree(targetRaw, { maxDepth: depth });
    // Keep refs consistent with the latest inspect output so follow-up `ui.act({ nodeId: "n3", expectedRevision })` works.
    this.lastSnapshot = {
      revision: full.revision,
      focusedNodeId: full.focusedNodeId,
      indexed: request.nodeId ? full.indexed : pruned,
    };
    if (request.nodeId) {
      // Merge inspected subtree refs into lastSnapshot lookup.
      for (const [ref, node] of pruned.byRef.entries()) {
        this.lastSnapshot.indexed.byRef.set(ref, node);
      }
    }

    if (format === 'json') {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        revision: full.revision,
        ...(full.focusedNodeId ? { focusedNodeId: full.focusedNodeId } : {}),
        ...(pruned.truncated ? { truncated: true } : {}),
        root: pruned.root,
      };
    }

    const rendered = renderUiTreeCompact(pruned.root, {
      revision: full.revision,
      focusedNodeId: full.focusedNodeId,
      includeActionSchemas: !!request.includeActionSchemas,
      maxBytes: request.maxBytes,
    });
    return {
      protocol: 'autp',
      protocolVersion: AUTP_PROTOCOL_VERSION,
      revision: full.revision,
      ...(full.focusedNodeId ? { focusedNodeId: full.focusedNodeId } : {}),
      ...(pruned.truncated || rendered.truncated ? { truncated: true } : {}),
      compact: rendered.text,
    };
  }

  async query(request: UiQueryRequest = {}): Promise<UiQueryResponse> {
    const limit = Math.max(1, Math.min(request.limit ?? UI_TREE_LIMITS.defaultQueryLimit, UI_TREE_LIMITS.maxQueryLimit));
    const full = await this.captureFullSnapshot(undefined, true);
    const labelNeedle = request.labelContains?.trim().toLocaleLowerCase();
    const matches: UiQueryMatch[] = [];
    let totalMatched = 0;

    for (const node of full.indexed.byId.values()) {
      if (request.kind && node.kind !== request.kind) continue;
      if (labelNeedle) {
        const hay = `${node.label ?? ''} ${node.id}`.toLocaleLowerCase();
        if (!hay.includes(labelNeedle)) continue;
      }
      if (request.hasAction && !node.actions?.some(a => a.name === request.hasAction)) continue;

      totalMatched += 1;
      if (matches.length < limit) {
        matches.push({
          id: node.id,
          ...(node.ref ? { ref: node.ref } : {}),
          kind: node.kind,
          ...(node.label !== undefined ? { label: node.label } : {}),
          ...(full.indexed.parentById.get(node.id) ? { parentId: full.indexed.parentById.get(node.id) } : {}),
          ...(node.state ? { state: node.state } : {}),
          ...(node.actions?.length ? { actions: node.actions.map(a => a.name) } : {}),
          ...(node.hasMore ? { hasMore: true } : {}),
          ...(node.untrustedSource ? { untrustedSource: node.untrustedSource } : {}),
        });
      }
    }

    return {
      protocol: 'autp',
      protocolVersion: AUTP_PROTOCOL_VERSION,
      revision: full.revision,
      matches,
      totalMatched,
      truncated: totalMatched > matches.length,
    };
  }

  async act(request: UiActRequest, options: UiActOptions): Promise<UiActResponse> {
    const isRef = /^n[1-9][0-9]*$/.test(request.nodeId.trim());
    if (isRef && request.expectedRevision === undefined) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        status: 'denied',
        code: 'invalid_args',
        message: `使用短句柄 "${request.nodeId}" 时必须提供 expectedRevision，请使用稳定节点 ID 或附上最近一次 inspect 的 revision`,
      };
    }

    // Sync out-of-band human/DOM mutations BEFORE checking expectedRevision or reusing refs.
    await this.syncExternalRevision();
    if (request.expectedRevision !== undefined && request.expectedRevision !== this.revision) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        status: 'denied',
        code: 'stale_revision',
        message: `界面版本已变更（期望 rev=${request.expectedRevision}，当前 rev=${this.revision}），请重新调用 ui.inspect`,
      };
    }

    const before =
      isRef && this.lastSnapshot && this.lastSnapshot.revision === this.revision
        ? this.lastSnapshot
        : await this.captureFullSnapshot(request.nodeId);

    let targetNode: UiTreeNode;
    try {
      targetNode = this.resolveTargetNode(request.nodeId, before, request.expectedRevision);
    } catch (error) {
      const code = error instanceof UiTreeError ? error.code : 'node_not_found';
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        status: 'denied',
        code,
        message: error instanceof Error ? error.message : String(error),
      };
    }

    const descriptor = targetNode.actions?.find(a => a.name === request.action);
    if (!descriptor) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        status: 'denied',
        code: 'action_not_supported',
        nodeId: targetNode.id,
        action: request.action,
        message: `节点 ${targetNode.id} 当前不支持动作 "${request.action}"`,
      };
    }

    const args = request.args ?? {};
    try {
      validateActionArgs(descriptor, args);
    } catch (error) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        status: 'denied',
        code: 'invalid_args',
        nodeId: targetNode.id,
        action: descriptor.name,
        risk: descriptor.risk,
        message: error instanceof Error ? error.message : String(error),
      };
    }

    const decision = evaluateUiActionPolicy(descriptor.risk, options.access);
    if (decision === 'deny') {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        status: 'denied',
        code: 'access_denied',
        nodeId: targetNode.id,
        action: descriptor.name,
        risk: descriptor.risk,
        message: `当前访问权限（${options.access}）不允许执行风险级别为 ${descriptor.risk} 的 UI 动作`,
      };
    }
    if (decision === 'confirm' && !options.allowConfirmed) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        status: 'confirmation_required',
        code: 'confirmation_required',
        nodeId: targetNode.id,
        action: descriptor.name,
        risk: descriptor.risk,
        message: `动作 ${descriptor.name}（${descriptor.description}）属于 ${descriptor.risk} 级别，需要用户确认后才能执行`,
      };
    }

    const parentId = before.indexed.parentById.get(targetNode.id);
    let actionResult: UiTreeActionResult | void = undefined;
    try {
      let handled = false;
      const liveAttempt = await this.liveRegistry.executeAction(targetNode.id, descriptor.name, args);
      if (liveAttempt.handled) {
        actionResult = liveAttempt.result;
        handled = true;
        // Let Vue reactive DOM updates flush before computing the post-action diff.
        await Promise.resolve();
      }
      if (!handled) {
        for (const provider of this.providers.values()) {
          if (!provider.executeAction) continue;
          const owned =
            (provider.ownsNode && provider.ownsNode(targetNode.id)) ||
            (provider.mountNodeId !== undefined && targetNode.id.startsWith(`${provider.mountNodeId}:`));
          if (owned) {
            actionResult = await provider.executeAction(targetNode.id, descriptor.name, args);
            handled = true;
            break;
          }
        }
      }
      if (!handled) {
        actionResult = await this.rootProvider.executeAction(targetNode.id, descriptor.name, args);
      }
    } catch (error) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        status: 'denied',
        code: error instanceof UiTreeError ? error.code : 'provider_error',
        nodeId: targetNode.id,
        action: descriptor.name,
        risk: descriptor.risk,
        message: error instanceof Error ? error.message : String(error),
      };
    }

    const fromRevision = before.revision;
    const toRevision = this.bumpRevision();
    const after = await this.captureFullSnapshot();
    const diff = computeUiTreeDiff(
      { revision: fromRevision, focusedNodeId: before.focusedNodeId, byId: before.indexed.byId },
      { revision: toRevision, focusedNodeId: after.focusedNodeId, byId: after.indexed.byId },
    );

    const updatedNode =
      after.indexed.byId.get(targetNode.id) ??
      (parentId ? after.indexed.byId.get(parentId) : undefined) ??
      after.indexed.root;
    const updatedCompact = renderUiTreeCompact(updatedNode, {
      revision: toRevision,
      focusedNodeId: after.focusedNodeId,
      maxBytes: 8_000,
    }).text;

    return {
      protocol: 'autp',
      protocolVersion: AUTP_PROTOCOL_VERSION,
      ok: true,
      revision: toRevision,
      status: 'executed',
      nodeId: targetNode.id,
      action: descriptor.name,
      risk: descriptor.risk,
      ...(actionResult?.message ? { message: actionResult.message } : {}),
      diff,
      updatedNode,
      updatedCompact,
    };
  }

  async capture(request: UiCaptureRequest): Promise<UiCaptureResponse> {
    if (!this.captureHandler) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        code: 'capture_unavailable',
        message: '当前宿主未注册视觉逃生舱截图处理器（ui.capture 不可用）',
      };
    }

    const trimmed = request.nodeId?.trim() ?? '';
    const isRef = /^n[1-9][0-9]*$/.test(trimmed);
    if (isRef && request.expectedRevision === undefined) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        code: 'invalid_args',
        message: `使用短句柄 "${trimmed}" 截图时必须提供 expectedRevision`,
      };
    }

    await this.syncExternalRevision();
    if (request.expectedRevision !== undefined && request.expectedRevision !== this.revision) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        code: 'stale_revision',
        message: `界面版本已变更（期望 rev=${request.expectedRevision}，当前 rev=${this.revision}），请重新调用 ui.inspect`,
      };
    }

    const snap =
      isRef && this.lastSnapshot && this.lastSnapshot.revision === this.revision
        ? this.lastSnapshot
        : await this.captureFullSnapshot(trimmed);

    let targetNode: UiTreeNode;
    try {
      targetNode = this.resolveTargetNode(trimmed, snap, request.expectedRevision);
    } catch (error) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        code: error instanceof UiTreeError ? error.code : 'node_not_found',
        message: error instanceof Error ? error.message : String(error),
      };
    }

    try {
      const padding =
        typeof request.padding === 'number' && Number.isFinite(request.padding)
          ? Math.max(0, Math.min(48, Math.round(request.padding)))
          : undefined;
      const maxDimension =
        typeof request.maxDimension === 'number' && Number.isFinite(request.maxDimension)
          ? Math.max(320, Math.min(1600, Math.round(request.maxDimension)))
          : undefined;
      const element = this.resolveNodeElement(targetNode.id);
      const captured = await this.captureHandler(targetNode, { padding, maxDimension, element });
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: true,
        revision: this.revision,
        nodeId: targetNode.id,
        kind: targetNode.kind,
        mime: captured.mime,
        base64: captured.base64,
        width: captured.width,
        height: captured.height,
        redacted: captured.redacted ?? true,
      };
    } catch (error) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        nodeId: targetNode.id,
        kind: targetNode.kind,
        code: 'provider_error',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async visualState(request: UiVisualStateRequest = {}): Promise<UiVisualStateResponse> {
    const trimmed = request.nodeId?.trim() ?? '';
    const isRef = trimmed !== '' && /^n[1-9][0-9]*$/.test(trimmed);
    if (isRef && request.expectedRevision === undefined) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        code: 'invalid_args',
        message: `使用短句柄 "${trimmed}" 查询视觉状态时必须提供 expectedRevision`,
      };
    }

    await this.syncExternalRevision();
    if (request.expectedRevision !== undefined && request.expectedRevision !== this.revision) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        code: 'stale_revision',
        message: `界面版本已变更（期望 rev=${request.expectedRevision}，当前 rev=${this.revision}），请重新调用 ui.inspect`,
      };
    }

    let targetNode: UiTreeNode | undefined;
    if (trimmed) {
      const snap =
        isRef && this.lastSnapshot && this.lastSnapshot.revision === this.revision
          ? this.lastSnapshot
          : await this.captureFullSnapshot(trimmed);
      try {
        targetNode = this.resolveTargetNode(trimmed, snap, request.expectedRevision);
      } catch (error) {
        return {
          protocol: 'autp',
          protocolVersion: AUTP_PROTOCOL_VERSION,
          ok: false,
          revision: this.revision,
          code: error instanceof UiTreeError ? error.code : 'node_not_found',
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }

    const element = targetNode ? this.resolveNodeElement(targetNode.id) : null;

    try {
      if (this.visualStateProvider) {
        const data = await this.visualStateProvider({ node: targetNode, element });
        return {
          protocol: 'autp',
          protocolVersion: AUTP_PROTOCOL_VERSION,
          ok: true,
          revision: this.revision,
          ...(targetNode ? { nodeId: targetNode.id, kind: targetNode.kind } : {}),
          data,
        };
      }

      const fallbackData = readDefaultDomVisualState(targetNode, element);
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: true,
        revision: this.revision,
        ...(targetNode ? { nodeId: targetNode.id, kind: targetNode.kind } : {}),
        data: fallbackData,
      };
    } catch (error) {
      return {
        protocol: 'autp',
        protocolVersion: AUTP_PROTOCOL_VERSION,
        ok: false,
        revision: this.revision,
        ...(targetNode ? { nodeId: targetNode.id, kind: targetNode.kind } : {}),
        code: 'provider_error',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

function readDefaultDomVisualState(node?: UiTreeNode, element?: HTMLElement | null): Record<string, unknown> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { available: false };
  }
  if (node) {
    if (!element || !element.isConnected) {
      return {
        available: true,
        mounted: false,
        nodeId: node.id,
        kind: node.kind,
      };
    }
    const r = element.getBoundingClientRect();
    const cs = window.getComputedStyle(element);
    return {
      available: true,
      mounted: true,
      nodeId: node.id,
      kind: node.kind,
      visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0,
      rect: {
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height),
      },
      overflowX: element.scrollWidth > element.clientWidth + 1,
      overflowY: element.scrollHeight > element.clientHeight + 1,
      scrollTop: Math.round(element.scrollTop),
      scrollHeight: Math.round(element.scrollHeight),
      styles: {
        fontSize: cs.fontSize,
        lineHeight: cs.lineHeight,
        maxWidth: cs.maxWidth,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
      },
    };
  }
  const rootEl = document.documentElement;
  const themeAttr = rootEl.dataset.theme ?? '';
  const themeMode = themeAttr === 'dark' ? 'dark' : themeAttr === 'light' ? 'light' : 'unknown';
  return {
    available: true,
    themeMode,
    viewport: {
      width: Math.round(window.innerWidth),
      height: Math.round(window.innerHeight),
      devicePixelRatio: Number((window.devicePixelRatio || 1).toFixed(2)),
    },
  };
}
