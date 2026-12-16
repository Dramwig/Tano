// SPDX-License-Identifier: Apache-2.0
import type { CapabilityRequirement, ExecutionDomain } from './types.js';

export interface DependencyGraphNode {
  readonly id: string;
  readonly domain?: ExecutionDomain;
  readonly requires?: readonly CapabilityRequirement[];
  readonly provides?: readonly string[];
}

export interface DependencyGraphOptions {
  /** Capabilities provided directly by the host/kernel outside `nodes`. */
  readonly hostCapabilities?: Iterable<string>;
}

export interface DependencyEdge {
  /** Consumer module ID. */
  readonly from: string;
  /** Provider module ID. */
  readonly to: string;
  /** Capability name creating this edge. */
  readonly capability: string;
  /** True for required capabilities and optional capabilities with `config` bindings. */
  readonly blocking: boolean;
}

export interface DuplicateProviderConflict {
  readonly capability: string;
  readonly providers: readonly string[];
}

export interface MissingProviderDiagnostic {
  readonly moduleId: string;
  readonly capability: string;
  readonly blocking: boolean;
}

export interface DependencyCycle {
  /** Ordered module IDs forming the cycle, ending with the starting module ID. */
  readonly modules: readonly string[];
  /** Capability edges traversed around the cycle. */
  readonly edges: readonly DependencyEdge[];
  /** Human-readable cycle path, e.g. `a --(cap.x)--> b --(cap.y)--> a`. */
  readonly path: string;
}

export interface DependencyGraph {
  readonly nodes: readonly DependencyGraphNode[];
  readonly hostCapabilities: ReadonlySet<string>;
  readonly providerByCapability: ReadonlyMap<string, string>;
  readonly duplicateProviders: readonly DuplicateProviderConflict[];
  readonly missingProviders: readonly MissingProviderDiagnostic[];
  readonly blockingEdges: readonly DependencyEdge[];
  readonly optionalEdges: readonly DependencyEdge[];
  readonly cycles: readonly DependencyCycle[];
  /** Deterministic topological load order (providers before blocking consumers; ties broken by declaration order). */
  readonly topologicalOrder: readonly string[];
  /** Deterministic topological layers for parallel activation (ADR 0003 Q7; modules within a layer have no blocking dependencies on each other). */
  readonly topologicalLevels: readonly (readonly string[])[];
  /** True when there are no duplicate providers and no blocking cycles. */
  readonly ok: boolean;
}

export interface DeactivationPlan {
  /** All affected module IDs in reverse topological order (dependents first, targets last). */
  readonly order: readonly string[];
  /** Explicitly targeted module IDs (subset of `order`). */
  readonly targets: readonly string[];
  /** Transitively affected blocking dependents (subset of `order`, excluding `targets`). */
  readonly dependents: readonly string[];
}

/**
 * Unified dependency predicate (ADR 0003 D9 / W35-02):
 * - Required capabilities (`!optional`) are blocking.
 * - Optional capabilities that carry a declarative `config` binding are also blocking.
 * - Plain optional capabilities (`optional: true` without `config`) are non-blocking links.
 */
export function isBlockingRequirement(req: CapabilityRequirement): boolean {
  return !req.optional || req.config !== undefined;
}

/**
 * Merges capability declarations from a distro entry and a loaded module definition.
 * If either declares a requirement as blocking, the merged requirement remains blocking.
 */
export function mergeModuleCapabilities(
  primary: Pick<DependencyGraphNode, 'requires' | 'provides'>,
  secondary?: Pick<DependencyGraphNode, 'requires' | 'provides'>,
): { readonly requires: readonly CapabilityRequirement[]; readonly provides: readonly string[] } {
  const reqMap = new Map<string, CapabilityRequirement>();
  const addReq = (req: CapabilityRequirement) => {
    const existing = reqMap.get(req.name);
    if (!existing) {
      reqMap.set(req.name, req);
      return;
    }
    const optional = Boolean(existing.optional) && Boolean(req.optional);
    const config = req.config !== undefined ? req.config : existing.config;
    reqMap.set(req.name, {
      name: req.name,
      ...(optional ? { optional: true } : {}),
      ...(config !== undefined ? { config } : {}),
    });
  };
  for (const req of primary.requires ?? []) addReq(req);
  for (const req of secondary?.requires ?? []) addReq(req);

  const provides = [...new Set([...(primary.provides ?? []), ...(secondary?.provides ?? [])])];
  return { requires: [...reqMap.values()], provides };
}

