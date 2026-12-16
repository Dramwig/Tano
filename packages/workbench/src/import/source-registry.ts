// SPDX-License-Identifier: Apache-2.0
import { pluginRecord, type PluginJson } from '@tano.page/protocol';
import type {
  ImportSourceConvertInput,
  ImportSourceConvertResult,
  ImportSourceDescriptor,
  ImportSourceRegistration,
} from './types';
import type { ImportProviderId } from './account/types';

export const IMPORT_SOURCE_SERVICE_NAME = 'import.source';

export interface SandboxImportSourceBridge {
  listProviders(): readonly string[];
  onProvidersChanged?(listener: () => void): () => void;
  callSource(moduleId: string, payload: PluginJson): Promise<PluginJson>;
}

function normalizeExtension(ext: string): string {
  const trimmed = ext.trim().toLowerCase();
  if (!trimmed) return '';
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

export function validateImportSourceDescriptor(
  raw: unknown,
  fallbackModuleId?: string,
  domain: 'trusted' | 'sandboxed' = 'sandboxed',
): ImportSourceDescriptor | undefined {
  if (!pluginRecord(raw)) return undefined;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const label = typeof raw.label === 'string' ? raw.label.trim() : '';
  if (!id || !label || !/^[a-z][a-z0-9._-]{0,63}$/.test(id)) return undefined;

  const rawInputs = pluginRecord(raw.inputs) ? raw.inputs : {};
  const extensions = Array.isArray(rawInputs.extensions)
    ? [
        ...new Set(
          rawInputs.extensions
            .filter((item): item is string => typeof item === 'string')
            .map(normalizeExtension)
            .filter(Boolean),
        ),
      ]
    : undefined;
  const directory = typeof rawInputs.directory === 'boolean' ? rawInputs.directory : undefined;
  const connection = (
    typeof raw.connection === 'string'
      ? raw.connection
      : typeof rawInputs.connection === 'string'
        ? rawInputs.connection
        : undefined
  ) as ImportProviderId | undefined;

  const category =
    raw.category === 'file' || raw.category === 'platform' || raw.category === 'extension'
      ? raw.category
      : connection
        ? 'platform'
        : 'extension';

  return Object.freeze({
    id,
    label,
    ...(typeof raw.detail === 'string' && raw.detail.trim() ? { detail: raw.detail.trim() } : {}),
    ...(typeof raw.icon === 'string' && raw.icon.trim() ? { icon: raw.icon } : {}),
    ...(typeof raw.color === 'string' && raw.color.trim() ? { color: raw.color.trim() } : {}),
    category,
    inputs: Object.freeze({
      ...(extensions?.length ? { extensions: Object.freeze(extensions) } : {}),
      ...(directory !== undefined ? { directory } : {}),
      ...(connection ? { connection } : {}),
    }),
    ...(connection ? { connection } : {}),
    providerModuleId:
      typeof raw.providerModuleId === 'string' && raw.providerModuleId.trim()
        ? raw.providerModuleId.trim()
        : fallbackModuleId,
    domain,
  });
}

function parseConvertResult(raw: unknown): ImportSourceConvertResult {
  if (!pluginRecord(raw) || !Array.isArray(raw.documents)) {
    throw new Error('导入来源返回值无效：缺少 documents 数组');
  }
  const documents = raw.documents.map((doc) => {
    if (!pluginRecord(doc) || typeof doc.path !== 'string' || !doc.path.trim()) {
      throw new Error('导入来源返回的文档缺少有效 path');
    }
    const markdown = typeof doc.markdown === 'string' ? doc.markdown : undefined;
    const markdownHandle = typeof doc.markdownHandle === 'string' ? doc.markdownHandle : undefined;
    if (markdown === undefined && !markdownHandle) {
      throw new Error(`导入来源返回的文档 ${doc.path} 缺少 markdown 或 markdownHandle`);
    }
    return {
      path: doc.path,
      ...(typeof doc.sourcePath === 'string' ? { sourcePath: doc.sourcePath } : {}),
      ...(markdown !== undefined ? { markdown } : {}),
      ...(markdownHandle ? { markdownHandle } : {}),
    };
  });
  const attachments = Array.isArray(raw.attachments)
    ? raw.attachments.map((att) => {
        if (!pluginRecord(att) || typeof att.path !== 'string' || !att.path.trim()) {
          throw new Error('导入来源返回的附件缺少有效 path');
        }
        return {
          path: att.path,
          ...(typeof att.sourcePath === 'string' ? { sourcePath: att.sourcePath } : {}),
          ...(typeof att.mimeType === 'string' ? { mimeType: att.mimeType } : {}),
          ...(typeof att.bytesBase64 === 'string' ? { bytesBase64: att.bytesBase64 } : {}),
          ...(typeof att.handle === 'string' ? { handle: att.handle } : {}),
        };
      })
    : [];
  const warnings = Array.isArray(raw.warnings)
    ? raw.warnings
        .filter((item): item is Record<string, unknown> => pluginRecord(item))
        .map((item) => ({
          name: typeof item.name === 'string' ? item.name : '导入提示',
          message: typeof item.message === 'string' ? item.message : String(item.message ?? ''),
        }))
    : [];
  return { documents, attachments, warnings };
}

export class ImportSourceRegistry {
  private readonly trusted = new Map<string, ImportSourceRegistration>();
  private readonly sandboxByProvider = new Map<string, Map<string, ImportSourceRegistration>>();
  private readonly listeners = new Set<() => void>();
  private sandboxBridge?: SandboxImportSourceBridge;
  private detachProviderSub?: () => void;
  private refreshPromise?: Promise<void>;

  private notify() {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // Ignore individual listener errors.
      }
    }
  }

  attachSandboxBridge(bridge: SandboxImportSourceBridge): () => void {
    this.detachProviderSub?.();
    this.sandboxBridge = bridge;
    this.detachProviderSub = bridge.onProvidersChanged?.(() => {
      void this.refreshSandboxSources().catch(() => {});
    });
    return () => {
      if (this.sandboxBridge === bridge) {
        this.detachProviderSub?.();
        this.detachProviderSub = undefined;
        this.sandboxBridge = undefined;
        this.sandboxByProvider.clear();
        this.notify();
      }
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  registerSource(registration: ImportSourceRegistration): () => void {
    const validated = validateImportSourceDescriptor(
      registration.descriptor,
      registration.descriptor.providerModuleId ?? 'tano.import',
      registration.descriptor.domain ?? 'trusted',
    );
    if (!validated) {
      throw new Error(`无效的导入来源声明：${String(registration.descriptor?.id ?? '')}`);
    }
    const normalized: ImportSourceRegistration = {
      descriptor: validated,
      convert: registration.convert,
    };
    this.trusted.set(validated.id, normalized);
    this.notify();
    return () => {
      if (this.trusted.get(validated.id) === normalized) {
        this.trusted.delete(validated.id);
        this.notify();
      }
    };
  }

  unregisterSource(sourceId: string): boolean {
    let removed = false;
    if (this.trusted.delete(sourceId)) {
      removed = true;
    }
    for (const [providerId, map] of this.sandboxByProvider.entries()) {
      if (map.delete(sourceId)) {
        removed = true;
        if (map.size === 0) this.sandboxByProvider.delete(providerId);
      }
    }
    if (removed) this.notify();
    return removed;
  }

  async refreshSandboxSources(): Promise<void> {
    if (!this.sandboxBridge) {
      if (this.sandboxByProvider.size > 0) {
        this.sandboxByProvider.clear();
        this.notify();
      }
      return;
    }
    if (this.refreshPromise) return this.refreshPromise;
    const bridge = this.sandboxBridge;
    this.refreshPromise = (async () => {
      const currentProviders = new Set(bridge.listProviders());
      let changed = false;

      // Remove sources whose provider module was disabled or unloaded.
      for (const providerId of [...this.sandboxByProvider.keys()]) {
        if (!currentProviders.has(providerId)) {
          this.sandboxByProvider.delete(providerId);
          changed = true;
        }
      }

      // Query every active/idle provider module declaring `import.source`.
      for (const providerId of currentProviders) {
        try {
          const raw = await bridge.callSource(providerId, { action: 'describe' });
          if (!currentProviders.has(providerId)) continue;
          const list = pluginRecord(raw) && Array.isArray(raw.sources)
            ? raw.sources
            : Array.isArray(raw)
              ? raw
              : raw
                ? [raw]
                : [];
          const nextMap = new Map<string, ImportSourceRegistration>();
          for (const entry of list) {
            const descriptor = validateImportSourceDescriptor(entry, providerId, 'sandboxed');
            if (!descriptor) continue;
            nextMap.set(descriptor.id, {
              descriptor,
              convert: async (input: ImportSourceConvertInput) => {
                const payload: PluginJson = {
                  action: 'convert',
                  sourceId: descriptor.id,
                  input: {
                    sessionId: input.sessionId,
                    sourceId: input.sourceId,
                    ...(input.files
                      ? {
                          files: input.files.map((file) => ({
                            handle: file.handle,
                            path: file.path,
                            name: file.name,
                            size: file.size,
                            mimeType: file.mimeType,
                            ...(file.inlineText !== undefined ? { inlineText: file.inlineText } : {}),
                          })),
                        }
                      : {}),
                    ...(input.accountPayload !== undefined ? { accountPayload: input.accountPayload } : {}),
                    ...(input.options ? { options: { ...input.options } } : {}),
                  },
                };
                const converted = await bridge.callSource(providerId, payload);
                return parseConvertResult(converted);
              },
            });
          }
          const prevIds = [...(this.sandboxByProvider.get(providerId)?.keys() ?? [])].sort().join(',');
          const nextIds = [...nextMap.keys()].sort().join(',');
          if (nextMap.size > 0) {
            this.sandboxByProvider.set(providerId, nextMap);
          } else {
            this.sandboxByProvider.delete(providerId);
          }
          if (prevIds !== nextIds || nextMap.size > 0) changed = true;
        } catch {
          // A failing or recently unloaded source module degrades gracefully without affecting other sources.
          if (this.sandboxByProvider.delete(providerId)) changed = true;
        }
      }

      if (changed) this.notify();
    })().finally(() => {
      this.refreshPromise = undefined;
    });
    return this.refreshPromise;
  }

  /** Lists active registrations; sandboxed modules override same-ID trusted defaults cleanly. */
  listRegistrations(): readonly ImportSourceRegistration[] {
    const merged = new Map<string, ImportSourceRegistration>();
    for (const [id, reg] of this.trusted.entries()) {
      merged.set(id, reg);
    }
    for (const providerMap of this.sandboxByProvider.values()) {
      for (const [id, reg] of providerMap.entries()) {
        merged.set(id, reg);
      }
    }
    return [...merged.values()];
  }

  listDescriptors(): readonly ImportSourceDescriptor[] {
    return this.listRegistrations().map((reg) => reg.descriptor);
  }

  get(sourceId: string): ImportSourceRegistration | undefined {
    for (const providerMap of this.sandboxByProvider.values()) {
      const hit = providerMap.get(sourceId);
      if (hit) return hit;
    }
    return this.trusted.get(sourceId);
  }

  /** Finds the best matching source for a filename (preferring longest extension like `.sy.zip`). */
  matchByFileName(fileName: string): ImportSourceRegistration | undefined {
    const lower = fileName.toLowerCase();
    let best: { reg: ImportSourceRegistration; extLen: number; sandboxBonus: number } | undefined;
    for (const reg of this.listRegistrations()) {
      const exts = reg.descriptor.inputs.extensions ?? [];
      for (const ext of exts) {
        if (!lower.endsWith(ext)) continue;
        const sandboxBonus = reg.descriptor.domain === 'sandboxed' ? 1 : 0;
        if (
          !best ||
          ext.length > best.extLen ||
          (ext.length === best.extLen && sandboxBonus > best.sandboxBonus)
        ) {
          best = { reg, extLen: ext.length, sandboxBonus };
        }
      }
    }
    return best?.reg;
  }

  /** Finds a source providing conversion for a built-in trusted account connection. */
  findByConnection(connection: ImportProviderId): ImportSourceRegistration | undefined {
    return this.listRegistrations().find(
      (reg) => (reg.descriptor.connection ?? reg.descriptor.inputs.connection) === connection,
    );
  }

  clear(): void {
    this.detachProviderSub?.();
    this.detachProviderSub = undefined;
    this.sandboxBridge = undefined;
    this.trusted.clear();
    this.sandboxByProvider.clear();
    this.listeners.clear();
  }
}
