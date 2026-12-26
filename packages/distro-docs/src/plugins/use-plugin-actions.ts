import { computed, ref, watch, type Ref } from 'vue';
import { t } from '@tano.page/workbench/i18n';
import { useWorkspaceStore } from '@tano.page/workspace/stores/workspace';
import { PERSONAL_SPACE_ID } from '@tano.page/workspace/workspace/mounts';
import {
  parsePluginPathScopes,
  validatePluginSettingsAgainstSchema,
  type PluginManifest,
  type PluginMode,
} from '@tano.page/protocol';
import type { PluginChange } from '@tano.page/workbench/plugins/workspace-plugins';
import { bundledPluginCatalog, type PluginCatalogEntry } from '@tano.page/workbench/plugins/catalog/plugin-catalog';
import { hasHighRiskPluginCapabilities } from '@tano.page/workbench/plugins/permissions';
export function matchesPlugin(plugin: PluginManifest, query: string) {
  return `${plugin.name} ${plugin.id} ${plugin.description ?? ''} ${plugin.objectTypes.map((type) => `${type.label} ${type.type}`).join(' ')} ${plugin.relationTypes.map((type) => type.label).join(' ')}`
    .toLocaleLowerCase()
    .includes(query.trim().toLocaleLowerCase());
}
export function usePluginActions(
  detail: Ref<PluginManifest | undefined> = ref(),
  catalog: () => readonly PluginCatalogEntry[] = () => bundledPluginCatalog,
) {
  const store = useWorkspaceStore();
  const selectedInstallation = computed(() =>
    store.installedPlugins.find((item) => item.manifest.id === detail.value?.id),
  );
  const error = ref(''),
    status = ref(''),
    pending = ref(''),
    pendingTrustId = ref('');
  const busy = computed(() => !!pending.value);
  const policyMode = ref<PluginMode>('recommended'),
    settingsText = ref('{}'),
    sourceUrl = ref(''),
    pathScopesText = ref('');
  watch(
    selectedInstallation,
    (item) => {
      policyMode.value = item?.rule?.mode ?? 'recommended';
      settingsText.value = JSON.stringify(item?.rule?.settings ?? {}, null, 2);
      sourceUrl.value = item?.rule?.sourceUrl ?? '';
      pathScopesText.value = (item?.pathScopes ?? item?.rule?.pathScopes ?? []).join('\n');
    },
    { immediate: true },
  );
  watch(
    () => store.workspace?.id,
    () => {
      error.value = '';
      status.value = '';
      pendingTrustId.value = '';
    },
  );
  async function finalizeCatalogAuthorization(
    manifest: PluginManifest,
    scope: 'workspace' | 'user',
    workspace: string,
  ) {
    if (store.workspace?.id !== workspace || error.value) return;
    const installed = store.installedPlugins.find((item) => item.manifest.id === manifest.id);
    if (installed && installed.manifest.manifestVersion === 2 && installed.factory && installed.authorized) {
      if (store.workspace?.id === workspace) {
        status.value = t('{0} 已安装并自动授权运行', [manifest.name]);
      }
      return;
    }
    if (
      installed &&
      installed.manifest.manifestVersion === 2 &&
      !installed.system &&
      !installed.authorized &&
      installed.rule?.integrity
    ) {
      if (!hasHighRiskPluginCapabilities(installed.manifest)) {
        await store.authorizePlugin(
          installed.manifest.id,
          installed.rule.integrity,
          workspace,
          scope === 'user' ? { allWorkspaces: true } : undefined,
        );
        if (store.workspace?.id === workspace) {
          status.value =
            scope === 'user'
              ? t('{0} 已安装为全局插件并自动授权运行', [manifest.name])
              : t('{0} 已安装并自动授权运行', [manifest.name]);
        }
      } else {
        pendingTrustId.value = installed.manifest.id;
        if (store.workspace?.id === workspace) {
          status.value = t('{0} 已安装，请确认信任后运行', [manifest.name]);
        }
      }
    }
  }
  async function installFromCatalog(manifest: PluginManifest, scope?: 'workspace' | 'user') {
    const resolvedScope: 'workspace' | 'user' =
      scope ?? (store.workspace?.id === PERSONAL_SPACE_ID ? 'user' : 'workspace');
    if (busy.value || !store.workspace) return;
    const entry = catalog().find((item) => item.manifest.id === manifest.id);
    if (entry?.factorySandboxed) {
      await change({ id: manifest.id, enabled: true });
      return;
    }
    if (resolvedScope === 'workspace' && !store.canManagePlugins) return;
    const workspace = store.workspace.id;
    if (!entry?.loadPackage) {
      await change({ install: manifest, ...(entry?.package ? { package: entry.package } : {}), scope: resolvedScope });
      await finalizeCatalogAuthorization(manifest, resolvedScope, workspace);
      return;
    }
    pending.value = manifest.id;
    error.value = '';
    status.value = '';
    try {
      const pkg = await entry.loadPackage();
      if (store.workspace?.id !== workspace) return;
      pending.value = '';
      await change({ install: manifest, package: pkg, scope: resolvedScope });
      await finalizeCatalogAuthorization(manifest, resolvedScope, workspace);
    } catch (cause) {
      if (store.workspace?.id === workspace) error.value = String(cause);
    } finally {
      pending.value = '';
    }
  }
  async function change(value: PluginChange) {
    if (busy.value || !store.workspace) return;
    const workspace = store.workspace.id;
    pending.value =
      'personalCodePlugins' in value
        ? '__workspace-policy__'
        : 'install' in value
          ? value.install.id
          : 'uninstall' in value
            ? value.uninstall
            : value.id;
    error.value = '';
    status.value = '';
    try {
      await store.changePlugin(value, workspace);
      if (store.workspace?.id === workspace) {
        status.value =
          'personalCodePlugins' in value
            ? t('已更新工作区个人代码插件策略')
            : 'install' in value
              ? value.scope === 'user'
                ? t('{0} 已安装为全局插件', [value.install.name])
                : t('{0} 已安装并启用', [value.install.name])
              : 'uninstall' in value
                ? t('插件已卸载，对象和关系文件已保留')
                : 'mode' in value
                  ? t('工作区插件规则已保存')
                  : 'settings' in value
                    ? t('全局插件设置已保存')
                    : 'forgetVersion' in value
                      ? t('已移除历史版本引用')
                      : value.enabled
                        ? t('插件已启用')
                        : t('插件已停用，对象和关系文件已保留');
      }
    } catch (cause) {
      if (store.workspace?.id === workspace) error.value = String(cause);
    } finally {
      pending.value = '';
    }
  }
  async function authorize(allowed: boolean, options?: { allWorkspaces?: boolean }) {
    if (!detail.value || !store.workspace) return;
    await authorizeById(detail.value.id, allowed, options);
  }
  async function authorizeById(id: string, allowed: boolean, options?: { allWorkspaces?: boolean }) {
    if (!store.workspace) return;
    const target = store.installedPlugins.find((item) => item.manifest.id === id);
    try {
      await store.authorizePlugin(
        id,
        allowed ? target?.rule?.integrity : undefined,
        store.workspace.id,
        options,
      );
      if (pendingTrustId.value === id) pendingTrustId.value = '';
    } catch (cause) {
      error.value = String(cause);
    }
  }
  function parsedPathScopes(): string[] {
    const lines = pathScopesText.value
      .split(/[\r\n,]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    return parsePluginPathScopes(lines) ?? [];
  }
  async function savePolicy() {
    if (!detail.value) return;
    try {
      const schema = detail.value.manifestVersion === 2 ? detail.value.settingsSchema : undefined;
      const settings = validatePluginSettingsAgainstSchema(JSON.parse(settingsText.value), schema);
      await change({
        id: detail.value.id,
        mode: policyMode.value,
        settings,
        sourceUrl: sourceUrl.value,
        ...(detail.value.manifestVersion === 2 ? { pathScopes: parsedPathScopes() } : {}),
      });
    } catch (cause) {
      error.value = String(cause);
    }
  }
  async function saveUserSettings() {
    if (!detail.value) return;
    try {
      const schema = detail.value.manifestVersion === 2 ? detail.value.settingsSchema : undefined;
      const settings = validatePluginSettingsAgainstSchema(JSON.parse(settingsText.value), schema);
      await change({
        id: detail.value.id,
        settings,
        ...(detail.value.manifestVersion === 2 ? { pathScopes: parsedPathScopes() } : {}),
        scope: 'user',
      });
    } catch (cause) {
      error.value = String(cause);
    }
  }

  return {
    error,
    status,
    pending,
    pendingTrustId,
    busy,
    policyMode,
    settingsText,
    sourceUrl,
    pathScopesText,
    selectedInstallation,
    change,
    authorize,
    authorizeById,
    savePolicy,
    saveUserSettings,
    installFromCatalog,
  };
}
