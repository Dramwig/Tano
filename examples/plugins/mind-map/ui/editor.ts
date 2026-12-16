// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, PluginResolvedTheme, TanoPluginViewApi } from '@tano.page/workbench/plugin-sdk';
import { MindMapCanvas } from '../canvas';
import {
  CHUNK_SIZE,
  normalizeLayout,
  normalizeTheme,
  parseMindMapDocument,
  serializeMindMapDocument,
  type MindMapDocument,
} from '../model';
import '../canvas.css';

interface EditorState {
  files: { id: string; path: string }[];
  current: { id: string; path: string } | null;
  revision: string;
  hash: string;
  content: string;
  dirty: boolean;
  selectedNodeId?: string;
  status: string;
  error: string;
  conflictNotice: string;
  command?: { action: string; nodeId?: string; text?: string; nonce: number } | null;
}

export default function mount(view: TanoPluginViewApi) {
  const app = document.getElementById('app') ?? document.body;
  app.innerHTML = '';

  const root = document.createElement('main');
  root.className = 'mm-root';
  root.setAttribute('aria-label', '思维导图编辑器');

  const banner = document.createElement('div');
  banner.className = 'mm-banner';
  banner.setAttribute('role', 'alert');
  banner.hidden = true;
  const bannerText = document.createElement('span');
  const bannerActions = document.createElement('div');
  bannerActions.className = 'mm-banner-actions';
  const reloadBtn = document.createElement('button');
  reloadBtn.type = 'button';
  reloadBtn.className = 'mm-btn';
  reloadBtn.textContent = '重新加载磁盘版本';
  reloadBtn.dataset.autpId = 'editor-reload-disk';
  const saveConflictBtn = document.createElement('button');
  saveConflictBtn.type = 'button';
  saveConflictBtn.className = 'mm-btn is-primary';
  saveConflictBtn.textContent = '保存合并结果';
  saveConflictBtn.dataset.autpId = 'editor-save-merged';
  bannerActions.append(saveConflictBtn, reloadBtn);
  banner.append(bannerText, bannerActions);

  const toolbar = document.createElement('div');
  toolbar.className = 'mm-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', '思维导图编辑操作');

  const editGroup = document.createElement('div');
  editGroup.className = 'mm-toolbar-group';

  const makeBtn = (
    id: string,
    label: string,
    title: string,
    onClick: () => void,
    extraClass = '',
    risk?: string,
  ) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `mm-btn ${extraClass}`.trim();
    btn.textContent = label;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.dataset.autpId = `editor-${id}`;
    if (risk) btn.dataset.autpRisk = risk;
    btn.addEventListener('click', onClick);
    return btn;
  };

  const addChildBtn = makeBtn('add-child', '+ 子节点', '新增子节点 (Tab)', () => canvas.addChild(true));
  const addSiblingBtn = makeBtn('add-sibling', '+ 同级', '新增同级节点 (Enter)', () => canvas.addSibling(true));
  const editNodeBtn = makeBtn('edit-node', '编辑', '编辑选中节点 (F2 / 双击)', () => canvas.startInlineEdit());
  const deleteNodeBtn = makeBtn('delete-node', '删除', '删除选中节点 (Delete)', () => canvas.removeSelected(), 'is-danger', 'destructive');
  const sep1 = document.createElement('span');
  sep1.className = 'mm-sep';
  const undoBtn = makeBtn('undo', '撤销', '撤销 (Ctrl+Z)', () => canvas.undo());
  const redoBtn = makeBtn('redo', '重做', '重做 (Ctrl+Y)', () => canvas.redo());
  undoBtn.disabled = true;
  redoBtn.disabled = true;

  editGroup.append(addChildBtn, addSiblingBtn, editNodeBtn, deleteNodeBtn, sep1, undoBtn, redoBtn);

  const styleGroup = document.createElement('div');
  styleGroup.className = 'mm-toolbar-group';

  const fileSelect = document.createElement('select');
  fileSelect.className = 'mm-select';
  fileSelect.setAttribute('aria-label', '切换导图文件');
  fileSelect.dataset.autpId = 'editor-file-select';

  const layoutSelect = document.createElement('select');
  layoutSelect.className = 'mm-select';
  layoutSelect.setAttribute('aria-label', '导图布局');
  layoutSelect.dataset.autpId = 'editor-layout-select';
  layoutSelect.innerHTML =
    '<option value="mindmap">中心导图</option><option value="logical">逻辑结构图</option><option value="org">组织架构图</option>';

  const themeSelect = document.createElement('select');
  themeSelect.className = 'mm-select';
  themeSelect.setAttribute('aria-label', '导图主题');
  themeSelect.dataset.autpId = 'editor-theme-select';
  themeSelect.innerHTML =
    '<option value="auto">跟随宿主主题</option><option value="minimal">极简单色</option><option value="colorful">彩色分支</option>';

  styleGroup.append(fileSelect, layoutSelect, themeSelect);
  toolbar.append(editGroup, styleGroup);

  const emptyEl = document.createElement('section');
  emptyEl.className = 'mm-empty';
  emptyEl.innerHTML =
    '<h2>创建或打开思维导图</h2><p>思维导图以普通 .mindmap.md 嵌套列表保存，卸载插件后仍可用 Markdown 正常阅读和编辑。</p>';
  const createBtn = document.createElement('button');
  createBtn.type = 'button';
  createBtn.className = 'mm-btn is-primary';
  createBtn.textContent = '新建导图';
  createBtn.dataset.autpId = 'editor-create-empty';
  createBtn.addEventListener('click', () => {
    void view.postMessage({ type: 'create' });
  });
  emptyEl.appendChild(createBtn);

  const canvasHost = document.createElement('div');
  canvasHost.style.cssText = 'flex:1 1 auto;min-height:0;display:flex;flex-direction:column;';

  root.append(banner, toolbar, emptyEl, canvasHost);
  app.appendChild(root);

  let currentTheme: PluginResolvedTheme | undefined = view.theme();
  let state: EditorState | null = null;
  let loadedRevision = '';
  let loadedFileId = '';
  let lastCommandNonce = 0;
  let draftContent = '';
  let savedContent = '';
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saving = false;

  const flushSave = async () => {
    if (!state?.current || saving) return;
    if (!draftContent || draftContent === savedContent) return;
    const revision = state.revision;
    const baseHash = state.hash;
    const payload = draftContent;
    saving = true;
    try {
      if (payload.length <= CHUNK_SIZE) {
        await view.postMessage({ type: 'save', revision, baseHash, content: payload });
      } else {
        await view.postMessage({ type: 'save-begin', revision, baseHash, total: payload.length });
        for (let offset = 0; offset < payload.length; offset += CHUNK_SIZE) {
          await view.postMessage({
            type: 'save-chunk',
            revision,
            chunk: payload.slice(offset, offset + CHUNK_SIZE),
          });
        }
        await view.postMessage({ type: 'save-commit', revision });
      }
      savedContent = payload;
    } finally {
      saving = false;
      if (draftContent !== savedContent && state?.current && state.revision === revision) {
        saveTimer = setTimeout(() => {
          void flushSave();
        }, 450);
      }
    }
  };

  const scheduleSave = (doc: MindMapDocument) => {
    const serialized = serializeMindMapDocument(doc);
    draftContent = serialized;
    if (serialized === savedContent) return;
    void view.postMessage({ type: 'dirty', dirty: true });
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      void flushSave();
    }, 500);
  };

  const updateToolbarButtons = () => {
    const isRoot = canvas.getSelectedId() === 'n-0';
    deleteNodeBtn.disabled = isRoot;
  };

  const canvas = new MindMapCanvas({
    container: canvasHost,
    editable: true,
    getTheme: () => currentTheme,
    onSelect: (nodeId) => {
      updateToolbarButtons();
      void view.postMessage({ type: 'select', nodeId });
    },
    onDocumentChange: (nextDoc) => {
      layoutSelect.value = nextDoc.frontmatter.layout;
      themeSelect.value = nextDoc.frontmatter.theme;
      updateToolbarButtons();
      scheduleSave(nextDoc);
    },
    onUndoStateChange: (canUndo, canRedo) => {
      undoBtn.disabled = !canUndo;
      redoBtn.disabled = !canRedo;
    },
  });

  reloadBtn.addEventListener('click', () => {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    void view.postMessage({ type: 'reload' });
  });
  saveConflictBtn.addEventListener('click', () => {
    savedContent = '';
    void flushSave();
  });

  fileSelect.addEventListener('change', () => {
    if (fileSelect.value) {
      if (saveTimer !== undefined) clearTimeout(saveTimer);
      void flushSave().then(() => view.postMessage({ type: 'open', id: fileSelect.value }));
    }
  });
  layoutSelect.addEventListener('change', () => {
    canvas.setLayout(normalizeLayout(layoutSelect.value));
  });
  themeSelect.addEventListener('change', () => {
    canvas.setTheme(normalizeTheme(themeSelect.value));
  });

  const handleState = (raw: PluginJson) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const next = raw as unknown as EditorState;
    state = next;

    // Update file selector
    const files = Array.isArray(next.files) ? next.files : [];
    fileSelect.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = files.length ? '选择导图…' : '暂无导图文件';
    fileSelect.appendChild(placeholder);
    for (const f of files) {
      const opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = f.path.split('/').pop()?.replace(/\.mindmap\.md$/i, '') || f.path;
      fileSelect.appendChild(opt);
    }
    fileSelect.value = next.current?.id ?? '';

    // Banner for error or conflict
    if (next.error) {
      banner.hidden = false;
      banner.classList.add('is-error');
      bannerText.textContent = next.error;
      saveConflictBtn.hidden = true;
    } else if (next.conflictNotice) {
      banner.hidden = false;
      banner.classList.remove('is-error');
      bannerText.textContent = next.conflictNotice;
      saveConflictBtn.hidden = !next.dirty;
    } else {
      banner.hidden = true;
    }

    const hasDoc = Boolean(next.current);
    toolbar.hidden = !hasDoc;
    emptyEl.hidden = hasDoc;
    canvasHost.style.display = hasDoc ? 'flex' : 'none';

    if (!hasDoc) return;

    if (next.revision !== loadedRevision) {
      const switchedFile = next.current!.id !== loadedFileId;
      loadedRevision = next.revision;
      loadedFileId = next.current!.id;
      draftContent = next.content;
      savedContent = next.dirty ? '' : next.content;
      const stem = next.current!.path.split('/').pop()?.replace(/\.mindmap\.md$/i, '') || '中心主题';
      const parsed = parseMindMapDocument(next.content, stem);
      layoutSelect.value = parsed.frontmatter.layout;
      themeSelect.value = parsed.frontmatter.theme;
      canvas.setEditableDocument(parsed, {
        resetHistory: switchedFile,
        fit: switchedFile,
        selectedId: next.selectedNodeId,
      });
      updateToolbarButtons();
    }

    if (next.command && next.command.nonce !== lastCommandNonce) {
      lastCommandNonce = next.command.nonce;
      const action = next.command.action;
      const stem = (next.current?.path.split('/').pop() ?? 'mindmap')
        .replace(/\.mindmap\.md$/i, '')
        .replace(/[\\/:*?"<>|]/g, '_');
      if (action === 'fit') canvas.fitToView();
      else if (action === 'expand-all') canvas.expandAll();
      else if (action === 'collapse-all') canvas.collapseAll();
      else if (action === 'toggle-collapse') canvas.toggleCollapse(next.command.nodeId);
      else if (action === 'select' && next.command.nodeId) canvas.selectNode(next.command.nodeId);
      else if (action === 'export-svg') canvas.exportSvg(stem);
      else if (action === 'export-png') void canvas.exportPng(stem);
    }
  };

  const unsubState = view.onState(handleState);
  const unsubTheme = view.onTheme((theme) => {
    currentTheme = theme;
    if (state?.current) canvas.render();
  });

  void view.postMessage({ type: 'ready' });

  addEventListener(
    'pagehide',
    () => {
      if (saveTimer !== undefined) clearTimeout(saveTimer);
      unsubState();
      unsubTheme();
      canvas.dispose();
    },
    { once: true },
  );
}
