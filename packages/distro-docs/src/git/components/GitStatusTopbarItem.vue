<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { computed } from 'vue';
import { AlertTriangle, GitBranch, RefreshCw } from 'lucide-vue-next';
import { t, uiLocale } from '@tano.page/workbench/i18n/i18n';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { useGitStore } from '../store';

defineOptions({ inheritAttrs: false });

const store = useWorkspaceStore();
const git = useGitStore();

const visible = computed(
  () =>
    git.canInspect &&
    Boolean(
      git.status.branch ||
      git.status.detached ||
      git.syncState.backend === 'git' ||
      git.syncState.conflicts.length > 0,
    ),
);

const hasConflicts = computed(() => git.syncState.conflicts.length > 0);
const dirtyCount = computed(() => git.status.entries.length);

const label = computed(() => {
  if (git.syncBusy) return t('正在同步…');
  if (hasConflicts.value) return t('Git 冲突 · {0}', [git.syncState.conflicts.length]);
  if (git.status.branch) {
    return dirtyCount.value > 0
      ? `${git.status.branch} · ${dirtyCount.value}`
      : git.status.branch;
  }
  if (git.status.detached) return t('分离 HEAD');
  return 'Git';
});

const tooltip = computed(() => {
  const parts: string[] = [t('Git 与同步')];
  if (git.status.branch) parts.push(t('当前分支 · {0}', [git.status.branch]));
  if (git.syncState.backend === 'git') {
    if (git.syncState.lastSynced) {
      parts.push(`${t('最近完成：')}${new Date(git.syncState.lastSynced).toLocaleString(uiLocale.value)}`);
    } else if (git.syncState.message) {
      parts.push(git.syncState.message);
    }
  }
  return parts.join(' · ');
});
</script>

<template>
  <button
    v-if="visible && store.workspace"
    type="button"
    class="git-status-pill"
    :class="{
      'is-conflict': hasConflicts,
      'is-syncing': git.syncBusy,
      'is-synced': git.syncState.backend === 'git' && !hasConflicts && !git.syncBusy,
    }"
    data-autp-id="git.status-trigger"
    :aria-label="tooltip"
    :data-tooltip="tooltip"
    @click="git.openPanel(hasConflicts ? 'sync' : 'git')"
  >
    <AlertTriangle v-if="hasConflicts" :size="13" />
    <RefreshCw v-else-if="git.syncBusy" :size="13" class="spinning" />
    <GitBranch v-else :size="13" />
    <span class="git-status-label">{{ label }}</span>
  </button>
</template>

<style scoped>
.git-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 0;
  background: transparent;
  color: var(--muted);
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 12px;
  cursor: pointer;
  max-width: 180px;
}
.git-status-pill:hover {
  background: var(--hover);
  color: var(--text);
}
.git-status-pill.is-synced {
  color: var(--text);
}
.git-status-pill.is-conflict {
  color: var(--danger, #c33);
}
.git-status-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
