// SPDX-License-Identifier: Apache-2.0
import { parseFileIconTheme, type FileIconTheme, type FileIconThemeRef } from '../appearance';
import {
  legacyWorkspacePluginPolicyLimit,
  pluginPackageLimit,
  workspacePluginPolicyLimit,
  type PluginManifest,
  type PluginMode,
  type PluginPackage,
  type PluginPackageAssets,
  type PluginUiBundle,
  type PluginVersionReference,
  type WorkspacePersonalPluginPolicy,
  type WorkspacePluginPolicy,
  type WorkspacePluginRule,
} from './extensions-types';
import {
  keys,
  parsePluginJson,
  parsePluginPathScopes,
  pluginKey,
  pluginRecord,
  pluginText,
} from './extensions-runtime';
import { parsePluginManifest, parsePluginSettings } from './extensions-manifest';

export function parsePluginPackage(content: string): PluginPackage {
  if (new TextEncoder().encode(content).length > pluginPackageLimit) throw new Error('插件包不能超过 4 MiB');
  const value = JSON.parse(content);
  if (value?.manifestVersion === 1) return { packageVersion: 1, manifest: parsePluginManifest(value) };
  keys(value, ['packageVersion', 'manifest', 'source', 'ui', 'automationSource', 'assets']);
  if (value.packageVersion !== 1) throw new Error('不支持此插件包版本');
  const manifest = parsePluginManifest(value.manifest);
  const iconRefs = manifest.appearance?.iconRefs ?? [];
  let assets: PluginPackageAssets | undefined;
  if (value.assets !== undefined) {
    keys(value.assets, ['icons']);
    if (!Array.isArray(value.assets.icons) || !value.assets.icons.length || value.assets.icons.length > 12)
      throw new Error('插件静态图标资产无效');
    const icons: FileIconTheme[] = value.assets.icons.map((item: unknown) => parseFileIconTheme(item));
    if (new Set(icons.map(theme => theme.id)).size !== icons.length) throw new Error('插件静态图标资产 ID 重复');
    if (icons.length !== iconRefs.length) throw new Error('插件静态图标资产与清单 iconRefs 不一致');
    for (const ref of iconRefs) {
      const target = icons.find(theme => theme.id === ref.id);
      if (!target || target.label !== ref.label || (ref.notice !== undefined && target.notice !== ref.notice))
        throw new Error('插件静态图标资产与清单声明不匹配');
    }
    assets = { icons };
  } else if (iconRefs.length) {
    throw new Error('声明了 iconRefs 的插件包必须附带 assets.icons');
  }
  if (manifest.manifestVersion === 2) {
    if (typeof value.source !== 'string' || !value.source.trim()) throw new Error('代码插件缺少入口脚本');
    const ui: Record<string, PluginUiBundle> = {};
    if (value.ui !== undefined) {
      if (!manifest.permissions.includes('ui')) throw new Error('自定义界面必须声明 ui 权限');
      if (!pluginRecord(value.ui) || Object.keys(value.ui).length > 10) throw new Error('插件界面包无效');
      for (const [id, bundle] of Object.entries(value.ui)) {
        if (!pluginKey(id) || !manifest.views.some(view => view.id === id)) throw new Error('插件界面必须在清单中声明视图');
        if (!pluginRecord(bundle)) throw new Error('插件界面包无效');
        keys(bundle, ['html', 'css', 'source']);
        if (typeof bundle.html !== 'string' || typeof bundle.css !== 'string' || typeof bundle.source !== 'string' || !bundle.source.trim()) throw new Error('插件界面必须包含 HTML、CSS 和脚本');
        ui[id] = { html: bundle.html, css: bundle.css, source: bundle.source };
      }
    }
    if (manifest.codeBlockRenderers?.length) {
      for (const renderer of manifest.codeBlockRenderers) {
        if (!Object.hasOwn(ui, renderer.view))
          throw new Error(`代码块渲染器引用的视图「${renderer.view}」缺少 UI 界面包`);
      }
    }
    if (manifest.automations?.length) {
      if (typeof value.automationSource !== 'string' || !value.automationSource.trim()) throw new Error('自动化插件缺少服务端入口脚本');
    } else if (value.automationSource !== undefined) throw new Error('服务端脚本必须声明自动化入口');
    return { packageVersion: 1, manifest, source: value.source, ...(value.ui === undefined ? {} : { ui }),
      ...(value.automationSource === undefined ? {} : { automationSource: value.automationSource }),
      ...(assets ? { assets } : {}) };
  }
  if (value.source !== undefined || value.ui !== undefined || value.automationSource !== undefined) throw new Error('声明式插件不能携带脚本');
  return { packageVersion: 1, manifest, ...(assets ? { assets } : {}) };
}

