// SPDX-License-Identifier: Apache-2.0

export type MindMapLayout = 'mindmap' | 'logical' | 'org';
export type MindMapTheme = 'auto' | 'minimal' | 'colorful';

export interface MindMapFrontmatter {
  layout: MindMapLayout;
  theme: MindMapTheme;
  extra: Record<string, string>;
}

export interface MindMapLineMeta {
  indent: string;
  marker: string;
  originalLine?: string;
  dirty?: boolean;
  extraLines?: string[];
}

export interface MindMapNode {
  id: string;
  text: string;
  children: MindMapNode[];
  collapsed?: boolean;
  meta?: MindMapLineMeta;
}

export interface MindMapDocument {
  frontmatter: MindMapFrontmatter;
  hasFrontmatter: boolean;
  frontmatterRaw: string;
  frontmatterDirty: boolean;
  eol: '\n' | '\r\n';
  indentUnit: string;
  defaultMarker: string;
  prefixLines: string[];
  suffixLines: string[];
  trailingNewline: boolean;
  virtualRoot: boolean;
  root: MindMapNode;
}

export interface MergeConflict {
  kind: 'frontmatter' | 'node-text' | 'delete-modify';
  path: string;
  base?: string;
  local?: string;
  remote?: string;
}

export interface MindMapMergeResult {
  content: string;
  merged: boolean;
  conflicts: MergeConflict[];
}

export const MINDMAP_EXTENSION = '.mindmap.md';
export const DEFAULT_MINDMAP_FILENAME = '未命名导图.mindmap.md';
export const MAX_MINDMAP_BYTES = 240 * 1024;
export const CHUNK_SIZE = 10_000;

export function isMindMapFile(path: string): boolean {
  return /\.mindmap\.md$/i.test(path);
}

export function normalizeLayout(value: unknown): MindMapLayout {
  if (value === 'logical' || value === 'org' || value === 'mindmap') return value;
  return 'mindmap';
}

export function normalizeTheme(value: unknown): MindMapTheme {
  if (value === 'minimal' || value === 'colorful' || value === 'auto') return value;
  return 'auto';
}

export function createDefaultMindMapMarkdown(title = '中心主题', layout: MindMapLayout = 'mindmap', theme: MindMapTheme = 'auto'): string {
  return [
    '---',
    `layout: ${layout}`,
    `theme: ${theme}`,
    '---',
    '',
    `- ${title}`,
    '  - 核心想法',
    '    - 关键要点 1',
    '    - 关键要点 2',
    '  - 行动计划',
    '    - 第一步',
    '    - 第二步',
    '  - 参考资料',
    '',
  ].join('\n');
}

export function createCodeBlockTemplate(): string {
  return [
    '```markmap',
    '# 思维导图',
    '## 核心主题',
    '- 要点一',
    '- 要点二',
    '## 下一步',
    '- 行动项',
    '```',
  ].join('\n');
}

function detectEol(content: string): '\n' | '\r\n' {
  const crlf = content.indexOf('\r\n');
  if (crlf === -1) return '\n';
  const lf = content.indexOf('\n');
  return lf === crlf + 1 ? '\r\n' : '\n';
}

function measureIndentWidth(indent: string): number {
  let width = 0;
  for (let i = 0; i < indent.length; i++) {
    width += indent.charCodeAt(i) === 9 ? 2 : 1;
  }
  return width;
}

interface ParsedFrontmatterResult {
  hasFrontmatter: boolean;
  raw: string;
  body: string;
  frontmatter: MindMapFrontmatter;
}

