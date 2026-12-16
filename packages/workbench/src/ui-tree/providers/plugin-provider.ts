// SPDX-License-Identifier: Apache-2.0
import type { PluginViewNode } from '@tano.page/protocol';
import type { PluginUiTreeContext, PluginUiTreeLocation } from '@tano.page/protocol/plugin-sdk';
import { UiTreeError, type UiActionDescriptor, type UiTreeNode } from '@tano.page/protocol/ui-tree';
import type { UiTreeSubtreeProvider } from '../registry';

export type { PluginUiTreeContext, PluginUiTreeLocation };

export interface MarkdownCodeBlockMatch {
  blockIndex: number;
  language: string;
  source: string;
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
  line: number;
}

export interface PluginViewSnapshotForUiTree {
  pluginId: string;
  viewId: string;
  instanceId: string;
  status: string;
  label?: string;
  location?: PluginUiTreeLocation;
  tree?: PluginViewNode;
  hasUiTreeProvider?: boolean;
  /** For documentHeader / documentFooter slots: false hides the slot cleanly. */
  visible?: boolean;
}

export interface PluginCodeBlockInstanceForUiTree {
  pluginId: string;
  viewId: string;
  instanceId: string;
  status: string;
  label?: string;
  fileId: string;
  blockIndex: number;
  from: number;
  to: number;
  contentFrom?: number;
  contentTo?: number;
  line?: number;
  language: string;
  source: string;
  readonly?: boolean;
  hasUiTreeProvider?: boolean;
  tree?: PluginViewNode;
}

export interface PluginUiTreeProviderDeps {
  getPluginView(tabId: string): PluginViewSnapshotForUiTree | undefined;
  getSidebarPluginView?(viewKey: string): PluginViewSnapshotForUiTree | undefined;
  getDocumentSlotViews?(
    tabId: string,
    location: 'documentHeader' | 'documentFooter' | 'documentSidebar',
    options?: { active?: boolean },
  ): readonly PluginViewSnapshotForUiTree[];
  getDocumentCodeBlocks?(
    tabId: string,
    options?: { sourceMode?: boolean },
  ): readonly PluginCodeBlockInstanceForUiTree[];
  triggerPluginAction(
    pluginId: string,
    instanceId: string,
    viewId: string,
    action: string,
    values?: Record<string, string>,
  ): Promise<void> | void;
  queryCustomUiTree?(
    pluginId: string,
    viewId: string,
    context?: PluginUiTreeContext,
  ): Promise<unknown[]>;
  executeCustomUiTreeAction?(
    pluginId: string,
    viewId: string,
    localNodeId: string,
    action: string,
    args: Record<string, unknown>,
    context?: PluginUiTreeContext,
  ): Promise<{ message?: string } | void>;
}

type EnforcedPluginRisk = 'read' | 'confirm' | 'destructive';

const RISK_RANK: Record<EnforcedPluginRisk, number> = {
  read: 0,
  confirm: 1,
  destructive: 2,
};

const MAX_PLUGIN_NODES = 100;
const MAX_DOCUMENT_CODE_BLOCKS = 40;
const PLUGIN_NODE_PREFIX = ':pv:';
const CUSTOM_PLUGIN_NODE_PREFIX = ':cpv:';
const PLUGIN_HEADER_PREFIX = ':pheader:';
const PLUGIN_FOOTER_PREFIX = ':pfooter:';
const PLUGIN_SIDEBAR_PREFIX = ':psidebar:';
const PLUGIN_BLOCK_PREFIX = ':pblock:';
const VALID_ACTION_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

interface CustomLookupEntry {
  mountNodeId: string;
  location: PluginUiTreeLocation;
  rawTabId?: string;
  viewKey?: string;
  pluginId: string;
  instanceId: string;
  viewId: string;
  localNodeId: string;
  context?: PluginUiTreeContext;
}

