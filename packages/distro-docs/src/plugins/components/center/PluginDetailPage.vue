<script setup lang="ts">
import './plugin-center.css';
import { computed, getCurrentInstance, inject, onScopeDispose, ref, watch } from 'vue';
import type { Pinia } from 'pinia';
import { Download, FileInput, Info, Keyboard, LoaderCircle, PanelsTopLeft, ShieldCheck, SquareTerminal, TriangleAlert } from 'lucide-vue-next';
import { checkPluginCompatibility, comparePluginVersions, type PluginInputRuleDefinition, type PluginMode } from '@tano.page/protocol';
import { inputRuleKey } from '@tano.page/editor/runtime';
import { resolveEditorInputRulesRegistry } from '@tano.page/workbench/plugins/input-rules/registry';
import { findDistroSandboxModule } from '@tano.page/workbench/kernel-host';
import { useWorkbenchRuntime } from '@tano.page/workbench/runtime';
import { isFeatureEnabled } from '@tano.page/workbench/features';
import { t } from '@tano.page/workbench/i18n';
import { vEnterStagger } from '@tano.page/workbench/shell-workbench';
import { workbenchPrefsKey } from '@tano.page/workbench/shell/workbench-context';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { PERSONAL_SPACE_ID } from '@tano.page/workspace/workspace/mounts';
import { useDistroPluginCatalog } from '../../catalog/distro-catalog';
import { pluginPermissionLabels as permissionLabels } from '@tano.page/workbench/plugins/permissions';
import { userScopeUnsupportedReason } from '@tano.page/workbench/plugins/user-plugins';
import { usePluginActions } from '../../use-plugin-actions';
import { buildMarketplaceItems, sameCatalogRelease } from '../../catalog/marketplace-items';
import CatalogReleaseDetails from '../../catalog/CatalogReleaseDetails.vue';
import PluginIcon from '../PluginIcon.vue';
import LoadingSkeleton from '@tano.page/workbench/components/LoadingSkeleton.vue';
import PluginMaintenance from './PluginMaintenance.vue';
import PluginSettingsForm from '../PluginSettingsForm.vue';
import PluginTrustDialog from '../PluginTrustDialog.vue';
const props = defineProps<{ pluginId: string; sourceId?: string; developerMode?: boolean }>();
const workbench = inject(workbenchPrefsKey, null);
const isDeveloperMode = computed(() => props.developerMode ?? Boolean(workbench?.developerMode));
const useRegistrySettings = computed(() => isFeatureEnabled('settingsRegistry'));
function openPluginSettingsInPanel() {
  if (!detail.value) return;
  store.pluginSettingsRequest = {
    key: `plugin.${detail.value.id}`,
    sequence: (store.pluginSettingsRequest?.sequence ?? 0) + 1,
  };
}
const store = useWorkspaceStore();
const isUnifiedSpace = computed(() => store.workspace?.id === PERSONAL_SPACE_ID);
const runtime = useWorkbenchRuntime();
const { manifest: distro, bundled } = useDistroPluginCatalog();
const seedTick = ref(0);
const seedBusy = ref(false);
const activePinia =
  (getCurrentInstance()?.appContext.config.globalProperties.$pinia as Pinia | undefined) ?? null;
const kernelSandboxEntry = computed(() => {
  if (props.sourceId) return undefined;
  const entry = findDistroSandboxModule(props.pluginId, distro.value);
  return entry?.sandboxLoader?.format === 'kernel-sandbox' ? entry : undefined;
});
const kernelSandboxActive = computed(() => {
  void seedTick.value;
  if (!kernelSandboxEntry.value) return false;
  if (runtime.kernel?.inspect) {
    const inspected = runtime.kernel.inspect() as {
      modules?: Array<{ manifest?: { id?: string }; state?: string }>;
    };
    return Boolean(
      inspected.modules?.some(
        (m) => m.manifest?.id === kernelSandboxEntry.value!.id && m.state === 'active',
      ),
    );
  }
  return Boolean(inputRuleRegistry.value?.getProvider(kernelSandboxEntry.value.id));
});
async function toggleKernelSandbox() {
  const entry = kernelSandboxEntry.value;
  if (!entry || !runtime.kernel?.enableFactorySeed || !runtime.kernel?.disableFactorySeed || seedBusy.value) return;
  seedBusy.value = true;
  error.value = '';
  status.value = '';
  try {
    if (kernelSandboxActive.value) {
      await runtime.kernel.disableFactorySeed(entry.id);
      status.value = t('{0}已停用', [detail.value?.name ?? entry.id]);
    } else {
      const result = await runtime.kernel.enableFactorySeed(entry.id);
      if (!result.ok) throw new Error(result.error);
      status.value = t('{0}已启用', [detail.value?.name ?? entry.id]);
    }
    seedTick.value++;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    seedBusy.value = false;
  }
}
const remoteSource = computed(() =>
  props.sourceId ? store.catalogSources.find(entry => entry.id === props.sourceId && entry.enabled) : undefined,
);
const remoteSourceResult = computed(() =>
  props.sourceId ? store.loadedPluginCatalogs.find(entry => entry.source.id === props.sourceId) : undefined,
);
const marketEntry = computed(() => {
  if (!props.sourceId) return undefined;
  const source = remoteSourceResult.value;
  return source && buildMarketplaceItems([], [source], store.installedPlugins, store.pluginHostEnvironment)
    .find(item => item.manifest.id === props.pluginId);
});
const versionDigest = ref('');
const installScope = ref<'workspace' | 'user'>('workspace');
const remotePending = ref(false);
const remoteCatalogLoading = ref(false);
let remoteOperation = new AbortController();
let remoteLoadOperation = new AbortController();
const chosenRelease = computed(() => {
  const remote = marketEntry.value?.remote;
  return remote?.versions.find(release => release.integrity === versionDigest.value) ?? remote?.release;
});
watch([() => props.pluginId, () => props.sourceId, () => store.workspace?.id], () => {
  remoteOperation.abort();
  remoteOperation = new AbortController();
  remotePending.value = false;
  versionDigest.value = '';
  installScope.value = store.workspace?.id === PERSONAL_SPACE_ID ? 'user' : 'workspace';
}, { immediate: true });
watch([() => props.sourceId, remoteSource, remoteSourceResult], ([sourceId, source, result]) => {
  if (!sourceId || !source || result) {
    remoteLoadOperation.abort();
    remoteLoadOperation = new AbortController();
    remoteCatalogLoading.value = false;
    return;
  }
  if (remoteCatalogLoading.value) return;
  remoteLoadOperation.abort();
  remoteLoadOperation = new AbortController();
  const signal = remoteLoadOperation.signal;
  remoteCatalogLoading.value = true;
  void store.loadPluginCatalogSource(sourceId, signal)
    .catch(() => {})
    .finally(() => {
      if (!signal.aborted) remoteCatalogLoading.value = false;
    });
}, { immediate: true });
onScopeDispose(() => {
  remoteOperation.abort();
  remoteLoadOperation.abort();
});