function parseFrontmatterBlock(content: string): ParsedFrontmatterResult {
  const defaultFm: MindMapFrontmatter = { layout: 'mindmap', theme: 'auto', extra: {} };
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  if (!match) {
    // Also handle empty frontmatter `---\n---`
    const emptyMatch = /^---[ \t]*\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
    if (emptyMatch) {
      return {
        hasFrontmatter: true,
        raw: '',
        body: content.slice(emptyMatch[0].length),
        frontmatter: defaultFm,
      };
    }
    return { hasFrontmatter: false, raw: '', body: content, frontmatter: defaultFm };
  }
  const raw = match[1] ?? '';
  const body = content.slice(match[0].length);
  const extra: Record<string, string> = {};
  let layout: MindMapLayout = 'mindmap';
  let theme: MindMapTheme = 'auto';

  for (const line of raw.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line);
    if (!kv) continue;
    const key = kv[1]!;
    const rawVal = (kv[2] ?? '').trim().replace(/^['"]|['"]$/g, '');
    if (key === 'layout') layout = normalizeLayout(rawVal);
    else if (key === 'theme') theme = normalizeTheme(rawVal);
    else extra[key] = kv[2] ?? '';
  }

  return {
    hasFrontmatter: true,
    raw,
    body,
    frontmatter: { layout, theme, extra },
  };
}

function serializeFrontmatterBlock(
  doc: MindMapDocument,
  eol: string,
): string {
  if (!doc.hasFrontmatter && !doc.frontmatterDirty) return '';
  if (doc.hasFrontmatter && !doc.frontmatterDirty) {
    return doc.frontmatterRaw.length > 0
      ? `---${eol}${doc.frontmatterRaw}${eol}---${eol}`
      : `---${eol}---${eol}`;
  }

  // Update layout/theme in-place when raw frontmatter exists so untouched fields & comments stay intact.
  if (doc.hasFrontmatter && doc.frontmatterRaw.length > 0) {
    const lines = doc.frontmatterRaw.split(/\r?\n/);
    let sawLayout = false;
    let sawTheme = false;
    const updated = lines.map((line) => {
      if (/^layout[ \t]*:/.test(line)) {
        sawLayout = true;
        return `layout: ${doc.frontmatter.layout}`;
      }
      if (/^theme[ \t]*:/.test(line)) {
        sawTheme = true;
        return `theme: ${doc.frontmatter.theme}`;
      }
      return line;
    });
    if (!sawLayout) updated.push(`layout: ${doc.frontmatter.layout}`);
    if (!sawTheme) updated.push(`theme: ${doc.frontmatter.theme}`);
    return `---${eol}${updated.join(eol)}${eol}---${eol}`;
  }

  const lines = [`layout: ${doc.frontmatter.layout}`, `theme: ${doc.frontmatter.theme}`];
  for (const [k, v] of Object.entries(doc.frontmatter.extra)) {
    lines.push(`${k}: ${v}`);
  }
  return `---${eol}${lines.join(eol)}${eol}---${eol}`;
}

const LIST_ITEM_RE = /^([ \t]*)([-*+])(?:[ \t]+(.*)|[ \t]*)$/;

export function assignDeterministicIds(root: MindMapNode, prefix = 'n'): void {
  root.id = `${prefix}-0`;
  const walk = (node: MindMapNode) => {
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]!;
      child.id = `${node.id}-${i}`;
      walk(child);
    }
  };
  walk(root);
}

/**
 * Parses a `.mindmap.md` file (optional frontmatter + nested unordered list) with full
 * round-trip metadata so untouched lines serialize byte-identically.
 */
