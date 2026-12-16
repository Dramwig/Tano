<script setup lang="ts">
import { computed, inject } from 'vue';
import { Mail } from 'lucide-vue-next';
import { t } from '@tano.page/workbench/i18n/i18n';
import { workbenchShellKey } from '@tano.page/workbench/shell/workbench-context';
import { useMailStore } from '../store';
import { MAIL_TAB_ID } from '../types';

const shell = inject(workbenchShellKey);
if (!shell) throw new Error('Workbench context is required');
const mail = useMailStore();
const label = computed(() => mail.totalUnread > 0 ? t('邮箱（{0} 封未读）', [mail.totalUnread]) : t('邮箱'));
</script>

<template>
  <button
    type="button"
    class="sidebar-navigation-button"
    :aria-label="label"
    :data-tooltip="label"
    :aria-controls="'sidebar-' + MAIL_TAB_ID"
    :aria-pressed="shell.sidebarView === MAIL_TAB_ID"
    @click="shell.openHomeView(MAIL_TAB_ID)"
  >
    <Mail :size="18" :stroke-width="1.6" aria-hidden="true" />
    <span :aria-hidden="shell.sidebarView !== MAIL_TAB_ID"><span>{{ t('邮箱') }}</span></span>
    <small v-if="mail.totalUnread > 0" class="sidebar-nav-badge" aria-hidden="true">
      {{ mail.totalUnread > 99 ? '99+' : mail.totalUnread }}
    </small>
  </button>
</template>
