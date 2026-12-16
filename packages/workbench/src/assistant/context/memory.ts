import type {
  MemoryProvider,
  MemoryProviderDescriptor,
  MemoryRecallQuery,
  MemoryRecallResult,
  MemoryRecord,
  MemoryTier,
  MemoryTraceChain,
  MemoryTraceNode,
  MemoryWriteInput,
} from '@tano.page/protocol';

const BUILTIN_MEMORY_PROVIDER_ID = 'tano.builtin.layered-memory';
const ACTIVE_PROVIDER_STORAGE_KEY = 'tano.preference.assistantMemoryProvider';
const MEMORY_DATA_STORAGE_PREFIX = 'tano.assistant.memory.v1.';
const MAX_RECORDS_PER_WORKSPACE = 500;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s,.;:!?()[\]{}"'`/\\|<>，。！？；：、（）【】]+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2);
}

function scoreRecord(record: MemoryRecord, queryTokens: readonly string[], scene?: string): number {
  let score = 0;
  const hay = `${record.content} ${(record.tags ?? []).join(' ')} ${record.scene ?? ''}`.toLowerCase();
  for (const tok of queryTokens) {
    if (hay.includes(tok)) score += 3;
  }
  if (scene && record.scene && record.scene.toLowerCase() === scene.toLowerCase()) {
    score += 5;
  }
  // Tier boost: L3 profile & L2 scene clusters give strong contextual grounding
  if (record.tier === 'L3') score += 2;
  if (record.tier === 'L2') score += 1.5;
  // Slight recency tie-breaker
  score += Math.min(1, record.updatedAt / 1e14);
  return score;
}

/**
 * Built-in File/LocalStorage-backed 4-Layer Memory Provider (L0-L3).
 * Provides out-of-the-box reversible memory with evidence chains, while allowing
 * any external plugin (e.g. Tencent 4-Layer SQLite-vec / Cloud Memory / Mem0) to
 * register and replace the active provider via `MemoryProviderRegistry`.
 */
export class LayeredMemoryProvider implements MemoryProvider {
  readonly id = BUILTIN_MEMORY_PROVIDER_ID;
  readonly name = 'Tano 本地可回溯记忆（默认）';
  readonly description = '内置轻量本地记忆引擎，支持自由分层或 L0-L3 渐进式可回溯证据链，可随时替换为其他记忆插件';
  readonly architecture = 'layered';
  readonly supportedTiers: readonly MemoryTier[] = ['L0', 'L1', 'L2', 'L3'];

  private fallbackStore = new Map<string, MemoryRecord[]>();

