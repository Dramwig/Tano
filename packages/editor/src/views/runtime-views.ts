import { ownerWindow } from '../primitives/dom-realm';
import { setSurfaceVisible, showSurface, removeSurface } from '../primitives/surface-motion';
import { DOMSerializer, Fragment } from '@milkdown/kit/prose/model';
import type { Mark, Node } from '@milkdown/kit/prose/model';
import type { NodeViewConstructor, MarkViewConstructor } from '@milkdown/kit/prose/view';
import { Selection, TextSelection } from '@milkdown/kit/prose/state';
import { closeHistory } from '@milkdown/kit/prose/history';
import {
  sameExternalCodeBlockRenderer,
  type ExternalCodeBlockRenderer,
} from '../plugins/external-decorations';
import { createMermaidRenderer } from './previews/mermaid-preview';
import type { MermaidRenderer } from './previews/mermaid-preview';
import type { WorkspaceCapabilities } from '../core/runtime';
import { featureEnabled, recognizesMath, newMathSyntax } from '../core/runtime';
import { mermaidHighlightRanges } from '../plugins/source/mermaid-highlight';
import { floatingPanelPosition, observePanelPosition, positionAnchoredPanel } from '../core/layout/panel-position';
import type { PanelSide } from '../core/layout/panel-position';
import { activateEditorPanel, announceEditorPanel, createEditorPanel, onOtherEditorPanel } from '../core/editor-panel';
import { matchingCodeLanguages } from '../markdown/extensions/code-languages';
import type { CodeLanguage } from '../markdown/extensions/code-languages';

/** Preserve the shared document schema and source while changing workspace presentation. */
export function runtimeMarkViews(policy: WorkspaceCapabilities): Record<string, MarkViewConstructor> {
  return Object.fromEntries(([
    ['superscript', '^', 'sup'], ['subscript', '~', 'sub'],
    ['underline', '++', 'u'], ['highlight', '==', 'mark'],
    ['inline_comment', '%%', 'span'],
  ] as const).map(([name, marker, tag]) => [name, (mark: Mark, view) => {
    const doc = view.dom.ownerDocument;
    if (featureEnabled(name, policy.features))
      return DOMSerializer.renderSpec(doc, mark.type.spec.toDOM!(mark, true));
    const dom = doc.createElement('span');
    dom.dataset.tanoDisabledStyle = name;
    const contentDOM = doc.createElement('span');
    const delimiter = mark.attrs.delimiter as string | null;
    const before = doc.createElement('span');
    const after = doc.createElement('span');
    before.contentEditable = after.contentEditable = 'false';
    before.textContent = delimiter ?? `<${tag}>`;
    after.textContent = delimiter ?? `</${tag}>`;
    if (name === 'inline_comment') before.textContent = after.textContent = marker;
    dom.append(before, contentDOM, after);
    return { dom, contentDOM };
  }]));
}

export function sourcePresentation(node: Node, policy: WorkspaceCapabilities) {
  const features = policy.features;
  switch (node.type.name) {
    case 'math_inline':
    case 'math_block':
      return !recognizesMath(policy, node.attrs.delimiter || newMathSyntax(policy));
    case 'tano_wiki_link':
      return !features.wikiLink;
    case 'footnote_definition':
    case 'footnote_reference':
      return !features.footnotes;
    case 'html':
      return !features.html;
    case 'tano_embed':
      return !features.embed;
    case 'tano_toggle':
    case 'tano_tabs':
    case 'tano_columns':
    case 'tano_file':
    case 'tano_button':
      return !features.enhanced;
    default:
      return false;
  }
}

