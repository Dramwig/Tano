// SPDX-License-Identifier: Apache-2.0
import type { PluginResolvedTheme } from '@tano.page/workbench/plugin-sdk';
import { computeMindMapLayout, type LayoutNode, type MindMapLayoutResult } from './layout';
import {
  addChildNode,
  addSiblingNode,
  assignDeterministicIds,
  cloneMindMapDocument,
  copyCollapsedState,
  deleteNode,
  findNodeWithParent,
  moveNode,
  reorderSiblingNode,
  setAllCollapsed,
  setFrontmatterMeta,
  toggleNodeCollapsed,
  updateNodeText,
  type MindMapDocument,
  type MindMapLayout,
  type MindMapNode,
  type MindMapTheme,
} from './model';
import { CSS_VAR_PALETTE, paletteFromThemeTokens, renderLayoutToSvg } from './svg-renderer';

export interface MindMapCanvasOptions {
  container: HTMLElement;
  editable: boolean;
  compact?: boolean;
  getTheme: () => PluginResolvedTheme | undefined;
  onSelect?: (nodeId: string) => void;
  onDocumentChange?: (doc: MindMapDocument) => void;
  onMetaChange?: (patch: { layout?: MindMapLayout; theme?: MindMapTheme }) => void;
  onUndoStateChange?: (canUndo: boolean, canRedo: boolean) => void;
}

interface HistorySnapshot {
  doc: MindMapDocument;
  selectedId: string;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const MIN_SCALE = 0.2;
const MAX_SCALE = 3.0;

export class MindMapCanvas {
  private readonly container: HTMLElement;
  private readonly editable: boolean;
  private readonly compact: boolean;
  private readonly options: MindMapCanvasOptions;

  private readonly stage: HTMLDivElement;
  private readonly svg: SVGSVGElement;
  private readonly viewportGroup: SVGGElement;
  private readonly contentGroup: SVGGElement;
  private zoomLabelEl: HTMLElement | null = null;

  private doc: MindMapDocument | null = null;
  private readOnlyRoot: MindMapNode | null = null;
  private layoutMode: MindMapLayout = 'mindmap';
  private themeMode: MindMapTheme = 'auto';
  private selectedId = 'n-0';
  private lastLayout: MindMapLayoutResult | null = null;

  private tx = 0;
  private ty = 0;
  private scale = 1;
  private hasInitialFit = false;

  private panning = false;
  private panStartX = 0;
  private panStartY = 0;
  private panOriginTx = 0;
  private panOriginTy = 0;

  private draggingNodeId: string | null = null;
  private dropTargetNodeId: string | null = null;
  private dragMoved = false;
  private dragStartX = 0;
  private dragStartY = 0;

  private editingNodeId: string | null = null;
  private inlineInput: HTMLInputElement | null = null;
  private isComposing = false;

  private undoStack: HistorySnapshot[] = [];
  private redoStack: HistorySnapshot[] = [];

  private rafTransform = 0;
  private resizeObserver: ResizeObserver | null = null;
  private disposed = false;