export function isRasterIconTheme(theme: FileIconTheme): boolean {
  return Object.values(theme.icons).some(icon => icon.image !== undefined || icon.lightImage !== undefined);
}

export function hasRasterIconAssets(manifest: PluginManifest): boolean {
  return !!manifest.appearance?.icons?.some(isRasterIconTheme);
}

/** Moves heavy raster PNG icon themes out of manifest.appearance.icons into pkg.assets.icons + manifest.appearance.iconRefs. */
export function externalizeHeavyIconAssets(pkg: PluginPackage): PluginPackage {
  const inlineIcons = pkg.manifest.appearance?.icons;
  if (!inlineIcons?.some(isRasterIconTheme)) return pkg;
  const keptInline: FileIconTheme[] = [];
  const externalIcons: FileIconTheme[] = [...(pkg.assets?.icons ?? [])];
  const refs: FileIconThemeRef[] = [...(pkg.manifest.appearance?.iconRefs ?? [])];
  for (const theme of inlineIcons) {
    if (isRasterIconTheme(theme)) {
      externalIcons.push(theme);
      refs.push({ id: theme.id, label: theme.label, ...(theme.notice === undefined ? {} : { notice: theme.notice }) });
    } else {
      keptInline.push(theme);
    }
  }
  const { icons: _removed, ...restAppearance } = pkg.manifest.appearance!;
  const manifest: PluginManifest = {
    ...pkg.manifest,
    appearance: {
      ...restAppearance,
      ...(keptInline.length ? { icons: keptInline } : {}),
      iconRefs: refs,
    },
  };
  return parsePluginPackage(JSON.stringify({ ...pkg, manifest, assets: { icons: externalIcons } }));
}

/** Hydrates externalized pkg.assets.icons into an in-memory manifest copy for AppearanceController/FileIconRegistry. */
export function hydratePluginPackageAssets(manifest: PluginManifest, pkg?: PluginPackage): PluginManifest {
  const externalIcons = pkg?.assets?.icons;
  if (!externalIcons?.length || !manifest.appearance?.iconRefs?.length) return manifest;
  const existing = manifest.appearance.icons ?? [];
  const existingIds = new Set(existing.map(theme => theme.id));
  const merged = [...existing, ...externalIcons.filter(theme => !existingIds.has(theme.id))];
  const mergedIds = new Set(merged.map(theme => theme.id));
  const remainingRefs = manifest.appearance.iconRefs.filter(ref => !mergedIds.has(ref.id));
  const { iconRefs: _hydratedRefs, ...restAppearance } = manifest.appearance;
  return {
    ...manifest,
    appearance: {
      ...restAppearance,
      icons: merged,
      ...(remainingRefs.length ? { iconRefs: remainingRefs } : {}),
    },
  };
}

/** Validate at both the worker and custom-view boundaries, including non-JSON structured-clone values. */

