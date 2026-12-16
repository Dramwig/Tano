// SPDX-License-Identifier: Apache-2.0
import type { PluginJson, TanoPluginViewApi } from '@tano.page/workbench/plugin-sdk';
import { emptyBatchState, type BatchFilePreviewItem, type BatchOutcomeItem, type BatchPreviewState } from '../batch-types';
import { RULE_LABEL_BY_ID, type TypesetRuleId } from '../model';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | undefined>,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === false) continue;
      if (value === true) node.setAttribute(key, '');
      else node.setAttribute(key, value);
    }
  }
  for (const child of children) {
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function ruleTags(ruleCounts: Readonly<Record<string, number>>): HTMLElement {
  const wrap = el('span', { class: 'rule-tags' });
  for (const [id, count] of Object.entries(ruleCounts)) {
    if (!count) continue;
    const label = RULE_LABEL_BY_ID[id as TypesetRuleId] ?? id;
    wrap.append(el('span', { class: 'rule-tag' }, `${label} ${count}`));
  }
  return wrap;
}

function renderOutcomeSection(
  title: string,
  tone: 'success' | 'warning' | 'muted',
  items: readonly BatchOutcomeItem[],
  autpId: string,
  onOpen: (fileId: string) => void,
): HTMLElement | null {
  if (!items.length) return null;
  const list = el('ul', { class: 'outcome-list' });
  for (const item of items) {
    const openBtn = el(
      'button',
      {
        type: 'button',
        class: 'link-btn',
        title: `打开 ${item.path}`,
        'aria-label': `打开 ${item.path}`,
      },
      '打开',
    );
    openBtn.addEventListener('click', () => onOpen(item.fileId));
    list.append(
      el(
        'li',
        { class: `outcome-row tone-${tone}` },
        el('span', { class: 'file-path' }, item.path),
        el('span', { class: 'outcome-reason' }, item.reason),
        openBtn,
      ),
    );
  }
  return el(
    'section',
    { class: 'section', 'aria-label': title, 'data-autp-id': autpId },
    el('h2', { class: 'section-title' }, `${title}（${items.length}）`),
    list,
  );
}

export default function mount(api: TanoPluginViewApi) {
  const root = document.getElementById('app')!;
  let state: BatchPreviewState = emptyBatchState();
  let busy = false;
  let localError = '';

  const send = async (message: PluginJson) => {
    busy = true;
    localError = '';
    render();
    try {
      await api.postMessage(message);
    } catch (error) {
      localError = error instanceof Error ? error.message : '操作未能完成，请重试。';
    } finally {
      busy = false;
      render();
    }
  };

  function renderPendingRow(item: BatchFilePreviewItem, index: number): HTMLElement {
    const checkbox = el('input', {
      type: 'checkbox',
      checked: item.selected,
      disabled: busy || state.phase === 'applying',
      'aria-label': `选择整理 ${item.path}`,
      'data-autp-id': `typeset-file-select-${index}`,
    });
    checkbox.addEventListener('change', () => {
      void send({ type: 'toggle-file', fileId: item.fileId, selected: checkbox.checked });
    });

    const openBtn = el(
      'button',
      {
        type: 'button',
        class: 'link-btn',
        title: `打开 ${item.path}`,
        'aria-label': `打开 ${item.path}`,
      },
      '打开',
    );
    openBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      void send({ type: 'open-file', fileId: item.fileId });
    });

    const summary = el(
      'summary',
      { class: 'file-summary' },
      el('span', { class: 'file-title-group' }, el('span', { class: 'file-path' }, item.path), ruleTags(item.ruleCounts)),
      el('span', { class: 'file-actions' }, el('span', { class: 'change-count' }, `${item.changeCount} 处`), openBtn),
    );

    const diffBody = el('div', { class: 'diff-list' });
    for (const hunk of item.hunks) {
      diffBody.append(
        el(
          'div',
          { class: 'diff-hunk' },
          el('span', { class: 'diff-line-no' }, `L${hunk.lineNumber}`),
          el(
            'div',
            { class: 'diff-lines' },
            el('div', { class: 'diff-before' }, `- ${hunk.before}`),
            el('div', { class: 'diff-after' }, `+ ${hunk.after}`),
          ),
        ),
      );
    }
    if (item.truncatedHunks) {
      diffBody.append(el('p', { class: 'truncated-note' }, '仅预览前部分变更行，确认后将应用该文档的全部修改。'));
    }

    const details = el('details', { class: 'file-details', 'data-autp-id': `typeset-file-${index}` }, summary, diffBody);
    return el('div', { class: 'file-item' }, checkbox, details);
  }

  function render() {
    const selectedCount = state.pending.filter((item) => item.selected).length;
    const allSelected = state.pending.length > 0 && selectedCount === state.pending.length;

    const main = el('main', { class: 'typeset-page', 'data-autp-id': 'typeset-preview-root' });

    // Top summary row with scope-aligned actions
    const headerRow = el('header', { class: 'page-header' });
    const titleBox = el(
      'div',
      { class: 'title-box' },
      el('h1', { class: 'page-title' }, state.folderLabel),
      el(
        'p',
        { class: 'status-line', role: 'status' },
        state.phase === 'idle'
          ? '选择文件夹以扫描并预览排版变更'
          : state.phase === 'scanning'
            ? '正在扫描 Markdown 文档…'
            : state.phase === 'applying'
              ? '正在逐篇写入整理结果…'
              : state.phase === 'done'
                ? `已扫描 ${state.scannedCount} 篇 · 成功 ${state.applied.length} 篇 · 冲突 ${state.conflicts.length} 篇 · 只读 ${state.readOnly.length} 篇 · 跳过 ${state.skipped.length} 篇`
                : `共扫描 ${state.scannedCount} 篇 · 待整理 ${state.pending.length} 篇 · 无需修改 ${state.unchangedCount} 篇`,
      ),
    );

    const actions = el('div', { class: 'header-actions' });
    if (state.phase === 'idle' || state.phase === 'done') {
      const pickBtn = el(
        'button',
        {
          type: 'button',
          class: 'primary-btn',
          disabled: busy,
          'data-autp-id': 'typeset-pick-folder',
        },
        state.phase === 'idle' ? '选择文件夹' : '整理其他文件夹',
      );
      pickBtn.addEventListener('click', () => void send({ type: 'pick-folder' }));
      actions.append(pickBtn);
    }
    if (state.phase === 'preview') {
      const rescanBtn = el(
        'button',
        {
          type: 'button',
          class: 'secondary-btn',
          disabled: busy,
          'data-autp-id': 'typeset-rescan',
        },
        '重新扫描',
      );
      rescanBtn.addEventListener('click', () => void send({ type: 'rescan' }));

      const applyBtn = el(
        'button',
        {
          type: 'button',
          class: 'primary-btn',
          disabled: busy || selectedCount === 0,
          'data-autp-id': 'typeset-apply-selected',
          'data-autp-risk': 'confirm',
        },
        `确认整理所选（${selectedCount}）`,
      );
      applyBtn.addEventListener('click', () => void send({ type: 'apply-selected' }));

      actions.append(rescanBtn, applyBtn);
    }

    headerRow.append(titleBox, actions);
    main.append(headerRow);

    const errText = localError || state.error;
    if (errText) {
      main.append(el('p', { class: 'alert-banner', role: 'alert' }, errText));
    }

    if (state.phase === 'preview' && state.pending.length > 0) {
      const toggleAllInput = el('input', {
        type: 'checkbox',
        checked: allSelected,
        disabled: busy,
        'aria-label': '全选或取消全选待整理文档',
        'data-autp-id': 'typeset-select-all',
      });
      toggleAllInput.addEventListener('change', () => {
        void send({ type: 'toggle-all', selected: toggleAllInput.checked });
      });

      const listHeader = el(
        'div',
        { class: 'list-toolbar' },
        el('label', { class: 'select-all-label' }, toggleAllInput, `待整理文档（${selectedCount}/${state.pending.length}）`),
      );
      const pendingSection = el('section', { class: 'section', 'aria-label': '待整理文档' }, listHeader);
      state.pending.forEach((item, index) => {
        pendingSection.append(renderPendingRow(item, index));
      });
      main.append(pendingSection);
    } else if (state.phase === 'preview' && state.pending.length === 0) {
      main.append(el('p', { class: 'empty-state' }, '该文件夹下的可写文档均已符合当前排版规则。'));
    }

    const onOpen = (fileId: string) => void send({ type: 'open-file', fileId });
    const sections = [
      renderOutcomeSection('冲突文档（已跳过，未覆盖）', 'warning', state.conflicts, 'typeset-conflicts', onOpen),
      renderOutcomeSection('已完成整理', 'success', state.applied, 'typeset-applied', onOpen),
      renderOutcomeSection('只读文档', 'muted', state.readOnly, 'typeset-readonly', onOpen),
      renderOutcomeSection('已跳过文档', 'muted', state.skipped, 'typeset-skipped', onOpen),
    ];
    for (const section of sections) {
      if (section) main.append(section);
    }

    root.replaceChildren(main);
  }

  const unsubState = api.onState((value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      state = value as BatchPreviewState;
      render();
    }
  });
  const unsubTheme = api.onTheme(() => {
    // Theme CSS variables update automatically on :root via host bridge.
  });

  render();
  addEventListener(
    'pagehide',
    () => {
      unsubState();
      unsubTheme();
    },
    { once: true },
  );
}
