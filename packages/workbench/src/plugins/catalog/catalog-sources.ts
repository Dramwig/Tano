// SPDX-License-Identifier: Apache-2.0
import { parsePluginCatalog, type PluginCatalogRelease, type PluginReleaseCatalog } from '@tano.page/protocol/plugin-catalog';
import { computed, shallowRef } from 'vue';
import { createApplicationStorage } from '../../platform/application-storage';
import type { LoadedPluginCatalogSource, PluginCatalogSource, PluginCatalogProvider } from '../../stores/ports/workspace-plugins-port';
import { HttpPluginCatalog, pluginCatalogIndexUrl } from './catalog';

export const OFFICIAL_PLUGIN_CATALOG_ID = 'official';
const maxCustomSources = 10;
const customSourceId = /^custom-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export type { LoadedPluginCatalogSource, PluginCatalogSource } from '../../stores/ports/workspace-plugins-port';

type CatalogStorage = Pick<Storage, 'getItem' | 'setItem'>;

function sourceLabel(label: unknown): string {
  if (typeof label !== 'string' || label.length > 100 || /[\u0000-\u001f]/.test(label)) {
    throw new Error('目录源名称无效');
  }
  return label.trim();
}

/** Device application preferences. No workspace adapter is involved. */
export class CustomCatalogSourcesStore {
  private readonly key: string;
  private readonly entries = shallowRef<readonly PluginCatalogSource[]>([]);
  readonly sources = computed(() => this.entries.value);

  constructor(
    principal = 'local',
    private readonly storage: CatalogStorage = createApplicationStorage(),
    private readonly reservedUrl?: string,
  ) {
    this.key = 'tano.plugin-catalog-sources.v1.' + encodeURIComponent(principal);
    this.entries.value = this.read();
  }

  private read(): readonly PluginCatalogSource[] {
    let parsed: unknown;
    try { parsed = JSON.parse(this.storage.getItem(this.key) ?? '[]'); }
    catch { return []; }
    if (!Array.isArray(parsed)) return [];
    const sources: PluginCatalogSource[] = [];
    for (const entry of parsed) {
      if (!entry || entry.kind !== 'custom' || typeof entry.enabled !== 'boolean' ||
        typeof entry.id !== 'string' || !customSourceId.test(entry.id)) continue;
      try {
        const url = pluginCatalogIndexUrl(entry.url);
        if (url === this.reservedUrl || sources.some(source => source.url === url || source.id === entry.id)) continue;
        const label = sourceLabel(entry.label) || new URL(url).hostname;
        sources.push(Object.freeze({
          id: entry.id, url, label, kind: 'custom', enabled: entry.enabled,
          ...(typeof entry.addedAt === 'string' && { addedAt: entry.addedAt }),
        }));
        if (sources.length === maxCustomSources) break;
      } catch {
        // A damaged preference entry does not suppress valid sources.
      }
    }
    return Object.freeze(sources);
  }

  refreshFromStorage(changedKey = this.key) {
    if (changedKey !== this.key) return;
    const stored = this.read();
    const current = this.entries.value;
    const next = stored.map(source => current.find(previous =>
      previous.id === source.id && previous.url === source.url && previous.label === source.label &&
      previous.enabled === source.enabled && previous.addedAt === source.addedAt,
    ) ?? source);
    if (next.length !== current.length || next.some((source, index) => source !== current[index])) {
      this.entries.value = Object.freeze(next);
    }
  }

  private save(sources: PluginCatalogSource[]) {
    this.storage.setItem(this.key, JSON.stringify(sources));
    this.entries.value = Object.freeze(sources);
  }

  add(url: string, label = ''): PluginCatalogSource {
    const normalizedUrl = pluginCatalogIndexUrl(url.trim());
    this.refreshFromStorage();
    const sources = this.entries.value;
    if (normalizedUrl === this.reservedUrl || sources.some(source => source.url === normalizedUrl)) {
      throw new Error('此目录源已存在');
    }
    if (sources.length >= maxCustomSources) throw new Error('最多可添加 10 个自定义目录源');
    const source: PluginCatalogSource = Object.freeze({
      id: 'custom-' + crypto.randomUUID(),
      url: normalizedUrl,
      label: sourceLabel(label) || new URL(normalizedUrl).hostname,
      kind: 'custom',
      enabled: true,
      addedAt: new Date().toISOString(),
    });
    this.save([...sources, source]);
    return source;
  }