/** A presentation fallback, not a different document schema. Collaboration sees identical nodes. */
export function runtimeViews(
  views: Record<string, NodeViewConstructor>,
  policy: () => WorkspaceCapabilities,
  serialize: (node: Node) => string,
  editSource: () => void,
): Record<string, NodeViewConstructor> {
  const result = { ...views };
  for (const name of [
    'math_inline',
    'math_block',
    'tano_wiki_link',
    'footnote_definition',
    'footnote_reference',
    'html',
    'tano_embed',
    'tano_toggle',
    'tano_tabs',
    'tano_columns',
    'tano_file',
    'tano_button',
  ]) {
    const original = views[name];
    result[name] = (node, view, getPos, decorations, innerDecorations) => {
    const window = ownerWindow(view.dom);
    const document = window.document;

      const fallback = sourcePresentation(node, policy());
      if (!fallback) {
        const rendered =
          original?.(node, view, getPos, decorations, innerDecorations) ??
          DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node));
        const update = 'update' in rendered ? rendered.update : undefined;
        return {
          ...rendered,
          update(next, nextDecorations, nextInner) {
            if (next.type !== node.type || sourcePresentation(next, policy()))
              return false;
            return update ? update(next, nextDecorations, nextInner) : next.sameMarkup(node);
          },
        };
      }
      const dom = document.createElement(node.isInline ? 'span' : 'div');
      dom.className = 'tano-feature-source';
      dom.contentEditable = 'false';
      dom.title = '以源码显示 · 双击进入源码编辑';
      dom.ondblclick = (event) => {
        event.preventDefault();
        editSource();
      };
      const code = document.createElement(node.isInline ? 'code' : 'pre');
      dom.append(code);
      code.textContent = serialize(node).trimEnd();
      return {
        dom,
        update(next) {
          if (next.type !== node.type || !sourcePresentation(next, policy()))
            return false;
          code.textContent = serialize(next).trimEnd();
          return true;
        },
        ignoreMutation: () => true,
        destroy() {
          dom.ondblclick = null;
        },
      };
    };
  }
  return result;
}

