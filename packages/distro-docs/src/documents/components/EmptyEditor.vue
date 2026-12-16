<script setup lang="ts">
import { t } from '@tano.page/workbench/i18n/i18n';
import { FolderOpen, Search, SquarePen } from 'lucide-vue-next';
import { vEnterStagger } from '@tano.page/workbench/shell/layout/enter-stagger';

defineProps<{ createDisabled?: boolean }>();
defineEmits<{ create: []; open: []; search: [] }>();
</script>

<template>
  <div v-enter-stagger="'.editor-empty-mark, .editor-empty-actions > button'" class="editor-empty">
    <div class="editor-empty-mark" aria-hidden="true" />
    <nav class="editor-empty-actions" :aria-label="t('文档操作')">
      <button :disabled="createDisabled" @click="$emit('create')">
        <span><SquarePen :size="14" />{{ t('新建文档') }}</span>
        <span class="editor-empty-keys" aria-hidden="true"><kbd>Ctrl</kbd><span>+</span><kbd>N</kbd></span>
      </button>
      <button @click="$emit('open')">
        <span><FolderOpen :size="14" />{{ t('打开文件') }}</span>
        <span class="editor-empty-keys" aria-hidden="true"><kbd>Ctrl</kbd><span>+</span><kbd>O</kbd></span>
      </button>
      <button @click="$emit('search')">
        <span><Search :size="14" />{{ t('查找文档') }}</span>
        <span class="editor-empty-keys" aria-hidden="true"><kbd>Ctrl</kbd><span>+</span><kbd>K</kbd></span>
      </button>
    </nav>
  </div>
</template>
