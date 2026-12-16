<script setup lang="ts">
import { computed } from 'vue';
import { ShieldAlert, ShieldCheck } from 'lucide-vue-next';
import { summarizeUnifiedModuleManifest, type PluginManifest } from '@tano.page/protocol';
import type { PluginInstallScope } from '@tano.page/workbench/plugins/workspace-plugins';
import { t } from '@tano.page/workbench/i18n/i18n';
import {
  hasHighRiskPluginCapabilities,
  highRiskPluginPermissions,
  pluginPermissionLabel,
} from '@tano.page/workbench/plugins/catalog/plugin-permissions';
import { resolveWorkbenchCapabilityBridge } from '@tano.page/workbench/kernel-host/factory/capability-bridge';
import PluginDialog from './PluginDialog.vue';

const props = defineProps<{
  manifest: PluginManifest;
  scope?: PluginInstallScope;
  canAuthorizeAllWorkspaces?: boolean;
  busy?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [options?: { allWorkspaces?: boolean }];
}>();

const unifiedSummary = computed(() => summarizeUnifiedModuleManifest(props.manifest));
const highRiskSet = computed(() => new Set(highRiskPluginPermissions(props.manifest)));
const isHighRisk = computed(() => hasHighRiskPluginCapabilities(props.manifest) || unifiedSummary.value.isHighRisk);
const permissions = computed(() =>
  props.manifest.manifestVersion === 2 ? props.manifest.permissions : [],
);
const networkOrigins = computed(() => unifiedSummary.value.networkOrigins);
const nativeCommands = computed(() => unifiedSummary.value.nativeCommands);
const serviceDependencies = computed(() => {
  if (props.manifest.manifestVersion !== 2 || !props.manifest.usesServices?.length) return [];
  const bridge = resolveWorkbenchCapabilityBridge();
  return props.manifest.usesServices.map((dep) => {
    const trusted = bridge?.describeForApproval(dep.pluginId, dep.service);
    return {
      key: `${dep.pluginId}.${dep.service}`,
      optional: Boolean(dep.optional),
      trusted: Boolean(trusted),
      exposed: trusted ? trusted.exposed : true,
      label: trusted
        ? trusted.exposed
          ? `${trusted.capabilityName}：${trusted.approvalSummary}`
          : `${trusted.capabilityName}（未对沙箱开放）`
        : `${dep.pluginId}.${dep.service}`,
    };
  });
});
</script>

