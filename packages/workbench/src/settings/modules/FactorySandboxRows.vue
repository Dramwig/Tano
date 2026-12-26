<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { t } from '../../i18n/i18n';
import type { DistroModuleEntry } from '../../kernel-host/factory/distro-manifest-schema';

defineProps<{
  entries: readonly DistroModuleEntry[];
  state: (entry: DistroModuleEntry) => { enabled: boolean; canToggle: boolean; status: string };
  busy: boolean;
}>();
const emit = defineEmits<{ toggle: [entry: DistroModuleEntry, enabled: boolean] }>();
</script>

<template>
  <div v-for="entry in entries" :key="entry.id" class="settings-row"
    :data-settings-key="'sandbox-factory.' + entry.id">
    <div>
      <strong>{{ t(entry.name ?? entry.id) }}</strong>
      <p v-if="entry.description" class="settings-row-desc">{{ t(entry.description) }}</p>
      <small role="status">{{ state(entry).status }}</small>
    </div>
    <button type="button" role="switch" class="settings-switch"
      :class="{ on: state(entry).enabled }"
      :aria-checked="state(entry).enabled"
      :aria-label="t(state(entry).enabled ? '停用{0}' : '启用{0}', [t(entry.name ?? entry.id)])"
      :data-autp-id="'settings-factory-sandbox-toggle-' + entry.id"
      :disabled="busy || !state(entry).canToggle"
      @click="emit('toggle', entry, !state(entry).enabled)">
      <span />
    </button>
  </div>
</template>
