<!-- SPDX-License-Identifier: Apache-2.0 -->
<script setup lang="ts">
import type { KernelInspection } from '@tano.page/kernel';
import { computed, getCurrentInstance, ref } from 'vue';
import { isFeatureEnabled } from '../../features';
import { t } from '../../i18n/i18n';
import {
  distroEntryDomain,
  listDistroBuiltinSandboxModules,
  listDistroCompanionModules,
  listDistroExperimentalModules,
  resolveDefaultDistroManifest,
  type DistroModuleEntry,
  listDistroTrustedModules,
  resolveDistroPlatform,
} from '../../kernel-host/factory/distro-manifest-schema';
import {
  isTrustedDistroModuleEnabled,
  resolveFactoryModulesController,
  writeTrustedModulePreference,
} from '../../kernel-host/factory/module-controller';
import { useWorkbenchContributions } from '../../shell/contributions/registry';
import FactorySandboxRows from '../modules/FactorySandboxRows.vue';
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
const runtime = computed(() => resolveWorkbenchRuntime(pinia));
const kernelBridge = computed(() => runtime.value?.kernel);
const pluginService = computed(() => pinia && useWorkbenchContributions(pinia).service('plugins'));
const fallbackTick = ref(0);
const kernelTick = ref(0);
const busyId = ref('');
const errorMessage = ref('');