<template>
  <Teleport to="body">
    <PluginDialog :title="t('确认信任并授权插件')" :busy="busy" @close="emit('close')">
      <div class="trust-dialog">
        <p class="trust-lead">
          <strong>{{ manifest.name }}</strong>
          <span class="trust-version">v{{ manifest.version }}</span>
        </p>
        <p v-if="isHighRisk" class="trust-warning" role="status">
          <ShieldAlert :size="16" aria-hidden="true" />
          <span>{{ t('此插件声明了高风险能力，请确认来源可信后再授权运行。') }}</span>
        </p>
        <p v-else class="trust-note">
          {{ t('此插件来自外部导入或工作区同步，需经此设备确认后才会运行代码。') }}
        </p>

        <section class="trust-section">
          <h3>{{ t('运行权限') }}</h3>
          <ul class="trust-list">
            <li
              v-for="permission in permissions"
              :key="permission"
              :class="{ 'high-risk': highRiskSet.has(permission) }"
            >
              <ShieldAlert v-if="highRiskSet.has(permission)" :size="15" aria-hidden="true" />
              <ShieldCheck v-else :size="15" aria-hidden="true" />
              <span>{{ pluginPermissionLabel(permission) }}</span>
              <span v-if="highRiskSet.has(permission)" class="risk-tag">{{ t('高风险') }}</span>
            </li>
            <li v-if="!permissions.length">
              <ShieldCheck :size="15" aria-hidden="true" />
              <span>{{ t('仅显示插件界面') }}</span>
            </li>
          </ul>
        </section>

        <section v-if="networkOrigins.length" class="trust-section">
          <h3>{{ t('网络来源：') }}</h3>
          <div class="trust-chips">
            <span v-for="origin in networkOrigins" :key="origin">{{ origin }}</span>
          </div>
        </section>

        <section v-if="nativeCommands.length" class="trust-section">
          <h3>{{ t('本机能力：') }}</h3>
          <div class="trust-chips">
            <span v-for="command in nativeCommands" :key="command">{{ command }}</span>
          </div>
        </section>

        <section v-if="serviceDependencies.length" class="trust-section">
          <h3>{{ t('调用模块能力：') }}</h3>
          <ul class="trust-list">
            <li v-for="dep in serviceDependencies" :key="dep.key">
              <ShieldAlert v-if="dep.trusted && !dep.exposed" :size="15" aria-hidden="true" />
              <ShieldCheck v-else :size="15" aria-hidden="true" />
              <span>{{ dep.label }}{{ dep.optional ? t('（可选）') : '' }}</span>
            </li>
          </ul>
        </section>

        <p class="trust-hint">{{ t('授权绑定当前内容摘要；更新后需要重新授权。') }}</p>

        <div class="trust-actions">
          <button type="button" class="trust-btn secondary" :disabled="busy" @click="emit('close')">
            {{ t('暂不运行') }}
          </button>
          <button
            v-if="scope === 'user' && canAuthorizeAllWorkspaces"
            type="button"
            class="trust-btn secondary"
            :disabled="busy"
            @click="emit('confirm', { allWorkspaces: true })"
          >
            {{ t('在我的全部个人工作区授权此版本') }}
          </button>
          <button
            type="button"
            class="trust-btn primary"
            :disabled="busy"
            @click="emit('confirm')"
          >
            {{ t('信任并授权运行') }}
          </button>
        </div>
      </div>
    </PluginDialog>
  </Teleport>
</template>

<style scoped>
@layer components {
.trust-dialog { display: flex; flex-direction: column; gap: 14px; font-size: 13px; color: var(--text); }
.trust-lead { display: flex; align-items: baseline; gap: 8px; margin: 0; font-size: 15px; }
.trust-version { color: var(--muted); font-size: 12px; }
.trust-warning { display: flex; align-items: flex-start; gap: 8px; margin: 0; padding: 10px 12px; border-radius: 8px; background: color-mix(in srgb, var(--warn, #c47f17) 12%, transparent); color: var(--text); }
.trust-warning svg { flex-shrink: 0; margin-top: 2px; color: var(--warn, #c47f17); }
.trust-note, .trust-hint { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
.trust-section { display: flex; flex-direction: column; gap: 8px; }
.trust-section h3 { margin: 0; font-size: 12px; font-weight: 600; color: var(--muted); }
.trust-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.trust-list li { display: flex; align-items: center; gap: 8px; }
.trust-list li.high-risk { font-weight: 500; }
.trust-list li.high-risk svg { color: var(--warn, #c47f17); }
.risk-tag { padding: 1px 6px; border-radius: 999px; font-size: 11px; background: color-mix(in srgb, var(--warn, #c47f17) 16%, transparent); color: var(--warn, #9a620f); }
.trust-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.trust-chips span { padding: 2px 8px; border-radius: 6px; background: var(--surface); font-family: var(--font-mono, monospace); font-size: 12px; overflow-wrap: anywhere; }
.trust-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; margin-top: 4px; }
.trust-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 32px; padding: 6px 14px; border-radius: 6px; font-size: 12px; font-weight: 500; cursor: pointer; }
.trust-btn.secondary { background: var(--paper); color: var(--text-secondary); border: 1px solid var(--line); }
.trust-btn.secondary:hover:not(:disabled) { background: var(--surface); }
.trust-btn.primary { background: var(--accent, var(--text)); color: var(--accent-contrast, var(--paper)); border: 1px solid transparent; }
.trust-btn.primary:hover:not(:disabled) { opacity: 0.92; }
.trust-btn:disabled { opacity: 0.5; cursor: not-allowed; }
}
</style>