  constructor(options: MindMapCanvasOptions) {
    this.options = options;
    this.container = options.container;
    this.editable = options.editable;
    this.compact = Boolean(options.compact);

    this.stage = document.createElement('div');
    this.stage.className = 'mm-stage';
    this.stage.tabIndex = 0;
    this.stage.setAttribute('role', 'region');
    this.stage.setAttribute('aria-label', options.editable ? '可编辑思维导图画布' : '思维导图画布');

    this.svg = document.createElementNS(SVG_NS, 'svg');
    this.svg.setAttribute('class', 'mm-svg');
    this.viewportGroup = document.createElementNS(SVG_NS, 'g');
    this.viewportGroup.setAttribute('class', 'mm-viewport');
    this.contentGroup = document.createElementNS(SVG_NS, 'g');
    this.contentGroup.setAttribute('class', 'mm-content');
    this.viewportGroup.appendChild(this.contentGroup);
    this.svg.appendChild(this.viewportGroup);
    this.stage.appendChild(this.svg);

    this.mountFloatingZoomControls();
    this.container.appendChild(this.stage);
    this.bindEvents();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.hasInitialFit && this.lastLayout) {
          this.fitToView();
        }
      });
      this.resizeObserver.observe(this.stage);
    }
  }

  private mountFloatingZoomControls() {
    const bar = document.createElement('div');
    bar.className = this.compact ? 'mm-block-controls' : 'mm-floating-controls';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '画布缩放与视图控制');

    const makeBtn = (id: string, text: string, title: string, onClick: () => void, icon = false) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = icon ? 'mm-btn is-icon' : 'mm-btn';
      btn.textContent = text;
      btn.title = title;
      btn.setAttribute('aria-label', title);
      btn.dataset.autpId = `mindmap-ctrl-${id}`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      return btn;
    };

    if (this.compact) {
      bar.appendChild(makeBtn('expand-all', '展开', '展开全部节点', () => this.expandAll()));
      bar.appendChild(makeBtn('collapse-all', '折叠', '折叠全部分支', () => this.collapseAll()));
    }
    bar.appendChild(makeBtn('zoom-out', '−', '缩小画布', () => this.zoomBy(0.85), true));
    if (!this.compact) {
      const label = document.createElement('span');
      label.className = 'mm-zoom-label';
      label.textContent = '100%';
      this.zoomLabelEl = label;
      bar.appendChild(label);
    }
    bar.appendChild(makeBtn('zoom-in', '+', '放大画布', () => this.zoomBy(1.18), true));
    bar.appendChild(makeBtn('fit', '适应', '适应窗口', () => this.fitToView()));
    this.stage.appendChild(bar);
  }

  private getActiveRoot(): MindMapNode | null {
    return this.doc ? this.doc.root : this.readOnlyRoot;
  }

  public setReadOnlyTree(root: MindMapNode, layout: MindMapLayout, theme: MindMapTheme, preserveFit = false) {
    if (this.readOnlyRoot) {
      copyCollapsedState(this.readOnlyRoot, root);
    }
    this.doc = null;
    this.readOnlyRoot = root;
    this.layoutMode = layout;
    this.themeMode = theme;
    if (!findNodeWithParent(root, this.selectedId)) {
      this.selectedId = root.id;
    }
    this.render();
    if (!preserveFit || !this.hasInitialFit) {
      this.fitToView();
    }
  }

  public setEditableDocument(doc: MindMapDocument, options?: { resetHistory?: boolean; fit?: boolean; selectedId?: string }) {
    const prevRoot = this.doc?.root;
    if (prevRoot) {
      copyCollapsedState(prevRoot, doc.root);
    }
    this.doc = cloneMindMapDocument(doc);
    this.readOnlyRoot = null;
    this.layoutMode = this.doc.frontmatter.layout;
    this.themeMode = this.doc.frontmatter.theme;
    if (options?.resetHistory) {
      this.undoStack = [];
      this.redoStack = [];
      this.notifyUndoState();
    }
    if (options?.selectedId && findNodeWithParent(this.doc.root, options.selectedId)) {
      this.selectedId = options.selectedId;
    } else if (!findNodeWithParent(this.doc.root, this.selectedId)) {
      this.selectedId = this.doc.root.id;
    }
    this.render();
    if (options?.fit || !this.hasInitialFit) {
      this.fitToView();
    }
  }

  public getSelectedId(): string {
    return this.selectedId;
  }

  public selectNode(nodeId: string, focusStage = false) {
    const root = this.getActiveRoot();
    if (!root || !findNodeWithParent(root, nodeId)) return;
    this.selectedId = nodeId;
    this.options.onSelect?.(nodeId);
    this.render();
    if (focusStage) this.stage.focus({ preventScroll: true });
  }

  public expandAll() {
    const root = this.getActiveRoot();
    if (!root) return;
    setAllCollapsed(root, false, true);
    this.render();
    this.fitToView();
  }

  public collapseAll() {
    const root = this.getActiveRoot();
    if (!root) return;
    setAllCollapsed(root, true, true);
    this.render();
    this.fitToView();
  }

  public toggleCollapse(nodeId?: string) {
    const root = this.getActiveRoot();
    if (!root) return;
    const id = nodeId ?? this.selectedId;
    if (toggleNodeCollapsed(root, id)) {
      this.render();
    }
  }

  public setLayout(layout: MindMapLayout) {
    if (this.doc && this.editable) {
      this.pushUndoSnapshot();
      if (setFrontmatterMeta(this.doc, { layout })) {
        this.layoutMode = layout;
        this.render();
        this.fitToView();
        this.options.onDocumentChange?.(cloneMindMapDocument(this.doc));
      }
    } else {
      this.layoutMode = layout;
      this.render();
      this.fitToView();
      this.options.onMetaChange?.({ layout });
    }
  }

  public setTheme(theme: MindMapTheme) {
    if (this.doc && this.editable) {
      this.pushUndoSnapshot();
      if (setFrontmatterMeta(this.doc, { theme })) {
        this.themeMode = theme;
        this.render();
        this.options.onDocumentChange?.(cloneMindMapDocument(this.doc));
      }
    } else {
      this.themeMode = theme;
      this.render();
      this.options.onMetaChange?.({ theme });
    }
  }

  public addChild(startEdit = true) {
    if (!this.editable || !this.doc) return;
    this.commitInlineEdit();
    this.pushUndoSnapshot();
    const added = addChildNode(this.doc, this.selectedId, '新节点');
    if (!added) return;
    assignDeterministicIds(this.doc.root);
    this.selectedId = added.id;
    this.options.onSelect?.(this.selectedId);
    this.render();
    this.options.onDocumentChange?.(cloneMindMapDocument(this.doc));
    if (startEdit) this.startInlineEdit(added.id, true);
  }

  public addSibling(startEdit = true) {
    if (!this.editable || !this.doc) return;
    this.commitInlineEdit();
    this.pushUndoSnapshot();
    const added = addSiblingNode(this.doc, this.selectedId, '新节点');
    if (!added) return;
    assignDeterministicIds(this.doc.root);
    this.selectedId = added.id;
    this.options.onSelect?.(this.selectedId);
    this.render();
    this.options.onDocumentChange?.(cloneMindMapDocument(this.doc));
    if (startEdit) this.startInlineEdit(added.id, true);
  }

  public removeSelected() {
    if (!this.editable || !this.doc) return;
    this.commitInlineEdit();
    if (this.selectedId === this.doc.root.id) return;
    this.pushUndoSnapshot();
    const res = deleteNode(this.doc, this.selectedId);
    if (!res.deleted) return;
    assignDeterministicIds(this.doc.root);
    this.selectedId = findNodeWithParent(this.doc.root, res.nextSelectedId) ? res.nextSelectedId : this.doc.root.id;
    this.options.onSelect?.(this.selectedId);
    this.render();
    this.options.onDocumentChange?.(cloneMindMapDocument(this.doc));
  }

  public canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  public canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  public undo() {
    if (!this.editable || !this.doc || this.undoStack.length === 0) return;
    this.cancelInlineEdit();
    this.redoStack.push({ doc: cloneMindMapDocument(this.doc), selectedId: this.selectedId });
    const prev = this.undoStack.pop()!;
    this.doc = prev.doc;
    this.layoutMode = this.doc.frontmatter.layout;
    this.themeMode = this.doc.frontmatter.theme;
    this.selectedId = prev.selectedId;
    this.notifyUndoState();
    this.options.onSelect?.(this.selectedId);
    this.render();
    this.options.onDocumentChange?.(cloneMindMapDocument(this.doc));
  }

  public redo() {
    if (!this.editable || !this.doc || this.redoStack.length === 0) return;
    this.cancelInlineEdit();
    this.undoStack.push({ doc: cloneMindMapDocument(this.doc), selectedId: this.selectedId });
    const next = this.redoStack.pop()!;
    this.doc = next.doc;
    this.layoutMode = this.doc.frontmatter.layout;
    this.themeMode = this.doc.frontmatter.theme;
    this.selectedId = next.selectedId;
    this.notifyUndoState();
    this.options.onSelect?.(this.selectedId);
    this.render();
    this.options.onDocumentChange?.(cloneMindMapDocument(this.doc));
  }

  private pushUndoSnapshot() {
    if (!this.doc) return;
    this.undoStack.push({ doc: cloneMindMapDocument(this.doc), selectedId: this.selectedId });
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.notifyUndoState();
  }

  private notifyUndoState() {
    this.options.onUndoStateChange?.(this.undoStack.length > 0, this.redoStack.length > 0);
  }

  public fitToView() {
    if (!this.lastLayout) return;
    const rect = this.stage.getBoundingClientRect();
    const viewW = rect.width || 640;
    const viewH = rect.height || 360;
    const contentW = Math.max(1, this.lastLayout.width);
    const contentH = Math.max(1, this.lastLayout.height);
    const margin = this.compact ? 16 : 36;
    const scaleX = (viewW - margin * 2) / contentW;
    const scaleY = (viewH - margin * 2) / contentH;
    const nextScale = Math.max(MIN_SCALE, Math.min(1.15, Math.min(scaleX, scaleY)));
    this.scale = Number.isFinite(nextScale) && nextScale > 0 ? nextScale : 1;
    this.tx = (viewW - contentW * this.scale) / 2;
    this.ty = (viewH - contentH * this.scale) / 2;
    this.hasInitialFit = rect.width > 0 && rect.height > 0;
    this.scheduleTransform();
  }

  public zoomBy(factor: number, anchorX?: number, anchorY?: number) {
    const rect = this.stage.getBoundingClientRect();
    const cx = anchorX ?? rect.width / 2;
    const cy = anchorY ?? rect.height / 2;
    const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, this.scale * factor));
    const ratio = nextScale / this.scale;
    this.tx = cx - (cx - this.tx) * ratio;
    this.ty = cy - (cy - this.ty) * ratio;
    this.scale = nextScale;
    this.scheduleTransform();
  }

  private scheduleTransform() {
    if (this.rafTransform) return;
    this.rafTransform = requestAnimationFrame(() => {
      this.rafTransform = 0;
      if (this.disposed) return;
      this.viewportGroup.setAttribute(
        'transform',
        `translate(${this.tx.toFixed(1)}, ${this.ty.toFixed(1)}) scale(${this.scale.toFixed(4)})`,
      );
      if (this.zoomLabelEl) {
        this.zoomLabelEl.textContent = `${Math.round(this.scale * 100)}%`;
      }
      this.repositionInlineInput();
    });
  }

  public render() {
    const root = this.getActiveRoot();
    if (!root) {
      this.contentGroup.innerHTML = '';
      this.lastLayout = null;
      return;
    }

    const laidOut = computeMindMapLayout(root, {
      layout: this.layoutMode,
      padding: this.compact ? 28 : 48,
    });
    this.lastLayout = laidOut;

    const svgMarkup = renderLayoutToSvg(laidOut, {
      layout: this.layoutMode,
      theme: this.themeMode,
      palette: CSS_VAR_PALETTE,
      selectedId: this.selectedId,
      interactive: true,
      standalone: false,
      background: false,
    });

    // Extract inner <g class="mm-edges">...</g><g class="mm-nodes">...</g> cleanly via DOMParser
    const parser = new DOMParser();
    const parsed = parser.parseFromString(svgMarkup, 'image/svg+xml');
    const svgRoot = parsed.documentElement;
    this.contentGroup.replaceChildren();
    for (const child of Array.from(svgRoot.childNodes)) {
      this.contentGroup.appendChild(document.importNode(child, true));
    }
    this.scheduleTransform();
  }

  public buildStandaloneSvg(): { svg: string; width: number; height: number } | null {
    const root = this.getActiveRoot();
    if (!root) return null;
    const laidOut = computeMindMapLayout(root, { layout: this.layoutMode, padding: 48 });
    const hostTheme = this.options.getTheme();
    const palette = paletteFromThemeTokens(hostTheme?.mode ?? 'light', hostTheme?.tokens);
    const svg = renderLayoutToSvg(laidOut, {
      layout: this.layoutMode,
      theme: this.themeMode,
      palette,
      interactive: false,
      standalone: true,
      background: true,
    });
    return { svg, width: laidOut.width, height: laidOut.height };
  }

  public exportSvg(filename = 'mindmap') {
    const built = this.buildStandaloneSvg();
    if (!built) return;
    const blob = new Blob([built.svg], { type: 'image/svg+xml;charset=utf-8' });
    this.downloadBlob(blob, `${filename}.svg`);
  }

  public async exportPng(filename = 'mindmap'): Promise<void> {
    const built = this.buildStandaloneSvg();
    if (!built) return;
    const svgBlob = new Blob([built.svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('无法将思维导图 SVG 渲染为 PNG'));
        image.src = url;
      });
      const dpr = Math.min(2, window.devicePixelRatio || 2);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(built.width * dpr));
      canvas.height = Math.max(1, Math.ceil(built.height * dpr));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法创建 2D 导出画布');
      ctx.scale(dpr, dpr);
      ctx.drawImage(img, 0, 0, built.width, built.height);
      const pngBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG 编码失败'))), 'image/png');
      });
      this.downloadBlob(pngBlob, `${filename}.png`);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private downloadBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  public startInlineEdit(nodeId?: string, selectAll = false) {
    if (!this.editable || !this.doc || !this.lastLayout) return;
    const targetId = nodeId ?? this.selectedId;
    const found = findNodeWithParent(this.doc.root, targetId);
    const layoutNode = this.lastLayout.nodes.find((n) => n.id === targetId);
    if (!found || !layoutNode) return;

    this.cancelInlineEdit();
    this.editingNodeId = targetId;
    this.selectedId = targetId;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'mm-inline-input';
    input.value = found.node.text;
    input.setAttribute('aria-label', '编辑思维导图节点文字');
    input.dataset.autpId = 'mindmap-inline-input';

    input.addEventListener('compositionstart', () => {
      this.isComposing = true;
    });
    input.addEventListener('compositionend', () => {
      this.isComposing = false;
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (this.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        this.commitInlineEdit();
        this.stage.focus({ preventScroll: true });
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.cancelInlineEdit();
        this.stage.focus({ preventScroll: true });
      } else if (e.key === 'Tab') {
        e.preventDefault();
        this.commitInlineEdit();
        this.addChild(true);
      }
    });
    input.addEventListener('blur', () => {
      if (this.editingNodeId === targetId) {
        this.commitInlineEdit();
      }
    });

    this.inlineInput = input;
    this.stage.appendChild(input);
    this.repositionInlineInput();
    input.focus();
    if (selectAll) input.select();
  }

  private repositionInlineInput() {
    if (!this.inlineInput || !this.editingNodeId || !this.lastLayout) return;
    const layoutNode = this.lastLayout.nodes.find((n) => n.id === this.editingNodeId);
    if (!layoutNode) return;
    const left = this.tx + layoutNode.x * this.scale;
    const top = this.ty + layoutNode.y * this.scale;
    const width = Math.max(140, layoutNode.width * this.scale + 24);
    const height = Math.max(30, layoutNode.height * this.scale);
    this.inlineInput.style.left = `${Math.max(8, left)}px`;
    this.inlineInput.style.top = `${Math.max(8, top)}px`;
    this.inlineInput.style.width = `${width}px`;
    this.inlineInput.style.minHeight = `${height}px`;
  }

  public commitInlineEdit() {
    if (!this.editingNodeId || !this.inlineInput || !this.doc) return;
    const targetId = this.editingNodeId;
    const input = this.inlineInput;
    const nextText = input.value;
    this.editingNodeId = null;
    this.inlineInput = null;
    input.remove();

    const found = findNodeWithParent(this.doc.root, targetId);
    if (!found || found.node.text === nextText) return;
    this.pushUndoSnapshot();
    if (updateNodeText(this.doc, targetId, nextText)) {
      this.render();
      this.options.onDocumentChange?.(cloneMindMapDocument(this.doc));
    }
  }

  public cancelInlineEdit() {
    const input = this.inlineInput;
    this.editingNodeId = null;
    this.inlineInput = null;
    this.isComposing = false;
    input?.remove();
  }

  private navigateByKey(key: string) {
    const root = this.getActiveRoot();
    if (!root || !this.lastLayout) return;
    const found = findNodeWithParent(root, this.selectedId);
    if (!found) return;
    const currentLayout = this.lastLayout.nodes.find((n) => n.id === this.selectedId);
    if (!currentLayout) return;

    let nextId: string | null = null;
    if (key === 'ArrowUp' && found.parent) {
      if (found.index > 0) nextId = found.parent.children[found.index - 1]!.id;
    } else if (key === 'ArrowDown' && found.parent) {
      if (found.index < found.parent.children.length - 1) nextId = found.parent.children[found.index + 1]!.id;
    } else if (key === 'ArrowRight') {
      if (currentLayout.side === 'left') {
        nextId = found.parent?.id ?? null;
      } else if (!found.node.collapsed && found.node.children.length > 0) {
        nextId = found.node.children[0]!.id;
      }
    } else if (key === 'ArrowLeft') {
      if (currentLayout.side === 'left') {
        if (!found.node.collapsed && found.node.children.length > 0) {
          nextId = found.node.children[0]!.id;
        }
      } else if (found.parent) {
        nextId = found.parent.id;
      } else if (this.layoutMode === 'mindmap' && found.node.children.length > 2) {
        const leftFirst = this.lastLayout.nodes.find((n) => n.depth === 1 && n.side === 'left');
        if (leftFirst) nextId = leftFirst.id;
      }
    }

    if (nextId) {
      this.selectNode(nextId);
    }
  }

  private findClosestNodeGroup(target: EventTarget | null): SVGGElement | null {
    if (!(target instanceof Element)) return null;
    return target.closest('g.mm-node') as SVGGElement | null;
  }

  private findClosestCollapseBtn(target: EventTarget | null): SVGGElement | null {
    if (!(target instanceof Element)) return null;
    return target.closest('g.mm-collapse-btn') as SVGGElement | null;
  }

  private clearDropTargetHighlight() {
    if (this.dropTargetNodeId) {
      const prev = this.contentGroup.querySelector(`g.mm-node[data-node-id="${CSS.escape(this.dropTargetNodeId)}"]`);
      prev?.classList.remove('is-drop-target');
      this.dropTargetNodeId = null;
    }
  }

  private bindEvents() {
    this.stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (this.inlineInput && e.target === this.inlineInput) return;
      if (e.target instanceof Element && e.target.closest('button, input, select, .mm-floating-controls, .mm-block-controls')) {
        return;
      }

      const collapseBtn = this.findClosestCollapseBtn(e.target);
      if (collapseBtn) {
        e.stopPropagation();
        const cid = collapseBtn.getAttribute('data-collapse-id');
        if (cid) this.toggleCollapse(cid);
        return;
      }

      const nodeGroup = this.findClosestNodeGroup(e.target);
      if (nodeGroup) {
        const nodeId = nodeGroup.getAttribute('data-node-id');
        if (nodeId) {
          this.commitInlineEdit();
          this.selectNode(nodeId, true);
          if (this.editable && this.doc && nodeId !== this.doc.root.id) {
            this.draggingNodeId = nodeId;
            this.dragMoved = false;
            this.dragStartX = e.clientX;
            this.dragStartY = e.clientY;
          }
        }
        return;
      }

      this.commitInlineEdit();
      this.stage.focus({ preventScroll: true });
      this.panning = true;
      this.panStartX = e.clientX;
      this.panStartY = e.clientY;
      this.panOriginTx = this.tx;
      this.panOriginTy = this.ty;
      this.stage.classList.add('is-panning');
      this.stage.setPointerCapture(e.pointerId);
    });

    this.stage.addEventListener('pointermove', (e) => {
      if (this.panning) {
        this.tx = this.panOriginTx + (e.clientX - this.panStartX);
        this.ty = this.panOriginTy + (e.clientY - this.panStartY);
        this.scheduleTransform();
        return;
      }
      if (this.draggingNodeId) {
        const dist = Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY);
        if (dist > 8) this.dragMoved = true;
        if (this.dragMoved) {
          const hovered = document.elementFromPoint(e.clientX, e.clientY);
          const targetGroup = this.findClosestNodeGroup(hovered);
          const targetId = targetGroup?.getAttribute('data-node-id') ?? null;
          if (targetId !== this.dropTargetNodeId) {
            this.clearDropTargetHighlight();
            if (targetId && targetId !== this.draggingNodeId) {
              this.dropTargetNodeId = targetId;
              targetGroup?.classList.add('is-drop-target');
            }
          }
        }
      }
    });

    const endPointer = (e: PointerEvent) => {
      if (this.panning) {
        this.panning = false;
        this.stage.classList.remove('is-panning');
        try {
          this.stage.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
      if (this.draggingNodeId) {
        const sourceId = this.draggingNodeId;
        const targetId = this.dropTargetNodeId;
        const moved = this.dragMoved;
        this.draggingNodeId = null;
        this.dragMoved = false;
        this.clearDropTargetHighlight();
        if (moved && targetId && this.editable && this.doc) {
          this.pushUndoSnapshot();
          if (moveNode(this.doc, sourceId, targetId)) {
            assignDeterministicIds(this.doc.root);
            this.selectedId = this.doc.root.id;
            this.render();
            this.options.onDocumentChange?.(cloneMindMapDocument(this.doc));
          }
        }
      }
    };
    this.stage.addEventListener('pointerup', endPointer);
    this.stage.addEventListener('pointercancel', endPointer);

    this.stage.addEventListener('dblclick', (e) => {
      if (!this.editable) return;
      const nodeGroup = this.findClosestNodeGroup(e.target);
      const nodeId = nodeGroup?.getAttribute('data-node-id');
      if (nodeId) {
        e.stopPropagation();
        this.startInlineEdit(nodeId, false);
      }
    });

    this.stage.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = this.stage.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        if (e.ctrlKey || e.metaKey || !this.compact) {
          const factor = e.deltaY < 0 ? 1.1 : 0.91;
          this.zoomBy(factor, x, y);
        } else {
          // In code-block compact mode, plain wheel pans smoothly while Ctrl+wheel zooms
          this.tx -= e.deltaX;
          this.ty -= e.deltaY;
          this.scheduleTransform();
        }
      },
      { passive: false },
    );

    this.stage.addEventListener('keydown', (e) => {
      if (this.editingNodeId) return;
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        this.redo();
        return;
      }
      if (mod && e.key === '0') {
        e.preventDefault();
        this.fitToView();
        return;
      }
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        this.zoomBy(1.15);
        return;
      }
      if (e.key === '-') {
        e.preventDefault();
        this.zoomBy(0.87);
        return;
      }
      if (e.key === '.') {
        e.preventDefault();
        this.toggleCollapse();
        return;
      }

      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && this.editable && this.doc) {
        e.preventDefault();
        this.pushUndoSnapshot();
        if (reorderSiblingNode(this.doc, this.selectedId, e.key === 'ArrowUp' ? -1 : 1)) {
          assignDeterministicIds(this.doc.root);
          this.render();
          this.options.onDocumentChange?.(cloneMindMapDocument(this.doc));
        }
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        this.navigateByKey(e.key);
        return;
      }

      if (!this.editable) return;

      if (e.key === 'Tab' || e.key === 'Insert') {
        e.preventDefault();
        this.addChild(true);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.addSibling(true);
      } else if (e.key === 'F2' || e.key === ' ') {
        e.preventDefault();
        this.startInlineEdit(this.selectedId, false);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        this.removeSelected();
      }
    });
  }

  public getLayoutNodes(): readonly LayoutNode[] {
    return this.lastLayout?.nodes ?? [];
  }

  public dispose() {
    this.disposed = true;
    this.cancelInlineEdit();
    if (this.rafTransform) cancelAnimationFrame(this.rafTransform);
    this.resizeObserver?.disconnect();
    this.stage.remove();
  }
}