interface DeclarativeActionEntry {
  mountNodeId: string;
  location: PluginUiTreeLocation;
  rawTabId?: string;
  viewKey?: string;
  pluginId: string;
  instanceId: string;
  viewId: string;
  action: string;
  blockIndex?: number;
  language?: string;
}

function safeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._:/-]/g, '_').slice(0, 60);
}

function normalizePluginKind(rawKind: string): string {
  const trimmed = rawKind.trim();
  if (!trimmed) return 'plugin:item';
  if (trimmed.startsWith('plugin:')) return trimmed;
  const colonIdx = trimmed.indexOf(':');
  const suffix = colonIdx >= 0 ? trimmed.slice(colonIdx + 1) : trimmed;
  return `plugin:${suffix || 'item'}`;
}

function normalizePluginActionRisk(rawRisk: unknown): EnforcedPluginRisk {
  if (rawRisk === 'read') return 'read';
  if (rawRisk === 'destructive') return 'destructive';
  return 'confirm';
}

/**
 * Extracts fenced code blocks from Markdown source with exact UTF-16 offsets
 * so each code block instance in a document can be uniquely addressed by
 * `fileId` + `blockIndex` + position without cross-talk across identical languages.
 */
export function extractMarkdownCodeBlocks(content: string): MarkdownCodeBlockMatch[] {
  if (!content) return [];
  const results: MarkdownCodeBlockMatch[] = [];
  const len = content.length;
  let pos = 0;
  let lineNumber = 0;
  let blockIndex = 0;

  let openFenceChar = '';
  let openFenceLen = 0;
  let openLanguage = '';
  let openFrom = 0;
  let openContentFrom = 0;
  let openLine = 0;
  let inFrontmatter = false;

  while (pos <= len) {
    const nlIdx = content.indexOf('\n', pos);
    const lineEnd = nlIdx === -1 ? len : nlIdx;
    const rawLine = content.slice(pos, lineEnd);
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const nextPos = nlIdx === -1 ? len + 1 : nlIdx + 1;
    lineNumber += 1;

    if (lineNumber === 1 && line === '---') {
      inFrontmatter = true;
      pos = nextPos;
      continue;
    }
    if (inFrontmatter) {
      if (line === '---' || line === '...') {
        inFrontmatter = false;
      }
      pos = nextPos;
      continue;
    }

    if (!openFenceChar) {
      const openMatch = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (openMatch) {
        const fence = openMatch[1]!;
        const info = openMatch[2] ?? '';
        // CommonMark: backtick fence info strings cannot contain backticks.
        if (fence[0] !== '`' || !info.includes('`')) {
          openFenceChar = fence[0]!;
          openFenceLen = fence.length;
          openLanguage = info.trim().split(/\s+/, 1)[0]?.toLowerCase() ?? '';
          openFrom = pos;
          openContentFrom = nlIdx === -1 ? len : nlIdx + 1;
          openLine = lineNumber;
        }
      }
    } else {
      const closeMatch = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (
        closeMatch &&
        closeMatch[1]![0] === openFenceChar &&
        closeMatch[1]!.length >= openFenceLen
      ) {
        const contentTo = pos > openContentFrom
          ? (content[pos - 1] === '\n'
              ? (pos - 2 >= openContentFrom && content[pos - 2] === '\r' ? pos - 2 : pos - 1)
              : pos)
          : openContentFrom;
        results.push({
          blockIndex,
          language: openLanguage,
          source: content.slice(openContentFrom, contentTo),
          from: openFrom,
          to: lineEnd,
          contentFrom: openContentFrom,
          contentTo,
          line: openLine,
        });
        blockIndex += 1;
        openFenceChar = '';
        openFenceLen = 0;
        openLanguage = '';
      }
    }

    pos = nextPos;
  }

  // Handle unclosed fence at EOF consistently with CommonMark/ProseMirror.
  if (openFenceChar) {
    const contentTo = len;
    results.push({
      blockIndex,
      language: openLanguage,
      source: content.slice(openContentFrom, contentTo),
      from: openFrom,
      to: len,
      contentFrom: openContentFrom,
      contentTo,
      line: openLine,
    });
  }

  return results;
}