  remove(id: string) {
    this.refreshFromStorage();
    this.save(this.entries.value.filter(source => source.id !== id));
  }

  toggle(id: string, enabled: boolean) {
    this.refreshFromStorage();
    this.save(this.entries.value.map(source =>
      source.id === id && source.enabled !== enabled ? Object.freeze({ ...source, enabled }) : source,
    ));
  }
}

export class MultiSourcePluginCatalog {
  readonly custom: CustomCatalogSourcesStore;
  readonly sources = computed<readonly PluginCatalogSource[]>(() =>
    this.officialSource ? [this.officialSource, ...this.custom.sources.value] : this.custom.sources.value,
  );
  private readonly officialSource?: PluginCatalogSource;

  constructor(private readonly official?: PluginCatalogProvider, principal?: string, storage?: CatalogStorage) {
    this.officialSource = official && Object.freeze({
      id: OFFICIAL_PLUGIN_CATALOG_ID, url: official.source, label: '官方目录', kind: 'official', enabled: true,
    });
    this.custom = new CustomCatalogSourcesStore(principal, storage, this.officialSource?.url);
  }

  private provider(source: PluginCatalogSource): PluginCatalogProvider {
    return source.kind === 'official' ? this.official! : new HttpPluginCatalog(source.url);
  }

  source(id: string): PluginCatalogSource | undefined {
    return this.sources.value.find(source => source.id === id && source.enabled);
  }

  async load(id: string, signal: AbortSignal): Promise<PluginReleaseCatalog> {
    signal.throwIfAborted();
    const source = this.source(id);
    if (!source) throw new Error('此插件目录源不可用');
    const scoped = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    const catalog = await withCatalogAbort(this.provider(source).list(scoped), scoped);
    scoped.throwIfAborted();
    this.custom.refreshFromStorage();
    if (this.source(id) !== source) throw new Error('此插件目录源已更改');
    return parsePluginCatalog(JSON.stringify(catalog));
  }

  async loadAll(signal: AbortSignal): Promise<readonly LoadedPluginCatalogSource[]> {
    return Promise.all(this.sources.value.filter(source => source.enabled).map(async source => {
      try {
        return { source, catalog: await this.load(source.id, signal), loadedAt: new Date().toISOString() };
      } catch (cause) {
        signal.throwIfAborted();
        return { source, error: cause instanceof Error ? cause.message : String(cause) };
      }
    }));
  }

  async download(id: string, release: PluginCatalogRelease, signal: AbortSignal) {
    signal.throwIfAborted();
    const source = this.source(id);
    if (!source || release.status !== 'published') throw new Error('此目录版本不可安装');
    const scoped = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
    const downloaded = await withCatalogAbort(this.provider(source).download(release, scoped), scoped);
    scoped.throwIfAborted();
    this.custom.refreshFromStorage();
    if (this.source(id) !== source) throw new Error('此插件目录源已更改');
    return downloaded;
  }
}

function withCatalogAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Separate tabs preserve the selected source even when plugin IDs collide. */
export function pluginCatalogDetailTabId(pluginId: string, sourceId: string): string {
  return 'plugin:' + pluginId + ':catalog:' + sourceId;
}

export function parsePluginCatalogDetailTabId(tabId: string) {
  const match = /^plugin:([a-z][a-z0-9-]{0,39}):catalog:([^:]+)$/.exec(tabId);
  if (!match) return undefined;
  const [, pluginId, sourceId] = match;
  return sourceId === OFFICIAL_PLUGIN_CATALOG_ID || customSourceId.test(sourceId!) ? { pluginId: pluginId!, sourceId: sourceId! } : undefined;
}
