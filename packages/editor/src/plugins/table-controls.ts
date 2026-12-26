import { ownerWindow } from '../primitives/dom-realm';

import { isHTMLElement, isElement } from '../primitives/dom-realm';
import { setSurfaceVisible } from '../primitives/surface-motion';
import { h, render } from 'vue';
import { AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronLeft, ChevronRight, Copy, Eraser, GripHorizontal, GripVertical, PaintRoller, Plus, RotateCcw, Trash2 } from 'lucide-vue-next';
import type { Component } from 'vue';
import { Plugin, PluginKey, TextSelection } from '@milkdown/kit/prose/state';
import type { Node as ProseNode } from '@milkdown/kit/prose/model';
import { CellSelection, columnResizingPluginKey, TableMap } from '@milkdown/kit/prose/tables';
import { tableColors } from '@tano.page/protocol';
import type { TableColor } from '@tano.page/protocol';
import { activateEditorPanel, announceEditorPanel, createEditorPanel, onOtherEditorPanel } from '../core/editor-panel';
import { floatingPanelPosition, observePanelPosition } from '../core/layout/panel-position';
import { moveTableLine, tableLineAction, tableLineSelection } from './table-commands';
import type { TableAction, TableAxis, TableTarget } from './table-commands';
import { createTableDragPreview } from '../views/previews/table-drag-preview';

function icon(component: Component) {
  const element = document.createElement('span');
  render(h(component, { size: 16, 'aria-hidden': true }), element);
  return element;
}

function setHidden(element: HTMLElement, hidden: boolean) {
  if (element.hidden !== hidden) element.hidden = hidden;
}