export function parseMindMapDocument(content: string, fallbackTitle = '中心主题'): MindMapDocument {
  const eol = detectEol(content);
  const trailingNewline = content.endsWith('\n');
  const fm = parseFrontmatterBlock(content);
  const bodyLines = fm.body.length > 0 ? fm.body.split(/\r?\n/) : [];
  if (trailingNewline && bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === '') {
    bodyLines.pop();
  }

  const prefixLines: string[] = [];
  const suffixLines: string[] = [];
  const topNodes: MindMapNode[] = [];
  const stack: { node: MindMapNode; indentWidth: number }[] = [];

  let firstListIndex = -1;
  let lastListIndex = -1;
  let detectedIndentUnit = '  ';
  let detectedIndentFound = false;
  let defaultMarker = '-';
  let sawMarker = false;

  for (let i = 0; i < bodyLines.length; i++) {
    if (LIST_ITEM_RE.test(bodyLines[i]!)) {
      if (firstListIndex === -1) firstListIndex = i;
      lastListIndex = i;
    }
  }

  if (firstListIndex === -1) {
    // No unordered list found: check if there are headings/text we can parse as outline, or empty.
    const trimmed = fm.body.trim();
    if (trimmed.length > 0) {
      const outlineRoot = parseOutlineToTree(fm.body, fallbackTitle);
      assignDeterministicIds(outlineRoot);
      return {
        frontmatter: fm.frontmatter,
        hasFrontmatter: fm.hasFrontmatter,
        frontmatterRaw: fm.raw,
        frontmatterDirty: false,
        eol,
        indentUnit: '  ',
        defaultMarker: '-',
        prefixLines: [],
        suffixLines: [],
        trailingNewline: trailingNewline || true,
        virtualRoot: false,
        root: outlineRoot,
      };
    }
    const emptyRoot: MindMapNode = {
      id: 'n-0',
      text: fallbackTitle,
      children: [],
      meta: { indent: '', marker: '-', dirty: true },
    };
    return {
      frontmatter: fm.frontmatter,
      hasFrontmatter: fm.hasFrontmatter,
      frontmatterRaw: fm.raw,
      frontmatterDirty: false,
      eol,
      indentUnit: '  ',
      defaultMarker: '-',
      prefixLines: bodyLines,
      suffixLines: [],
      trailingNewline,
      virtualRoot: false,
      root: emptyRoot,
    };
  }

  for (let i = 0; i < firstListIndex; i++) {
    prefixLines.push(bodyLines[i]!);
  }
  for (let i = lastListIndex + 1; i < bodyLines.length; i++) {
    suffixLines.push(bodyLines[i]!);
  }

  let lastNode: MindMapNode | null = null;
  for (let i = firstListIndex; i <= lastListIndex; i++) {
    const line = bodyLines[i]!;
    const match = LIST_ITEM_RE.exec(line);
    if (!match) {
      // Preserve blank lines or continuation lines attached to the preceding node.
      if (lastNode) {
        if (!lastNode.meta) lastNode.meta = { indent: '', marker: defaultMarker };
        if (!lastNode.meta.extraLines) lastNode.meta.extraLines = [];
        lastNode.meta.extraLines.push(line);
      }
      continue;
    }

    const indent = match[1] ?? '';
    const marker = match[2] ?? '-';
    const text = match[3] ?? '';
    const indentWidth = measureIndentWidth(indent);

    if (!sawMarker) {
      defaultMarker = marker;
      sawMarker = true;
    }

    const node: MindMapNode = {
      id: '',
      text,
      children: [],
      meta: {
        indent,
        marker,
        originalLine: line,
        dirty: false,
      },
    };

    while (stack.length > 0 && stack[stack.length - 1]!.indentWidth >= indentWidth) {
      stack.pop();
    }

    if (stack.length === 0) {
      topNodes.push(node);
    } else {
      const parentEntry = stack[stack.length - 1]!;
      if (!detectedIndentFound) {
        const parentIndent = parentEntry.node.meta?.indent ?? '';
        if (indent.startsWith(parentIndent) && indent.length > parentIndent.length) {
          detectedIndentUnit = indent.slice(parentIndent.length);
          detectedIndentFound = true;
        }
      }
      parentEntry.node.children.push(node);
    }

    stack.push({ node, indentWidth });
    lastNode = node;
  }

  let root: MindMapNode;
  let virtualRoot = false;
  if (topNodes.length === 1) {
    root = topNodes[0]!;
  } else {
    virtualRoot = true;
    root = {
      id: 'n-0',
      text: fallbackTitle,
      children: topNodes,
      meta: { indent: '', marker: defaultMarker, dirty: false },
    };
  }

  assignDeterministicIds(root);

  return {
    frontmatter: fm.frontmatter,
    hasFrontmatter: fm.hasFrontmatter,
    frontmatterRaw: fm.raw,
    frontmatterDirty: false,
    eol,
    indentUnit: detectedIndentUnit,
    defaultMarker,
    prefixLines,
    suffixLines,
    trailingNewline,
    virtualRoot,
    root,
  };
}

/**
 * Serializes a MindMapDocument back to Markdown while preserving untouched lines verbatim.
 */
export function serializeMindMapDocument(doc: MindMapDocument): string {
  const eol = doc.eol;
  const fmText = serializeFrontmatterBlock(doc, eol);
  const lines: string[] = [...doc.prefixLines];

  const emitNode = (node: MindMapNode, depth: number, parentIndent: string) => {
    const meta = node.meta;
    const expectedIndent = depth === 0 ? (meta?.indent ?? '') : `${parentIndent}${doc.indentUnit}`;
    let usedIndent = expectedIndent;

    if (meta && !meta.dirty && meta.originalLine !== undefined) {
      lines.push(meta.originalLine);
      usedIndent = meta.indent;
    } else {
      const marker = meta?.marker || doc.defaultMarker;
      const line = node.text.length > 0 ? `${expectedIndent}${marker} ${node.text}` : `${expectedIndent}${marker}`;
      lines.push(line);
    }

    if (meta?.extraLines?.length) {
      for (const extra of meta.extraLines) {
        lines.push(extra);
      }
    }

    for (const child of node.children) {
      emitNode(child, depth + 1, usedIndent);
    }
  };

  if (doc.virtualRoot && !doc.root.meta?.dirty) {
    for (const child of doc.root.children) {
      emitNode(child, 0, '');
    }
  } else {
    emitNode(doc.root, 0, '');
  }

  lines.push(...doc.suffixLines);

  let body = lines.join(eol);
  if (doc.trailingNewline) body += eol;
  return fmText + body;
}