  private load(workspaceId: string): MemoryRecord[] {
    const key = `${MEMORY_DATA_STORAGE_PREFIX}${workspaceId}`;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) return parsed as MemoryRecord[];
        }
      }
    } catch {
      /* Ignore storage errors and use in-memory fallback */
    }
    return this.fallbackStore.get(workspaceId) ?? [];
  }

  private save(workspaceId: string, records: MemoryRecord[]) {
    const trimmed = records.slice(-MAX_RECORDS_PER_WORKSPACE);
    this.fallbackStore.set(workspaceId, trimmed);
    const key = `${MEMORY_DATA_STORAGE_PREFIX}${workspaceId}`;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, JSON.stringify(trimmed));
      }
    } catch {
      /* Ignore storage quota errors */
    }
  }

  async list(workspaceId: string, tier?: MemoryTier): Promise<MemoryRecord[]> {
    const now = Date.now();
    const all = this.load(workspaceId).filter(r => !r.expiresAt || r.expiresAt > now);
    return tier ? all.filter(r => r.tier === tier) : all;
  }

  async recall(query: MemoryRecallQuery): Promise<MemoryRecallResult> {
    const all = await this.list(query.workspaceId);
    const l3Items = all.filter(r => r.tier === 'L3');
    const profileSummary = l3Items.length
      ? l3Items.map(item => `- ${item.content}`).join('\n')
      : undefined;

    const allowedTiers = query.tiers?.length ? new Set(query.tiers) : null;
    const candidates = all.filter(r => (!allowedTiers || (r.tier !== undefined && allowedTiers.has(r.tier))) && r.tier !== 'L3');
    const tokens = tokenize(query.query);
    const limit = Math.max(1, Math.min(20, query.limit ?? 8));

    const ranked = candidates
      .map(record => ({ record, score: scoreRecord(record, tokens, query.scene) }))
      .filter(entry => !tokens.length || entry.score > 1)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(entry => entry.record);

    return {
      providerId: this.id,
      ...(profileSummary ? { profileSummary } : {}),
      items: ranked,
    };
  }

  async store(input: MemoryWriteInput): Promise<MemoryRecord> {
    const content = input.content.trim();
    if (!content) throw new Error('记忆内容不能为空');
    const now = Date.now();
    const record: MemoryRecord = {
      id: `mem_${crypto.randomUUID().slice(0, 12)}`,
      workspaceId: input.workspaceId,
      tier: input.tier?.trim() || 'note',
      ...(input.scene?.trim() ? { scene: input.scene.trim() } : {}),
      content: content.slice(0, 4000),
      ...(input.tags?.length ? { tags: [...new Set(input.tags.map(t => t.trim()).filter(Boolean))].slice(0, 12) } : {}),
      ...(input.evidenceRefs?.length ? { evidenceRefs: input.evidenceRefs.slice(0, 12) } : {}),
      confidence: typeof input.confidence === 'number' ? Math.max(0, Math.min(1, input.confidence)) : 1,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      createdAt: now,
      updatedAt: now,
      ...(typeof input.expiresAt === 'number' ? { expiresAt: input.expiresAt } : {}),
    };
    const existing = this.load(input.workspaceId);
    existing.push(record);
    this.save(input.workspaceId, existing);
    return record;
  }

  async trace(workspaceId: string, memoryId: string): Promise<MemoryTraceChain> {
    const all = this.load(workspaceId);
    const byId = new Map(all.map(r => [r.id, r]));
    const root = byId.get(memoryId);
    if (!root) throw new Error(`未找到记忆记录：${memoryId}`);

    const nodes: MemoryTraceNode[] = [];
    const rawEvidence: NonNullable<MemoryRecord['evidenceRefs']> = [];
    const visited = new Set<string>();
    const queue: { record: MemoryRecord; depth: number }[] = [{ record: root, depth: 0 }];

    while (queue.length && nodes.length < 32) {
      const { record, depth } = queue.shift()!;
      if (visited.has(record.id)) continue;
      visited.add(record.id);
      nodes.push({ record, depth });
      for (const ref of record.evidenceRefs ?? []) {
        if (ref.sessionId || ref.messageId) {
          rawEvidence.push(ref);
        }
        if (ref.memoryId && byId.has(ref.memoryId) && !visited.has(ref.memoryId)) {
          queue.push({ record: byId.get(ref.memoryId)!, depth: depth + 1 });
        }
      }
    }

    return { rootId: memoryId, nodes, rawEvidence };
  }

  async forget(workspaceId: string, memoryId: string): Promise<{ removed: boolean }> {
    const existing = this.load(workspaceId);
    const next = existing.filter(r => r.id !== memoryId);
    if (next.length === existing.length) return { removed: false };
    this.save(workspaceId, next);
    return { removed: true };
  }
}

/**
 * Pluggable Memory Provider Registry.
 * Allows switching between the built-in 4-layer provider and any plugin-registered
 * memory engine (such as Tencent 4-Layer Cloud/SQLite-vec, Mem0, Zep, etc.).
 */
export class MemoryProviderRegistry {
  private providers = new Map<string, MemoryProvider>();
  private activeId: string;

  constructor(defaultProvider: MemoryProvider = new LayeredMemoryProvider()) {
    this.providers.set(defaultProvider.id, defaultProvider);
    this.activeId = this.loadPreferredId() ?? defaultProvider.id;
    if (!this.providers.has(this.activeId)) {
      this.activeId = defaultProvider.id;
    }
  }

  private loadPreferredId(): string | null {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(ACTIVE_PROVIDER_STORAGE_KEY) : null;
    } catch {
      return null;
    }
  }

  register(provider: MemoryProvider) {
    this.providers.set(provider.id, provider);
  }

  unregister(providerId: string) {
    if (providerId === BUILTIN_MEMORY_PROVIDER_ID) return;
    this.providers.delete(providerId);
    if (this.activeId === providerId) {
      this.activeId = BUILTIN_MEMORY_PROVIDER_ID;
    }
  }

  setActive(providerId: string) {
    if (!this.providers.has(providerId)) {
      throw new Error(`未注册的记忆引擎：${providerId}`);
    }
    this.activeId = providerId;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(ACTIVE_PROVIDER_STORAGE_KEY, providerId);
      }
    } catch {
      /* Ignore */
    }
  }

  listDescriptors(): MemoryProviderDescriptor[] {
    return [...this.providers.values()].map(p => ({
      id: p.id,
      name: p.name,
      description: p.description,
      supportedTiers: p.supportedTiers,
      ...(p.pluginId ? { pluginId: p.pluginId } : {}),
    }));
  }

  active(): MemoryProvider {
    return this.providers.get(this.activeId) ?? this.providers.get(BUILTIN_MEMORY_PROVIDER_ID)!;
  }
}

export const memoryRegistry = new MemoryProviderRegistry();
