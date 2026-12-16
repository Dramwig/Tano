// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, PluginResolvedTheme, TanoPluginViewApi } from '@tano.page/workbench/plugin-sdk';
import { MindMapCanvas } from '../canvas';
import { normalizeLayout, normalizeTheme, parseOutlineToTree, type MindMapLayout, type MindMapTheme } from '../model';
import '../canvas.css';

interface PreviewState {
  fileId: string | null;
  path: string | null;
  title: string;
  markdown: string;
  layout: MindMapLayout;
  theme: MindMapTheme;
  selectedNodeId?: string;
  command?: { action: string; nodeId?: string; nonce: number } | null;
}

export default function mount(view: TanoPluginViewApi) {
  const app = document.getElementById('app') ?? document.body;
  app.innerHTML = '';

  const root = document.createElement('main');
  root.className = 'mm-root';
  root.setAttribute('aria-label', '文档思维导图预览');

  const toolbar = document.createElement('div');
  toolbar.className = 'mm-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', '导图预览布局与主题');

  const leftGroup = document.createElement('div');
  leftGroup.className = 'mm-toolbar-group';

  const layoutSelect = document.createElement('select');
  layoutSelect.className = 'mm-select';
  layoutSelect.setAttribute('aria-label', '导图布局');
  layoutSelect.dataset.autpId = 'preview-layout-select';
  layoutSelect.innerHTML =
    '<option value="mindmap">中心导图</option><option value="logical">逻辑结构图</option><option value="org">组织架构图</option>';

  const themeSelect = document.createElement('select');
  themeSelect.className = 'mm-select';
  themeSelect.setAttribute('aria-label', '导图主题');
  themeSelect.dataset.autpId = 'preview-theme-select';
  themeSelect.innerHTML =
    '<option value="auto">跟随宿主主题</option><option value="minimal">极简单色</option><option value="colorful">彩色分支</option>';

  leftGroup.append(layoutSelect, themeSelect);
  toolbar.append(leftGroup);

  const emptyEl = document.createElement('section');
  emptyEl.className = 'mm-empty';
  emptyEl.innerHTML =
    '<h2>以思维导图查看文档</h2><p>打开任意 Markdown 文档并运行「以导图查看当前文档」，将标题层级与列表实时渲染为思维导图。</p>';
  const pickBtn = document.createElement('button');
  pickBtn.type = 'button';
  pickBtn.className = 'mm-btn is-primary';
  pickBtn.textContent = '选择工作区文档';
  pickBtn.dataset.autpId = 'preview-pick-document';
  pickBtn.addEventListener('click', () => {
    void view.postMessage({ type: 'pick-document' });
  });
  emptyEl.appendChild(pickBtn);

  const canvasHost = document.createElement('div');
  canvasHost.style.cssText = 'flex:1 1 auto;min-height:0;display:flex;flex-direction:column;';

  root.append(toolbar, emptyEl, canvasHost);
  app.appendChild(root);

  let currentTheme: PluginResolvedTheme | undefined = view.theme();
  let currentState: PreviewState | null = null;
  let lastFileId: string | null = null;
  let lastCommandNonce = 0;

  const canvas = new MindMapCanvas({
    container: canvasHost,
    editable: false,
    getTheme: () => currentTheme,
    onSelect: (nodeId) => {
      void view.postMessage({ type: 'select', nodeId });
    },
    onMetaChange: (patch) => {
      void view.postMessage({ type: 'set-meta', ...patch });
    },
  });

  layoutSelect.addEventListener('change', () => {
    const next = normalizeLayout(layoutSelect.value);
    canvas.setLayout(next);
  });
  themeSelect.addEventListener('change', () => {
    const next = normalizeTheme(themeSelect.value);
    canvas.setTheme(next);
  });

  const handleState = (raw: PluginJson) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const state = raw as unknown as PreviewState;
    currentState = state;

    const hasDoc = Boolean(state.fileId);
    toolbar.hidden = !hasDoc;
    emptyEl.hidden = hasDoc;
    canvasHost.style.display = hasDoc ? 'flex' : 'none';

    if (!hasDoc) return;

    const layout = normalizeLayout(state.layout);
    const theme = normalizeTheme(state.theme);
    layoutSelect.value = layout;
    themeSelect.value = theme;

    const tree = parseOutlineToTree(state.markdown ?? '', state.title || '文档导图');
    const sameFile = lastFileId === state.fileId;
    lastFileId = state.fileId;
    canvas.setReadOnlyTree(tree, layout, theme, sameFile);

    if (state.command && state.command.nonce !== lastCommandNonce) {
      lastCommandNonce = state.command.nonce;
      const action = state.command.action;
      const filename = (state.title || 'mindmap').replace(/[\\/:*?"<>|]/g, '_');
      if (action === 'fit') canvas.fitToView();
      else if (action === 'expand-all') canvas.expandAll();
      else if (action === 'collapse-all') canvas.collapseAll();
      else if (action === 'toggle-collapse') canvas.toggleCollapse(state.command.nodeId);
      else if (action === 'select' && state.command.nodeId) canvas.selectNode(state.command.nodeId);
      else if (action === 'export-svg') canvas.exportSvg(filename);
      else if (action === 'export-png') void canvas.exportPng(filename);
    }
  };

  const unsubState = view.onState(handleState);
  const unsubTheme = view.onTheme((theme) => {
    currentTheme = theme;
    if (currentState?.fileId) canvas.render();
  });

  void view.postMessage({ type: 'ready' });

  addEventListener(
    'pagehide',
    () => {
      unsubState();
      unsubTheme();
      canvas.dispose();
    },
    { once: true },
  );
}