const detail = computed(() => {
  if (props.sourceId) return chosenRelease.value?.manifest;
  const installed = store.installedPlugins.find((item) => item.manifest.id === props.pluginId)?.manifest;
  if (installed) return installed;
  const fromCatalog = bundled.value.find((item) => item.manifest.id === props.pluginId)?.manifest ??
    findDistroSandboxModule(props.pluginId, distro.value)?.sandboxLoader?.pluginManifest;
  if (fromCatalog) return fromCatalog;
  const seed = kernelSandboxEntry.value;
  if (!seed) return undefined;
  return {
    manifestVersion: 1 as const,
    id: seed.id,
    name: seed.name ?? seed.id,
    version: seed.version ?? distro.value.version,
    description: seed.description ?? '',
    objectTypes: [],
    relationTypes: [],
  };
});
const {
  error,
  status,
  busy,
  pendingTrustId,
  selectedInstallation,
  policyMode,
  settingsText,
  sourceUrl,
  pathScopesText,
  change,
  authorize,
  savePolicy,
  saveUserSettings,
  installFromCatalog,
} = usePluginActions(detail, () => bundled.value);
const trustDialogOpen = ref(false);
const exactReleaseInstalled = computed(() =>
  !!chosenRelease.value && sameCatalogRelease(selectedInstallation.value, chosenRelease.value),
);
const showInstalledReleaseState = computed(() => !props.sourceId || exactReleaseInstalled.value);
const remoteAction = computed(() => {
  const installed = selectedInstallation.value;
  const release = chosenRelease.value;
  if (!installed || !release) return t('安装所选版本');
  const order = comparePluginVersions(release.manifest.version, installed.manifest.version);
  return order > 0 ? t('升级到所选版本') : order < 0 ? t('降级到所选版本') : t('安装所选版本');
});
async function approveRelease() {
  const release = chosenRelease.value;
  const workspace = store.workspace?.id;
  if (!release || release.status !== 'published' || !workspace || !exactReleaseInstalled.value ||
    !needsDeviceAuthorization.value || remotePending.value) return;
  const signal = remoteOperation.signal;
  remotePending.value = true;
  error.value = '';
  try {
    await store.approveCatalogInstallation(release.manifest.id, release.integrity, workspace, signal);
  } catch (cause) {
    if (!signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!signal.aborted) remotePending.value = false;
  }
}
async function installRemote() {
  const release = chosenRelease.value;
  const sourceId = props.sourceId;
  const workspace = store.workspace?.id;
  if (!release || !sourceId || !workspace || remotePending.value || exactReleaseInstalled.value ||
    release.status !== 'published' || !compatibility.value.compatible ||
    (installScope.value === 'workspace' ? !store.canManagePlugins : !!userScopeBlocked.value)) return;
  const signal = remoteOperation.signal;
  remotePending.value = true;
  error.value = '';
  status.value = '';
  try {
    await store.installFromCatalogSource(sourceId, release, workspace, signal, installScope.value);
    if (signal.aborted) return;
    status.value = t('已安装 {0}。', [release.manifest.version]);
    if (release.manifest.manifestVersion === 2 && exactReleaseInstalled.value && needsDeviceAuthorization.value) {
      await store.approveCatalogInstallation(release.manifest.id, release.integrity, workspace, signal);
    }
  } catch (cause) {
    if (!signal.aborted) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (!signal.aborted) remotePending.value = false;
  }
}
const needsDeviceAuthorization = computed(
  () =>
    Boolean(
      selectedInstallation.value &&
        !selectedInstallation.value.system &&
        !selectedInstallation.value.factory &&
        detail.value?.manifestVersion === 2 &&
        !selectedInstallation.value.authorized &&
        selectedInstallation.value.rule?.integrity,
    ),
);
watch(pendingTrustId, (id) => {
  if (id && id === detail.value?.id) trustDialogOpen.value = true;
});
async function confirmTrust(options?: { allWorkspaces?: boolean }) {
  await authorize(true, options);
  trustDialogOpen.value = false;
  pendingTrustId.value = '';
}
function closeTrustDialog() {
  trustDialogOpen.value = false;
  if (pendingTrustId.value === detail.value?.id) pendingTrustId.value = '';
}
const userScopeBlocked = computed(() => (detail.value ? userScopeUnsupportedReason(detail.value) : undefined));
const compatibility = computed(() =>
  detail.value ? checkPluginCompatibility(detail.value, store.pluginHostEnvironment) : { compatible: true },
);
const settingsSchema = computed(() =>
  detail.value?.manifestVersion === 2 ? detail.value.settingsSchema : undefined,
);
const detailViews = computed(() =>
  detail.value?.manifestVersion === 2
    ? detail.value.views.map((view) => ({
        ...view,
        pluginId: props.pluginId,
        key: `plugin:${props.pluginId}:${view.id}`,
      }))
    : [],
);
const commands = computed(() => (detail.value?.manifestVersion === 2 ? detail.value.commands : []));
const fileHandlers = computed(() => (detail.value?.manifestVersion === 2 ? (detail.value.fileHandlers ?? []) : []));
const inputRuleRegistry = computed(() => resolveEditorInputRulesRegistry(activePinia));
const inputRules = computed<readonly PluginInputRuleDefinition[]>(() => {
  const registered = inputRuleRegistry.value?.getProvider(props.pluginId)?.rules;
  if (registered?.length) return registered;
  return detail.value?.manifestVersion === 2 ? (detail.value.inputRules ?? []) : [];
});
const inputRuleConflicts = computed(() =>
  inputRuleRegistry.value ? inputRuleRegistry.value.getConflictsForModule(props.pluginId) : [],
);
const conflictByRuleId = computed(() => {
  const resolved = inputRuleRegistry.value?.resolveRules();
  const map = new Map<string, string>();
  if (!resolved) return map;
  for (const rule of inputRules.value) {
    const conflict = resolved.conflictByRuleKey.get(inputRuleKey(props.pluginId, rule.id));
    if (conflict) map.set(rule.id, conflict.reason);
  }
  return map;
});
const inputRuleScopeLabels: Record<PluginInputRuleDefinition['scope'], string> = {
  anywhere: '任意位置',
  lineStart: '行首',
  emptyBlock: '空行',
};
const tabKeys = { details: '详细信息', features: '功能', permissions: '权限', settings: '设置' };
const tabs = computed(() => [
  '详细信息',
  ...(detailViews.value.length || commands.value.length || fileHandlers.value.length || inputRules.value.length ? ['功能'] : []),
  ...(detail.value?.manifestVersion === 2 ? ['权限'] : []),
  ...(selectedInstallation.value && !selectedInstallation.value.system && (!props.sourceId || exactReleaseInstalled.value) ? ['设置'] : []),
]);
const active = ref('详细信息');
watch(tabs, (values) => {
  if (!values.includes(active.value)) active.value = values[0];
});
const catalogEntry = computed(() => bundled.value.find((item) => item.manifest.id === props.pluginId));
const installKind = computed(() => {
  const item = selectedInstallation.value;
  if (!item) return kernelSandboxEntry.value ? t('内置模块') : '';
  if (item.system) return t('系统插件');
  if (item.factory) return t('内置插件');
  return item.scope === 'user' ? t('全局插件') : t('工作区插件');
});
const hasDetailSections = computed(
  () => Boolean(detail.value?.appearance) || Boolean(detail.value?.objectTypes.length) || Boolean(detail.value?.relationTypes.length),
);
const modeLabels: Record<PluginMode, string> = {
  get required() {
    return t('必需');
  },
  get recommended() {
    return t('推荐');
  },
  get optional() {
    return t('允许自行启用');
  },
  get disabled() {
    return t('禁止');
  },
};
</script>
<template>
  <article
    v-if="detail"
    v-enter-stagger="{ items: '.pd-hero, .pd-notice, .pd-tabs, .pd-body', key: detail.id }"
    class="plugin-detail-page"
  >
    <div class="pd-shell">
      <p v-if="error || store.pluginError" class="pd-notice pd-error" role="alert">
        <TriangleAlert :size="15" aria-hidden="true" /><span>{{ error || store.pluginError }}</span>
      </p>
      <p v-if="status" class="pd-notice" role="status">{{ status }}</p>

      <header class="pd-hero">
        <PluginIcon
          :id="detail.id"
          :src="marketEntry?.icon"
          :dark-src="marketEntry?.iconDark"
          :background="marketEntry?.iconBackground ?? detail.iconBackground"
          :size="88"
        />
        <div class="pd-hero-copy">
          <h1>{{ detail.name }}</h1>
          <p v-if="detail.description" class="pd-summary">{{ detail.description }}</p>
          <div class="pd-meta">
            <span>v{{ detail.version }}</span>
            <span v-if="marketEntry?.remote">{{ marketEntry.remote.source.kind === 'official' ? t(marketEntry.remote.source.label) : marketEntry.remote.source.label }}</span>
            <span v-else-if="installKind">{{ installKind }}</span>
            <span v-else-if="catalogEntry">{{ t(catalogEntry.category.label) }}</span>
            <span v-if="showInstalledReleaseState && selectedInstallation" class="pd-state" :class="{ enabled: selectedInstallation.enabled }"
              ><i aria-hidden="true" />{{ selectedInstallation.enabled ? t('已启用') : t('已停用') }}</span
            >
            <span v-else-if="kernelSandboxEntry" class="pd-state" :class="{ enabled: kernelSandboxActive }"
              ><i aria-hidden="true" />{{ kernelSandboxActive ? t('已启用') : t('已停用') }}</span
            >
            <span v-if="showInstalledReleaseState && needsDeviceAuthorization" class="pd-state pd-state-warn"
              ><i aria-hidden="true" />{{ t('待信任授权') }}</span
            >
          </div>
          <div class="detail-footer pd-actions">
            <template v-if="sourceId && chosenRelease">
              <label>{{ t('选择版本') }}
                <select :value="chosenRelease.integrity" :aria-label="t('目录插件版本')" :disabled="remotePending"
                  @change="versionDigest = ($event.target as HTMLSelectElement).value">
                  <option v-for="version in marketEntry?.remote?.versions" :key="version.integrity" :value="version.integrity">
                    {{ version.manifest.version }}{{ version.status === 'withdrawn' ? t('（已撤回）') : version === marketEntry?.remote?.recommended ? t('（推荐）') : '' }}
                  </option>
                </select>
              </label>
              <label>{{ t('安装范围') }}
                <select v-model="installScope" :aria-label="t('目录插件安装范围')" :disabled="remotePending">
                  <option value="workspace">{{ t('当前工作区（随工作区同步）') }}</option>
                  <option value="user" :disabled="!!userScopeBlocked">{{ t('全局插件（跨工作区生效）') }}</option>
                </select>
              </label>
              <button v-if="chosenRelease.status === 'published' && exactReleaseInstalled && needsDeviceAuthorization" type="button" class="pc-button pc-primary"
                :disabled="remotePending" @click="approveRelease">{{ t('信任并授权运行') }}</button>
              <button v-else type="button" class="pc-button pc-primary"
                :disabled="remotePending || exactReleaseInstalled || !compatibility.compatible || chosenRelease.status !== 'published' ||
                  (installScope === 'workspace' ? !store.canManagePlugins : !!userScopeBlocked)"
                @click="installRemote">{{ remotePending ? t('正在校验并安装…') : chosenRelease.status === 'withdrawn' ? t('已撤回') : exactReleaseInstalled ? t('已安装此版本') : remoteAction }}</button>
            </template>
            <template v-else-if="selectedInstallation"
              ><button
                v-if="needsDeviceAuthorization"
                class="pc-button pc-primary"
                :disabled="busy"
                @click="trustDialogOpen = true"
              >
                <ShieldCheck :size="15" aria-hidden="true" />{{ t('信任并授权运行') }}</button
              ><button
                class="pc-button pc-secondary"
                :disabled="
                  busy ||
                  selectedInstallation.rule?.mode === 'required' ||
                  selectedInstallation.rule?.mode === 'disabled'
                "
                @click="change({ id: detail.id, enabled: !selectedInstallation.enabled })"
              >
                {{ selectedInstallation.enabled ? t('停用插件') : t('启用插件') }}</button
              ><button
                v-if="!selectedInstallation.system && !selectedInstallation.factory"
                class="pc-button pc-text uninstall"
                :disabled="busy || (selectedInstallation.scope !== 'user' && !store.canManagePlugins)"
                @click="change({ uninstall: detail.id })"
              >
                {{ t('卸载插件') }}
              </button></template
            ><template v-else-if="kernelSandboxEntry">
              <button
                class="pc-button pc-secondary"
                :disabled="seedBusy || !runtime.kernel?.enableFactorySeed || !runtime.kernel?.disableFactorySeed"
                @click="toggleKernelSandbox"
              >
                {{ kernelSandboxActive ? t('停用模块') : t('启用模块') }}
              </button>
            </template><template v-else>
              <button
                class="pc-button pc-primary"
                :disabled="busy || (!catalogEntry?.factorySandboxed && !isUnifiedSpace && !store.canManagePlugins)"
                @click="installFromCatalog(detail, isUnifiedSpace && !userScopeBlocked ? 'user' : 'workspace')"
              >
                <Download v-if="!busy" :size="15" /><LoaderCircle v-else class="pc-spin" :size="15" />{{
                  busy ? t('正在安装…') : t('安装插件')
                }}
              </button>
              <button
                v-if="!catalogEntry?.factorySandboxed && !userScopeBlocked && !isUnifiedSpace"
                class="pc-button pc-secondary"
                :disabled="busy"
                @click="installFromCatalog(detail, 'user')"
              >
                {{ t('安装为全局插件') }}
              </button>
            </template>
          </div>
        </div>
      </header>

      <CatalogReleaseDetails v-if="marketEntry?.remote && chosenRelease && active === tabKeys.details"
        :release="chosenRelease" :publisher="marketEntry.remote.publisher" :installed="selectedInstallation"
        :workspace="store.workspace?.name" />
      <p v-if="sourceId && userScopeBlocked && installScope === 'user'" class="pd-notice" role="status">{{ userScopeBlocked }}</p>
      <p v-if="sourceId && installScope === 'workspace' && !store.canManagePlugins" class="pd-notice" role="status">{{ t('需要工作区管理员安装或更新插件。') }}</p>
      <p v-if="!compatibility.compatible" role="alert" class="pd-notice pd-warning">
        <TriangleAlert :size="15" aria-hidden="true" /><span>{{ compatibility.reason }}</span>
      </p>
      <p
        v-for="conflict in inputRuleConflicts"
        :key="`input-conflict-${conflict.input}`"
        role="alert"
        class="pd-notice pd-warning"
        data-input-rule-conflict
      >
        <TriangleAlert :size="15" aria-hidden="true" /><span>{{ conflict.reason }}</span>
      </p>
      <p v-if="selectedInstallation?.shadowedUserPlugin" role="status" class="pd-notice">
        <Info :size="15" aria-hidden="true" /><span>{{
          t('当前工作区已锁定此插件版本，正在优先使用工作区版本；切换到其他工作区后恢复你的全局版本。')
        }}</span>
      </p>

      <nav class="center-nav pd-tabs" :aria-label="t('插件详情')">
        <button
          v-for="tab in tabs"
          :key="tab"
          type="button"
          :class="{ active: active === tab }"
          :aria-pressed="active === tab"
          @click="active = tab"
        >
          {{ t(tab) }}
        </button>
      </nav>

      <div class="pd-body">
        <div class="pd-main">
          <section v-if="active === tabKeys.details">
            <!-- The hero already shows the description; repeat a fallback only when it is missing. -->
            <p v-if="!detail.description" class="pd-description">
              {{ t('为当前工作区添加自定义对象与关系。') }}
            </p>
            <section v-if="detail.appearance" class="pd-section">
              <h2>{{ t('主题与图标') }}</h2>
              <ul class="pd-list">
                <li v-for="color in detail.appearance.colors" :key="`color-${color.id}`">
                  <span class="pd-label">{{ t('配色主题') }}</span><strong>{{ color.label }}</strong>
                </li>
                <li v-for="icons in detail.appearance.icons" :key="`icons-${icons.id}`">
                  <span class="pd-label">{{ t('文件与目录图标') }}</span><strong>{{ icons.label }}</strong>
                </li>
                <li
                  v-for="iconRef in (detail.appearance.iconRefs ?? []).filter((ref) => !detail?.appearance?.icons?.some((item) => item.id === ref.id))"
                  :key="`ref-${iconRef.id}`"
                >
                  <span class="pd-label">{{ t('文件与目录图标') }}</span><strong>{{ iconRef.label }}</strong>
                </li>
                <li v-for="layout in detail.appearance.layouts" :key="`layout-${layout.id}`">
                  <span class="pd-label">{{ t('布局风格') }}</span><strong>{{ layout.label }}</strong>
                </li>
                <li v-for="shape in detail.appearance.shapes" :key="`shape-${shape.id}`">
                  <span class="pd-label">{{ t('形态与密度') }}</span><strong>{{ shape.label }}</strong>
                </li>
                <li v-for="preset in detail.appearance.presets" :key="`preset-${preset.id}`">
                  <span class="pd-label">{{ t('主题预设') }}</span><strong>{{ preset.label }}</strong>
                </li>
              </ul>
              <p class="pd-hint">
                {{ t('安装后在设置 → 外观应用预设，或分别选择配色、图标、布局和形态。未指定的项保持当前。') }}
              </p>
            </section>
            <section v-if="detail.objectTypes.length" class="pd-section">
              <h2>{{ t('扩展对象') }} <span class="pd-count">{{ detail.objectTypes.length }}</span></h2>
              <ul class="pd-list">
                <li v-for="type in detail.objectTypes" :key="type.type">
                  <strong>{{ type.label }}</strong>
                  <span class="pd-muted">{{ type.fields?.map((field) => field.label).join('、') || t('无额外字段') }}</span>
                </li>
              </ul>
            </section>
            <section v-if="detail.relationTypes.length" class="pd-section">
              <h2>{{ t('连接关系') }} <span class="pd-count">{{ detail.relationTypes.length }}</span></h2>
              <div class="pd-chips">
                <span v-for="relation in detail.relationTypes" :key="relation.type">{{ relation.label }}</span>
              </div>
            </section>
            <p v-if="!hasDetailSections" class="pd-empty">
              {{ t('此插件没有新增对象类型。') }}
            </p>
          </section>

          <section v-if="active === tabKeys.features">
            <section v-if="detailViews.length" class="pd-section">
              <h2>{{ t('视图') }} <span class="pd-count">{{ detailViews.length }}</span></h2>
              <ul class="pd-list">
                <li v-for="view in detailViews" :key="view.key">
                  <PanelsTopLeft :size="15" class="pd-row-icon" aria-hidden="true" />
                  <strong>{{ view.label }}</strong>
                  <button
                    type="button"
                    class="pc-button pc-secondary pd-row-action"
                    :disabled="!store.pluginViews.some((item) => item.key === view.key)"
                    @click="store.openPluginView(view.pluginId, view.id)"
                  >
                    {{ t('打开') }}
                  </button>
                </li>
              </ul>
            </section>
            <section v-if="commands.length" class="pd-section">
              <h2>{{ t('命令') }} <span class="pd-count">{{ commands.length }}</span></h2>
              <ul class="pd-list">
                <li v-for="command in commands" :key="command.id">
                  <SquareTerminal :size="15" class="pd-row-icon" aria-hidden="true" />
                  <strong>{{ command.label }}</strong>
                  <kbd v-if="command.shortcut" class="pd-kbd">{{ command.shortcut }}</kbd>
                </li>
              </ul>
            </section>
            <section v-if="fileHandlers.length" class="pd-section">
              <h2>{{ t('文件打开器') }} <span class="pd-count">{{ fileHandlers.length }}</span></h2>
              <ul class="pd-list">
                <li v-for="(handler, index) in fileHandlers" :key="index">
                  <FileInput :size="15" class="pd-row-icon" aria-hidden="true" />
                  <span class="pd-chips">
                    <span v-for="extension in handler.extensions" :key="extension">{{ extension }}</span>
                  </span>
                  <span class="pd-muted pd-row-end">{{ handler.mode === 'editor' ? t('编辑') : t('预览') }}</span>
                </li>
              </ul>
            </section>
            <section v-if="inputRules.length" class="pd-section" data-input-rules-section>
              <h2>{{ t('输入规则') }} <span class="pd-count">{{ inputRules.length }}</span></h2>
              <ul class="pd-list">
                <li v-for="rule in inputRules" :key="rule.id" :data-input-rule-id="rule.id">
                  <Keyboard :size="15" class="pd-row-icon" aria-hidden="true" />
                  <strong>{{ rule.label }}</strong>
                  <kbd class="pd-kbd">{{ rule.displayInput ?? rule.input }} → {{ rule.displayOutput ?? rule.output }}</kbd>
                  <span class="pd-muted">{{ t(inputRuleScopeLabels[rule.scope]) }}</span>
                  <span
                    v-if="conflictByRuleId.get(rule.id)"
                    class="pd-state pd-state-warn"
                    role="alert"
                    :title="conflictByRuleId.get(rule.id)"
                  >
                    {{ conflictByRuleId.get(rule.id) }}
                  </span>
                </li>
              </ul>
            </section>
          </section>

          <section v-if="active === tabKeys.permissions">
            <section v-if="detail.manifestVersion === 2" class="pd-section">
              <h2>{{ t('运行权限') }}</h2>
              <ul class="pd-list">
                <li v-for="permission in detail.permissions" :key="permission">
                  <ShieldCheck :size="15" class="pd-row-icon" aria-hidden="true" />
                  <span>{{ permissionLabels[permission] }}</span>
                </li>
                <li v-if="!detail.permissions.length">
                  <ShieldCheck :size="15" class="pd-row-icon" aria-hidden="true" />
                  <span>{{ t('仅显示插件界面') }}</span>
                </li>
                <li v-if="detail.networkOrigins.length">
                  <span class="pd-label">{{ t('网络来源：') }}</span>
                  <span class="pd-chips"><span v-for="origin in detail.networkOrigins" :key="origin">{{ origin }}</span></span>
                </li>
                <li v-if="detail.nativeCommands.length">
                  <span class="pd-label">{{ t('本机能力：') }}</span>
                  <span class="pd-chips"><span v-for="command in detail.nativeCommands" :key="command">{{ command }}</span></span>
                </li>
              </ul>
              <p class="pd-hint">
                {{
                  selectedInstallation?.system
                    ? t('随应用提供，默认启用，无需单独授权；版本随应用更新。')
                    : selectedInstallation?.factory
                      ? t('随应用提供，无需单独授权；版本随应用更新。')
                      : t('授权绑定当前内容摘要；更新后需要重新授权。')
                }}
              </p>
              <div
                v-if="!sourceId && selectedInstallation && !selectedInstallation.system && !selectedInstallation.factory"
                class="pd-inline-actions"
              >
                <button class="pc-button pc-secondary" @click="authorize(!selectedInstallation.authorized)">
                  {{ selectedInstallation.authorized ? t('撤销此设备授权') : t('授权此版本运行') }}
                </button>
                <button
                  v-if="
                    selectedInstallation.scope === 'user' &&
                    !selectedInstallation.globallyAuthorized &&
                    store.canManagePlugins
                  "
                  class="pc-button pc-secondary"
                  @click="authorize(true, { allWorkspaces: true })"
                >
                  {{ t('在我的全部个人工作区授权此版本') }}
                </button>
              </div>
              <p v-if="showInstalledReleaseState && selectedInstallation?.globallyAuthorized" class="pd-hint">
                {{ t('此精确版本已授权在你可管理的个人工作区自动运行；非管理员的团队工作区仍需单独授权。') }}
              </p>
              <p
                v-if="selectedInstallation?.scope === 'user' && selectedInstallation.personalCodePolicy === 'block'"
                role="alert"
                class="pd-notice pd-warning"
              >
                <TriangleAlert :size="15" aria-hidden="true" /><span>{{ t('当前工作区管理员策略禁止个人代码插件运行。') }}</span>
              </p>
              <p
                v-else-if="selectedInstallation?.scope === 'user' && selectedInstallation.personalCodePolicy === 'read-only'"
                role="status"
                class="pd-notice"
              >
                <Info :size="15" aria-hidden="true" /><span>{{ t('当前工作区管理员策略仅允许个人代码插件只读访问，所有写入操作将被拦截。') }}</span>
              </p>
            </section>
          </section>

          <section v-if="active === tabKeys.settings">
            <section v-if="selectedInstallation?.scope === 'user'" class="pd-section plugin-policy">
              <h2>{{ t('全局插件设置') }}</h2>
              <p class="pd-hint">{{ t('此插件为全局安装，跨工作区生效；设置保存在当前设备的应用数据中，不写入工作区文件。') }}</p>
              <div v-if="useRegistrySettings && settingsSchema?.length" class="pd-settings-redirect">
                <p class="pd-hint">{{ t('此插件的设置项已统一收纳到「设置 › 功能模块」中，可在设置中搜索并管理。') }}</p>
                <button type="button" class="pc-button" @click="openPluginSettingsInPanel">
                  {{ t('在设置中打开') }}
                </button>
              </div>
              <PluginSettingsForm v-else-if="settingsSchema?.length" v-model="settingsText" :schema="settingsSchema" :disabled="busy" :developer-mode="isDeveloperMode" />
              <label v-else
                >{{ t('个人设置')
                }}<textarea
                  v-model="settingsText"
                  :aria-label="t('插件个人设置')"
                  rows="4"
                  spellcheck="false"
                />
              </label>
              <label v-if="detail.manifestVersion === 2"
                >{{ t('限制可访问目录（可选，每行一个目录前缀）')
                }}<textarea
                  v-model="pathScopesText"
                  :aria-label="t('插件目录权限范围')"
                  :placeholder="t('例如：日报/')"
                  rows="2"
                  spellcheck="false"
                />
              </label>
              <div class="pd-inline-actions">
                <button class="pc-button pc-primary" :disabled="busy" @click="saveUserSettings">
                  {{ t('保存全局设置') }}
                </button>
              </div>
            </section>
            <section
              v-else-if="selectedInstallation?.rule && !selectedInstallation.system && store.canManagePlugins"
              class="pd-section plugin-policy"
            >
              <h2>{{ t('工作区规则') }}</h2>
              <p class="pd-hint">
                {{
                  t(
                    '保存后影响此工作区的所有成员。必需仍需成员各自授权代码；禁止会在成员同步后停止运行，共享设置变更会重新启动已授权实例。',
                  )
                }}
              </p>
              <label
                >{{ t('启用方式')
                }}<select v-model="policyMode" :aria-label="t('插件工作区规则')">
                  <option value="required">{{ t('必需') }}</option>
                  <option value="recommended">{{ t('推荐') }}</option>
                  <option value="optional">{{ t('允许自行启用') }}</option>
                  <option value="disabled">{{ t('禁止') }}</option>
                </select></label
              >
              <div v-if="useRegistrySettings && settingsSchema?.length" class="pd-settings-redirect">
                <p class="pd-hint">{{ t('此插件的设置项已统一收纳到「设置 › 功能模块」中，可在设置中搜索并管理。') }}</p>
                <button type="button" class="pc-button" @click="openPluginSettingsInPanel">
                  {{ t('在设置中打开') }}
                </button>
              </div>
              <PluginSettingsForm v-else-if="settingsSchema?.length" v-model="settingsText" :schema="settingsSchema" :disabled="busy" :developer-mode="isDeveloperMode" />
              <label v-else
                >{{ t('共享设置')
                }}<textarea
                  v-model="settingsText"
                  :aria-label="t('插件共享设置')"
                  rows="4"
                  spellcheck="false"
                />
              </label>
              <label v-if="detail.manifestVersion === 2"
                >{{ t('限制可访问目录（可选，每行一个目录前缀）')
                }}<textarea
                  v-model="pathScopesText"
                  :aria-label="t('插件目录权限范围')"
                  :placeholder="t('例如：日报/')"
                  rows="2"
                  spellcheck="false"
                />
              </label>
              <label v-if="detail.manifestVersion === 2 && isDeveloperMode"
                >{{ t('插件包 HTTPS 地址（可选）')
                }}<input v-model="sourceUrl" :aria-label="t('插件包下载地址')" type="url"
              /></label>
              <div class="pd-inline-actions">
                <button class="pc-button pc-primary" :disabled="busy" @click="savePolicy">
                  {{ t('保存工作区规则') }}
                </button>
              </div>
            </section>
            <p v-else-if="selectedInstallation?.rule && !selectedInstallation.system" class="pd-hint">
              {{ t('启用方式由工作区管理员控制：') }}{{ modeLabels[selectedInstallation.rule.mode] }}
            </p>
            <PluginMaintenance
              v-if="selectedInstallation && !selectedInstallation.system && !selectedInstallation.factory && detail.manifestVersion === 2"
              :id="detail.id"
              :developer-mode="isDeveloperMode"
            />
          </section>
        </div>

        <aside class="pd-aside" :aria-label="t('插件信息')">
          <h2>{{ t('插件信息') }}</h2>
          <dl>
            <div>
              <dt>{{ t('版本') }}</dt>
              <dd>{{ detail.version }}</dd>
            </div>
            <div>
              <dt>{{ t('标识符') }}</dt>
              <dd class="pd-mono">{{ detail.id }}</dd>
            </div>
            <div v-if="catalogEntry">
              <dt>{{ t('分类') }}</dt>
              <dd>{{ t(catalogEntry.category.label) }}</dd>
            </div>
            <div v-if="installKind">
              <dt>{{ t('安装范围') }}</dt>
              <dd>{{ installKind }}</dd>
            </div>
          </dl>
          <p class="pd-scope">
            <ShieldCheck :size="15" aria-hidden="true" /><span
              >{{
                !selectedInstallation
                  ? t('插件操作遵循你的文档权限。')
                  : selectedInstallation.system
                    ? t('系统插件随应用提供；启用偏好仅保存在此设备。')
                    : selectedInstallation.scope === 'user'
                      ? t('全局插件保存在此设备的应用数据中，跨工作区生效，不写入工作区文件。')
                      : t('版本与共享设置保存在工作区；代码和缓存保存在应用数据中。')
              }}<template v-if="selectedInstallation"> {{ t('插件操作遵循你的文档权限。') }}</template></span
            >
          </p>
        </aside>
      </div>
    </div>
    <PluginTrustDialog
      v-if="!sourceId && trustDialogOpen && needsDeviceAuthorization && detail && selectedInstallation"
      :manifest="detail"
      :scope="selectedInstallation.scope"
      :can-authorize-all-workspaces="
        selectedInstallation.scope === 'user' &&
        !selectedInstallation.globallyAuthorized &&
        store.canManagePlugins
      "
      :busy="busy"
      @close="closeTrustDialog"
      @confirm="confirmTrust"
    />
  </article>
  <div v-else-if="sourceId && remoteCatalogLoading" class="pd-shell">
    <LoadingSkeleton :rows="5" />
  </div>
  <p v-else-if="sourceId && remoteSourceResult?.error" class="pd-notice pd-error" role="alert">{{ remoteSourceResult.error }}</p>
  <p v-else-if="sourceId" class="pd-notice" role="status">{{ t('此插件目录源不可用。') }}</p>