/**
 * Parses arbitrary Markdown (ATX headings + nested unordered/ordered lists, ignoring
 * YAML frontmatter and fenced code blocks) into a MindMapNode tree.
 * Used by `mindmap.render`, `markmap`/`mindmap` code blocks, and「以导图查看当前文档」.
 */
export function parseOutlineToTree(markdown: string, fallbackTitle = '思维导图'): MindMapNode {
  const fm = parseFrontmatterBlock(markdown);
  const lines = fm.body.split(/\r?\n/);

  const root: MindMapNode = { id: 'n-0', text: fallbackTitle, children: [] };
  const headingStack: { level: number; node: MindMapNode }[] = [{ level: 0, node: root }];
  let listStack: { indent: number; node: MindMapNode }[] = [];

  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  const currentHeadingNode = () => headingStack[headingStack.length - 1]!.node;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    // Handle fenced code blocks (``` or ~~~)
    const fenceMatch = /^([`~]{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        continue;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed === marker) {
        inFence = false;
        continue;
      }
    }
    if (inFence) continue;
    if (!trimmed) continue;

    // ATX Headings: # .. ######
    const headingMatch = /^(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/.exec(rawLine.trimStart());
    if (headingMatch) {
      const level = headingMatch[1]!.length;
      const text = headingMatch[2]!.trim();
      const node: MindMapNode = { id: '', text, children: [] };
      while (headingStack.length > 1 && headingStack[headingStack.length - 1]!.level >= level) {
        headingStack.pop();
      }
      headingStack[headingStack.length - 1]!.node.children.push(node);
      headingStack.push({ level, node });
      listStack = [];
      continue;
    }

    // Unordered or ordered list items (including task list checkboxes)
    const listMatch = /^([ \t]*)(?:[-*+]|\d+[.)])(?:[ \t]+(.*)|[ \t]*)$/.exec(rawLine);
    if (listMatch) {
      const indent = measureIndentWidth(listMatch[1] ?? '');
      const text = (listMatch[2] ?? '').trimEnd();
      const node: MindMapNode = { id: '', text, children: [] };
      while (listStack.length > 0 && listStack[listStack.length - 1]!.indent >= indent) {
        listStack.pop();
      }
      const parent = listStack.length > 0 ? listStack[listStack.length - 1]!.node : currentHeadingNode();
      parent.children.push(node);
      listStack.push({ indent, node });
      continue;
    }
  }

  let finalRoot: MindMapNode;
  if (root.children.length === 1) {
    finalRoot = root.children[0]!;
  } else {
    finalRoot = root;
  }

  assignDeterministicIds(finalRoot);
  return finalRoot;
}

// ---- Tree utility & mutation helpers ----

export function cloneNode(node: MindMapNode): MindMapNode {
  return {
    id: node.id,
    text: node.text,
    ...(node.collapsed ? { collapsed: true } : {}),
    ...(node.meta
      ? {
          meta: {
            ...node.meta,
            ...(node.meta.extraLines ? { extraLines: [...node.meta.extraLines] } : {}),
          },
        }
      : {}),
    children: node.children.map(cloneNode),
  };
}

export function cloneMindMapDocument(doc: MindMapDocument): MindMapDocument {
  return {
    ...doc,
    frontmatter: { ...doc.frontmatter, extra: { ...doc.frontmatter.extra } },
    prefixLines: [...doc.prefixLines],
    suffixLines: [...doc.suffixLines],
    root: cloneNode(doc.root),
  };
}

export function countNodes(node: MindMapNode): number {
  let count = 1;
  for (const child of node.children) count += countNodes(child);
  return count;
}

export function findNodeWithParent(
  root: MindMapNode,
  targetId: string,
): { node: MindMapNode; parent: MindMapNode | null; index: number } | null {
  if (root.id === targetId) return { node: root, parent: null, index: -1 };
  const stack: MindMapNode[] = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (let i = 0; i < current.children.length; i++) {
      const child = current.children[i]!;
      if (child.id === targetId) return { node: child, parent: current, index: i };
      stack.push(child);
    }
  }
  return null;
}

function markSubtreeDirty(node: MindMapNode): void {
  if (!node.meta) node.meta = { indent: '', marker: '-', dirty: true };
  else node.meta.dirty = true;
  for (const child of node.children) markSubtreeDirty(child);
}

function createNextId(root: MindMapNode): string {
  const used = new Set<string>();
  const collect = (n: MindMapNode) => {
    used.add(n.id);
    for (const c of n.children) collect(c);
  };
  collect(root);
  let seq = used.size + 1;
  while (used.has(`n-u-${seq}`)) seq++;
  return `n-u-${seq}`;
}

export function addChildNode(doc: MindMapDocument, parentId: string, text = '新节点'): MindMapNode | null {
  const found = findNodeWithParent(doc.root, parentId);
  if (!found) return null;
  if (doc.virtualRoot && found.node === doc.root) {
    doc.root.meta = { indent: '', marker: doc.defaultMarker, dirty: true };
  }
  found.node.collapsed = false;
  const child: MindMapNode = {
    id: createNextId(doc.root),
    text,
    children: [],
    meta: { indent: '', marker: doc.defaultMarker, dirty: true },
  };
  found.node.children.push(child);
  return child;
}

export function addSiblingNode(doc: MindMapDocument, targetId: string, text = '新节点'): MindMapNode | null {
  const found = findNodeWithParent(doc.root, targetId);
  if (!found) return null;
  if (!found.parent) {
    // Root node: adding sibling falls back to adding a child.
    return addChildNode(doc, targetId, text);
  }
  const sibling: MindMapNode = {
    id: createNextId(doc.root),
    text,
    children: [],
    meta: { indent: '', marker: doc.defaultMarker, dirty: true },
  };
  found.parent.children.splice(found.index + 1, 0, sibling);
  return sibling;
}

export function updateNodeText(doc: MindMapDocument, targetId: string, text: string): boolean {
  const found = findNodeWithParent(doc.root, targetId);
  if (!found) return false;
  const sanitized = text.replace(/\r?\n/g, ' ');
  if (found.node.text === sanitized) return false;
  found.node.text = sanitized;
  if (!found.node.meta) found.node.meta = { indent: '', marker: doc.defaultMarker, dirty: true };
  else found.node.meta.dirty = true;
  if (doc.virtualRoot && found.node === doc.root) {
    doc.virtualRoot = false;
    markSubtreeDirty(doc.root);
  }
  return true;
}

export function deleteNode(doc: MindMapDocument, targetId: string): { deleted: boolean; nextSelectedId: string } {
  const found = findNodeWithParent(doc.root, targetId);
  if (!found || !found.parent) return { deleted: false, nextSelectedId: doc.root.id };
  found.parent.children.splice(found.index, 1);
  const siblings = found.parent.children;
  const nextSelected =
    siblings[Math.min(found.index, siblings.length - 1)]?.id ?? found.parent.id;
  return { deleted: true, nextSelectedId: nextSelected };
}

export function moveNode(
  doc: MindMapDocument,
  sourceId: string,
  targetParentId: string,
  insertIndex?: number,
): boolean {
  if (sourceId === targetParentId || sourceId === doc.root.id) return false;
  const source = findNodeWithParent(doc.root, sourceId);
  const target = findNodeWithParent(doc.root, targetParentId);
  if (!source || !source.parent || !target) return false;
  // Prevent moving a node into its own descendant.
  if (findNodeWithParent(source.node, targetParentId)) return false;

  source.parent.children.splice(source.index, 1);
  target.node.collapsed = false;
  const idx =
    insertIndex === undefined
      ? target.node.children.length
      : Math.max(0, Math.min(insertIndex, target.node.children.length));
  target.node.children.splice(idx, 0, source.node);
  markSubtreeDirty(source.node);
  return true;
}

export function reorderSiblingNode(doc: MindMapDocument, targetId: string, delta: -1 | 1): boolean {
  const found = findNodeWithParent(doc.root, targetId);
  if (!found || !found.parent) return false;
  const nextIndex = found.index + delta;
  if (nextIndex < 0 || nextIndex >= found.parent.children.length) return false;
  const [item] = found.parent.children.splice(found.index, 1);
  found.parent.children.splice(nextIndex, 0, item!);
  return true;
}

export function toggleNodeCollapsed(root: MindMapNode, targetId: string): boolean {
  const found = findNodeWithParent(root, targetId);
  if (!found || found.node.children.length === 0) return false;
  found.node.collapsed = !found.node.collapsed;
  return true;
}

export function setAllCollapsed(root: MindMapNode, collapsed: boolean, keepRootExpanded = true): void {
  const walk = (node: MindMapNode, depth: number) => {
    if (node.children.length > 0) {
      node.collapsed = keepRootExpanded && depth === 0 ? false : collapsed;
    }
    for (const child of node.children) walk(child, depth + 1);
  };
  walk(root, 0);
}

export function setFrontmatterMeta(
  doc: MindMapDocument,
  patch: { layout?: MindMapLayout; theme?: MindMapTheme },
): boolean {
  let changed = false;
  if (patch.layout && doc.frontmatter.layout !== patch.layout) {
    doc.frontmatter.layout = patch.layout;
    changed = true;
  }
  if (patch.theme && doc.frontmatter.theme !== patch.theme) {
    doc.frontmatter.theme = patch.theme;
    changed = true;
  }
  if (changed) {
    doc.frontmatterDirty = true;
    doc.hasFrontmatter = true;
  }
  return changed;
}

export function copyCollapsedState(fromRoot: MindMapNode, toRoot: MindMapNode): void {
  const collapsedById = new Set<string>();
  const collapsedByPath = new Set<string>();
  const collect = (node: MindMapNode, pathKey: string) => {
    if (node.collapsed) {
      collapsedById.add(node.id);
      collapsedByPath.add(pathKey);
    }
    for (const child of node.children) {
      collect(child, `${pathKey}/${child.text}`);
    }
  };
  collect(fromRoot, fromRoot.text);

  const apply = (node: MindMapNode, pathKey: string) => {
    if (node.children.length > 0 && (collapsedById.has(node.id) || collapsedByPath.has(pathKey))) {
      node.collapsed = true;
    }
    for (const child of node.children) {
      apply(child, `${pathKey}/${child.text}`);
    }
  };
  apply(toRoot, toRoot.text);
}

// ---- Three-way external modification merge ----

function subtreeSignature(node: MindMapNode): string {
  return JSON.stringify([node.text, node.children.map(subtreeSignature)]);
}

function matchChildIndices(baseChildren: MindMapNode[], sideChildren: MindMapNode[]): Map<number, number> {
  // Maps baseIndex -> sideIndex using exact text matches first, then positional fallback for edited nodes.
  const map = new Map<number, number>();
  const usedSide = new Set<number>();

  // Pass 1: exact subtree match
  for (let bi = 0; bi < baseChildren.length; bi++) {
    const bSig = subtreeSignature(baseChildren[bi]!);
    for (let si = 0; si < sideChildren.length; si++) {
      if (usedSide.has(si)) continue;
      if (subtreeSignature(sideChildren[si]!) === bSig) {
        map.set(bi, si);
        usedSide.add(si);
        break;
      }
    }
  }

  // Pass 2: exact text match (node children changed)
  for (let bi = 0; bi < baseChildren.length; bi++) {
    if (map.has(bi)) continue;
    const bText = baseChildren[bi]!.text;
    for (let si = 0; si < sideChildren.length; si++) {
      if (usedSide.has(si)) continue;
      if (sideChildren[si]!.text === bText) {
        map.set(bi, si);
        usedSide.add(si);
        break;
      }
    }
  }

  // Pass 3: same index if both unmatched and same count / in-place text edit
  for (let bi = 0; bi < baseChildren.length; bi++) {
    if (map.has(bi)) continue;
    if (bi < sideChildren.length && !usedSide.has(bi)) {
      map.set(bi, bi);
      usedSide.add(bi);
    }
  }

  return map;
}

function mergeNodes(
  base: MindMapNode,
  local: MindMapNode,
  remote: MindMapNode,
  pathLabel: string,
  defaultMarker: string,
  conflicts: MergeConflict[],
): MindMapNode[] {
  const localSig = subtreeSignature(local);
  const remoteSig = subtreeSignature(remote);
  const baseSig = subtreeSignature(base);

  if (localSig === remoteSig) return [cloneNode(local)];
  if (localSig === baseSig) return [cloneNode(remote)];
  if (remoteSig === baseSig) return [cloneNode(local)];

  // Merge node text
  let mergedText = local.text;
  let textDirty = Boolean(local.meta?.dirty);
  let conflictSibling: MindMapNode | null = null;

  if (local.text === base.text && remote.text !== base.text) {
    mergedText = remote.text;
    textDirty = true;
  } else if (remote.text === base.text && local.text !== base.text) {
    mergedText = local.text;
  } else if (local.text !== remote.text) {
    // Both edited the same node differently: preserve local AND keep remote version explicitly.
    conflicts.push({
      kind: 'node-text',
      path: pathLabel,
      base: base.text,
      local: local.text,
      remote: remote.text,
    });
    mergedText = local.text;
    textDirty = true;
    conflictSibling = {
      id: `${remote.id}-conflict`,
      text: `[外部冲突版本] ${remote.text}`,
      children: [],
      meta: { indent: '', marker: defaultMarker, dirty: true },
    };
  }

  // Merge children
  const localMap = matchChildIndices(base.children, local.children);
  const remoteMap = matchChildIndices(base.children, remote.children);
  const matchedLocalIndices = new Set(localMap.values());
  const matchedRemoteIndices = new Set(remoteMap.values());

  const mergedChildren: MindMapNode[] = [];
  let localCursor = 0;
  let remoteCursor = 0;

  const flushAddedBefore = (
    children: MindMapNode[],
    matchedSet: Set<number>,
    cursor: number,
    stopExclusive: number,
  ): number => {
    let i = cursor;
    while (i < stopExclusive && i < children.length) {
      if (!matchedSet.has(i)) {
        const added = cloneNode(children[i]!);
        markSubtreeDirty(added);
        mergedChildren.push(added);
      }
      i++;
    }
    return i;
  };

  for (let bi = 0; bi < base.children.length; bi++) {
    const bChild = base.children[bi]!;
    const li = localMap.get(bi);
    const ri = remoteMap.get(bi);

    if (li !== undefined) {
      localCursor = flushAddedBefore(local.children, matchedLocalIndices, localCursor, li);
      localCursor = Math.max(localCursor, li + 1);
    }
    if (ri !== undefined) {
      remoteCursor = flushAddedBefore(remote.children, matchedRemoteIndices, remoteCursor, ri);
      remoteCursor = Math.max(remoteCursor, ri + 1);
    }

    if (li !== undefined && ri !== undefined) {
      const lChild = local.children[li]!;
      const rChild = remote.children[ri]!;
      const subMerged = mergeNodes(
        bChild,
        lChild,
        rChild,
        `${pathLabel} / ${bChild.text || '(空节点)'}`,
        defaultMarker,
        conflicts,
      );
      mergedChildren.push(...subMerged);
    } else if (li !== undefined && ri === undefined) {
      // Remote deleted this base child; keep if local modified it.
      const lChild = local.children[li]!;
      if (subtreeSignature(lChild) !== subtreeSignature(bChild)) {
        conflicts.push({
          kind: 'delete-modify',
          path: `${pathLabel} / ${bChild.text || '(空节点)'}`,
          base: bChild.text,
          local: lChild.text,
          remote: '(已删除)',
        });
        const kept = cloneNode(lChild);
        markSubtreeDirty(kept);
        mergedChildren.push(kept);
      }
    } else if (li === undefined && ri !== undefined) {
      // Local deleted this base child; keep if remote modified it.
      const rChild = remote.children[ri]!;
      if (subtreeSignature(rChild) !== subtreeSignature(bChild)) {
        conflicts.push({
          kind: 'delete-modify',
          path: `${pathLabel} / ${bChild.text || '(空节点)'}`,
          base: bChild.text,
          local: '(已删除)',
          remote: rChild.text,
        });
        const kept = cloneNode(rChild);
        markSubtreeDirty(kept);
        mergedChildren.push(kept);
      }
    }
  }

  // Flush remaining newly added children from local and remote (deduplicating identical additions).
  const remainingLocal: MindMapNode[] = [];
  for (let i = localCursor; i < local.children.length; i++) {
    if (!matchedLocalIndices.has(i)) remainingLocal.push(local.children[i]!);
  }
  const remainingRemote: MindMapNode[] = [];
  for (let i = remoteCursor; i < remote.children.length; i++) {
    if (!matchedRemoteIndices.has(i)) remainingRemote.push(remote.children[i]!);
  }

  const localAddedSigs = new Set<string>();
  for (const node of remainingLocal) {
    const added = cloneNode(node);
    markSubtreeDirty(added);
    mergedChildren.push(added);
    localAddedSigs.add(subtreeSignature(node));
  }
  for (const node of remainingRemote) {
    if (localAddedSigs.has(subtreeSignature(node))) continue;
    const added = cloneNode(node);
    markSubtreeDirty(added);
    mergedChildren.push(added);
  }

  const mergedNode: MindMapNode = {
    id: local.id,
    text: mergedText,
    children: mergedChildren,
    meta: local.meta
      ? { ...local.meta, dirty: textDirty }
      : { indent: '', marker: defaultMarker, dirty: true },
  };

  return conflictSibling ? [mergedNode, conflictSibling] : [mergedNode];
}

/**
 * Performs a 3-way structural merge between base, local, and remote `.mindmap.md` documents.
 * Independent branch additions/edits merge without conflict; conflicting edits preserve both versions.
 */
export function mergeMindMapDocuments(
  baseContent: string,
  localContent: string,
  remoteContent: string,
): MindMapMergeResult {
  if (localContent === baseContent) {
    return { content: remoteContent, merged: true, conflicts: [] };
  }
  if (remoteContent === baseContent || localContent === remoteContent) {
    return { content: localContent, merged: true, conflicts: [] };
  }

  const baseDoc = parseMindMapDocument(baseContent);
  const localDoc = parseMindMapDocument(localContent);
  const remoteDoc = parseMindMapDocument(remoteContent);
  const conflicts: MergeConflict[] = [];

  const mergedDoc = cloneMindMapDocument(localDoc);

  // 3-way merge frontmatter layout & theme
  if (localDoc.frontmatter.layout === baseDoc.frontmatter.layout && remoteDoc.frontmatter.layout !== baseDoc.frontmatter.layout) {
    mergedDoc.frontmatter.layout = remoteDoc.frontmatter.layout;
    mergedDoc.frontmatterDirty = true;
    mergedDoc.hasFrontmatter = true;
  } else if (
    localDoc.frontmatter.layout !== baseDoc.frontmatter.layout &&
    remoteDoc.frontmatter.layout !== baseDoc.frontmatter.layout &&
    localDoc.frontmatter.layout !== remoteDoc.frontmatter.layout
  ) {
    conflicts.push({
      kind: 'frontmatter',
      path: 'frontmatter.layout',
      base: baseDoc.frontmatter.layout,
      local: localDoc.frontmatter.layout,
      remote: remoteDoc.frontmatter.layout,
    });
  }

  if (localDoc.frontmatter.theme === baseDoc.frontmatter.theme && remoteDoc.frontmatter.theme !== baseDoc.frontmatter.theme) {
    mergedDoc.frontmatter.theme = remoteDoc.frontmatter.theme;
    mergedDoc.frontmatterDirty = true;
    mergedDoc.hasFrontmatter = true;
  } else if (
    localDoc.frontmatter.theme !== baseDoc.frontmatter.theme &&
    remoteDoc.frontmatter.theme !== baseDoc.frontmatter.theme &&
    localDoc.frontmatter.theme !== remoteDoc.frontmatter.theme
  ) {
    conflicts.push({
      kind: 'frontmatter',
      path: 'frontmatter.theme',
      base: baseDoc.frontmatter.theme,
      local: localDoc.frontmatter.theme,
      remote: remoteDoc.frontmatter.theme,
    });
  }

  const mergedRoots = mergeNodes(
    baseDoc.root,
    localDoc.root,
    remoteDoc.root,
    baseDoc.root.text || '根节点',
    mergedDoc.defaultMarker,
    conflicts,
  );
  mergedDoc.root = mergedRoots[0]!;
  if (mergedRoots.length > 1) {
    // Root text itself conflicted: attach remote conflict version as first child so file stays single-root valid.
    mergedDoc.root.children.unshift(...mergedRoots.slice(1));
  }

  assignDeterministicIds(mergedDoc.root);
  return {
    content: serializeMindMapDocument(mergedDoc),
    merged: true,
    conflicts,
  };
}
