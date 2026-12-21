<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import type { KernelInspection } from '@tano.page/kernel';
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
import { resolveWorkbenchRuntime } from '../../runtime';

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
const kernelBridge = computed(() => resolveWorkbenchRuntime(pinia)?.kernel);
const fallbackTick = ref(0);
const kernelTick = ref(0);
const busyId = ref('');
const errorMessage = ref('');

const platform = computed(() => resolveDistroPlatform(props.native, props.mobile));

const modules = computed(() => {
  void fallbackTick.value;
  void kernelTick.value;
  if (controller.value) {
    const snapshot = controller.value.describe?.();
    const details = new Map(snapshot?.modules.map(item => [item.id, item]));
    return controller.value
      .list()
      .filter((item) => item.domain === 'trusted')
      .map(item => {
        const info = details.get(item.id);
        const source = info?.provenance?.addedBy.overlayId;
        const origin = source === 'tano.document-workbench' ? t('同页') : source;
        const devOverride =
          info?.provenance?.addedBy.layer === 'dev' ||
          info?.provenance?.fields.enabledByDefault?.layer === 'dev';
        const personal = info?.provenance?.fields.enabledByDefault?.layer === 'user';
        const waiting = item.state === 'waiting' && !item.needsReapproval;
        const status = item.needsReapproval
          ? t('需要重新批准')
          : waiting && item.missing?.length
            ? t('等待能力 {0}', [item.missing.join('、')])
            : item.deferred ? t('按需加载') : '';
        return {
          id: item.id,
          name: item.name ?? item.id,
          description: item.description ?? '',
          active: item.active || !!item.deferred || waiting,
          needsReapproval: Boolean(item.needsReapproval),
          detail: [origin, devOverride && t('开发覆盖'), personal && t('个人设置'), status, info?.recoveryHint].filter(Boolean).join(' · '),
        };
      });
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
      needsReapproval: false,
      detail: '',
    }));
});

function originLabel(origin: string): string {
  if (origin === 'workspace') return t('工作区');
  if (origin === 'community') return t('社区模块');
  if (origin === 'factory') return t('出厂模块');
  return t('用户模块');
}

const sandboxModules = computed(() => {
  void kernelTick.value;
  const raw = kernelBridge.value?.inspect() as KernelInspection | undefined;
  if (!raw?.modules?.length) return [];
  return raw.modules
    .filter(
      (entry) =>
        entry.manifest.domain === 'sandboxed' &&
        entry.state !== 'disposed' &&
        (Boolean(entry.needsReapproval) || entry.manifest.origin !== 'factory'),
    )
    .map((entry) => {
      const needsReapproval = Boolean(entry.needsReapproval);
      const status = needsReapproval
        ? t('权限或内容已变更，需重新批准后运行')
        : entry.state === 'active'
          ? t('运行中')
          : entry.state === 'waiting' && entry.missing?.length
            ? t('等待能力 {0}', [entry.missing.join('、')])
            : t('已停止');
      return {
        id: entry.manifest.id,
        version: entry.manifest.version,
        needsReapproval,
        canUnload: Boolean(kernelBridge.value?.unload) && (entry.state === 'active' || entry.state === 'waiting'),
        canReapprove: Boolean(kernelBridge.value?.reapprove) && needsReapproval,
        detail: [originLabel(entry.manifest.origin), `v${entry.manifest.version}`, status]
          .filter(Boolean)
          .join(' · '),
      };
    });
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
    kernelTick.value++;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    busyId.value = '';
  }
}

async function reapproveModule(id: string) {
  if (busyId.value || !kernelBridge.value?.reapprove) return;
  busyId.value = id;
  errorMessage.value = '';
  try {
    const result = await kernelBridge.value.reapprove(id);
    if (!result.ok) {
      throw new Error(result.error);
    }
    kernelTick.value++;
    fallbackTick.value++;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    busyId.value = '';
  }
}

async function unloadSandboxModule(id: string) {
  if (busyId.value || !kernelBridge.value?.unload) return;
  busyId.value = id;
  errorMessage.value = '';
  try {
    await kernelBridge.value.unload(id);
    kernelTick.value++;
    fallbackTick.value++;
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
      <button v-if="controller?.composition" type="button" class="settings-action-btn"
        @click="controller.composition.open.value = true">{{ t('套件与档案') }}</button>
    </div>
    <p class="settings-lead">
      {{ t('停用模块前会检查并保存相关修改。依赖它的模块将在重新启用后自动恢复。') }}
    </p>
    <p v-if="errorMessage" class="settings-module-error" role="alert">
      {{ errorMessage }}
    </p>

    <section
      v-if="sandboxModules.length > 0"
      class="settings-section"
      :aria-label="t('沙箱与待批准模块')"
    >
      <div
        v-for="item in sandboxModules"
        :key="item.id"
        class="settings-row"
        :data-settings-key="`sandbox-module.${item.id}`"
      >
        <div class="settings-module-copy">
          <div class="settings-module-heading">
            <strong>{{ item.id }}</strong>
            <span v-if="item.needsReapproval" class="settings-module-badge">{{ t('需要重新批准') }}</span>
          </div>
          <p
            :id="`sandbox-module-info-${item.id}`"
            :data-autp-id="`settings-sandbox-module-info-${item.id}`"
            role="status"
            :aria-label="item.detail"
          >
            {{ item.detail }}
          </p>
        </div>
        <div class="settings-module-actions">
          <button
            v-if="item.canReapprove"
            type="button"
            class="settings-action-btn primary"
            :data-autp-id="`settings-module-reapprove-${item.id}`"
            :disabled="!!busyId"
            @click="reapproveModule(item.id)"
          >
            {{ t('重新批准') }}
          </button>
          <button
            v-if="item.canUnload"
            type="button"
            class="settings-action-btn"
            :data-autp-id="`settings-module-unload-${item.id}`"
            :disabled="!!busyId"
            @click="unloadSandboxModule(item.id)"
          >
            {{ t('停用') }}
          </button>
        </div>
      </div>
    </section>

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
          <p v-if="item.detail" :id="`module-info-${item.id}`" :data-autp-id="`settings-module-info-${item.id}`"
             role="status" :aria-label="item.detail">{{ item.detail }}</p>
        </div>
        <div class="settings-module-actions">
          <button
            v-if="item.needsReapproval && kernelBridge?.reapprove"
            type="button"
            class="settings-action-btn primary"
            :data-autp-id="`settings-module-reapprove-${item.id}`"
            :disabled="!!busyId"
            @click="reapproveModule(item.id)"
          >
            {{ t('重新批准') }}
          </button>
          <button
            type="button"
            class="settings-switch"
            :class="{ on: item.active }"
            role="switch"
            :aria-checked="item.active"
            :aria-describedby="item.detail ? `module-info-${item.id}` : undefined"
            :aria-label="t(item.active ? '停用{0}' : '启用{0}', [t(item.name)])"
            :data-autp-id="`settings-module-toggle-${item.id}`"
            :disabled="!!busyId || (item.active && controller?.composition?.context.baseModules?.includes(item.id))"
            @click="toggleModule(item.id, !item.active)"
          >
            <span />
          </button>
        </div>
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
.settings-module-badge {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--warning-bg, rgba(217, 119, 6, 0.14));
  color: var(--warning, #b45309);
  font-size: 11px;
  font-weight: 600;
}
.settings-module-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.settings-action-btn {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
  cursor: pointer;
}
.settings-action-btn.primary {
  background: var(--accent, #262626);
  border-color: var(--accent, #262626);
  color: var(--accent-contrast, #fff);
}
.settings-action-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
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