</template>
<style scoped>
.pd-catalog-icon { width: 88px; height: 88px; object-fit: contain; border-radius: 14px; }
.pd-actions label { display: grid; gap: 4px; font-size: 12px; }
.pd-actions select { max-width: 100%; padding: 5px; border: 1px solid var(--line); border-radius: 6px; }

.plugin-detail-page {
  height: 100%;
  overflow: auto;
  color: var(--text);
  container-type: inline-size;
  font-size: 13px;
  line-height: 1.6;
}
.pd-shell {
  width: min(1040px, 100%);
  margin: 0 auto;
  padding: 44px 44px 64px;
}
.pd-hero {
  display: flex;
  align-items: flex-start;
  gap: 24px;
}
.pd-hero :deep(.plugin-icon) {
  filter: drop-shadow(0 6px 14px rgb(21 35 29 / 14%));
}
.pd-hero-copy {
  flex: 1;
  min-width: 0;
  padding-top: 2px;
}
.pd-hero h1 {
  margin: 0;
  font-size: 26px;
  font-weight: 600;
  line-height: 1.3;
  letter-spacing: -0.5px;
  overflow-wrap: anywhere;
}
.pd-summary {
  max-width: 620px;
  margin: 6px 0 0;
  color: var(--text-secondary);
  font-size: 13.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.pd-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 0;
  margin-top: 8px;
  color: var(--muted);
  font-size: 12px;
}
.pd-meta > span + span::before {
  content: '·';
  margin: 0 8px;
  color: var(--muted);
}
.pd-state {
  display: inline-flex;
  align-items: center;
}
.pd-state i {
  width: 6px;
  height: 6px;
  margin-right: 6px;
  border-radius: 50%;
  background: var(--switch-off);
}
.pd-state.enabled {
  color: var(--text-secondary);
}
.pd-state.enabled i {
  background: var(--brand-green);
}
.pd-state.pd-state-warn {
  color: var(--warn, #9a620f);
}
.pd-state.pd-state-warn i {
  background: var(--warn, #c47f17);
}
.pd-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  margin: 18px 0 0;
}
.pd-actions .uninstall {
  margin-right: 0;
}
.pd-actions .pc-button {
  min-height: 34px;
  border-radius: 999px;
  padding-inline: 16px;
}
.pd-notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0 0 16px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 12.5px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.pd-hero + .pd-notice {
  margin-top: 24px;
}
.pd-notice svg {
  flex: none;
  margin-top: 3px;
}
.pd-error {
  background: var(--danger-bg);
  color: var(--danger);
}
.pd-warning {
  border: 1px solid var(--warning-border);
  background: var(--warning-bg);
  color: var(--warning);
}
.pd-tabs {
  margin: 32px 0 0;
  border-bottom: 1px solid var(--line);
}
.pd-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 232px;
  align-items: start;
  gap: 56px;
  padding-top: 28px;
}
.pd-main {
  min-width: 0;
}
.pd-main > section > :first-child {
  margin-top: 0;
}
.pd-description {
  max-width: 680px;
  margin: 0 0 8px;
  color: var(--text);
  font-size: 14px;
  line-height: 1.85;
  overflow-wrap: anywhere;
}
.pd-section {
  margin-top: 32px;
}
.pd-main > section > .pd-section:first-child {
  margin-top: 0;
}
.pd-empty {
  margin: 0;
  padding: 28px 0;
  color: var(--muted);
  font-size: 12.5px;
}
.pd-section h2 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  font-size: 13.5px;
  font-weight: 600;
}
.pd-count {
  min-width: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--surface);
  color: var(--muted);
  font-size: 11px;
  font-weight: 400;
  line-height: 17px;
  text-align: center;
}
.pd-list {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--line);
  border-radius: 12px;
}
.pd-list > li {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 46px;
  padding: 8px 14px;
  font-size: 13px;
}
.pd-list > li + li {
  border-top: 1px solid var(--line);
}
.pd-list strong {
  flex: none;
  font-weight: 500;
}
.pd-label {
  flex: none;
  min-width: 96px;
  color: var(--muted);
  font-size: 12px;
}
.pd-muted {
  min-width: 0;
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.pd-row-icon {
  flex: none;
  color: var(--muted);
}
.pd-row-action,
.pd-kbd,
.pd-row-end {
  margin-left: auto;
}
.pd-row-action {
  min-height: 28px;
  padding: 3px 12px;
}
.pd-kbd {
  padding: 1px 7px;
  border: 1px solid var(--line);
  border-bottom-width: 2px;
  border-radius: 6px;
  background: var(--surface);
  color: var(--text-secondary);
  font: 11px/18px var(--font-mono);
}
.pd-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.pd-chips > span {
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.pd-hint {
  max-width: 680px;
  margin: 10px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.7;
}
.pd-inline-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
}
.pd-section .pd-notice {
  margin: 14px 0 0;
}
.plugin-policy {
  display: grid;
  gap: 14px;
  max-width: 600px;
}
.plugin-policy h2 {
  margin-bottom: -4px;
}
.plugin-policy .pd-hint {
  margin: 0;
}
.plugin-policy label {
  display: grid;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
}
.plugin-policy input,
.plugin-policy textarea,
.plugin-policy select {
  display: block;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
  color: var(--text);
  font: inherit;
  font-size: 13px;
  font-weight: 400;
  transition:
    border-color var(--motion-quick) var(--ease-standard),
    box-shadow var(--motion-base) var(--ease-standard);
}
.plugin-policy textarea {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.7;
  resize: vertical;
}
.plugin-policy input:hover,
.plugin-policy textarea:hover,
.plugin-policy select:hover {
  border-color: var(--control-border);
}
.plugin-policy input:focus-visible,
.plugin-policy textarea:focus-visible,
.plugin-policy select:focus-visible {
  outline: none;
  border-color: var(--control-border);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--text) 6%, transparent);
}
.plugin-policy .pd-inline-actions {
  margin-top: 2px;
}
.pd-aside {
  position: sticky;
  top: 24px;
  min-width: 0;
}
.pd-aside h2 {
  margin: 0 0 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}