export function parsePluginPolicy(content: string): WorkspacePluginPolicy {
  const bytes = new TextEncoder().encode(content).length;
  const hasLegacyInlinePng = content.includes('data:image/png;base64,');
  const limit = hasLegacyInlinePng ? legacyWorkspacePluginPolicyLimit : workspacePluginPolicyLimit;
  if (bytes > limit) throw new Error(hasLegacyInlinePng ? '工作区插件规则不能超过 16 MiB' : '工作区插件规则不能超过 1 MiB');
  const value = JSON.parse(content);
  keys(value, ['version', 'personalCodePlugins', 'plugins']);
  if (value.version !== 1 || !Array.isArray(value.plugins) || value.plugins.length > 100) throw new Error('工作区插件规则无效');
  let personalCodePlugins: WorkspacePersonalPluginPolicy | undefined;
  if (value.personalCodePlugins !== undefined) {
    if (!['allow', 'read-only', 'block'].includes(String(value.personalCodePlugins)))
      throw new Error('个人代码插件访问策略无效');
    personalCodePlugins = value.personalCodePlugins as WorkspacePersonalPluginPolicy;
  }
  const ids = new Set<string>();
  const plugins = value.plugins.map((item: unknown): WorkspacePluginRule => {
    keys(item, ['manifest', 'mode', 'integrity', 'sourceUrl', 'settings', 'pathScopes', 'history']);
    const row = item as Record<string, unknown>;
    const manifest = parsePluginManifest(row.manifest);
    if (ids.has(manifest.id) || !['required', 'recommended', 'optional', 'disabled'].includes(String(row.mode))) throw new Error('插件规则重复或模式无效');
    ids.add(manifest.id);
    if (row.integrity !== undefined && (typeof row.integrity !== 'string' || !/^[a-f0-9]{64}$/.test(row.integrity))) throw new Error('插件内容摘要无效');
    if (manifest.manifestVersion === 2 && !row.integrity) throw new Error('代码插件必须锁定内容摘要');
    if (manifest.appearance?.iconRefs?.length && !row.integrity) throw new Error('包含外置图标资产的插件必须锁定内容摘要');
    if (row.sourceUrl !== undefined) {
      if (!pluginText(row.sourceUrl, 2048)) throw new Error('插件下载地址无效');
      const url = new URL(row.sourceUrl);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('插件下载地址必须为 HTTPS');
    }
    const pathScopes = row.pathScopes === undefined ? undefined : parsePluginPathScopes(row.pathScopes);
    let history: PluginVersionReference[] | undefined;
    if (row.history !== undefined) {
      if (!Array.isArray(row.history) || row.history.length > 10) throw new Error('插件最多保留 10 个历史版本');
      history = row.history.map(value => {
        keys(value, ['manifest', 'integrity', 'sourceUrl', 'recordedAt']);
        if (!pluginRecord(value) || !pluginText(value.recordedAt, 40) || !Number.isFinite(Date.parse(value.recordedAt))) throw new Error('插件历史日期无效');
        const previous = parsePluginPolicy(JSON.stringify({ version: 1, plugins: [{ manifest: value.manifest, integrity: value.integrity, sourceUrl: value.sourceUrl, mode: 'optional', settings: {} }] })).plugins[0]!;
        if (previous.manifest.id !== manifest.id) throw new Error('插件历史身份不一致');
        return { manifest: previous.manifest, ...(previous.integrity ? { integrity: previous.integrity } : {}), ...(previous.sourceUrl ? { sourceUrl: previous.sourceUrl } : {}), recordedAt: value.recordedAt };
      });
    }
    return { manifest, mode: row.mode as PluginMode, settings: parsePluginSettings(row.settings ?? {}),
      ...(pathScopes?.length ? { pathScopes } : {}),
      ...(history ? { history } : {}),
      ...(row.integrity ? { integrity: row.integrity as string } : {}), ...(row.sourceUrl ? { sourceUrl: row.sourceUrl as string } : {}) };
  });
  return { version: 1, ...(personalCodePlugins ? { personalCodePlugins } : {}), plugins };
}

/** Bounded host-rendered UI: plugin strings never become HTML, CSS or event handlers. */
