<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { onMounted } from 'vue';
import { RefreshCw } from 'lucide-vue-next';
import { t, uiLocale } from '@tano.page/workbench/i18n/i18n';
import { useGitStore } from '../store';

const git = useGitStore();

onMounted(() => {
  void git.refreshInspection().catch(() => {});
});

const statusLabels: Record<string, string> = {
  M: '修改',
  A: '新增',
  D: '删除',
  R: '重命名',
  C: '复制',
  U: '冲突',
  '?': '未跟踪',
  T: '类型变化',
};

const label = (value: string) => t(statusLabels[value] ?? '—');
const canRead = (path: string) => !path.split('/').some((part) => part.startsWith('.'));
</script>

<template>
  <section class="git-inspection" :aria-label="t('Git 变更与历史')" data-autp-id="git.inspection">
    <header class="git-inspection-header">
      <strong>
        {{
          git.status.branch
            ? t('当前分支 · {0}', [git.status.branch])
            : git.status.detached
              ? t('分离 HEAD')
              : t('本地 Git 仓库')
        }}
      </strong>
      <button
        type="button"
        class="secondary-button"
        data-autp-id="git.refresh"
        :disabled="git.inspectionBusy"
        @click="git.refreshInspection().catch(() => {})"
      >
        <RefreshCw :size="14" :class="{ spinning: git.inspectionBusy }" />
        <span>{{ git.inspectionBusy ? t('正在读取…') : t('刷新 Git 状态') }}</span>
      </button>
    </header>

    <p class="git-muted">
      {{ t('读取已保存文件。未保存草稿不参与 Git 查询；未跟踪文件尚无 Git 差异。') }}
    </p>
    <p v-if="git.inspectionError" class="git-error" role="alert">{{ git.inspectionError }}</p>

    <h3 class="git-section-title">{{ t('文件变更 ·') }} {{ git.status.entries.length }}</h3>
    <div v-if="git.status.entries.length" class="git-table-scroll">
      <table>
        <thead>
          <tr>
            <th>{{ t('文件') }}</th>
            <th>{{ t('暂存区') }}</th>
            <th>{{ t('工作区') }}</th>
            <th>{{ t('差异') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="entry in git.status.entries" :key="entry.path">
            <td class="git-path-cell">{{ entry.path }}</td>
            <td>{{ label(entry.index) }}</td>
            <td>{{ label(entry.worktree) }}</td>
            <td class="git-diff-actions">
              <button
                type="button"
                class="secondary-button"
                :data-autp-id="`git.diff.staged:${entry.path}`"
                :aria-label="t('查看 {0} 暂存差异', [entry.path])"
                :disabled="git.inspectionBusy || !canRead(entry.path) || entry.index === ' ' || entry.index === '?'"
                @click="git.showDiff(entry.path, true).catch(() => {})"
              >
                {{ t('暂存区') }}
              </button>
              <button
                type="button"
                class="secondary-button"
                :data-autp-id="`git.diff.worktree:${entry.path}`"
                :aria-label="t('查看 {0} 工作区差异', [entry.path])"
                :disabled="git.inspectionBusy || !canRead(entry.path) || entry.worktree === ' ' || entry.index === '?'"
                @click="git.showDiff(entry.path, false).catch(() => {})"
              >
                {{ t('工作区') }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="!git.inspectionBusy && !git.inspectionError" class="git-muted">
      {{ t('已保存文件没有 Git 变更。') }}
    </p>

    <section v-if="git.diff" class="git-diff-section" :aria-label="t('Git 文件差异')" data-autp-id="git.diff-view">
      <h3 class="git-section-title">
        {{ git.diff.path }} · {{ git.diff.staged ? t('暂存区') : t('工作区') }}
      </h3>
      <p v-if="git.diff.truncated" class="git-muted">{{ t('差异较长，仅预览前 48 KiB。') }}</p>
      <pre class="git-diff-pre">{{ git.diff.patch || t('当前没有文本差异。') }}</pre>
    </section>

    <section :aria-label="t('Git 提交历史')" data-autp-id="git.history">
      <h3 class="git-section-title">{{ t('最近提交') }}</h3>
      <ol v-if="git.history.commits.length" class="git-commit-list">
        <li v-for="commit in git.history.commits" :key="commit.id">
          <strong>{{ commit.subject }}</strong>
          <small class="git-muted">
            {{ commit.shortId }} · {{ commit.author }} · {{ new Date(commit.date).toLocaleString(uiLocale) }}
          </small>
        </li>
      </ol>
      <p v-else-if="!git.inspectionBusy && !git.inspectionError" class="git-muted">
        {{ t('尚无提交历史。') }}
      </p>
    </section>
  </section>
</template>

<style scoped>
.git-inspection-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.git-inspection-header button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.git-muted {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
}
.git-section-title {
  font-size: 13.5px;
  font-weight: 600;
  margin: 20px 0 8px;
}
.git-table-scroll {
  overflow-x: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  text-align: left;
}
th,
td {
  padding: 8px 6px;
  border-bottom: 1px solid var(--line, var(--border));
}
th {
  color: var(--muted);
  font-weight: 500;
}
.git-path-cell {
  overflow-wrap: anywhere;
  min-width: 140px;
}
.git-diff-actions {
  white-space: nowrap;
}
.git-diff-actions button + button {
  margin-left: 6px;
}
.git-diff-pre {
  overflow: auto;
  max-height: 280px;
  padding: 12px;
  border: 1px solid var(--line, var(--border));
  border-radius: 8px;
  background: var(--surface);
  font: 12px/1.6 var(--font-mono);
  margin: 8px 0 0;
}
.git-commit-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.git-commit-list li {
  padding: 10px 0;
  border-bottom: 1px solid var(--line, var(--border));
}
.git-commit-list li strong {
  display: block;
  font-size: 13.5px;
  font-weight: 500;
}
.git-commit-list small {
  display: block;
  margin-top: 3px;
}
.git-error {
  color: var(--danger, #c33);
  font-size: 13px;
}
</style>