const manifest = computed(() => controller.value?.getManifest?.() ?? resolveDefaultDistroManifest());
const env = computed(() => ({
  platform: resolveDistroPlatform(props.native, props.mobile),
  onlineWorkspace: runtime.value?.adapter?.mode === 'web',
  isFeatureEnabled: (feature: string) => isFeatureEnabled(feature as never),
}));
const companions = computed(() => {
  const grouped = new Map<string, DistroModuleEntry[]>();
  for (const entry of listDistroCompanionModules(manifest.value, undefined, env.value)) {
    if (!entry.hostModule) continue;
    const entries = grouped.get(entry.hostModule) ?? [];
    entries.push(entry);
    grouped.set(entry.hostModule, entries);
  }
  return grouped;
});
const builtin = computed(() => listDistroBuiltinSandboxModules(manifest.value, env.value));
const experimental = computed(() => listDistroExperimentalModules(manifest.value, env.value));
const inspected = computed(() => {
  void kernelTick.value;
  void controller.value?.version?.value;
  return (kernelBridge.value?.inspect() as KernelInspection | undefined)?.modules ?? [];
});
function factorySandboxState(entry: DistroModuleEntry) {
  if (entry.sandboxLoader?.format === 'plugin-v2') {
    const plugin = pluginService.value?.factoryPluginState?.(entry.id);
    return {
      enabled: Boolean(plugin?.enabled),
      canToggle: Boolean(plugin?.canToggle && pluginService.value?.setFactoryPluginEnabled),
      status: plugin === undefined ? t('不可用') : plugin.enabled ? t('已启用') : t('已停用'),
    };
  }
  const module = inspected.value.find(item => item.manifest.id === entry.id);
  const waiting = module?.state === 'waiting';
  const active = module?.state === 'active';
  return {
    enabled: active || waiting,
    canToggle: Boolean(kernelBridge.value?.enableFactorySeed && kernelBridge.value?.disableFactorySeed),
    status: active ? t('运行中') : waiting ? t('等待能力 {0}', [module.missing?.join('、') ?? '']) : t('已停止'),
  };
}
async function toggleFactorySandbox(entry: DistroModuleEntry, enabled: boolean) {
  if (busyId.value || !factorySandboxState(entry).canToggle) return;
  busyId.value = entry.id;
  errorMessage.value = '';
  try {
    if (entry.sandboxLoader?.format === 'plugin-v2') {
      await pluginService.value?.setFactoryPluginEnabled?.(entry.id, enabled);
    } else if (controller.value?.composition) {
      await controller.value.setEnabled(entry.id, enabled);
    } else if (enabled) {
      const result = await kernelBridge.value?.enableFactorySeed?.(entry.id);
      if (result && !result.ok) throw new Error(result.error);
    } else {
      await kernelBridge.value?.disableFactorySeed?.(entry.id);
    }
    kernelTick.value++;
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error);
  } finally {
    busyId.value = '';
  }
}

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
        const isBase = Boolean(controller.value?.composition?.context.baseModules?.includes(item.id));
        const badges = [
          isBase && t('基座'),
          devOverride && t('开发覆盖'),
          status,
        ].filter(Boolean) as string[];
        return {
          id: item.id,
          name: item.name ?? item.id,
          description: (item.description ?? '').replace(/（ADR\s+\d+[^）]*）|\(ADR\s+\d+[^)]*\)/g, '').trim(),
          active: item.active || !!item.deferred || waiting,
          isBase,
          needsReapproval: Boolean(item.needsReapproval),
          badges,
          detail: [origin, devOverride && t('开发覆盖'), personal && t('个人设置'), status, info?.recoveryHint].filter(Boolean).join(' · '),
        };
      });
  }
  return listDistroTrustedModules(manifest.value, env.value)
    .filter((entry) => distroEntryDomain(entry) === 'trusted')
    .map((entry) => ({
      id: entry.id,
      name: entry.name ?? entry.id,
      description: (entry.description ?? '').replace(/（ADR\s+\d+[^）]*）|\(ADR\s+\d+[^)]*\)/g, '').trim(),
      active: isTrustedDistroModuleEnabled(entry),
      isBase: false,
      needsReapproval: false,
      badges: [] as string[],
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
  return inspected.value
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
    </div>
    <p class="settings-lead">
      {{ t('停用模块前会检查并保存相关修改。依赖它的模块将在重新启用后自动恢复。') }}
    </p>
    <div v-if="controller?.composition" class="settings-composition-card">
      <div class="settings-composition-copy">
        <strong>{{ t('套件与档案') }}</strong>
        <p>{{ controller.composition.revision?.current.name || t('切换与管理档案') }}</p>
      </div>
      <button
        type="button"
        class="settings-action-btn"
        @click="controller.composition.open.value = true"
      >
        {{ t('选择套件与模块') }}
      </button>
    </div>
    <p v-if="errorMessage" class="settings-module-error" role="alert">
      {{ errorMessage }}
    </p>

    <section
      v-if="sandboxModules.length > 0"
      class="settings-section"
      :aria-label="t('沙箱与待批准模块')"
    >
      <div class="settings-section-heading">
        <h3>{{ t('沙箱与待批准模块') }}</h3>
        <span class="settings-modules-count">{{ sandboxModules.length }}</span>
      </div>
      <div class="settings-modules-list">
        <div
          v-for="item in sandboxModules"
          :key="item.id"
          class="settings-row settings-module-row"
          :data-settings-key="`sandbox-module.${item.id}`"
        >
          <div class="settings-module-copy">
            <div class="settings-module-heading">
              <strong>{{ item.id }}</strong>
              <span v-if="item.needsReapproval" class="settings-module-badge warn">{{ t('需要重新批准') }}</span>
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
      </div>
    </section>

    <section class="settings-section" :aria-label="t('出厂受信模块')">
      <div class="settings-section-heading">
        <h3>{{ t('内置模块') }}</h3>
        <span class="settings-modules-count">{{ modules.length }}</span>
      </div>
      <div class="settings-modules-list">
        <template v-for="item in modules" :key="item.id">
        <div
          class="settings-row settings-module-row"
          :data-settings-key="`module-toggle.${item.id}`"
        >
          <div class="settings-module-copy">
            <div class="settings-module-heading">
              <strong>{{ t(item.name) }}</strong>
              <span
                v-for="badge in item.badges"
                :key="badge"
                class="settings-module-badge"
                :class="{ warn: item.needsReapproval && badge === t('需要重新批准') }"
              >
                {{ badge }}
              </span>
            </div>
            <p v-if="item.description" class="settings-module-desc">{{ t(item.description) }}</p>
            <span
              v-if="item.detail"
              :id="`module-info-${item.id}`"
              :data-autp-id="`settings-module-info-${item.id}`"
              class="sr-only"
              role="status"
              :aria-label="item.detail"
            >{{ item.detail }}</span>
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
              :disabled="!!busyId || (item.active && item.isBase)"
              @click="toggleModule(item.id, !item.active)"
            >
              <span />
            </button>
          </div>
        </div>
        <details v-if="companions.has(item.id)" class="settings-module-disclosure">
          <summary>{{ t('子适配器（{0}）', [companions.get(item.id)!.length]) }}</summary>
          <FactorySandboxRows :entries="companions.get(item.id)!" :state="factorySandboxState"
            :busy="Boolean(busyId)" @toggle="toggleFactorySandbox" />
        </details>
        </template>
      </div>
    </section>

    <section v-if="builtin.length" class="settings-section">
      <div class="settings-section-heading"><h3>{{ t('内置预览与辅助能力') }}</h3></div>
      <FactorySandboxRows :entries="builtin" :state="factorySandboxState" :busy="Boolean(busyId)"
        @toggle="toggleFactorySandbox" />
    </section>
    <details v-if="experimental.length" class="settings-module-disclosure">
      <summary>{{ t('实验性与可改写种子') }}</summary>
      <FactorySandboxRows :entries="experimental" :state="factorySandboxState" :busy="Boolean(busyId)"
        @toggle="toggleFactorySandbox" />
    </details>
  </div>
</template>

<style scoped>
.settings-module-disclosure { padding: 8px 16px; }
.settings-module-disclosure > summary { cursor: pointer; color: var(--text-secondary); }

.settings-modules-page {
  display: flex;
  flex-direction: column;
}
.settings-composition-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  margin-bottom: 24px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: var(--surface);
}
.settings-composition-copy {
  min-width: 0;
}
.settings-composition-copy strong {
  display: block;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text);
}
.settings-composition-copy p {
  margin: 3px 0 0;
  font-size: 12.5px;
  color: var(--muted);
}
.settings-modules-count {
  font-size: 12px;
  font-weight: 500;
  color: var(--muted);
}
.settings-modules-list {
  display: flex;
  flex-direction: column;
}
.settings-module-row {
  min-height: 58px;
  padding: 13px 0;
  gap: 20px;
  border-bottom: 1px solid color-mix(in srgb, var(--line) 80%, transparent);
}
.settings-module-row:last-child {
  border-bottom: 0;
}
.settings-module-copy {
  min-width: 0;
  flex: 1;
}
.settings-module-heading {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.settings-module-desc {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 12.5px;
  line-height: 1.55;
}
.settings-module-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--line);
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
}
.settings-module-badge.warn {
  background: var(--warning-bg);
  border-color: var(--warning-border);
  color: var(--warning);
}
.settings-module-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.settings-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 12px;
  border-radius: 7px;
  border: 1px solid var(--control-border);
  background: var(--paper);
  color: var(--text);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease;
}
.settings-action-btn:hover:not(:disabled) {
  background: var(--hover);
  border-color: var(--muted);
}
.settings-action-btn.primary {
  background: var(--green-fill);
  border-color: var(--green-fill);
  color: var(--paper);
}
.settings-action-btn.primary:hover:not(:disabled) {
  background: var(--green-fill-hover);
  border-color: var(--green-fill-hover);
}
.settings-action-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.settings-module-error {
  margin: 0 0 16px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--danger-bg);
  color: var(--danger);
  font-size: 12.5px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