/**
 * Sanitizes custom AUTP nodes returned by an untrusted v2 plugin Worker:
 * - Forces namespaced IDs (`<containerNodeId>:cpv:<idx>_<safeId>`)
 * - Forces `plugin:` kind namespace & `untrustedSource = pluginId`
 * - Elevates any non-`read` action risk to at least `confirm`, preserves
 *   `destructive`, and enforces a monotonic risk floor per instance so plugins
 *   cannot downgrade risk dynamically between `ui.inspect` and `ui.act`.
 */
function sanitizeCustomPluginNodes(
  rawNodes: unknown[],
  options: {
    mountNodeId: string;
    containerNodeId: string;
    location: PluginUiTreeLocation;
    rawTabId?: string;
    viewKey?: string;
    pluginId: string;
    instanceId: string;
    viewId: string;
    context?: PluginUiTreeContext;
    counter: { value: number };
    customLookup: Map<string, CustomLookupEntry>;
    riskFloorByActionKey: Map<string, EnforcedPluginRisk>;
  },
  depth = 0,
): UiTreeNode[] {
  if (depth > 6) return [];
  const result: UiTreeNode[] = [];
  for (const item of rawNodes) {
    if (options.counter.value >= MAX_PLUGIN_NODES) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const rawId = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `node-${options.counter.value + 1}`;
    const rawKind = typeof rec.kind === 'string' && rec.kind.trim() ? rec.kind.trim() : 'item';
    const idx = ++options.counter.value;
    const safeLocal = safeSegment(rawId);
    const namespacedId = `${options.containerNodeId}${CUSTOM_PLUGIN_NODE_PREFIX}${idx}_${safeLocal}`;
    options.customLookup.set(namespacedId, {
      mountNodeId: options.mountNodeId,
      location: options.location,
      rawTabId: options.rawTabId,
      viewKey: options.viewKey,
      pluginId: options.pluginId,
      instanceId: options.instanceId,
      viewId: options.viewId,
      localNodeId: rawId,
      context: options.context,
    });

    let safeState: Record<string, string | number | boolean | null> | undefined;
    if (rec.state && typeof rec.state === 'object' && !Array.isArray(rec.state)) {
      const entries = Object.entries(rec.state as Record<string, unknown>)
        .slice(0, 12)
        .filter(([, v]) => v === null || ['string', 'number', 'boolean'].includes(typeof v))
        .map(([k, v]) => [k.slice(0, 40), typeof v === 'string' ? v.slice(0, 120) : v] as const);
      if (entries.length) safeState = Object.fromEntries(entries) as Record<string, string | number | boolean | null>;
    }

    let safeActions: UiActionDescriptor[] | undefined;
    if (Array.isArray(rec.actions)) {
      const parsed: UiActionDescriptor[] = [];
      for (const act of rec.actions.slice(0, 10)) {
        if (!act || typeof act !== 'object' || Array.isArray(act)) continue;
        const a = act as Record<string, unknown>;
        if (typeof a.name !== 'string' || !VALID_ACTION_NAME_RE.test(a.name)) continue;
        const candidateRisk = normalizePluginActionRisk(a.risk);
        const floorKey = `${options.pluginId}\0${options.instanceId}\0${options.viewId}\0${rawId}\0${a.name}`;
        const prevRisk = options.riskFloorByActionKey.get(floorKey);
        const enforcedRisk =
          prevRisk && RISK_RANK[prevRisk] > RISK_RANK[candidateRisk] ? prevRisk : candidateRisk;
        options.riskFloorByActionKey.set(floorKey, enforcedRisk);
        parsed.push({
          name: a.name,
          description:
            typeof a.description === 'string' && a.description.trim()
              ? a.description.trim().slice(0, 200)
              : `插件「${options.pluginId}」动作 ${a.name}`,
          risk: enforcedRisk,
          ...(a.paramsSchema && typeof a.paramsSchema === 'object' && !Array.isArray(a.paramsSchema)
            ? { paramsSchema: a.paramsSchema as Record<string, unknown> }
            : {}),
        });
      }
      if (parsed.length) safeActions = parsed;
    }

    const children = Array.isArray(rec.children)
      ? sanitizeCustomPluginNodes(rec.children, options, depth + 1)
      : [];

    result.push({
      id: namespacedId,
      kind: normalizePluginKind(rawKind),
      ...(typeof rec.label === 'string' && rec.label ? { label: rec.label.slice(0, 120) } : {}),
      ...(safeState ? { state: safeState } : {}),
      ...(safeActions ? { actions: safeActions } : {}),
      ...(children.length ? { children } : {}),
      untrustedSource: options.pluginId,
    });
  }
  return result;
}