export function tableControls(readonly: () => boolean) {
  return new Plugin({
    key: new PluginKey('tanoTableControls'),
    view(view) {
    const window = ownerWindow(view.dom);
    const document = window.document;
    const requestAnimationFrame = (callback: FrameRequestCallback) => window.requestAnimationFrame(callback);
    const cancelAnimationFrame = (id: number) => window.cancelAnimationFrame(id);
    const getComputedStyle = (element: Element, pseudo?: string | null) => window.getComputedStyle(element, pseudo);

      const host = view.dom.parentElement!;
      const surface = host.closest<HTMLElement>('.editor-scroll') ?? host;
      const scroll = host.closest<HTMLElement>('.document-layout');
      let documentLeft = scroll?.scrollLeft ?? 0;
      let viewportSize = { width: window.innerWidth, height: window.innerHeight, ratio: window.devicePixelRatio || 1 };
      const controls = document.createElement('div');
      controls.className = 'tano-table-controls';
      const grips = {} as Record<TableAxis, HTMLButtonElement>;
      for (const axis of ['row', 'column'] as const) {
        const grip = document.createElement('button');
        grip.type = 'button';
        grip.className = `tano-table-grip is-${axis}`;
        grip.title = axis === 'row' ? '选择或拖动行' : '选择或拖动列';
        grip.setAttribute('aria-label', grip.title);
        grip.setAttribute('aria-haspopup', 'menu');
        grip.hidden = true;
        grip.append(icon(axis === 'row' ? GripVertical : GripHorizontal));
        controls.append(grip);
        grips[axis] = grip;
      }
      const outline = document.createElement('div');
      outline.className = 'tano-table-line-outline';
      outline.hidden = true;
      const marker = document.createElement('div');
      marker.className = 'tano-table-line-drop';
      marker.hidden = true;
      const colResize = document.createElement('div');
      colResize.className = 'tano-table-col-resize';
      colResize.setAttribute('aria-hidden', 'true');
      const insertionControls = document.createElement('div');
      insertionControls.className = 'tano-table-insert-controls';
      insertionControls.hidden = true;
      const insertionLine = document.createElement('div');
      insertionLine.className = 'tano-table-insert-line';
      insertionLine.hidden = true;
      const menu = createEditorPanel('div', 'tano-table-menu compact-action-menu', '表格操作', document);
      menu.setAttribute('role', 'menu');
      menu.tabIndex = -1;
      const items = document.createElement('div');
      const palette = createEditorPanel('div', 'tano-table-color-menu compact-action-menu', '表格颜色', document);
      palette.setAttribute('role', 'menu');
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'tano-table-menu-item tano-table-color-back';
      back.append(icon(ChevronLeft), document.createTextNode('返回'));
      palette.append(back);
      const colorGroups = document.createElement('div');
      palette.append(colorGroups);
      menu.append(items, palette);
      controls.append(outline, marker, colResize, insertionControls, insertionLine, menu);
      host.append(controls);
      let hovered: { pos: number; cell: { row: number; column: number } | null } | null = null;
      let selected: TableTarget | null = null;
      let stopPanel: (() => void) | undefined;
      let pending: { id: number; x: number; y: number; doc: ProseNode; target: TableTarget; dragging: boolean; to: number | null } | null = null;
      let colorButton: HTMLButtonElement | null = null;
      let colorCloseTimer: number | undefined;
      let dragPreview: ReturnType<typeof createTableDragPreview> = null;
      let insertionDoc: ProseNode | null = null;
      let insertionTable: number | null = null;
      let activeInsertion: HTMLButtonElement | null = null;
      let insertions: { button: HTMLButtonElement; target: TableTarget; action: 'before' | 'after' }[] = [];
      let trackingColResize = false;
      let colResizeMicrotask = false;

      const hasColResize = () => (columnResizingPluginKey.getState(view.state)?.activeHandle ?? -1) > -1;
      const hideColResize = () => {
        if (colResize.classList.contains('is-visible')) colResize.classList.remove('is-visible');
        if (colResize.classList.contains('is-dragging')) colResize.classList.remove('is-dragging');
        if (colResize.classList.contains('is-last')) colResize.classList.remove('is-last');
      };

      const hideInsertions = () => {
        insertionControls.hidden = insertionLine.hidden = true;
        activeInsertion = null;
      };

      const keepColors = () => {
        window.clearTimeout(colorCloseTimer);
        colorCloseTimer = undefined;
      };
      palette.addEventListener('pointerenter', keepColors);

      const closeColors = () => {
        keepColors();
        setSurfaceVisible(palette, false);
        items.style.visibility = '';
        items.removeAttribute('aria-hidden');
        colorButton?.setAttribute('aria-expanded', 'false');
      };
      back.addEventListener('click', () => { closeColors(); colorButton?.focus({ preventScroll: true }); });

      const close = () => {
        stopPanel?.(); stopPanel = undefined;
        setSurfaceVisible(menu, false);
        selected = null;
        outline.hidden = true;
        closeColors();
        for (const grip of Object.values(grips)) {
          grip.classList.remove('is-selected');
          grip.setAttribute('aria-expanded', 'false');
        }
      };
      const cancelDrag = () => {
        dragPreview?.destroy();
        dragPreview = null;
        pending = null;
        marker.hidden = true;
        controls.classList.remove('is-dragging');
      };
      const hide = () => {
        close(); cancelDrag(); hovered = null;
        grips.row.hidden = grips.column.hidden = true;
        hideInsertions();
      };
      const cellDOM = (pos: number, row: number, column: number): HTMLElement | null => {
        const table = view.state.doc.nodeAt(pos);
        if (table?.type.name !== 'table') return null;
        const map = TableMap.get(table);
        const offset = map.map[row * map.width + column];
        if (offset === undefined) return null;
        const dom = view.nodeDOM(pos + 1 + offset);
        return isHTMLElement(dom) ? dom : null;
      };
      const geometry = () => {
        if (!hovered) return null;
        const cell = hovered.cell ? cellDOM(hovered.pos, hovered.cell.row, hovered.cell.column) : null;
        if (hovered.cell && !cell) return null;
        const anchor = cell ?? cellDOM(hovered.pos, 0, 0);
        const table = anchor?.closest('table');
        const wrapper = table?.closest('.tableWrapper') ?? table;
        if (!anchor || !table || !wrapper) return null;
        const bounds = table.getBoundingClientRect();
        const clip = wrapper.getBoundingClientRect();
        const viewport = surface.getBoundingClientRect();
        const left = Math.max(bounds.left, clip.left, viewport.left, 0);
        const right = Math.min(bounds.right, clip.right, viewport.right, viewportSize.width);
        const top = Math.max(bounds.top, viewport.top, 0);
        const bottom = Math.min(bounds.bottom, viewport.bottom, viewportSize.height);
        const border = getComputedStyle(table.rows[0]?.cells[0] ?? anchor);
        const pixelRatio = viewportSize.ratio;
        // Collapsed borders are painted on device pixels; DOM bounds can remain fractional.
        const borderCenter = (edge: number, width: string) =>
          (Math.round(edge * pixelRatio) + Math.round((parseFloat(width) || 1) * pixelRatio) / 2) / pixelRatio;
        return { cell: cell ? cell.getBoundingClientRect() : null, origin: host.getBoundingClientRect(), bounds, left, right, top, bottom,
          borderLeft: borderCenter(bounds.left, border.borderLeftWidth),
          borderTop: borderCenter(bounds.top, border.borderTopWidth),
          viewportLeft: Math.max(viewport.left, 0), viewportRight: Math.min(viewport.right, viewportSize.width) };
      };
      const measureInsertions = (g: NonNullable<ReturnType<typeof geometry>>, readRect: (element: Element) => DOMRect) => {
        if (!hovered || selected || pending || !menu.hidden) return hideInsertions;
        if (insertionDoc !== view.state.doc || insertionTable !== hovered.pos) {
          hideInsertions();
          for (const span of insertionControls.querySelectorAll('span')) render(null, span);
          insertionControls.replaceChildren();
          insertions = [];
          insertionDoc = view.state.doc;
          insertionTable = hovered.pos;
          const map = TableMap.get(view.state.doc.nodeAt(hovered.pos)!);
          for (const axis of ['column', 'row'] as const) {
            const count = axis === 'column' ? map.width : map.height;
            for (let index = 0; index <= count; index++) {
              const target = { pos: hovered.pos, axis, index: Math.min(index, count - 1) };
              const action = index === count ? 'after' : 'before';
              const button = document.createElement('button');
              button.type = 'button';
              button.className = `tano-table-insert is-${axis}`;
              button.title = axis === 'row' ? '插入行' : '插入列';
              button.setAttribute('aria-label', button.title);
              button.dataset.index = String(index);
              button.append(icon(Plus));
              if (index === 0) {
                button.classList.add('is-corner');
                const hit = document.createElement('div');
                hit.className = 'tano-table-insert-hit';
                hit.setAttribute('aria-hidden', 'true');
                button.append(hit);
              }
              const activate = () => { activeInsertion = button; position(); };
              const deactivate = () => {
                if (activeInsertion === button) { activeInsertion = null; insertionLine.hidden = true; }
              };
              button.addEventListener('pointerenter', activate);
              button.addEventListener('pointerleave', () => { if (document.activeElement !== button) deactivate(); });
              button.addEventListener('focus', activate);
              button.addEventListener('blur', deactivate);
              button.addEventListener('pointerdown', event => { event.preventDefault(); event.stopPropagation(); });
              button.addEventListener('click', event => {
                event.preventDefault(); event.stopPropagation();
                if (readonly() || insertionControls.hidden || button.hidden || insertionDoc !== view.state.doc) return;
                const tr = tableLineAction(view.state, target, action);
                hide();
                if (tr) {
                  if (tr.selection instanceof CellSelection)
                    tr.setSelection(TextSelection.near(tr.doc.resolve(tr.selection.$anchorCell.pos + 1)));
                  view.dispatch(tr);
                  view.focus();
                }
              });
              insertionControls.append(button);
              insertions.push({ button, target, action });
            }
          }
        }
        // Measure every boundary before moving or revealing any controls. Doing
        // this inside the write loop forces layout once per row on each scroll.
        const rects = new Map<HTMLElement, DOMRect>();
        const placements = insertions.map(insertion => {
          const { target } = insertion;
          const cell = cellDOM(target.pos, target.axis === 'row' ? target.index : 0,
            target.axis === 'column' ? target.index : 0);
          if (cell && !rects.has(cell)) rects.set(cell, readRect(cell));
          return { ...insertion, rect: cell ? rects.get(cell) : undefined };
        });
        return () => {
          setHidden(insertionControls, false);
          let showLine = false;
          for (const { button, target, action, rect } of placements) {
            if (!rect) { setHidden(button, true); continue; }
            const column = target.axis === 'column';
            const boundary = column ? (action === 'after' ? rect.right : rect.left)
              : (action === 'after' ? rect.bottom : rect.top);
            // Vertical clipping belongs to the document scroller. These
            // absolute controls move with their rows without scroll-time work.
            setHidden(button, column && (boundary < g.left || boundary > g.right));
            if (button.hidden) continue;
            button.style.left = `${(column ? Math.max(g.viewportLeft, Math.min(boundary - 12, g.viewportRight - 24))
              : Math.max(g.left - 12, g.viewportLeft)) - g.origin.left}px`;
            button.style.top = `${(column ? g.bounds.top - 12 : boundary - 12) - g.origin.top}px`;
            if (activeInsertion === button) {
              showLine = true;
              insertionLine.style.transform = column ? 'translateX(-50%)' : 'translateY(-50%)';
              Object.assign(insertionLine.style, column ? {
                left: `${boundary - g.origin.left}px`, top: `${g.bounds.top - g.origin.top}px`, width: 'var(--tano-table-stroke-width, 2px)', height: `${g.bounds.height}px`,
              } : {
                left: `${g.left - g.origin.left}px`, top: `${boundary - g.origin.top}px`, width: `${g.right - g.left}px`, height: 'var(--tano-table-stroke-width, 2px)',
              });
            }
          }
          setHidden(insertionLine, !showLine);
        };
      };
      const positionMenu = () => {
        if (menu.hidden || !selected) return;
        const position = floatingPanelPosition(grips[selected.axis], menu, 0, false);
        menu.style.left = `${position.x}px`;
        menu.style.top = `${position.y}px`;
        if (!palette.hidden && colorButton) {
          palette.style.setProperty('--tano-panel-available-width', `${Math.max(1, window.innerWidth - 16)}px`);
          palette.style.setProperty('--tano-panel-available-height', `${Math.max(1, window.innerHeight - 16)}px`);
          const parent = menu.getBoundingClientRect();
          const anchor = colorButton.getBoundingClientRect();
          const width = palette.getBoundingClientRect().width;
          const right = parent.right + 4;
          const left = parent.left - width - 4;
          const overlay = right + width > window.innerWidth - 8 && left < 8;
          back.hidden = !overlay;
          items.style.visibility = overlay ? 'hidden' : '';
          if (overlay) items.setAttribute('aria-hidden', 'true');
          else items.removeAttribute('aria-hidden');
          const x = overlay ? Math.max(8, Math.min(parent.left, window.innerWidth - width - 8))
            : right + width <= window.innerWidth - 8 ? right : left;
          const height = palette.getBoundingClientRect().height;
          palette.style.left = `${x}px`;
          palette.dataset.surfaceSide = !overlay && x < parent.left ? 'left' : 'right';
          palette.style.top = `${Math.max(8, Math.min(anchor.top, window.innerHeight - height - 8))}px`;
        }
      };
      const position = () => {
        if (readonly()) { hide(); return; }
        viewportSize = { width: window.innerWidth, height: window.innerHeight, ratio: window.devicePixelRatio || 1 };
        documentLeft = scroll?.scrollLeft ?? 0;
        const g = geometry();
        if (!g || g.left >= g.right || g.top >= g.bottom) { hide(); return; }
        const applyInsertions = measureInsertions(g, element => element.getBoundingClientRect());
        const selectedDOM = selected ? cellDOM(selected.pos, selected.axis === 'row' ? selected.index : 0,
          selected.axis === 'column' ? selected.index : 0) : null;
        const selectedRect = selectedDOM?.getBoundingClientRect();
        const resizingColumn = hasColResize() && !selected && !pending && menu.hidden;
        if (g.cell && !resizingColumn) {
          const x = (Math.max(g.left, g.cell.left) + Math.min(g.right, g.cell.right)) / 2;
          const y = (g.cell.top + g.cell.bottom) / 2;
          setHidden(grips.column, g.cell.right <= g.left || g.cell.left >= g.right);
          setHidden(grips.row, false);
          const selectedY = selected?.axis === 'column' ? g.bounds.top : y;
          if (selected && (grips[selected.axis].hidden || selectedY < g.top || selectedY > g.bottom)) close();
          grips.column.style.left = `${x - 14 - g.origin.left}px`;
          grips.column.style.top = `${g.borderTop - 14 - g.origin.top}px`;
          grips.row.style.left = `${Math.max(g.borderLeft, g.left, g.viewportLeft + 14) - 14 - g.origin.left}px`;
          grips.row.style.top = `${y - 14 - g.origin.top}px`;
        } else {
          setHidden(grips.column, true);
          setHidden(grips.row, true);
          if (selected) close();
        }
        if (selected) {
          const rect = selectedRect;
          if (rect) {
            const left = selected.axis === 'row' ? g.left : Math.max(g.left, rect.left);
            const right = selected.axis === 'row' ? g.right : Math.min(g.right, rect.right);
            const top = selected.axis === 'row' ? rect.top : g.bounds.top;
            const bottom = selected.axis === 'row' ? rect.bottom : g.bounds.bottom;
            outline.hidden = !!pending?.dragging || left >= right || top >= bottom;
            Object.assign(outline.style, { left: `${left - g.origin.left}px`, top: `${top - g.origin.top}px`, width: `${Math.max(0, right - left)}px`, height: `${Math.max(0, bottom - top)}px` });
          }
        }
        applyInsertions();
        positionMenu();
      };
      const positionColResize = () => {
        if (readonly() || view.isDestroyed || !menu.hidden || pending) { hideColResize(); return; }
        const resizing = columnResizingPluginKey.getState(view.state);
        if (!resizing || resizing.activeHandle < 0 || resizing.activeHandle >= view.state.doc.content.size) {
          hideColResize();
          return;
        }
        const dom = view.nodeDOM(resizing.activeHandle);
        const cell = isHTMLElement(dom) ? dom : null;
        const table = cell?.closest('table');
        const wrapper = table?.closest('.tableWrapper') ?? table;
        if (!cell || !table || !wrapper) { hideColResize(); return; }
        const $cell = view.state.doc.resolve(resizing.activeHandle);
        const tableNode = $cell.depth >= 2 ? $cell.node(-1) : null;
        const cellNode = $cell.nodeAfter;
        if (!tableNode || tableNode.type.name !== 'table' || !cellNode) { hideColResize(); return; }
        const map = TableMap.get(tableNode);
        const col = map.colCount($cell.pos - $cell.start(-1)) + (cellNode.attrs.colspan ?? 1) - 1;
        const isLast = col === map.width - 1;
        const origin = host.getBoundingClientRect();
        const bounds = table.getBoundingClientRect();
        const clip = wrapper.getBoundingClientRect();
        const viewport = surface.getBoundingClientRect();
        const cellRect = cell.getBoundingClientRect();
        const ratio = window.devicePixelRatio || 1;
        const left = Math.max(bounds.left, clip.left, viewport.left, 0);
        const right = Math.min(bounds.right, clip.right, viewport.right, window.innerWidth);
        const visibleTop = Math.max(bounds.top, viewport.top, 0);
        const visibleBottom = Math.min(bounds.bottom, viewport.bottom, window.innerHeight);
        if (bounds.height <= 0 || left >= right || visibleTop >= visibleBottom) { hideColResize(); return; }
        const parsedBorder = Number.parseFloat(getComputedStyle(isLast ? table : cell).borderRightWidth);
        const stroke = Number.isFinite(parsedBorder) ? parsedBorder : 1;
        const seamRight = isLast ? bounds.right : cellRect.right;
        const seamX = stroke > 0
          ? (Math.round((seamRight - stroke) * ratio) + Math.round(stroke * ratio) / 2) / ratio
          : Math.round(seamRight * ratio) / ratio;
        if (seamX < left - 1 || seamX > right + 1) { hideColResize(); return; }
        const pillY = bounds.height <= 32
          ? bounds.height / 2
          : Math.max(16, Math.min(bounds.height - 16, (visibleTop + visibleBottom) / 2 - bounds.top));
        colResize.style.left = `${seamX - origin.left}px`;
        colResize.style.top = `${bounds.top - origin.top}px`;
        colResize.style.height = `${bounds.height}px`;
        colResize.style.setProperty('--tano-col-resize-pill-y', `${pillY}px`);
        colResize.classList.toggle('is-last', isLast);
        colResize.classList.toggle('is-dragging', !!resizing.dragging);
        colResize.classList.add('is-visible');
      };
      const onColResizeMove = () => {
        if (colResizeMicrotask) return;
        colResizeMicrotask = true;
        queueMicrotask(() => {
          colResizeMicrotask = false;
          positionColResize();
        });
      };
      const syncColResizeTracking = () => {
        const dragging = !readonly() && !!columnResizingPluginKey.getState(view.state)?.dragging;
        if (dragging && !trackingColResize) {
          trackingColResize = true;
          window.addEventListener('mousemove', onColResizeMove);
          hide();
        } else if (!dragging && trackingColResize) {
          trackingColResize = false;
          window.removeEventListener('mousemove', onColResizeMove);
        }
      };
      const select = (target: TableTarget) => {
        const selection = tableLineSelection(view.state.doc, target);
        if (!selection) return false;
        view.dispatch(view.state.tr.setSelection(selection).setMeta('tanoBlockContextSelect', true).setMeta('addToHistory', false));
        selected = target;
        grips[target.axis].classList.add('is-selected');
        position();
        return true;
      };
      const run = (action: TableAction, color: TableColor | null = null) => {
        if (!selected || readonly()) return;
        const tr = tableLineAction(view.state, selected, action, color);
        close();
        if (tr) view.dispatch(tr);
        view.focus();
      };
      const openColors = (focus = false) => {
        keepColors();
        if (menu.hidden || !selected || readonly()) return;
        // An overlapping submenu must open on click so it cannot intercept that click.
        if (!focus && palette.hidden) {
          const parent = menu.getBoundingClientRect();
          const width = Number.parseFloat(window.getComputedStyle(palette).width) || 220;
          if (parent.right + width + 4 > window.innerWidth - 8 && parent.left - width - 4 < 8) return;
        }
        if (palette.hidden) {
          for (const child of colorGroups.querySelectorAll('span')) render(null, child);
          colorGroups.replaceChildren();
          const labels: Record<TableColor, string> = { gray: '灰色', brown: '棕色', orange: '橙色', yellow: '黄色', green: '绿色', blue: '蓝色', purple: '紫色', pink: '粉色', red: '红色' };
          for (const group of ['text', 'background'] as const) {
            const section = document.createElement('div');
            section.className = 'tano-table-color-group';
            section.setAttribute('role', 'group');
            section.setAttribute('aria-label', group === 'text' ? '文字颜色' : '背景颜色');
            const title = document.createElement('div');
            title.className = 'tano-table-color-title';
            title.textContent = group === 'text' ? '文字颜色' : '背景颜色';
            section.append(title);
            const current = new Set<TableColor | null>();
            tableLineSelection(view.state.doc, selected)?.forEachCell(cell => current.add(cell.attrs[group === 'text' ? 'foreground' : 'background'] ?? null));
            for (const color of [null, ...tableColors]) {
              const option = document.createElement('button');
              option.type = 'button';
              option.className = 'tano-table-menu-item tano-table-color-option';
              option.setAttribute('role', 'menuitemradio');
              const checked = current.size === 1 && current.has(color);
              option.setAttribute('aria-checked', String(checked));
              const swatch = document.createElement('span');
              swatch.className = 'tano-table-color-swatch';
              swatch.setAttribute('aria-hidden', 'true');
              if (group === 'text') {
                swatch.dataset.tanoTableTextColor = color ?? 'none';
                swatch.textContent = 'A';
              } else swatch.dataset.tanoTableColor = color ?? 'none';
              const label = `${color === null ? '默认' : labels[color]}${group === 'text' ? '文字' : '背景'}`;
              option.append(swatch, document.createTextNode(label));
              if (checked) {
                const check = icon(Check);
                check.className = 'tano-table-menu-trailing';
                option.append(check);
              }
              option.addEventListener('click', () => run(group === 'text' ? 'textColor' : 'color', color));
              section.append(option);
            }
            colorGroups.append(section);
          }
          setSurfaceVisible(palette, true);
          colorButton?.setAttribute('aria-expanded', 'true');
        }
        positionMenu();
        if (focus) {
          const firstGroup = colorGroups.firstElementChild;
          (firstGroup?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? firstGroup?.querySelector<HTMLButtonElement>('button'))?.focus({ preventScroll: true });
        }
      };
      const renderItems = () => {
        for (const child of items.querySelectorAll('span')) render(null, child);
        items.replaceChildren();
        if (!selected) return;
        const column = selected.axis === 'column';
        const deferCloseColors = () => {
          keepColors();
          colorCloseTimer = window.setTimeout(closeColors, 150);
        };
        if (column) {
          const alignment = document.createElement('div');
          alignment.className = 'tano-table-alignment';
          alignment.setAttribute('role', 'group');
          alignment.setAttribute('aria-label', '列对齐');
          const current = new Set<string>();
          tableLineSelection(view.state.doc, selected)?.forEachCell(cell => current.add(cell.attrs.alignment ?? 'left'));
          const options: { value: string; label: string; action: TableAction; icon: Component }[] = [
            { value: 'left', label: '左对齐', action: 'alignLeft', icon: AlignLeft },
            { value: 'center', label: '居中对齐', action: 'alignCenter', icon: AlignCenter },
            { value: 'right', label: '右对齐', action: 'alignRight', icon: AlignRight },
          ];
          for (const option of options) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'tano-table-alignment-option';
            button.dataset.tooltip = option.label;
            button.setAttribute('aria-label', option.label);
            button.setAttribute('role', 'menuitemradio');
            button.setAttribute('aria-checked', String(current.size === 1 && current.has(option.value)));
            button.append(icon(option.icon));
            button.addEventListener('click', () => run(option.action));
            alignment.append(button);
          }
          alignment.addEventListener('pointerenter', deferCloseColors);
          items.append(alignment);
        }
        const automatic = !!view.state.doc.nodeAt(selected.pos)?.attrs.autoWidth;
        const restoreWidth = document.createElement('button');
        restoreWidth.type = 'button';
        restoreWidth.className = 'tano-table-menu-item';
        restoreWidth.setAttribute('role', 'menuitem');
        restoreWidth.disabled = automatic;
        restoreWidth.title = automatic ? '整张表已使用自动宽度' : '恢复整张表的自动宽度';
        restoreWidth.append(icon(RotateCcw), document.createTextNode('恢复自动宽度'));
        if (automatic) {
          const check = icon(Check);
          check.className = 'tano-table-menu-trailing';
          restoreWidth.append(check);
        }
        restoreWidth.addEventListener('pointerenter', deferCloseColors);
        restoreWidth.addEventListener('click', () => run('restoreAutoWidth'));
        const divider = document.createElement('div');
        divider.className = 'menu-divider';
        divider.setAttribute('role', 'separator');
        const actions: { label: string; action: TableAction; icon: Component }[] = [
          { label: '颜色', action: 'color', icon: PaintRoller },
          { label: column ? '向左插入列' : '向上插入行', action: 'before', icon: column ? ArrowLeft : ArrowUp },
          { label: column ? '向右插入列' : '向下插入行', action: 'after', icon: column ? ArrowRight : ArrowDown },
          { label: column ? '复制列' : '复制行', action: 'duplicate', icon: Copy },
          { label: '清空内容', action: 'clear', icon: Eraser },
          { label: column ? '删除列' : '删除行', action: 'delete', icon: Trash2 },
        ];
        for (const action of actions) {
          const button = document.createElement('button');
          button.type = 'button';
          button.setAttribute('role', 'menuitem');
          button.className = 'tano-table-menu-item';
          if (action.action === 'delete') button.classList.add('is-danger');
          button.append(icon(action.icon), document.createTextNode(action.label));
          if (action.action === 'color') {
            colorButton = button;
            button.setAttribute('aria-haspopup', 'menu');
            button.setAttribute('aria-expanded', 'false');
            const arrow = icon(ChevronRight);
            arrow.className = 'tano-table-menu-trailing';
            button.append(arrow);
            button.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') openColors(); });
          } else button.addEventListener('pointerenter', deferCloseColors);
          button.addEventListener('click', () => {
            if (action.action === 'color') openColors(true);
            else run(action.action);
          });
          items.append(button);
        }
        items.append(divider, restoreWidth);
      };
      const open = (target: TableTarget) => {
        close();
        if (!select(target)) return;
        const grip = grips[target.axis];
        renderItems();
        setSurfaceVisible(menu, true);
        grip.setAttribute('aria-expanded', 'true');
        announceEditorPanel(host, grip);
        stopPanel = activateEditorPanel({ panel: menu, anchor: grip, position: positionMenu, close });
        menu.focus({ preventScroll: true });
      };
      for (const axis of ['row', 'column'] as const) {
        const grip = grips[axis];
        const target = (): TableTarget | null => hovered?.cell ? { pos: hovered.pos, axis, index: hovered.cell[axis] } : null;
        grip.addEventListener('pointerdown', event => {
          if (event.button !== 0 || readonly() || grip.hidden) return;
          const current = target();
          if (!current) return;
          event.preventDefault(); event.stopPropagation();
          close();
          if (!select(current)) return;
          pending = { id: event.pointerId, x: event.clientX, y: event.clientY, target: current, doc: view.state.doc, dragging: false, to: null };
        });
        grip.addEventListener('click', event => {
          event.preventDefault();
          if (event.detail === 0 && !readonly() && !grip.hidden) { const current = target(); if (current) open(current); }
        });
      }
      const onMove = (event: PointerEvent) => {
        if (readonly()) { hide(); return; }
        if (pending) {
          if (event.pointerId !== pending.id) return;
          if (pending.doc !== view.state.doc) { hide(); return; }
          if (!pending.dragging && Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < 5) return;
          if (!pending.dragging) {
            const visible = geometry();
            if (!visible) { hide(); return; }
            dragPreview = createTableDragPreview(view, pending.target, grips[pending.target.axis], pending, visible);
            pending.dragging = true;
            controls.classList.add('is-dragging');
            outline.hidden = true;
          }
          dragPreview?.move(event.clientX, event.clientY);
          const table = view.state.doc.nodeAt(pending.target.pos)!;
          const map = TableMap.get(table);
          const axis = pending.target.axis;
          let nearest = Infinity;
          let to = 0;
          for (let i = 0; i < (axis === 'row' ? map.height : map.width); i++) {
            const dom = cellDOM(pending.target.pos, axis === 'row' ? i : (hovered?.cell?.row ?? 0), axis === 'column' ? i : 0);
            if (!dom) continue;
            const rect = dom.getBoundingClientRect();
            const distance = Math.abs(axis === 'row' ? event.clientY - (rect.top + rect.bottom) / 2 : event.clientX - (rect.left + rect.right) / 2);
            if (distance < nearest) { nearest = distance; to = i; }
          }
          const g = geometry();
          const overTable = g && event.clientX >= g.left - 28 && event.clientX <= g.right + 28 && event.clientY >= g.top - 28 && event.clientY <= g.bottom + 28;
          pending.to = overTable ? to : null;
          const dom = cellDOM(pending.target.pos, axis === 'row' ? to : (hovered?.cell?.row ?? 0), axis === 'column' ? to : 0);
          const rect = dom?.getBoundingClientRect();
          marker.hidden = !overTable || to === pending.target.index || !rect;
          if (g && rect) Object.assign(marker.style, axis === 'row' ? {
            left: `${g.left - g.origin.left}px`, top: `${(to > pending.target.index ? rect.bottom : rect.top) - g.origin.top}px`, width: `${g.right - g.left}px`, height: 'var(--tano-table-stroke-width, 2px)',
          } : {
            left: `${(to > pending.target.index ? rect.right : rect.left) - g.origin.left}px`, top: `${g.top - g.origin.top}px`, width: 'var(--tano-table-stroke-width, 2px)', height: `${g.bottom - g.top}px`,
          });
          return;
        }
        if (trackingColResize || columnResizingPluginKey.getState(view.state)?.dragging) return;
        if (!menu.hidden) return;
        if (!(isElement(event.target)) || controls.contains(event.target)) return;
        const cell = event.target.closest('td, th');
        if (cell && view.dom.contains(cell)) {
          const resolved = view.state.doc.resolve(view.posAtDOM(cell, 0));
          for (let depth = resolved.depth; depth > 0; depth--) {
            if (resolved.node(depth).type.name !== 'table') continue;
            const pos = resolved.before(depth);
            const map = TableMap.get(resolved.node(depth));
            const rect = map.findCell(resolved.before(depth + 2) - pos - 1);
            hovered = { pos, cell: { row: rect.top, column: rect.left } };
            position();
            return;
          }
        }
        if (surface.contains(event.target)) {
          const table = [...view.dom.querySelectorAll('table')].find(table => {
            const bounds = table.getBoundingClientRect();
            const clip = (table.closest('.tableWrapper') ?? table).getBoundingClientRect();
            return event.clientX >= Math.max(bounds.left, clip.left) - 28 && event.clientX <= Math.min(bounds.right, clip.right) + 12 &&
              event.clientY >= bounds.top - 28 && event.clientY <= bounds.bottom + 12;
          });
          const anchor = table?.rows[0]?.cells[0] ?? table?.querySelector('td, th') ?? null;
          if (anchor && view.dom.contains(anchor)) {
            const resolved = view.state.doc.resolve(view.posAtDOM(anchor, 0));
            for (let depth = resolved.depth; depth > 0; depth--) {
              if (resolved.node(depth).type.name !== 'table') continue;
              hovered = { pos: resolved.before(depth), cell: null };
              position();
              return;
            }
          }
        }
        if (hovered) hide();
      };
      const onUp = (event: PointerEvent) => {
        if (!pending || event.pointerId !== pending.id) return;
        const gesture = pending;
        cancelDrag();
        if (readonly() || gesture.doc !== view.state.doc) { hide(); return; }
        if (!gesture.dragging) { open(gesture.target); return; }
        const tr = gesture.to !== null ? moveTableLine(view.state, gesture.target, gesture.to) : null;
        close();
        if (tr) view.dispatch(tr);
        view.focus();
      };
      const onCancel = () => { if (pending) hide(); };
      const onDragKeyDown = (event: KeyboardEvent) => {
        if (pending && event.key === 'Escape') {
          hide(); view.focus();
          event.preventDefault(); event.stopPropagation();
        }
      };
      const onLeave = (event: PointerEvent) => {
        if (event.relatedTarget instanceof globalThis.Node &&
            (surface.contains(event.relatedTarget) || controls.contains(event.relatedTarget))) return;
        if (!pending && menu.hidden) hide();
      };
      controls.addEventListener('keydown', event => {
        if (!palette.hidden && (event.key === 'Escape' || event.key === 'ArrowLeft')) {
          closeColors(); colorButton?.focus({ preventScroll: true });
          event.preventDefault(); event.stopPropagation();
        } else if (event.key === 'Escape') {
          const grip = selected && grips[selected.axis];
          close(); cancelDrag(); position();
          if (!grip) view.focus();
          grip?.focus({ preventScroll: true });
          event.preventDefault(); event.stopPropagation();
        } else if (!menu.hidden && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          const buttons = [...(palette.hidden ? items : palette).querySelectorAll<HTMLButtonElement>('button:not([hidden]):not(:disabled)')];
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const step = event.key === 'ArrowDown' ? 1 : -1;
          const next = index < 0 ? (step === 1 ? 0 : buttons.length - 1) : (index + step + buttons.length) % buttons.length;
          buttons[next]?.focus();
          event.preventDefault();
        } else if (!menu.hidden && palette.hidden && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
            document.activeElement?.closest('.tano-table-alignment')) {
          const buttons = [...items.querySelectorAll<HTMLButtonElement>('.tano-table-alignment-option')];
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const step = event.key === 'ArrowRight' ? 1 : -1;
          buttons[(index + step + buttons.length) % buttons.length]?.focus({ preventScroll: true });
          event.preventDefault();
        } else if (!menu.hidden && event.key === 'ArrowRight' && document.activeElement === colorButton) {
          openColors(true);
          event.preventDefault();
        }
      });
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onCancel);
      document.addEventListener('keydown', onDragKeyDown, true);
      window.addEventListener('blur', onCancel);
      surface.addEventListener('pointerleave', onLeave);
      const reposition = () => {
        if (hovered) position();
        if (hasColResize()) positionColResize();
      };
      let positionFrame: number | undefined;
      const schedulePosition = (event?: Event) => {
        const colResizing = hasColResize();
        if (!hovered && !colResizing) return;
        const target = event?.target;
        if (event?.type === 'scroll' && isElement(target) && !target.contains(host) && !host.contains(target)) return;
        const ownScroll = event?.type === 'scroll' && target === scroll;
        if (ownScroll && scroll && !selected && !pending && menu.hidden && !colResizing && scroll.scrollLeft === documentLeft) return;
        if (positionFrame !== undefined) return;
        positionFrame = requestAnimationFrame(() => {
          positionFrame = undefined;
          reposition();
        });
      };
      const stopPosition = observePanelPosition(schedulePosition, window);
      host.addEventListener('tano-table-layout', reposition);
      host.addEventListener('tano-block-layout', reposition);
      const stopOther = onOtherEditorPanel(host, () => selected ? grips[selected.axis] : null, close);
      return {
        update(next, previous) {
          view = next;
          syncColResizeTracking();
          if (readonly() || !previous.doc.eq(next.state.doc)) hide();
          else if (hovered && !trackingColResize) position();
          positionColResize();
        },
        destroy() {
          hide(); hideColResize(); stopPosition(); stopOther();
          if (trackingColResize) {
            trackingColResize = false;
            window.removeEventListener('mousemove', onColResizeMove);
          }
          if (positionFrame !== undefined) cancelAnimationFrame(positionFrame);
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
          document.removeEventListener('pointercancel', onCancel);
          document.removeEventListener('keydown', onDragKeyDown, true);
          window.removeEventListener('blur', onCancel);
          surface.removeEventListener('pointerleave', onLeave);
          host.removeEventListener('tano-table-layout', reposition);
          host.removeEventListener('tano-block-layout', reposition);
          for (const element of controls.querySelectorAll('span')) render(null, element);
          controls.remove();
        },
      };
    },
  });
}