function formatCyclePath(edges: readonly DependencyEdge[]): string {
  if (!edges.length) return '';
  return `${edges[0].from}${edges.map((edge) => ` --(${edge.capability})--> ${edge.to}`).join('')}`;
}

function findBlockingCycles(
  nodeOrder: readonly string[],
  outgoingByConsumer: ReadonlyMap<string, readonly DependencyEdge[]>,
): DependencyCycle[] {
  // 0 = unvisited, 1 = visiting (on stack), 2 = visited
  const state = new Map<string, 0 | 1 | 2>();
  const stackNodes: string[] = [];
  const stackEdges: DependencyEdge[] = [];
  const cycles: DependencyCycle[] = [];
  const seenKeys = new Set<string>();

  const visit = (nodeId: string) => {
    state.set(nodeId, 1);
    stackNodes.push(nodeId);

    for (const edge of outgoingByConsumer.get(nodeId) ?? []) {
      const nextState = state.get(edge.to) ?? 0;
      if (nextState === 0) {
        stackEdges.push(edge);
        visit(edge.to);
        stackEdges.pop();
      } else if (nextState === 1) {
        const startIdx = stackNodes.indexOf(edge.to);
        if (startIdx >= 0) {
          const cycleEdges = [...stackEdges.slice(startIdx), edge];
          const cycleModules = [...stackNodes.slice(startIdx), edge.to];
          // Canonicalize cycle key by rotating to lexicographically smallest module ID
          const body = cycleModules.slice(0, -1);
          let minIdx = 0;
          for (let i = 1; i < body.length; i++) {
            if (body[i] < body[minIdx]) minIdx = i;
          }
          const canonical = [
            ...body.slice(minIdx),
            ...body.slice(0, minIdx),
          ].join('->');
          if (!seenKeys.has(canonical)) {
            seenKeys.add(canonical);
            const rotatedModules = [...body.slice(minIdx), ...body.slice(0, minIdx), body[minIdx]];
            const rotatedEdges = [...cycleEdges.slice(minIdx), ...cycleEdges.slice(0, minIdx)];
            cycles.push({
              modules: rotatedModules,
              edges: rotatedEdges,
              path: formatCyclePath(rotatedEdges),
            });
          }
        }
      }
    }

    stackNodes.pop();
    state.set(nodeId, 2);
  };

  for (const id of nodeOrder) {
    if ((state.get(id) ?? 0) === 0) {
      visit(id);
    }
  }
  return cycles;
}

/**
 * Builds a deterministic, product-agnostic module dependency graph.
 * - Duplicate providers (including conflicts with `hostCapabilities` or two modules providing
 *   the same capability) are reported in `duplicateProviders`.
 * - Missing providers are reported in `missingProviders` (distinguishing blocking vs optional).
 * - Blocking cycles are reported in `cycles` with exact module & capability paths.
 * - `topologicalOrder` places providers before their blocking consumers while preserving
 *   declaration order for independent / same-layer modules.
 */
