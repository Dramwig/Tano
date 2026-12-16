import { setSurfaceVisible } from '../primitives/surface-motion';
import type { NodeViewConstructor } from '@milkdown/kit/prose/view';
import { Ellipsis, ExternalLink, FileUp, Image as ImageIcon, MousePointerClick } from 'lucide-vue-next';
import { h, render as renderIcon, watch, type Component } from 'vue';
import { safeResourceUrl } from '../markdown/enhanced-markdown';
import { activateEditorPanel, announceEditorPanel, createEditorPanel, onOtherEditorPanel } from '../core/editor-panel';
import { positionAnchoredPanel, type PanelSide } from '../core/layout/panel-position';
import type { ExternalBlockContext, ExternalBlockRenderer } from '../plugins/external-decorations';

function resourceName(reference: string) {
  const name = reference.split(/[?#]/)[0]!.split('/').pop() || reference;
  try { return decodeURIComponent(name); } catch { return name; }
}

/** Resource contents stay in Markdown; the edit panel and media state stay in the view. */
export function resourceView(
  kind: 'file' | 'embed' | 'button',
  readonly: () => boolean,
  open: (url: string) => void,
  resolve: (url: string) => string | null,
  revision: () => string | undefined,
  hostRenderers: () => readonly ExternalBlockRenderer[] = () => [],
): NodeViewConstructor {
  return (node, view, getPos) => {
    const document = view.dom.ownerDocument;
    let current = node;
    let editing = false;
    let mediaKey = '';
    let failed = false;
    let panelSide: PanelSide | undefined;
    let stopPositioning: (() => void) | undefined;
    let hosted: { renderer: ExternalBlockRenderer; url: string; mount: ReturnType<ExternalBlockRenderer['mount']> } | undefined;
    const labels = kind === 'button'
      ? { name: '按钮文字', url: '目标数据表', edit: '编辑按钮' }
      : { name: '附件名称', url: '附件地址', edit: '编辑附件' };
    const dom = document.createElement('section');
    dom.className = `tano-enhanced tano-${kind} tano-resource`;
    dom.contentEditable = 'false';
    dom.dataset.tanoEnhanced = kind;
    dom.dataset.featureLevel = '1';
    const icons: HTMLElement[] = [];
    const icon = (component: Component) => {
      const holder = document.createElement('span');
      holder.className = 'tano-resource-icon';
      holder.setAttribute('aria-hidden', 'true');
      renderIcon(h(component, { size: 20, strokeWidth: 1.7 }), holder);
      icons.push(holder);
      return holder;
    };
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'tano-resource-row';
    const name = document.createElement('span');
    name.className = 'tano-resource-name';
    const meta = document.createElement('small');
    meta.className = 'tano-resource-meta';
    row.append(icon(kind === 'embed' ? ImageIcon : kind === 'button' ? MousePointerClick : FileUp), name, meta);
    const preview = document.createElement('div');
    preview.className = 'tano-embed-preview';
    const actions = document.createElement('div');
    actions.className = 'tano-resource-actions';
    const openButton = document.createElement('button');
    openButton.type = 'button';
    openButton.setAttribute('aria-label', '打开附件');
    openButton.title = '打开附件';
    openButton.append(icon(ExternalLink));
    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.setAttribute('aria-label', labels.edit);
    editButton.title = labels.edit;
    editButton.append(icon(Ellipsis));
    actions.append(openButton, editButton);
    const panel = createEditorPanel('div', 'tano-resource-editor-panel', labels.edit, document);
    const field = (labelText: string) => {
      const label = document.createElement('label');
      const caption = document.createElement('span');
      caption.textContent = labelText;
      const input = document.createElement('input');
      input.type = 'text';
      input.setAttribute('aria-label', labelText);
      label.append(caption, input);
      panel.append(label);
      return input;
    };
    const title = field(labels.name);
    const url = field(labels.url);
    url.placeholder = 'HTTPS 地址或工作空间内的相对路径';
    const error = document.createElement('p');
    error.className = 'tano-resource-error';
    error.setAttribute('role', 'status');
    error.hidden = true;
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'tano-resource-done';
    done.textContent = '完成';
    panel.append(error, done);
    dom.append(row, preview, actions, panel);

    function setAttrs(attrs: Record<string, string>) {
      const pos = getPos();
      if (pos !== undefined && !readonly())
        view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, ...attrs }));
    }
    function positionPanel() {
      panelSide = positionAnchoredPanel(dom, panel, 0, panelSide);
    }
    function closePanel(refocus = false) {
      editing = false;
      panelSide = undefined;
      stopPositioning?.();
      stopPositioning = undefined;
      setSurfaceVisible(panel, false);
      dom.classList.remove('tano-editor-active');
      error.hidden = true;
      url.setCustomValidity('');
      if (refocus) editButton.focus();
    }
    function openPanel() {
      if (readonly() || editing) return;
      announceEditorPanel(view.dom, dom);
      editing = true;
      setSurfaceVisible(panel, true);
      dom.classList.add('tano-editor-active');
      title.value = String(current.attrs.title ?? '');
      url.value = String(current.attrs.url ?? '');
      stopPositioning = activateEditorPanel({ panel, anchor: dom, position: positionPanel, close: () => closePanel() });
      url.focus();
    }
    function openResource() {
      const reference = String(current.attrs.url ?? '');
      if (safeResourceUrl(reference)) open(reference);
    }
    function commitUrl() {
      if (readonly()) return false;
      const reference = url.value.trim();
      if (!safeResourceUrl(reference)) {
        error.textContent = '请使用 HTTP(S) 地址或工作空间内的相对路径';
        error.hidden = false;
        url.setCustomValidity(error.textContent);
        positionPanel();
        return false;
      }
      error.hidden = true;
      url.setCustomValidity('');
      if (reference !== current.attrs.url) setAttrs({ url: reference });
      return true;
    }
    title.oninput = () => setAttrs({ title: title.value.replace(/[\r\n]/g, ' ') });
    url.onchange = commitUrl;
    url.oninput = () => { error.hidden = true; url.setCustomValidity(''); };
    done.onclick = () => { if (commitUrl()) closePanel(true); };
    panel.onkeydown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closePanel(true);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (commitUrl()) closePanel(true);
      }
    };
    row.onclick = () => safeResourceUrl(String(current.attrs.url ?? '')) ? openResource() : openPanel();
    editButton.onclick = openPanel;
    openButton.onclick = openResource;
    preview.onclick = (event) => {
      if ((event.target as HTMLElement).tagName !== 'IMG') return;
      if (readonly()) openResource(); else openPanel();
    };
    preview.onkeydown = (event) => {
      if ((event.target as HTMLElement).tagName !== 'IMG' || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      if (readonly()) openResource(); else openPanel();
    };

    function disposeHost() {
      if (!hosted) return;
      hosted.mount.dispose();
      hosted = undefined;
      preview.replaceChildren();
    }
    /** Host-rendered blocks (live data table views, action buttons) replace the resource row. */
    function renderHost(reference: string): boolean {
      const target = { kind: kind as 'embed' | 'button', url: reference };
      const renderer = kind !== 'file' && safeResourceUrl(reference)
        ? hostRenderers().find((item) => item.matches(target)) : undefined;
      if (!renderer) {
        if (hosted) { disposeHost(); mediaKey = ''; }
        return false;
      }
      const context: ExternalBlockContext = {
        ...target, title: String(current.attrs.title ?? ''), readonly: readonly(), editLink: openPanel,
      };
      if (hosted?.renderer === renderer && hosted.url === reference) hosted.mount.update(context);
      else {
        disposeHost();
        mediaKey = '';
        const container = document.createElement('div');
        container.className = 'tano-host-block';
        preview.append(container);
        hosted = { renderer, url: reference, mount: renderer.mount(container, context) };
      }
      dom.dataset.title = context.title;
      dom.dataset.url = reference;
      dom.dataset.resourceState = 'host';
      row.hidden = true;
      preview.hidden = false;
      actions.hidden = true;
      title.readOnly = url.readOnly = readonly();
      if (document.activeElement !== title) title.value = context.title;
      if (document.activeElement !== url) url.value = reference;
      if (editing) positionPanel();
      if (dom.isConnected) dom.dispatchEvent(new Event('tano-block-layout', { bubbles: true }));
      return true;
    }

    function render() {
      if (readonly() && editing) closePanel();
      const reference = String(current.attrs.url ?? '');
      if (renderHost(reference)) return;
      const label = String(current.attrs.title ?? '') || resourceName(reference);
      const safe = safeResourceUrl(reference);
      const resolved = kind === 'embed' && safe ? resolve(reference) : null;
      const type = kind === 'embed' && /\.(?:png|jpe?g|gif|webp|svg)(?:[?#]|$)/i.test(reference) ? 'image'
        : kind === 'embed' && /\.(?:mp4|webm)(?:[?#]|$)/i.test(reference) ? 'video'
        : kind === 'embed' && /\.(?:mp3|wav|ogg)(?:[?#]|$)/i.test(reference) ? 'audio' : 'file';
      // Title edits and selection changes must not reload a playing media element.
      const nextKey = `${reference}\0${resolved ?? ''}\0${revision() ?? ''}`;
      if (mediaKey !== nextKey) {
        mediaKey = nextKey;
        failed = false;
        preview.replaceChildren();
        if (resolved && type !== 'file') {
          const key = mediaKey;
          const media = document.createElement(type === 'image' ? 'img' : type);
          media.src = resolved;
          if (media instanceof HTMLImageElement) {
            media.loading = 'lazy';
            media.referrerPolicy = 'no-referrer';
          } else {
            media.controls = true;
            media.preload = 'metadata';
          }
          media.onerror = () => {
            if (key !== mediaKey) return;
            failed = true;
            render();
          };
          media.onload = () => dom.dispatchEvent(new Event('tano-block-layout', { bubbles: true }));
          if (media instanceof HTMLMediaElement)
            media.onloadedmetadata = () => dom.dispatchEvent(new Event('tano-block-layout', { bubbles: true }));
          preview.append(media);
        }
      }
      const hasPreview = !!resolved && type !== 'file' && !failed;
      const unavailable = type !== 'file' && !hasPreview;
      dom.dataset.title = String(current.attrs.title ?? '');
      dom.dataset.url = reference;
      dom.dataset.resourceState = hasPreview ? 'preview' : !safe || unavailable ? 'placeholder' : 'file';
      name.textContent = !safe ? (kind === 'embed' ? '添加图片或嵌入链接' : kind === 'button' ? '设置按钮的目标数据表' : '添加文件或嵌入链接')
        : unavailable ? `${type === 'image' ? '图片' : '音视频'}暂不可用 · ${label}` : label;
      const extension = /\.([a-z0-9]{1,8})(?:[?#]|$)/i.exec(reference)?.[1]?.toUpperCase() ?? '';
      meta.textContent = safe && !unavailable && !label.toUpperCase().endsWith(`.${extension}`) ? extension : '';
      meta.hidden = !meta.textContent;
      row.title = reference;
      row.setAttribute('aria-label', !safe ? name.textContent : `打开附件：${label}`);
      row.disabled = !safe && readonly();
      row.hidden = hasPreview;
      preview.hidden = !hasPreview;
      openButton.hidden = !hasPreview;
      openButton.disabled = !safe;
      editButton.hidden = readonly();
      actions.hidden = !hasPreview && readonly();
      const image = preview.querySelector('img');
      if (image) {
        image.alt = label;
        image.tabIndex = 0;
        image.setAttribute('role', 'button');
        image.setAttribute('aria-label', readonly() ? `打开附件：${label}` : `编辑图片：${label}`);
      }
      title.readOnly = url.readOnly = readonly();
      if (document.activeElement !== title) title.value = String(current.attrs.title ?? '');
      if (document.activeElement !== url) url.value = reference;
      if (editing) positionPanel();
      if (dom.isConnected) dom.dispatchEvent(new Event('tano-block-layout', { bubbles: true }));
    }
    const stopOther = onOtherEditorPanel(view.dom, dom, () => closePanel());
    const stopWatch = watch(() => [readonly(), revision(), hostRenderers()], render);
    render();
    return {
      dom,
      update(next) {
        if (next.type !== current.type) return false;
        current = next;
        render();
        return true;
      },
      stopEvent: () => true,
      ignoreMutation: (mutation) => mutation.type !== 'selection',
      destroy() {
        closePanel();
        disposeHost();
        stopOther();
        stopWatch();
        for (const holder of icons) renderIcon(null, holder);
        preview.querySelectorAll<HTMLImageElement | HTMLMediaElement>('img, audio, video').forEach(media => {
          media.onerror = media.onload = null;
          if (media instanceof HTMLMediaElement) media.onloadedmetadata = null;
        });
      },
    };
  };
}
