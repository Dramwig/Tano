// SPDX-License-Identifier: Apache-2.0

import type { PluginJson, TanoPluginViewApi } from '@tano.page/workbench/plugin-sdk';

interface SidebarCitationEntry {
  citekey: string;
  resolved: boolean;
  occurrences: number;
  title: string;
  authors: string;
  year: string;
  venue: string;
  type: string;
  doi: string;
  url: string;
  formatted: string;
}

interface SidebarState {
  activeFileId: string;
  activeDocPath: string;
  libraryCount: number;
  librarySource: string;
  sourcePath: string;
  style: 'gb-t-7714-2015' | 'apa-7';
  busy: boolean;
  statusNotice: string;
  canCreatePaperObject: boolean;
  citations: SidebarCitationEntry[];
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

export default function mount(tanoView: TanoPluginViewApi) {
  const root = el('main', { class: 'cit-root', 'aria-label': '当前文档引用' });
  document.body.replaceChildren(root);

  let currentState: SidebarState | null = null;

  function send(message: PluginJson) {
    void tanoView.postMessage(message);
  }

  function render(state: SidebarState) {
    currentState = state;
    const resolved = state.citations.filter((c) => c.resolved);
    const missing = state.citations.filter((c) => !c.resolved);

    const frag = document.createDocumentFragment();

    // Top action bar
    const toolbar = el('header', { class: 'cit-toolbar' });
    const titleGroup = el('div', { class: 'cit-heading' });
    titleGroup.append(
      el('h1', { class: 'cit-title' }, '文档引用'),
      el(
        'span',
        { class: 'cit-count', 'aria-live': 'polite' },
        state.activeFileId
          ? `${state.citations.length} 条${missing.length ? ` · ${missing.length} 缺失` : ''}`
          : '未打开文档',
      ),
    );

    const actions = el('div', { class: 'cit-actions', role: 'toolbar', 'aria-label': '引用操作' });
    const insertBtn = el(
      'button',
      {
        type: 'button',
        class: 'cit-btn cit-btn-primary',
        'data-autp-id': 'citations-insert',
        'data-autp-risk': 'reversible',
        title: '模糊搜索文献库并插入 Pandoc 引用（Mod+Shift+K）',
      },
      '插入引用',
    );
    insertBtn.disabled = state.busy;
    insertBtn.addEventListener('click', () => send({ type: 'insert-citation' }));

    const bibBtn = el(
      'button',
      {
        type: 'button',
        class: 'cit-btn',
        'data-autp-id': 'citations-generate-bib',
        'data-autp-risk': 'reversible',
        title: '在 <!-- tano:bibliography --> 标记之间生成或更新参考文献列表',
      },
      '生成参考文献',
    );
    bibBtn.disabled = state.busy || resolved.length === 0;
    bibBtn.addEventListener('click', () => send({ type: 'generate-bibliography', style: state.style }));

    const libBtn = el(
      'button',
      {
        type: 'button',
        class: 'cit-btn cit-btn-ghost',
        'data-autp-id': 'citations-open-library',
        title: '打开完整文献库标签页（导入 .bib/.json 或同步 Zotero）',
      },
      '文献库',
    );
    libBtn.addEventListener('click', () => send({ type: 'open-library' }));

    actions.append(insertBtn, bibBtn, libBtn);
    toolbar.append(titleGroup, actions);
    frag.append(toolbar);

    // Style switcher row
    const styleRow = el('div', { class: 'cit-style-row' });
    const styleLabel = el('label', { class: 'cit-style-label', for: 'cit-style-select' }, '样式');
    const styleSelect = el('select', {
      id: 'cit-style-select',
      class: 'cit-select',
      'data-autp-id': 'citations-style-select',
      'aria-label': '参考文献样式',
    });
    const optGb = el('option', { value: 'gb-t-7714-2015' }, 'GB/T 7714-2015（顺序编码）');
    const optApa = el('option', { value: 'apa-7' }, 'APA 7');
    styleSelect.append(optGb, optApa);
    styleSelect.value = state.style;
    styleSelect.addEventListener('change', () => {
      send({ type: 'set-style', style: styleSelect.value });
    });

    const libMeta = el(
      'span',
      { class: 'cit-lib-badge', title: state.sourcePath || '当前文献库状态' },
      state.libraryCount > 0 ? `库 ${state.libraryCount}` : '未加载库',
    );
    styleRow.append(styleLabel, styleSelect, libMeta);
    frag.append(styleRow);

    // Notice banner when relevant
    if (state.statusNotice) {
      frag.append(el('p', { class: 'cit-notice', role: 'status', 'aria-live': 'polite' }, state.statusNotice));
    }

    // Missing citekeys callout section
    if (missing.length > 0) {
      const missingSection = el('section', {
        class: 'cit-section cit-missing-section',
        'aria-label': '未找到的引用',
      });
      missingSection.append(
        el('h2', { class: 'cit-section-title cit-warning-title' }, `未解析引用（${missing.length}）`),
      );
      const list = el('ul', { class: 'cit-list', role: 'list' });
      for (const entry of missing) {
        const li = el('li', {
          class: 'cit-item cit-item-missing',
          'data-autp-id': `citations-missing-${entry.citekey}`,
        });
        const row = el('div', { class: 'cit-item-head' });
        row.append(
          el('code', { class: 'cit-key cit-key-warning' }, `@${entry.citekey}`),
          el('span', { class: 'cit-meta-chip' }, `出现 ${entry.occurrences} 次`),
        );
        li.append(row, el('p', { class: 'cit-missing-hint' }, '文献库中未找到此 citekey'));
        list.append(li);
      }
      missingSection.append(list);
      frag.append(missingSection);
    }

    // Main list in order of appearance
    if (!state.activeFileId) {
      frag.append(el('p', { class: 'cit-empty' }, '打开一篇 Markdown 文档后，将按出现顺序列出其中的 [@citekey] 引用。'));
    } else if (state.citations.length === 0) {
      const empty = el('div', { class: 'cit-empty-box' });
      empty.append(
        el('p', { class: 'cit-empty' }, '当前文档尚无 [@citekey] 引用。'),
        el('p', { class: 'cit-empty-sub' }, '输入 /引用 或使用快捷键 Mod+Shift+K 搜索并插入。'),
      );
      frag.append(empty);
    } else {
      const listSection = el('section', { class: 'cit-section', 'aria-label': '按出现顺序列出的引用' });
      const list = el('ol', { class: 'cit-list' });
      state.citations.forEach((entry, index) => {
        if (!entry.resolved) return;
        const li = el('li', {
          class: 'cit-item',
          'data-autp-id': `citations-item-${entry.citekey}`,
        });
        const head = el('div', { class: 'cit-item-head' });
        head.append(
          el('span', { class: 'cit-index' }, `[${index + 1}]`),
          el('code', { class: 'cit-key' }, `@${entry.citekey}`),
          ...(entry.year ? [el('span', { class: 'cit-meta-chip' }, entry.year)] : []),
          ...(entry.type ? [el('span', { class: 'cit-meta-chip' }, entry.type)] : []),
        );

        const titleEl = el('p', { class: 'cit-item-title' }, entry.title);
        const subParts = [entry.authors, entry.venue].filter(Boolean).join(' · ');
        const subEl = subParts ? el('p', { class: 'cit-item-sub' }, subParts) : null;

        const footer = el('div', { class: 'cit-item-footer' });
        if (entry.doi) {
          footer.append(el('span', { class: 'cit-doi', title: entry.doi }, `DOI: ${entry.doi}`));
        } else {
          footer.append(el('span', { class: 'cit-doi' }, `引用 ${entry.occurrences} 次`));
        }

        if (state.canCreatePaperObject) {
          const paperBtn = el(
            'button',
            {
              type: 'button',
              class: 'cit-link-btn',
              'data-autp-id': `citations-create-paper-${entry.citekey}`,
              'data-autp-risk': 'reversible',
              title: '在研究工作台中创建 research.paper 对象（按 DOI 去重）',
            },
            '创建论文对象',
          );
          paperBtn.addEventListener('click', () => send({ type: 'create-paper', citekey: entry.citekey }));
          footer.append(paperBtn);
        }

        li.append(head, titleEl);
        if (subEl) li.append(subEl);
        li.append(footer);
        list.append(li);
      });
      listSection.append(list);
      frag.append(listSection);
    }

    root.replaceChildren(frag);
  }

  const unsubState = tanoView.onState((state) => {
    if (state && typeof state === 'object' && !Array.isArray(state)) {
      render(state as unknown as SidebarState);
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