let codeLanguageMenuId = 0;
export function mermaidView(
  enabled: () => boolean,
  readonly: () => boolean,
  revealMarkdown: () => boolean,
  renderMermaid: MermaidRenderer = createMermaidRenderer(),
  codeBlockRenderers?: () => readonly ExternalCodeBlockRenderer[],
): NodeViewConstructor {
  return (node, view, getPos) => {
    const window = ownerWindow(view.dom);
    const document = window.document;

    const langKey = String(node.attrs.language ?? '').trim().toLowerCase();
    const isDiagram = langKey === 'mermaid' && enabled();
    const matchRenderer = (lang: string) =>
      lang
        ? codeBlockRenderers?.().find((item) =>
            item.languages.some((entry) => entry.trim().toLowerCase() === lang),
          )
        : undefined;
    const customRenderer = !isDiagram ? matchRenderer(langKey) : undefined;
    if (customRenderer) {
      const { dom: codeDom, contentDOM } = DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node));
      const wrapper = document.createElement('section');
      wrapper.className = 'tano-plugin-code-block';
      wrapper.dataset.language = langKey;
      const header = document.createElement('header');
      header.className = 'tano-plugin-code-header';
      header.contentEditable = 'false';
      const meta = document.createElement('div');
      meta.className = 'tano-plugin-code-meta';
      const titleEl = document.createElement('strong');
      titleEl.textContent = customRenderer.label;
      const langBadge = document.createElement('span');
      langBadge.className = 'tano-plugin-code-lang';
      langBadge.textContent = langKey;
      meta.append(titleEl, langBadge);
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'tano-plugin-code-toggle';
      toggleBtn.textContent = '源码';
      toggleBtn.setAttribute('aria-pressed', 'false');
      header.append(meta, toggleBtn);
      const sourceBox = document.createElement('div');
      sourceBox.className = 'tano-plugin-code-source';
      sourceBox.append(codeDom);
      const preview = document.createElement('div');
      preview.className = 'tano-plugin-code-preview';
      preview.contentEditable = 'false';
      preview.style.height = `${customRenderer.height ?? 260}px`;
      wrapper.append(header, sourceBox, preview);
      let currentNode = node;
      let editingSource = false;
      let destroyed = false;
      const syncToggle = () => {
        wrapper.classList.toggle('is-editing-source', editingSource);
        toggleBtn.setAttribute('aria-pressed', String(editingSource));
        toggleBtn.textContent = editingSource ? '隐藏源码' : '源码';
      };
      toggleBtn.onclick = (event) => {
        event.preventDefault();
        editingSource = !editingSource;
        syncToggle();
      };
      const updateSource = (nextSource: string) => {
        const pos = getPos();
        if (pos === undefined || readonly() || nextSource === currentNode.textContent) return;
        const content = nextSource ? view.state.schema.text(nextSource) : Fragment.empty;
        const tr = closeHistory(view.state.tr.replaceWith(pos + 1, pos + currentNode.nodeSize - 1, content));
        view.dispatch(tr);
        view.dispatch(closeHistory(view.state.tr));
      };
      const mounted = customRenderer.mount(preview, {
        language: langKey,
        source: currentNode.textContent,
        readonly: readonly(),
        updateSource,
      });
      return {
        dom: wrapper,
        contentDOM,
        update(next) {
          const nextLang = String(next.attrs.language ?? '').trim().toLowerCase();
          const nextRenderer = matchRenderer(nextLang);
          const sameRenderer = sameExternalCodeBlockRenderer(customRenderer, nextRenderer);
          if (
            next.type !== node.type ||
            (nextLang === 'mermaid' && enabled()) ||
            !sameRenderer
          ) {
            return false;
          }
          currentNode = next;
          wrapper.dataset.language = nextLang;
          langBadge.textContent = nextLang;
          mounted.update({ language: nextLang, source: next.textContent, readonly: readonly() });
          return true;
        },
        stopEvent: (event) => {
          const target = event.target as globalThis.Node | null;
          return !!target && (header.contains(target) || preview.contains(target));
        },
        ignoreMutation: (mutation) => {
          const target = mutation.target;
          if (mutation.type === 'attributes' && target === wrapper) return true;
          return target === header || header.contains(target) || target === preview || preview.contains(target);
        },
        destroy() {
          if (destroyed) return;
          destroyed = true;
          toggleBtn.onclick = null;
          mounted.dispose();
        },
      };
    }
    if (!isDiagram) {
      const { dom, contentDOM } = DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node));
      const block = dom as HTMLElement;
      block.classList.add('tano-code-block');
      const language = document.createElement('input');
      language.className = 'tano-code-language';
      language.type = 'text';
      language.setAttribute('aria-label', '代码语言');
      language.placeholder = '纯文本';
      language.spellcheck = false;
      language.autocomplete = 'off';
      language.contentEditable = 'false';
      language.setAttribute('role', 'combobox');
      language.setAttribute('aria-autocomplete', 'list');
      language.setAttribute('aria-expanded', 'false');
      const menu = document.createElement('div');
      menu.className = 'tano-code-language-menu';
      menu.dataset.surfaceRole = 'popover';
      menu.id = `tano-code-language-menu-${++codeLanguageMenuId}`;
      const results = document.createElement('div');
      results.className = 'tano-code-language-results';
      results.id = `${menu.id}-results`;
      results.setAttribute('role', 'listbox');
      results.setAttribute('aria-label', '代码语言选项');
      menu.append(results);
      language.setAttribute('aria-controls', results.id);
      block.append(language);
      let currentNode = node;
      let submitted = String(node.attrs.language ?? '');
      let menuOpen = false;
      let filterText = '';
      let activeIndex = -1;
      let options: readonly Pick<CodeLanguage, 'id' | 'label' | 'icon'>[] = [];
      let stopPositioning: (() => void) | undefined;
      function name(value: string) {
        return value.trim().split(/\s+/, 1)[0] ?? '';
      }
      function positionMenu() {
        if (!menuOpen) return;
        const { x, y } = floatingPanelPosition(language, menu, 0, false);
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;
      }
      function setActive(index: number, scroll = false) {
        activeIndex = index;
        for (const [optionIndex, option] of [...results.children].entries()) {
          const selected = optionIndex === index;
          option.classList.toggle('tano-code-language-option-active', selected);
          option.setAttribute('aria-selected', String(selected));
        }
        const active = index >= 0 ? results.children[index] as HTMLElement | undefined : undefined;
        if (active) {
          language.setAttribute('aria-activedescendant', active.id);
          if (scroll) active.scrollIntoView?.({ block: 'nearest' });
        } else language.removeAttribute('aria-activedescendant');
      }
      function renderMenu() {
        if (!menuOpen) return;
        const query = filterText;
        const matches = matchingCodeLanguages(query);
        options = matches.length
          ? matches
          : [{ id: query, label: `使用“${query}”作为自定义语言` }];
        const fragment = document.createDocumentFragment();
        options.forEach((choice, index) => {
          const option = document.createElement('button');
          option.type = 'button';
          option.className = 'tano-code-language-option';
          option.id = `${menu.id}-option-${index}`;
          option.setAttribute('role', 'option');
          option.setAttribute('aria-selected', 'false');
          option.tabIndex = -1;
          const icon = document.createElement('span');
          icon.className = 'tano-code-language-icon';
          icon.setAttribute('aria-hidden', 'true');
          if (choice.icon) {
            const image = document.createElement('img');
            image.alt = '';
            image.loading = 'lazy';
            icon.append(image);
            void choice.icon().then(url => { image.src = url; }).catch(() => image.remove());
          }
          const label = document.createElement('span');
          label.className = 'tano-code-language-label';
          label.textContent = choice.label;
          const id = document.createElement('span');
          id.className = 'tano-code-language-id';
          id.textContent = choice.id;
          option.append(icon, label, id);
          option.onmousedown = (event) => event.preventDefault();
          option.onclick = () => choose(choice.id);
          option.onmousemove = () => setActive(index);
          fragment.append(option);
        });
        results.replaceChildren(fragment);
        setActive(query ? 0 : -1);
        positionMenu();
      }
      function openMenu(query = '') {
        if (readonly() || revealMarkdown()) return;
        if (!menuOpen) {
          menuOpen = true;
          document.body.append(menu);
          showSurface(menu);
          language.setAttribute('aria-expanded', 'true');
          stopPositioning = observePanelPosition(positionMenu, window);
        }
        filterText = query;
        renderMenu();
      }
      function closeMenu() {
        if (!menuOpen) return;
        menuOpen = false;
        removeSurface(menu);
        stopPositioning?.();
        stopPositioning = undefined;
        language.setAttribute('aria-expanded', 'false');
        language.removeAttribute('aria-activedescendant');
      }
      function refresh() {
        block.toggleAttribute('data-empty-code', currentNode.textContent.length === 0);
        language.hidden = readonly() || revealMarkdown();
        if (language.hidden) closeMenu();
        if (document.activeElement !== language)
          language.value = name(String(currentNode.attrs.language ?? ''));
      }
      function editEmptyCode(event: MouseEvent) {
        if (event.button !== 0 || readonly() || revealMarkdown() || currentNode.textContent ||
            language.contains(event.target as globalThis.Node)) return;
        const pos = getPos();
        if (pos === undefined) return;
        const tr = view.state.tr.insertText('\n', pos + 1);
        tr.setSelection(TextSelection.create(tr.doc, pos + 1));
        view.dispatch(tr);
        view.focus();
        event.preventDefault();
      }
      function commit() {
        if (readonly() || revealMarkdown()) return;
        const nextName = name(language.value);
        const previous = String(currentNode.attrs.language ?? '');
        const previousName = name(previous);
        const next = nextName ? nextName + (previousName ? previous.slice(previousName.length) : '') : '';
        if (next === submitted) return;
        const pos = getPos();
        if (pos === undefined) return;
        submitted = next;
        view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...currentNode.attrs, language: next }));
      }
      function choose(value: string) {
        language.value = value;
        commit();
        closeMenu();
        view.focus();
      }
      language.onfocus = () => openMenu();
      language.onclick = () => { if (!menuOpen) openMenu(); };
      language.oninput = () => openMenu(name(language.value));
      language.onblur = () => {
        closeMenu();
        commit();
      };
      language.onkeydown = (event) => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          if (!menuOpen) openMenu();
          if (options.length)
            setActive(event.key === 'ArrowDown'
              ? Math.min(options.length - 1, activeIndex + 1)
              : activeIndex <= 0 ? options.length - 1 : activeIndex - 1, true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          language.value = name(String(currentNode.attrs.language ?? ''));
          closeMenu();
          view.focus();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          if (menuOpen && activeIndex >= 0) choose(options[activeIndex]!.id);
          else {
            commit();
            closeMenu();
            view.focus();
          }
        }
      };
      block.addEventListener('tano-math-refresh', refresh);
      block.addEventListener('click', editEmptyCode);
      refresh();
      return {
        dom,
        contentDOM,
        update(next) {
          const nextLang = String(next.attrs.language ?? '').trim().toLowerCase();
          if (next.type !== node.type || (nextLang === 'mermaid' && enabled()) || !!matchRenderer(nextLang))
            return false;
          currentNode = next;
          submitted = String(next.attrs.language ?? '');
          if (submitted) block.dataset.language = submitted;
          else delete block.dataset.language;
          refresh();
          return true;
        },
        stopEvent: (event) => language.contains(event.target as globalThis.Node),
        ignoreMutation: (mutation) =>
          mutation.type === 'selection'
            ? document.activeElement === language
            : mutation.target === language || language.contains(mutation.target),
        destroy() {
          closeMenu();
          block.removeEventListener('tano-math-refresh', refresh);
          block.removeEventListener('click', editEmptyCode);
          language.onfocus = language.onclick = language.oninput = language.onblur = language.onkeydown = null;
        },
      };
    }
    const dom = document.createElement('div');
    dom.className = 'tano-mermaid';
    dom.contentEditable = 'false';
    const preview = document.createElement('div');
    preview.className = 'tano-mermaid-preview';
    const panel = createEditorPanel('div', 'tano-mermaid-editor-panel', '编辑 Mermaid 图表', document);
    const input = document.createElement('textarea');
    input.setAttribute('aria-label', 'Mermaid 源码');
    input.placeholder = 'Esc 或点击外部关闭';
    input.rows = 1;
    input.wrap = 'off';
    input.spellcheck = false;
    const field = document.createElement('div');
    field.className = 'tano-mermaid-editor-input';
    const highlight = document.createElement('div');
    highlight.className = 'tano-mermaid-editor-highlight';
    highlight.setAttribute('aria-hidden', 'true');
    field.append(highlight, input);
    panel.append(field);
    dom.append(preview, panel);
    let currentNode = node;
    let editing = false;
    let stopPositioning: (() => void) | undefined;
    let panelSide: PanelSide | undefined;
    let generation = 0;
    let last: string | undefined;
    function renderSource() {
      const source = input.value;
      const fragment = document.createDocumentFragment();
      let offset = 0;
      for (const { from, to, kind } of mermaidHighlightRanges(source)) {
        if (from > offset) fragment.append(document.createTextNode(source.slice(offset, from)));
        const token = document.createElement('span');
        token.className = `tano-mermaid-token-${kind}`;
        token.textContent = source.slice(from, to);
        fragment.append(token);
        offset = to;
      }
      if (offset < source.length) fragment.append(document.createTextNode(source.slice(offset)));
      if (source.endsWith('\n')) fragment.append(document.createTextNode('\u200b'));
      highlight.replaceChildren(fragment);
      highlight.style.width = input.clientWidth ? `${input.clientWidth}px` : '';
      highlight.scrollTop = input.scrollTop;
      highlight.scrollLeft = input.scrollLeft;
    }
    async function render(value: string) {
      if (value === last) return;
      last = value;
      const current = ++generation;
      if (!value.trim()) {
        preview.innerHTML = '<span class="tano-mermaid-placeholder" aria-hidden="true">Mermaid 图表</span>';
        preview.classList.add('tano-mermaid-preview-empty');
        preview.classList.remove('tano-mermaid-preview-stale');
        preview.title = '';
        if (editing) positionPanel();
        return;
      }
      if (preview.classList.contains('tano-mermaid-preview-empty')) preview.replaceChildren();
      preview.classList.remove('tano-mermaid-preview-empty');
      try {
        const result = renderMermaid(value, view.dom.clientWidth);
        const svg = typeof result === 'string' ? result : await result;
        if (current === generation) {
          preview.innerHTML = svg;
          preview.classList.remove('tano-mermaid-preview-stale');
          preview.title = '';
          if (editing) positionPanel();
        }
      } catch {
        if (current === generation) {
          if (!preview.querySelector('svg')) preview.textContent = '图表暂无法渲染，源码已保留';
          preview.classList.add('tano-mermaid-preview-stale');
          preview.title = '图表尚未完成，显示上一次有效预览';
          if (editing) positionPanel();
        }
      }
    }
    function refresh() {
      if (editing && (readonly() || revealMarkdown())) {
        editing = false;
        panelSide = undefined;
        stopPositioning?.();
        stopPositioning = undefined;
      }
      if (input.value !== currentNode.textContent) input.value = currentNode.textContent;
      renderSource();
      input.readOnly = readonly();
      setSurfaceVisible(panel, editing);
      preview.tabIndex = readonly() ? -1 : 0;
      preview.setAttribute('role', readonly() ? 'img' : 'button');
      preview.setAttribute('aria-label', readonly() ? 'Mermaid 图表' : '编辑 Mermaid 图表');
      dom.classList.toggle('tano-mermaid-click-to-edit', !revealMarkdown() && !readonly());
      dom.classList.toggle('tano-editor-active', editing);
      void render(currentNode.textContent);
      if (editing) positionPanel();
    }
    function positionPanel() {
      const bounds = dom.getBoundingClientRect();
      const width = panel.getBoundingClientRect().width;
      panelSide = positionAnchoredPanel(dom, panel, (bounds.width - width) / 2, panelSide);
    }
    function finish(refocus = true) {
      if (!editing) return;
      editing = false;
      panelSide = undefined;
      stopPositioning?.();
      stopPositioning = undefined;
      const pos = getPos();
      if (pos !== undefined) {
        const tr = view.state.tr;
        if (!readonly() && input.value !== currentNode.textContent) {
          const content = input.value ? view.state.schema.text(input.value) : undefined;
          tr.replaceWith(pos + 1, pos + currentNode.nodeSize - 1, content ?? []);
        }
        if (refocus) {
          const after = pos + tr.doc.nodeAt(pos)!.nodeSize;
          let selection =
            Selection.findFrom(tr.doc.resolve(after), 1, true) ??
            Selection.findFrom(tr.doc.resolve(pos), -1, true);
          if (!selection) {
            const paragraph = tr.doc.type.schema.nodes.paragraph;
            if (paragraph) {
              tr.insert(tr.doc.content.size, paragraph.create());
              selection = Selection.findFrom(tr.doc.resolve(tr.doc.content.size), -1, true);
            }
          }
          if (selection) tr.setSelection(selection);
          tr.setMeta('tanoKeepNodeView', true);
        }
        if (tr.docChanged || tr.selectionSet) view.dispatch(tr);
      }
      refresh();
      if (refocus) view.focus();
    }
    function openPanel() {
      if (readonly() || revealMarkdown() || editing) return;
      announceEditorPanel(view.dom, dom);
      editing = true;
      panelSide = undefined;
      refresh();
      stopPositioning = activateEditorPanel({ panel, anchor: dom, position: positionPanel, close: () => finish(false) });
      input.focus();
    }
    preview.onclick = () => {
      if (editing) finish(false);
      else if (!revealMarkdown()) openPanel();
    };
    preview.onkeydown = (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (editing) finish(false);
      else if (revealMarkdown()) preview.click();
      else openPanel();
    };
    input.oninput = () => {
      renderSource();
      if (readonly()) return;
      const pos = getPos();
      if (pos === undefined) return;
      const content = input.value ? view.state.schema.text(input.value) : undefined;
      view.dispatch(
        view.state.tr.replaceWith(pos + 1, pos + currentNode.nodeSize - 1, content ?? []),
      );
    };
    input.onkeydown = (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish();
    };
    input.onscroll = () => {
      highlight.scrollTop = input.scrollTop;
      highlight.scrollLeft = input.scrollLeft;
    };
    dom.addEventListener('tano-math-refresh', refresh);
    const stopOtherPanel = onOtherEditorPanel(view.dom, dom, () => finish(false));
    refresh();
    return {
      dom,
      update(next) {
        if (
          next.type !== node.type ||
          next.attrs.language?.toLowerCase() !== 'mermaid' ||
          !enabled()
        )
          return false;
        currentNode = next;
        refresh();
        return true;
      },
      stopEvent: (event) =>
        panel.contains(event.target as globalThis.Node) ||
        ((!revealMarkdown() || editing) && preview.contains(event.target as globalThis.Node)),
      ignoreMutation: () => true,
      destroy() {
        generation++;
        stopPositioning?.();
        stopOtherPanel();
        dom.removeEventListener('tano-math-refresh', refresh);
        preview.onclick = preview.onkeydown = input.oninput = input.onkeydown = input.onscroll = null;
      },
    };
  };
}
