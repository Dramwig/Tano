// SPDX-License-Identifier: Apache-2.0

import type { PluginJson, TanoPluginViewApi } from '@tano.page/workbench/plugin-sdk';

interface LibraryEntrySummary {
  id: string;
  title: string;
  authors: string;
  year: string;
  venue: string;
  type: string;
  doi: string;
  url: string;
}

interface LibraryState {
  libraryCount: number;
  librarySource: string;
  sourcePath: string;
  sourceFileId: string;
  updatedAt: string;
  compaction: 'full' | 'trimmed' | 'search-only' | 'truncated';
  style: 'gb-t-7714-2015' | 'apa-7';
  busy: boolean;
  statusNotice: string;
  zoteroConfigured: boolean;
  zoteroTarget: string;
  libraryPathSetting: string;
  canCreatePaperObject: boolean;
  items: LibraryEntrySummary[];
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string>,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, v);
    }
  }
  for (const child of children) {
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function sourceLabel(source: string): string {
  switch (source) {
    case 'zotero-api':
      return 'Zotero 在线库';
    case 'workspace-file':
      return '工作区文件';
    case 'imported-file':
      return '本机导入';
    case 'cache':
      return '本地缓存';
    default:
      return '尚未加载';
  }
}

export default function mount(tanoView: TanoPluginViewApi) {
  const root = el('main', { class: 'lib-root', 'aria-label': '文献库管理' });
  document.body.replaceChildren(root);

  let currentState: LibraryState | null = null;
  let searchQuery = '';
  const selectedKeys = new Set<string>();

  function send(message: PluginJson) {
    void tanoView.postMessage(message);
  }

  function filterItems(items: readonly LibraryEntrySummary[], query: string): LibraryEntrySummary[] {
    const q = query.trim().toLowerCase();
    if (!q) return [...items];
    const tokens = q.split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      const hay = `${item.id} ${item.title} ${item.authors} ${item.year} ${item.venue} ${item.doi}`.toLowerCase();
      return tokens.every((token) => hay.includes(token));
    });
  }

  function renderList(listContainer: HTMLElement, state: LibraryState, insertSelectedBtn: HTMLButtonElement) {
    const filtered = filterItems(state.items, searchQuery);
    insertSelectedBtn.textContent = selectedKeys.size > 0 ? `插入所选引用（${selectedKeys.size}）` : '插入所选引用';
    insertSelectedBtn.disabled = state.busy || selectedKeys.size === 0;

    if (!state.items.length) {
      const empty = el('div', { class: 'lib-empty' });
      empty.append(
        el('h2', { class: 'lib-empty-title' }, '尚未加载文献库'),
        el(
          'p',
          { class: 'lib-empty-desc' },
          '点击页面右上角页眉的「导入 .bib / .json」选择本地文献文件，在文件树中打开工作区 .bib 文件，或在设置中填写 Zotero 库 ID 后同步在线库。',
        ),
      );
      listContainer.replaceChildren(empty);
      return;
    }

    if (!filtered.length) {
      listContainer.replaceChildren(el('p', { class: 'lib-empty-desc' }, `没有匹配「${searchQuery}」的文献条目。`));
      return;
    }

    const ul = el('ul', { class: 'lib-list', role: 'list' });
    for (const item of filtered) {
      const checked = selectedKeys.has(item.id);
      const li = el('li', {
        class: checked ? 'lib-row lib-row-selected' : 'lib-row',
        'data-autp-id': `library-item-${item.id}`,
      });

      const checkbox = el('input', {
        type: 'checkbox',
        class: 'lib-checkbox',
        'aria-label': `选择引用 @${item.id}`,
      });
      checkbox.checked = checked;
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedKeys.add(item.id);
        else selectedKeys.delete(item.id);
        renderList(listContainer, state, insertSelectedBtn);
      });

      const body = el('div', { class: 'lib-row-body' });
      const top = el('div', { class: 'lib-row-top' });
      top.append(
        el('span', { class: 'lib-row-title' }, item.title),
        el('code', { class: 'lib-row-key' }, `@${item.id}`),
      );

      const metaParts = [item.authors, item.year, item.venue, item.type, item.doi ? `DOI: ${item.doi}` : ''].filter(
        Boolean,
      );
      const meta = el('p', { class: 'lib-row-meta' }, metaParts.join(' · ') || '无附加元数据');
      body.append(top, meta);

      const rowActions = el('div', { class: 'lib-row-actions' });
      const insertOne = el(
        'button',
        {
          type: 'button',
          class: 'lib-btn lib-btn-sm',
          'data-autp-id': `library-insert-${item.id}`,
          'data-autp-risk': 'reversible',
          title: `向当前文档插入 [@${item.id}]`,
        },
        '插入',
      );
      insertOne.disabled = state.busy;
      insertOne.addEventListener('click', () => send({ type: 'insert-citekeys', citekeys: [item.id] }));
      rowActions.append(insertOne);

      if (state.canCreatePaperObject) {
        const paperBtn = el(
          'button',
          {
            type: 'button',
            class: 'lib-btn lib-btn-sm lib-btn-ghost',
            'data-autp-id': `library-create-paper-${item.id}`,
            'data-autp-risk': 'reversible',
            title: '在研究工作台创建 research.paper 对象',
          },
          '论文对象',
        );
        paperBtn.disabled = state.busy;
        paperBtn.addEventListener('click', () => send({ type: 'create-paper', citekey: item.id }));
        rowActions.append(paperBtn);
      }

      li.append(checkbox, body, rowActions);
      ul.append(li);
    }

    listContainer.replaceChildren(ul);
  }

  function render(state: LibraryState) {
    currentState = state;
    // Drop selections no longer present in library
    const validIds = new Set(state.items.map((item) => item.id));
    for (const key of [...selectedKeys]) {
      if (!validIds.has(key)) selectedKeys.delete(key);
    }

    const frag = document.createDocumentFragment();

    // Header summary & quick actions
    const header = el('header', { class: 'lib-header' });
    const summary = el('div', { class: 'lib-summary' });
    const title = el('h1', { class: 'lib-title' }, '文献库');
    const subtitleParts = [
      `来源：${sourceLabel(state.librarySource)}`,
      state.sourcePath ? state.sourcePath : '',
      `共 ${state.libraryCount} 条`,
      state.compaction === 'search-only' || state.compaction === 'truncated' ? '索引已压缩' : '',
    ].filter(Boolean);
    summary.append(title, el('p', { class: 'lib-subtitle' }, subtitleParts.join(' · ')));

    const controls = el('div', { class: 'lib-controls', role: 'toolbar', 'aria-label': '文献库操作' });
    const insertSelectedBtn = el(
      'button',
      {
        type: 'button',
        class: 'lib-btn lib-btn-primary',
        'data-autp-id': 'library-insert-selected',
        'data-autp-risk': 'reversible',
        title: '把勾选的文献合并插入为 [@a; @b]',
      },
      selectedKeys.size > 0 ? `插入所选引用（${selectedKeys.size}）` : '插入所选引用',
    );
    insertSelectedBtn.disabled = state.busy || selectedKeys.size === 0;
    insertSelectedBtn.addEventListener('click', () => {
      if (!selectedKeys.size) return;
      send({ type: 'insert-citekeys', citekeys: [...selectedKeys] });
    });

    const syncBtn = el(
      'button',
      {
        type: 'button',
        class: 'lib-btn',
        'data-autp-id': 'library-sync-zotero',
        'data-autp-risk': 'reversible',
        title: state.zoteroConfigured
          ? `从 Zotero（${state.zoteroTarget}）拉取最新文献`
          : '请先在插件设置填写 Zotero ID 并在服务连接中配置 API Key',
      },
      state.busy ? '同步中…' : '同步 Zotero',
    );
    syncBtn.disabled = state.busy;
    syncBtn.addEventListener('click', () => send({ type: 'sync-zotero' }));

    const bibBtn = el(
      'button',
      {
        type: 'button',
        class: 'lib-btn',
        'data-autp-id': 'library-generate-bib',
        'data-autp-risk': 'reversible',
        title: '为当前打开的 Markdown 文档生成或更新参考文献区',
      },
      '生成参考文献',
    );
    bibBtn.disabled = state.busy || state.libraryCount === 0;
    bibBtn.addEventListener('click', () => send({ type: 'generate-bibliography', style: state.style }));

    const styleSelect = el('select', {
      class: 'lib-select',
      'data-autp-id': 'library-style-select',
      'aria-label': '默认参考文献样式',
    });
    styleSelect.append(
      el('option', { value: 'gb-t-7714-2015' }, 'GB/T 7714-2015'),
      el('option', { value: 'apa-7' }, 'APA 7'),
    );
    styleSelect.value = state.style;
    styleSelect.addEventListener('change', () => send({ type: 'set-style', style: styleSelect.value }));

    controls.append(insertSelectedBtn, syncBtn, bibBtn, styleSelect);
    header.append(summary, controls);
    frag.append(header);

    // Search input row
    const searchRow = el('div', { class: 'lib-search-row' });
    const searchInput = el('input', {
      type: 'search',
      class: 'lib-search',
      'data-autp-id': 'library-search',
      'aria-label': '搜索文献库',
      placeholder: '搜索标题、作者、年份、DOI 或 citekey…',
      autocomplete: 'off',
    });
    searchInput.value = searchQuery;

    const listContainer = el('section', { class: 'lib-list-container', 'aria-label': '文献条目列表' });
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value;
      renderList(listContainer, state, insertSelectedBtn);
    });
    searchRow.append(searchInput);
    frag.append(searchRow);

    if (state.statusNotice) {
      frag.append(el('p', { class: 'lib-notice', role: 'status', 'aria-live': 'polite' }, state.statusNotice));
    }

    renderList(listContainer, state, insertSelectedBtn);
    frag.append(listContainer);

    root.replaceChildren(frag);
  }

  const unsubState = tanoView.onState((state) => {
    if (state && typeof state === 'object' && !Array.isArray(state)) {
      render(state as unknown as LibraryState);
    }
  });

  const unsubTheme = tanoView.onTheme(() => {
    if (currentState) render(currentState);
  });

  send({ type: 'ready' });

  return () => {
    unsubState();
    unsubTheme();
  };
}