export function buildDependencyGraph(
  nodes: readonly DependencyGraphNode[],
  options: DependencyGraphOptions = {},
): DependencyGraph {
  const hostCapabilities = new Set<string>(options.hostCapabilities ?? []);
  const declarationIndex = new Map<string, number>();
  const nodeIds: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const id = nodes[i].id;
    if (!declarationIndex.has(id)) {
      declarationIndex.set(id, i);
      nodeIds.push(id);
    }
  }

  // 1. Collect capability providers and detect duplicates.
  const providersByCap = new Map<string, string[]>();
  for (const node of nodes) {
    for (const cap of node.provides ?? []) {
      const list = providersByCap.get(cap) ?? [];
      if (!list.includes(node.id)) list.push(node.id);
      providersByCap.set(cap, list);
    }
  }

  const providerByCapability = new Map<string, string>();
  const duplicateProviders: DuplicateProviderConflict[] = [];
  for (const [capability, providers] of providersByCap) {
    if (providers.length > 1) {
      duplicateProviders.push({ capability, providers: [...providers] });
    }
    providerByCapability.set(capability, providers[0]);
  }

  // 2. Classify edges and missing providers.
  const blockingEdges: DependencyEdge[] = [];
  const optionalEdges: DependencyEdge[] = [];
  const missingProviders: MissingProviderDiagnostic[] = [];
  const outgoingBlocking = new Map<string, DependencyEdge[]>();

  // For Kahn's topological sort: provider -> consumers that depend on provider.
  const dependentsByProvider = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();
  for (const id of nodeIds) {
    inDegree.set(id, 0);
    dependentsByProvider.set(id, new Set());
    outgoingBlocking.set(id, []);
  }

  for (const node of nodes) {
    for (const req of node.requires ?? []) {
      const blocking = isBlockingRequirement(req);
      const providerId = providerByCapability.get(req.name);
      if (providerId === undefined) {
        if (!hostCapabilities.has(req.name)) {
          missingProviders.push({ moduleId: node.id, capability: req.name, blocking });
        }
        continue;
      }
      const edge: DependencyEdge = {
        from: node.id,
        to: providerId,
        capability: req.name,
        blocking,
      };
      if (blocking) {
        blockingEdges.push(edge);
        outgoingBlocking.get(node.id)!.push(edge);
        // Distinct provider -> consumer dependency for in-degree (avoid double-counting multiple caps from same provider)
        const depSet = dependentsByProvider.get(providerId)!;
        if (!depSet.has(node.id)) {
          depSet.add(node.id);
          inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
        }
      } else {
        optionalEdges.push(edge);
      }
    }
  }

  // 3. Detect blocking cycles.
  const cycles = findBlockingCycles(nodeIds, outgoingBlocking);

  // 4. Deterministic Kahn topological sort (lowest declaration index first among ready nodes).
  const levelInDegree = new Map(inDegree);
  const ready: string[] = nodeIds.filter((id) => (inDegree.get(id) ?? 0) === 0);
  const sortReady = () =>
    ready.sort((a, b) => (declarationIndex.get(a) ?? 0) - (declarationIndex.get(b) ?? 0));
  sortReady();

  const topologicalOrder: string[] = [];
  while (ready.length > 0) {
    const current = ready.shift()!;
    topologicalOrder.push(current);
    let added = false;
    for (const dependent of dependentsByProvider.get(current) ?? []) {
      const nextDeg = (inDegree.get(dependent) ?? 0) - 1;
      inDegree.set(dependent, nextDeg);
      if (nextDeg === 0) {
        ready.push(dependent);
        added = true;
      }
    }
    if (added) sortReady();
  }

  // 5. Layered Kahn topological sort for parallel same-layer activation (ADR 0003 Q7).
  // Include acyclic optional edges as soft layer constraints so optional providers activate
  // before their consumers when both are starting, without ever introducing cycles.
  const levelDependents = new Map<string, Set<string>>();
  for (const id of nodeIds) {
    levelDependents.set(id, new Set(dependentsByProvider.get(id)));
  }
  const canReach = (start: string, target: string): boolean => {
    if (start === target) return true;
    const visited = new Set<string>([start]);
    const queue = [start];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const next of levelDependents.get(cur) ?? []) {
        if (next === target) return true;
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  };
  for (const edge of optionalEdges) {
    const depSet = levelDependents.get(edge.to)!;
    if (!depSet.has(edge.from) && !canReach(edge.from, edge.to)) {
      depSet.add(edge.from);
      levelInDegree.set(edge.from, (levelInDegree.get(edge.from) ?? 0) + 1);
    }
  }

  const topologicalLevels: string[][] = [];
  let currentLevel = nodeIds
    .filter((id) => (levelInDegree.get(id) ?? 0) === 0)
    .sort((a, b) => (declarationIndex.get(a) ?? 0) - (declarationIndex.get(b) ?? 0));
  while (currentLevel.length > 0) {
    topologicalLevels.push(currentLevel);
    const nextLevel: string[] = [];
    for (const current of currentLevel) {
      for (const dependent of levelDependents.get(current) ?? []) {
        const nextDeg = (levelInDegree.get(dependent) ?? 0) - 1;
        levelInDegree.set(dependent, nextDeg);
        if (nextDeg === 0) {
          nextLevel.push(dependent);
        }
      }
    }
    nextLevel.sort((a, b) => (declarationIndex.get(a) ?? 0) - (declarationIndex.get(b) ?? 0));
    currentLevel = nextLevel;
  }

  return {
    nodes,
    hostCapabilities,
    providerByCapability,
    duplicateProviders,
    missingProviders,
    blockingEdges,
    optionalEdges,
    cycles,
    topologicalOrder,
    topologicalLevels,
    ok: duplicateProviders.length === 0 && cycles.length === 0,
  };
}

