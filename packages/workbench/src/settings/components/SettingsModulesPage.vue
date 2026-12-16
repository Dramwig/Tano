<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import { computed, getCurrentInstance, ref } from 'vue';
import { isFeatureEnabled } from '../../features';
import { t } from '../../i18n/i18n';
import {
  distroEntryDomain,
  getDefaultDistroManifest,
  listDistroTrustedModules,
  resolveDistroPlatform,
} from '../../kernel-host/factory/distro-manifest-schema';
import {
  isTrustedDistroModuleEnabled,
  resolveFactoryModulesController,
  writeTrustedModulePreference,
} from '../../kernel-host/factory/module-controller';

const props = withDefaults(
  defineProps<{
    native?: boolean;
    mobile?: boolean;
  }>(),
  {
    native: false,
    mobile: false,
  },
);

const instance = getCurrentInstance();
const pinia = instance?.appContext.config.globalProperties.$pinia;
const controller = computed(() => resolveFactoryModulesController(pinia));
const fallbackTick = ref(0);
const busyId = ref('');
const errorMessage = ref('');

const platform = computed(() => resolveDistroPlatform(props.native, props.mobile));

const modules = computed(() => {
  void fallbackTick.value;
  if (controller.value) {
    return controller.value
      .list()
      .filter((item) => item.domain === 'trusted')
      .map((item) => ({
        id: item.id,
        name: item.name ?? item.id,
        description: item.description ?? '',
        active: item.active || !!item.deferred,
      }));
  }
  return listDistroTrustedModules(getDefaultDistroManifest(), {
    platform: platform.value,
    isFeatureEnabled: (feature) => isFeatureEnabled(feature as never),
  })
    .filter((entry) => distroEntryDomain(entry) === 'trusted')
    .map((entry) => ({
      id: entry.id,
      name: entry.name ?? entry.id,
      description: entry.description ?? '',
      active: isTrustedDistroModuleEnabled(entry),
    }));
});

async function toggleModule(id: string, nextEnabled: boolean) {
  if (busyId.value) return;
  busyId.value = id;
  errorMessage.value = '';
  try {
    if (controller.value) {
      await controller.value.setEnabled(id, nextEnabled);
    } else {
      writeTrustedModulePreference(id, nextEnabled);
      fallbackTick.value++;
    }
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    busyId.value = '';
  }
}
</script>

<template>
  <div class="settings-modules-page">
    <div class="settings-title-line">
      <h2 id="settings-title">{{ t('功能模块') }}</h2>
    </div>
    <p class="settings-lead">
      {{ t('启用或停用随应用出厂的功能模块。停用模块不会修改工作区文件，随时可重新启用。') }}
    </p>
    <p v-if="errorMessage" class="settings-module-error" role="alert">
      {{ errorMessage }}
    </p>
    <section class="settings-section" :aria-label="t('出厂受信模块')">
      <div
        v-for="item in modules"
        :key="item.id"
        class="settings-row"
        :data-settings-key="`module-toggle.${item.id}`"
      >
        <div class="settings-module-copy">
          <div class="settings-module-heading">
            <strong>{{ t(item.name) }}</strong>
            <span class="settings-module-id">{{ item.id }}</span>
          </div>
          <p v-if="item.description">{{ t(item.description) }}</p>
        </div>
        <button
          type="button"
          class="settings-switch"
          :class="{ on: item.active }"
          role="switch"
          :aria-checked="item.active"
          :aria-label="t(item.active ? '停用{0}' : '启用{0}', [t(item.name)])"
          :data-autp-id="`settings-module-toggle-${item.id}`"
          :disabled="busyId === item.id"
          @click="toggleModule(item.id, !item.active)"
        >
          <span />
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-modules-page {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.settings-module-copy {
  min-width: 0;
}
.settings-module-heading {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.settings-module-id {
  color: var(--muted);
  font-family: var(--font-mono, monospace);
  font-size: 11.5px;
}
.settings-module-error {
  margin: 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--danger-bg);
  color: var(--danger);
  font-size: 12.5px;
}
</style>
