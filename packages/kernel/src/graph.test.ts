// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  buildDependencyGraph,
  checkCandidateGraph,
  computeDeactivationOrder,
  createKernel,
  isBlockingRequirement,
  KERNEL_ABI_VERSION,
  listOptionalDependents,
  mergeModuleCapabilities,
  type DependencyGraphNode,
  type SandboxExecutor,
} from './index';

describe('W35-02 dependency graph & unified requirement predicates', () => {
  it('classifies required and optional-with-config as blocking, plain optional as non-blocking', () => {
    expect(isBlockingRequirement({ name: 'a.cap' })).toBe(true);
    expect(isBlockingRequirement({ name: 'a.cap', optional: false })).toBe(true);
    expect(isBlockingRequirement({ name: 'a.cap', optional: true, config: { x: 1 } })).toBe(true);
    expect(isBlockingRequirement({ name: 'a.cap', optional: true })).toBe(false);
  });

  it('merges entry and module declarations while keeping blocking requirements blocking', () => {
    const merged = mergeModuleCapabilities(
      {
        requires: [{ name: 'cap.a', optional: true }, { name: 'cap.b' }],
        provides: ['out.one'],
      },
      {
        requires: [{ name: 'cap.a' }, { name: 'cap.c', optional: true, config: { k: 'v' } }],
        provides: ['out.one', 'out.two'],
      },
    );
    expect(merged.provides).toEqual(['out.one', 'out.two']);
    expect(merged.requires).toEqual([
      { name: 'cap.a' },
      { name: 'cap.b' },
      { name: 'cap.c', optional: true, config: { k: 'v' } },
    ]);
  });

  it('produces deterministic topological order for chains, diamonds, independent nodes, and reverse declarations', () => {
    // Declared in reverse order: leaf -> midA / midB -> base, plus independent node
    const nodes: DependencyGraphNode[] = [
      { id: 'leaf', requires: [{ name: 'cap.mid-a' }, { name: 'cap.mid-b' }] },
      { id: 'mid-b', provides: ['cap.mid-b'], requires: [{ name: 'cap.base' }] },
      { id: 'solo' },
      { id: 'mid-a', provides: ['cap.mid-a'], requires: [{ name: 'cap.base' }] },
      { id: 'base', provides: ['cap.base'], requires: [{ name: 'host.cap' }] },
    ];

    const graph = buildDependencyGraph(nodes, { hostCapabilities: ['host.cap'] });
    expect(graph.ok).toBe(true);
    expect(graph.duplicateProviders).toEqual([]);
    expect(graph.missingProviders).toEqual([]);
    expect(graph.cycles).toEqual([]);

    // Independent nodes and same-layer nodes keep deterministic declaration order:
    // solo (idx 2) and base (idx 4) are ready first -> solo, then base unlocks mid-b (idx 1) and mid-a (idx 3) -> mid-b, mid-a -> leaf
    expect(graph.topologicalOrder).toEqual(['solo', 'base', 'mid-b', 'mid-a', 'leaf']);
    // Layered topological groups for parallel same-layer activation (ADR 0003 Q7):
    expect(graph.topologicalLevels).toEqual([
      ['solo', 'base'],
      ['mid-b', 'mid-a'],
      ['leaf'],
    ]);

    // Deactivating base must visit diamond shared node `leaf` exactly once, in reverse topological order
    const plan = computeDeactivationOrder(graph, ['base']);
    expect(plan.targets).toEqual(['base']);
    expect(plan.dependents).toEqual(['leaf', 'mid-a', 'mid-b']);
    expect(plan.order).toEqual(['leaf', 'mid-a', 'mid-b', 'base']);
    expect(new Set(plan.order).size).toBe(plan.order.length);
  });

  it('explains missing providers (blocking vs optional) and reports duplicate providers as errors', () => {
    const nodes: DependencyGraphNode[] = [
      { id: 'p1', provides: ['dup.cap'] },
      { id: 'p2', provides: ['dup.cap'] },
      {
        id: 'consumer',
        requires: [
          { name: 'missing.hard' },
          { name: 'missing.soft', optional: true },
          { name: 'host.provided' },
        ],
      },
    ];

    const graph = buildDependencyGraph(nodes, { hostCapabilities: ['host.provided'] });
    expect(graph.ok).toBe(false);
    expect(graph.duplicateProviders).toEqual([
      { capability: 'dup.cap', providers: ['p1', 'p2'] },
    ]);
    expect(graph.missingProviders).toEqual([
      { moduleId: 'consumer', capability: 'missing.hard', blocking: true },
      { moduleId: 'consumer', capability: 'missing.soft', blocking: false },
    ]);
  });

  it('detects blocking cycles (including optional-with-config bindings) with exact module and capability path', () => {
    const nodes: DependencyGraphNode[] = [
      { id: 'alpha', provides: ['cap.alpha'], requires: [{ name: 'cap.beta' }] },
      { id: 'beta', provides: ['cap.beta'], requires: [{ name: 'cap.gamma', optional: true, config: { bind: true } }] },
      { id: 'gamma', provides: ['cap.gamma'], requires: [{ name: 'cap.alpha' }] },
    ];

    const graph = buildDependencyGraph(nodes);
    expect(graph.ok).toBe(false);
    expect(graph.cycles).toHaveLength(1);
    expect(graph.cycles[0].modules).toEqual(['alpha', 'beta', 'gamma', 'alpha']);
    expect(graph.cycles[0].path).toBe('alpha --(cap.beta)--> beta --(cap.gamma)--> gamma --(cap.alpha)--> alpha');
  });

  it('does not treat plain optional links as deadlocks or include them in blocking deactivation closures', () => {
    const nodes: DependencyGraphNode[] = [
      { id: 'a', provides: ['cap.a'], requires: [{ name: 'cap.b', optional: true }] },
      { id: 'b', provides: ['cap.b'], requires: [{ name: 'cap.a', optional: true }] },
      { id: 'c', requires: [{ name: 'cap.a' }] },
    ];

    const graph = buildDependencyGraph(nodes);
    expect(graph.ok).toBe(true);
    expect(graph.cycles).toEqual([]);
    // Mutual optional links remain acyclic across topological levels and cover all nodes
    expect(graph.topologicalLevels.flat().sort()).toEqual(['a', 'b', 'c']);
    expect(graph.topologicalOrder).toEqual(['a', 'b', 'c']);

    const plan = computeDeactivationOrder(graph, ['a']);
    expect(plan.order).toEqual(['c', 'a']);
    expect(plan.dependents).toEqual(['c']);
    expect(listOptionalDependents(graph, ['a'])).toEqual(['b']);
  });

  it('checks candidate graph replacements cleanly', () => {
    const existing: DependencyGraphNode[] = [
      { id: 'a', provides: ['cap.a'] },
      { id: 'b', provides: ['cap.b'], requires: [{ name: 'cap.a' }] },
    ];
    const cyclic = checkCandidateGraph(existing, {
      id: 'a',
      provides: ['cap.a'],
      requires: [{ name: 'cap.b' }],
    });
    expect(cyclic.ok).toBe(false);
    expect(cyclic.cycles[0].path).toContain('a --(cap.b)--> b --(cap.a)--> a');
  });

  it('reports blocking dependency cycles and duplicate providers during runtime sandbox stage()', async () => {
    const noopExecutor: SandboxExecutor = {
      start: () => ({
        ready: Promise.resolve(),
        call: async () => null,
        ping: async () => {},
        probe: async () => ({ emptyRender: false, rootRect: { width: 100, height: 100 } }),
        terminate: () => {},
      }),
    };
    const kernel = createKernel({
      sandboxExecutor: noopExecutor,
      bootGuard: { read: () => [], setPending: () => {} },
    });
    await kernel.load({
      manifest: {
        id: 'mod.existing',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'factory',
        domain: 'trusted',
        provides: ['cap.existing'],
      },
      activate(ctx) {
        ctx.provide('cap.existing', {});
      },
    });

    // 1. Self-cycle on staged sandbox module
    const cyclicStage = await kernel.stage({
      manifest: {
        id: 'mod.cyclic',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'user',
        domain: 'sandboxed',
        provides: ['cap.cyclic'],
        requires: [{ name: 'cap.cyclic' }],
      },
      worker: 'self.onmessage = () => {};',
    });
    expect(cyclicStage.ok).toBe(false);
    expect(
      cyclicStage.report.errors.some(
        (issue) =>
          issue.code === 'dependency_cycle' &&
          issue.message.includes('mod.cyclic --(cap.cyclic)--> mod.cyclic'),
      ),
    ).toBe(true);

    // 2. Duplicate capability provider against active module
    const dupStage = await kernel.stage({
      manifest: {
        id: 'mod.dup',
        version: '1.0.0',
        abi: KERNEL_ABI_VERSION,
        origin: 'user',
        domain: 'sandboxed',
        provides: ['cap.existing'],
      },
      worker: 'self.onmessage = () => {};',
    });
    expect(dupStage.ok).toBe(false);
    expect(
      dupStage.report.errors.some(
        (issue) =>
          issue.code === 'duplicate_capability_provider' &&
          issue.message.includes('cap.existing') &&
          issue.message.includes('mod.existing'),
      ),
    ).toBe(true);
  });
});