/**
 * Computes the transitive blocking-dependent closure for deactivating `targetIds`,
 * ordered in reverse topological order (dependents before their providers, each node once).
 * Plain optional links are excluded from the blocking closure.
 */
export function computeDeactivationOrder(
  graph: DependencyGraph,
  targetIds: Iterable<string>,
): DeactivationPlan {
  const known = new Set(graph.nodes.map((node) => node.id));
  const targets = [...new Set(targetIds)].filter((id) => known.has(id));
  const targetSet = new Set(targets);

  const blockingDependents = new Map<string, Set<string>>();
  for (const edge of graph.blockingEdges) {
    let set = blockingDependents.get(edge.to);
    if (!set) {
      set = new Set();
      blockingDependents.set(edge.to, set);
    }
    set.add(edge.from);
  }

  // BFS to find full affected closure.
  const affected = new Set<string>(targets);
  const queue = [...targets];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const dep of blockingDependents.get(current) ?? []) {
      if (!affected.has(dep)) {
        affected.add(dep);
        queue.push(dep);
      }
    }
  }

  // Order in reverse topological order (with fallback to reverse declaration order if cycles exist).
  const topoRank = new Map<string, number>();
  graph.topologicalOrder.forEach((id, idx) => topoRank.set(id, idx));
  const declRank = new Map<string, number>();
  graph.nodes.forEach((node, idx) => declRank.set(node.id, idx));

  const order = [...affected].sort((a, b) => {
    const rankA = topoRank.get(a);
    const rankB = topoRank.get(b);
    if (rankA !== undefined && rankB !== undefined && rankA !== rankB) {
      return rankB - rankA;
    }
    return (declRank.get(b) ?? 0) - (declRank.get(a) ?? 0);
  });

  const dependents = order.filter((id) => !targetSet.has(id));
  return { order, targets, dependents };
}

/**
 * Lists non-blocking optional-linked dependents of `providerIds` (deduplicated, in topological order).
 */
export function listOptionalDependents(
  graph: DependencyGraph,
  providerIds: Iterable<string>,
): readonly string[] {
  const providers = new Set(providerIds);
  const linked = new Set<string>();
  for (const edge of graph.optionalEdges) {
    if (providers.has(edge.to) && !providers.has(edge.from)) {
      linked.add(edge.from);
    }
  }
  const topoRank = new Map<string, number>();
  graph.topologicalOrder.forEach((id, idx) => topoRank.set(id, idx));
  return [...linked].sort((a, b) => (topoRank.get(a) ?? 0) - (topoRank.get(b) ?? 0));
}

/**
 * Evaluates whether staging/loading `candidate` (replacing any existing node with the same ID)
 * would introduce duplicate capability providers or blocking dependency cycles.
 */
export function checkCandidateGraph(
  existingNodes: readonly DependencyGraphNode[],
  candidate: DependencyGraphNode,
  options: DependencyGraphOptions = {},
): DependencyGraph {
  const merged = existingNodes.filter((node) => node.id !== candidate.id);
  merged.push(candidate);
  return buildDependencyGraph(merged, options);
}