/**
 * Projects a v2 plugin's declarative `PluginViewNode` tree into sandboxed AUTP
 * nodes (tagged with `untrustedSource: pluginId`). Button nodes automatically
 * expose a `trigger_action` action guarded with `risk: 'confirm'`.
 */
export function projectPluginViewNodeToAutp(
  node: PluginViewNode,
  options: {
    mountNodeId: string;
    containerNodeId?: string;
    location?: PluginUiTreeLocation;
    rawTabId?: string;
    viewKey?: string;
    blockIndex?: number;
    language?: string;
    pluginId: string;
    counter: { value: number };
    actionByNodeId: Map<string, DeclarativeActionEntry>;
    instanceId: string;
    viewId: string;
  },
): UiTreeNode | null {
  if (options.counter.value >= MAX_PLUGIN_NODES) return null;
  const idx = ++options.counter.value;
  const containerId = options.containerNodeId ?? options.mountNodeId;
  const id = `${containerId}${PLUGIN_NODE_PREFIX}${idx}`;

  if (node.type === 'stack') {
    const children: UiTreeNode[] = [];
    for (const child of node.children) {
      const projected = projectPluginViewNodeToAutp(child, options);
      if (projected) children.push(projected);
    }
    return {
      id,
      kind: 'plugin:stack',
      untrustedSource: options.pluginId,
      ...(children.length ? { children } : {}),
    };
  }

  if (node.type === 'button') {
    options.actionByNodeId.set(id, {
      mountNodeId: options.mountNodeId,
      location: options.location ?? 'tab',
      rawTabId: options.rawTabId,
      viewKey: options.viewKey,
      blockIndex: options.blockIndex,
      language: options.language,
      pluginId: options.pluginId,
      instanceId: options.instanceId,
      viewId: options.viewId,
      action: node.action,
    });
    return {
      id,
      kind: 'plugin:button',
      label: node.label,
      state: { pluginAction: node.action },
      untrustedSource: options.pluginId,
      actions: [
        {
          name: 'trigger_action',
          description: `触发插件「${options.pluginId}」按钮动作「${node.label}」(${node.action})`,
          risk: 'confirm',
          paramsSchema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              values: { type: 'object' },
            },
          },
        },
      ],
    };
  }

  if (node.type === 'input') {
    return {
      id,
      kind: 'plugin:input',
      label: node.label,
      state: { key: node.key, value: node.value },
      untrustedSource: options.pluginId,
    };
  }

  if (node.type === 'table') {
    return {
      id,
      kind: 'plugin:table',
      label: node.columns.slice(0, 4).join(' | '),
      state: { columns: node.columns.length, rows: node.rows.length },
      untrustedSource: options.pluginId,
    };
  }

  return {
    id,
    kind: `plugin:${node.type}`,
    label: node.text,
    untrustedSource: options.pluginId,
  };
}