.pd-aside dl {
  display: grid;
  gap: 12px;
  margin: 0;
}
.pd-aside dl > div {
  display: grid;
  gap: 2px;
}
.pd-aside dt {
  color: var(--muted);
  font-size: 11.5px;
}
.pd-aside dd {
  margin: 0;
  color: var(--text);
  font-size: 12.5px;
  overflow-wrap: anywhere;
}
.pd-mono {
  font-family: var(--font-mono);
  font-size: 12px !important;
  user-select: text;
}
.pd-scope {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 20px 0 0;
  padding-top: 16px;
  border-top: 1px solid var(--line);
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.7;
}
.pd-scope svg {
  flex: none;
  margin-top: 2px;
}
.pd-main :deep(.plugin-maintenance),
.pd-main > section > :deep(section:not(.pd-section)) {
  margin-top: 32px;
}
@container (max-width: 820px) {
  .pd-shell {
    padding: 32px 28px 48px;
  }
  .pd-body {
    grid-template-columns: minmax(0, 1fr);
    gap: 32px;
  }
  .pd-aside {
    position: static;
    order: 2;
    padding-top: 24px;
    border-top: 1px solid var(--line);
  }
  .pd-aside dl {
    grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  }
}
@container (max-width: 520px) {
  .pd-shell {
    padding: 24px 18px 40px;
  }
  .pd-hero {
    gap: 16px;
  }
  .pd-hero :deep(.plugin-icon) {
    width: 60px !important;
    height: 60px !important;
  }
  .pd-hero h1 {
    font-size: 22px;
  }
  .pd-label {
    min-width: 0;
  }
}
</style>
