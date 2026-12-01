/**
 * Paradigm-Agnostic Pluggable Long-Term Memory Protocol for Tano Agent Harness.
 *
 * Designed to host any memory architecture interchangeably via plugins:
 * - Flat Markdown / notes (`MEMORY.md`, `tier: "note"`)
 * - Vector / RAG flat memory (e.g. Mem0, `architecture: "vector"`)
 * - Knowledge-graph / episodic memory (e.g. Zep / GraphRAG, `architecture: "graph"`)
 * - Multi-layer reversible memory (e.g. L0-L3 progressive stack, `architecture: "layered"`)
 */
export type MemoryTier = string;

export interface MemoryEvidenceRef {
  /** Source session ID (for raw dialogue grounding). */
  sessionId?: string;
  /** Source message ID inside the session. */
  messageId?: string;
  /** Related or lower-tier memory record ID (for multi-layer / graph providers). */
  memoryId?: string;
  /** Short verbatim excerpt supporting this memory. */
  excerpt?: string;
}

export interface MemoryRecord {
  id: string;
  workspaceId: string;
  /** Optional paradigm-specific tier or kind (e.g. "note", "fact", "episode", "L1", "L2", "L3"). */
  tier?: MemoryTier;
  /** Optional scene/topic/project cluster key. */
  scene?: string;
  content: string;
  tags?: string[];
  evidenceRefs?: MemoryEvidenceRef[];
  confidence?: number;
  metadata?: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
}

export interface MemoryRecallQuery {
  workspaceId: string;
  query: string;
  tiers?: readonly MemoryTier[];
  scene?: string;
  limit?: number;
}

export interface MemoryRecallResult {
  providerId: string;
  /** Optional high-level user/workspace profile summary if the provider maintains one. */
  profileSummary?: string;
  items: MemoryRecord[];
}

export interface MemoryWriteInput {
  workspaceId: string;
  /** Optional tier/category; providers that don't use tiers may ignore or default it. */
  tier?: MemoryTier;
  content: string;
  scene?: string;
  tags?: string[];
  evidenceRefs?: MemoryEvidenceRef[];
  confidence?: number;
  metadata?: Record<string, unknown>;
  expiresAt?: number;
}

export interface MemoryTraceNode {
  record: MemoryRecord;
  depth: number;
}

export interface MemoryTraceChain {
  rootId: string;
  nodes: MemoryTraceNode[];
  rawEvidence: MemoryEvidenceRef[];
}

export interface MemoryConsolidationInput {
  workspaceId: string;
  sessionId: string;
  messages: readonly { id: string; role: 'user' | 'assistant'; content: string; createdAt: number }[];
}

export interface MemoryConsolidationResult {
  createdIds: string[];
  updatedIds: string[];
}

export interface MemoryProviderDescriptor {
  id: string;
  name: string;
  description: string;
  /** Optional architecture hint (e.g. "flat", "vector", "graph", "layered"). */
  architecture?: string;
  /** Optional list of tiers/kinds supported by this provider. */
  supportedTiers?: readonly MemoryTier[];
  /** Optional plugin ID if supplied by an installed v2 plugin. */
  pluginId?: string;
}

export interface MemoryProvider extends MemoryProviderDescriptor {
  recall(query: MemoryRecallQuery): Promise<MemoryRecallResult>;
  store(input: MemoryWriteInput): Promise<MemoryRecord>;
  forget(workspaceId: string, memoryId: string): Promise<{ removed: boolean }>;
  /** Optional reversible evidence-chain tracing (for multi-layer / graph providers). */
  trace?(workspaceId: string, memoryId: string): Promise<MemoryTraceChain>;
  list?(workspaceId: string, tier?: MemoryTier): Promise<MemoryRecord[]>;
  consolidate?(input: MemoryConsolidationInput): Promise<MemoryConsolidationResult>;
}