/**
 * Layer 3 plugin extensibility bridge (Level 2 AUTP channel for sandboxed views):
 * Mounts plugin subtrees at their actual host locations:
 * - `tab` (`plugin_tab`)
 * - `sidebar` (`sidebar:plugin:*`)
 * - `documentHeader`, `documentFooter`, `documentSidebar`, and per-instance `codeBlock`
 *   nodes under `document_tab` (each code block distinguished by `fileId` + `blockIndex` + position).
 *
 * Host DOM compiler never penetrates opaque-origin sandbox iframes; Level 2 is the sole channel.
 */
export function createPluginViewUiProvider(
  deps: PluginUiTreeProviderDeps,
): UiTreeSubtreeProvider {
  const actionByNodeId = new Map<string, DeclarativeActionEntry>();
  const customNodeLookup = new Map<string, CustomLookupEntry>();
  const riskFloorByActionKey = new Map<string, EnforcedPluginRisk>();
  const activeInstanceByPlugin = new Map<string, string>();

  function syncPluginInstanceFloor(pluginId: string, instanceId: string) {
    const prevInstance = activeInstanceByPlugin.get(pluginId);
    if (prevInstance && prevInstance !== instanceId) {
      const prefix = `${pluginId}\0${prevInstance}\0`;
      for (const key of riskFloorByActionKey.keys()) {
        if (key.startsWith(prefix)) riskFloorByActionKey.delete(key);
      }
    }
    activeInstanceByPlugin.set(pluginId, instanceId);
  }

  function purgeMountEntries(mountNodeId: string) {
    for (const [key, entry] of customNodeLookup.entries()) {
      if (entry.mountNodeId === mountNodeId || key.startsWith(`${mountNodeId}:`)) {
        customNodeLookup.delete(key);
      }
    }
    for (const [key, entry] of actionByNodeId.entries()) {
      if (entry.mountNodeId === mountNodeId || key.startsWith(`${mountNodeId}:`)) {
        actionByNodeId.delete(key);
      }
    }
  }

  function isTargetStillLive(entry: {
    location: PluginUiTreeLocation;
    rawTabId?: string;
    viewKey?: string;
    pluginId: string;
    instanceId: string;
    viewId: string;
    blockIndex?: number;
    language?: string;
  }): boolean {
    if (entry.location === 'tab') {
      if (!entry.rawTabId) return false;
      const live = deps.getPluginView(entry.rawTabId);
      return Boolean(
        live &&
          live.status === 'running' &&
          live.pluginId === entry.pluginId &&
          live.viewId === entry.viewId &&
          live.instanceId === entry.instanceId,
      );
    }

    if (entry.location === 'sidebar') {
      if (!entry.viewKey || !deps.getSidebarPluginView) return false;
      const live = deps.getSidebarPluginView(entry.viewKey);
      return Boolean(
        live &&
          live.status === 'running' &&
          live.pluginId === entry.pluginId &&
          live.viewId === entry.viewId &&
          live.instanceId === entry.instanceId,
      );
    }

    if (
      entry.location === 'documentHeader' ||
      entry.location === 'documentFooter' ||
      entry.location === 'documentSidebar'
    ) {
      if (!entry.rawTabId || !deps.getDocumentSlotViews) return false;
      const slots = deps.getDocumentSlotViews(entry.rawTabId, entry.location);
      return slots.some(
        (slot) =>
          slot.status === 'running' &&
          slot.visible !== false &&
          slot.pluginId === entry.pluginId &&
          slot.viewId === entry.viewId &&
          slot.instanceId === entry.instanceId,
      );
    }

    if (entry.location === 'codeBlock') {
      if (!entry.rawTabId || !deps.getDocumentCodeBlocks) return false;
      const blocks = deps.getDocumentCodeBlocks(entry.rawTabId);
      return blocks.some(
        (block) =>
          block.status === 'running' &&
          block.fileId === entry.rawTabId &&
          block.blockIndex === entry.blockIndex &&
          block.language === entry.language &&
          block.pluginId === entry.pluginId &&
          block.viewId === entry.viewId &&
          block.instanceId === entry.instanceId,
      );
    }

    return false;
  }

  async function buildSnapshotChildren(
    snapshot: PluginViewSnapshotForUiTree,
    options: {
      mountNodeId: string;
      containerNodeId: string;
      location: PluginUiTreeLocation;
      rawTabId?: string;
      viewKey?: string;
      context?: PluginUiTreeContext;
      includeStatusFallback?: boolean;
    },
  ): Promise<UiTreeNode[]> {
    if (snapshot.status !== 'running') return [];
    syncPluginInstanceFloor(snapshot.pluginId, snapshot.instanceId);

    if (snapshot.hasUiTreeProvider && deps.queryCustomUiTree) {
      const customRaw = await deps.queryCustomUiTree(snapshot.pluginId, snapshot.viewId, options.context);
      return sanitizeCustomPluginNodes(customRaw, {
        mountNodeId: options.mountNodeId,
        containerNodeId: options.containerNodeId,
        location: options.location,
        rawTabId: options.rawTabId,
        viewKey: options.viewKey,
        pluginId: snapshot.pluginId,
        instanceId: snapshot.instanceId,
        viewId: snapshot.viewId,
        context: options.context,
        counter: { value: 0 },
        customLookup: customNodeLookup,
        riskFloorByActionKey,
      });
    }

    if (snapshot.tree) {
      const projected = projectPluginViewNodeToAutp(snapshot.tree, {
        mountNodeId: options.mountNodeId,
        containerNodeId: options.containerNodeId,
        location: options.location,
        rawTabId: options.rawTabId,
        viewKey: options.viewKey,
        pluginId: snapshot.pluginId,
        instanceId: snapshot.instanceId,
        viewId: snapshot.viewId,
        counter: { value: 0 },
        actionByNodeId,
      });
      return projected ? [projected] : [];
    }

    if (options.includeStatusFallback) {
      return [
        {
          id: `${options.containerNodeId}${PLUGIN_NODE_PREFIX}status`,
          kind: 'status',
          label: `插件视图（${snapshot.status}）`,
          state: { pluginId: snapshot.pluginId, viewId: snapshot.viewId, status: snapshot.status },
          untrustedSource: snapshot.pluginId,
        },
      ];
    }

    return [];
  }

  return {
    id: 'core:plugin-views',
    matchNode: (node) =>
      node.kind === 'plugin_tab' ||
      node.kind === 'document_tab' ||
      (node.kind === 'section' && node.id.startsWith('sidebar:plugin:')),
    ownsNode: (nodeId) =>
      nodeId.includes(PLUGIN_NODE_PREFIX) ||
      nodeId.includes(CUSTOM_PLUGIN_NODE_PREFIX) ||
      nodeId.includes(PLUGIN_HEADER_PREFIX) ||
      nodeId.includes(PLUGIN_FOOTER_PREFIX) ||
      nodeId.includes(PLUGIN_SIDEBAR_PREFIX) ||
      nodeId.includes(PLUGIN_BLOCK_PREFIX),
    async provideChildren(mountNodeId, mountNode) {
      purgeMountEntries(mountNodeId);

      // 1. Plugin sidebar (`sidebar:plugin:<viewKey>`)
      if (mountNode?.kind === 'section' && mountNodeId.startsWith('sidebar:plugin:')) {
        const viewKey =
          typeof mountNode.state?.viewKey === 'string' && mountNode.state.viewKey
            ? mountNode.state.viewKey
            : mountNodeId.slice('sidebar:plugin:'.length);
        const snapshot = deps.getSidebarPluginView?.(viewKey);
        if (!snapshot || snapshot.status !== 'running') return [];
        return buildSnapshotChildren(snapshot, {
          mountNodeId,
          containerNodeId: mountNodeId,
          location: 'sidebar',
          viewKey,
          context: { location: 'sidebar' },
          includeStatusFallback: false,
        });
      }

      // 2. Document tab (`document_tab`): documentHeader, documentFooter, documentSidebar, and codeBlock instances
      if (mountNode?.kind === 'document_tab') {
        const rawTabId = mountNodeId.startsWith('tab:') ? mountNodeId.slice('tab:'.length) : mountNodeId;
        const isActive = mountNode.state?.active === true;
        const isSourceMode = mountNode.state?.mode === 'source';
        const out: UiTreeNode[] = [];

        const slotSpecs: ReadonlyArray<{
          location: 'documentHeader' | 'documentFooter' | 'documentSidebar';
          prefix: string;
        }> = [
          { location: 'documentHeader', prefix: PLUGIN_HEADER_PREFIX },
          { location: 'documentFooter', prefix: PLUGIN_FOOTER_PREFIX },
          { location: 'documentSidebar', prefix: PLUGIN_SIDEBAR_PREFIX },
        ];

        if (deps.getDocumentSlotViews) {
          for (const spec of slotSpecs) {
            const slots = deps.getDocumentSlotViews(rawTabId, spec.location, { active: isActive });
            for (const slot of slots) {
              if (slot.status !== 'running' || slot.visible === false) continue;
              const slotNodeId = `${mountNodeId}${spec.prefix}${safeSegment(slot.pluginId)}:${safeSegment(slot.viewId)}`;
              const children = await buildSnapshotChildren(slot, {
                mountNodeId,
                containerNodeId: slotNodeId,
                location: spec.location,
                rawTabId,
                context: { location: spec.location, fileId: rawTabId },
                includeStatusFallback: false,
              });
              if (!children.length) continue;
              out.push({
                id: slotNodeId,
                kind: 'plugin_slot',
                label: slot.label || slot.viewId,
                state: {
                  slot: spec.location,
                  pluginId: slot.pluginId,
                  viewId: slot.viewId,
                  fileId: rawTabId,
                },
                untrustedSource: slot.pluginId,
                children,
              });
            }
          }
        }

        if (deps.getDocumentCodeBlocks && !isSourceMode) {
          const blocks = deps.getDocumentCodeBlocks(rawTabId, { sourceMode: isSourceMode });
          for (const block of blocks.slice(0, MAX_DOCUMENT_CODE_BLOCKS)) {
            if (block.status !== 'running') continue;
            syncPluginInstanceFloor(block.pluginId, block.instanceId);
            const blockNodeId = `${mountNodeId}${PLUGIN_BLOCK_PREFIX}${block.blockIndex}:${safeSegment(block.language)}:${safeSegment(block.pluginId)}:${safeSegment(block.viewId)}`;
            const context: PluginUiTreeContext = {
              location: 'codeBlock',
              fileId: block.fileId,
              blockIndex: block.blockIndex,
              from: block.from,
              to: block.to,
              ...(block.contentFrom !== undefined ? { contentFrom: block.contentFrom } : {}),
              ...(block.contentTo !== undefined ? { contentTo: block.contentTo } : {}),
              language: block.language,
              source: block.source,
              readonly: Boolean(block.readonly),
            };
            let children: UiTreeNode[] = [];
            if (block.hasUiTreeProvider && deps.queryCustomUiTree) {
              const customRaw = await deps.queryCustomUiTree(block.pluginId, block.viewId, context);
              children = sanitizeCustomPluginNodes(customRaw, {
                mountNodeId,
                containerNodeId: blockNodeId,
                location: 'codeBlock',
                rawTabId: block.fileId,
                pluginId: block.pluginId,
                instanceId: block.instanceId,
                viewId: block.viewId,
                context,
                counter: { value: 0 },
                customLookup: customNodeLookup,
                riskFloorByActionKey,
              });
            } else if (block.tree) {
              const projected = projectPluginViewNodeToAutp(block.tree, {
                mountNodeId,
                containerNodeId: blockNodeId,
                location: 'codeBlock',
                rawTabId: block.fileId,
                blockIndex: block.blockIndex,
                language: block.language,
                pluginId: block.pluginId,
                instanceId: block.instanceId,
                viewId: block.viewId,
                counter: { value: 0 },
                actionByNodeId,
              });
              if (projected) children = [projected];
            }

            out.push({
              id: blockNodeId,
              kind: 'plugin_code_block',
              label: block.label || `${block.language} 代码块 #${block.blockIndex + 1}`,
              state: {
                fileId: block.fileId,
                blockIndex: block.blockIndex,
                from: block.from,
                to: block.to,
                ...(block.line !== undefined ? { line: block.line } : {}),
                language: block.language,
                pluginId: block.pluginId,
                viewId: block.viewId,
                readonly: Boolean(block.readonly),
                hasUiTreeProvider: Boolean(block.hasUiTreeProvider),
              },
              untrustedSource: block.pluginId,
              ...(children.length ? { children } : {}),
            });
          }
        }

        return out;
      }

      // 3. Plugin tab (`plugin_tab` or direct 1-arg call compatibility)
      const rawTabId = mountNodeId.startsWith('tab:') ? mountNodeId.slice('tab:'.length) : mountNodeId;
      const snapshot = deps.getPluginView(rawTabId);
      if (!snapshot || snapshot.status !== 'running') return [];
      return buildSnapshotChildren(snapshot, {
        mountNodeId,
        containerNodeId: mountNodeId,
        location: 'tab',
        rawTabId,
        context: { location: 'tab' },
        includeStatusFallback: true,
      });
    },
    async executeAction(nodeId, action, args) {
      if (nodeId.includes(CUSTOM_PLUGIN_NODE_PREFIX)) {
        const custom = customNodeLookup.get(nodeId);
        if (!custom || !deps.executeCustomUiTreeAction) {
          throw new UiTreeError('node_not_found', `未找到自定义插件 UI 树节点：${nodeId}，请先重新 ui.inspect`);
        }
        const liveOk = isTargetStillLive({
          location: custom.location,
          rawTabId: custom.rawTabId,
          viewKey: custom.viewKey,
          pluginId: custom.pluginId,
          instanceId: custom.instanceId,
          viewId: custom.viewId,
          blockIndex: custom.context?.blockIndex,
          language: custom.context?.language,
        });
        if (!liveOk) {
          customNodeLookup.delete(nodeId);
          throw new UiTreeError('node_not_found', `插件节点已失效或已撤回：${nodeId}，请先重新 ui.inspect`);
        }
        const res = await deps.executeCustomUiTreeAction(
          custom.pluginId,
          custom.viewId,
          custom.localNodeId,
          action,
          args,
          custom.context,
        );
        return { message: res?.message || `已执行插件「${custom.pluginId}」自定义 UI 动作 ${action}` };
      }

      if (action !== 'trigger_action') {
        throw new UiTreeError('action_not_supported', `插件节点 ${nodeId} 不支持动作 ${action}`);
      }
      const target = actionByNodeId.get(nodeId);
      if (!target) {
        throw new UiTreeError('node_not_found', `未找到插件动作节点：${nodeId}，请先重新 ui.inspect`);
      }
      const liveOk = isTargetStillLive(target);
      if (!liveOk) {
        actionByNodeId.delete(nodeId);
        throw new UiTreeError('node_not_found', `插件动作节点已失效或已撤回：${nodeId}，请先重新 ui.inspect`);
      }
      const values =
        args.values && typeof args.values === 'object' && !Array.isArray(args.values)
          ? Object.fromEntries(
              Object.entries(args.values as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]),
            )
          : {};
      await deps.triggerPluginAction(
        target.pluginId,
        target.instanceId,
        target.viewId,
        target.action,
        values,
      );
      return { message: `已触发插件「${target.pluginId}」动作 ${target.action}` };
    },
  };
}
