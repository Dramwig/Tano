<script setup lang="ts">
import { ref } from 'vue';
import { t } from '../../i18n/i18n';
import { useWorkbenchContributions } from './registry';

const props = defineProps<{ groupId: string }>();
const registry = useWorkbenchContributions();
const pending = ref(false);
const error = ref('');

async function enable() {
  const enableGroup = registry.enableGroup.value;
  if (!enableGroup || pending.value) return;
  pending.value = true;
  error.value = '';
  try {
    await enableGroup(props.groupId);
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <div class="workspace-no-tabs contribution-disabled" :data-disabled-contribution="groupId">
    <p>{{ t('该模块已停用') }}</p>
    <button v-if="registry.enableGroup.value" type="button" :disabled="pending" @click="enable">
      {{ t('重新启用') }}
    </button>
    <p v-if="error" role="alert">{{ error }}</p>
  </div>
</template>
