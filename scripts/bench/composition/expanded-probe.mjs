// SPDX-License-Identifier: Apache-2.0
// Observation and old-revision rejection checks for disposable browser and desktop builds.
import assert from 'node:assert/strict';

const oldActions = process.argv.includes('--actions') ? `
        window.__assertOldActions = async (nodes, expectedRevision) => {
          const host = uiTreeHosts.get(pinia);
          if (!Number.isSafeInteger(expectedRevision) || expectedRevision >= (await host.query({limit:1})).revision)
            throw Error('Only superseded revisions can be tested');
          const results = [];
          for (const [key, ref, ...actions] of nodes) {
            for (const action of actions) {
              for (const nodeId of [key, ref]) {
                const reply = await host.act({nodeId, expectedRevision, action}, {access:'review'});
                if (reply.ok !== false || reply.status !== 'denied' || reply.code !== 'stale_revision')
                  throw Error('Old action not retired: ' + key + ' ' + action + ' ' + reply.code);
                results.push([nodeId,action,reply.code,reply.revision]);
              }
            }
          }
          return results;
        };
` : '';

export const expandedProbe = `
${oldActions}
        window.__inspectExpanded = async () => {
          const host = uiTreeHosts.get(pinia);
          const result = await host.query({limit:100});
          // The public query is capped at 100 results. Read each observed
          // kind independently, requiring an exact total and revision match.
          const matches = new Map(result.matches.map(node => [node.id, node]));
          if (result.truncated) {
            for (const kind of new Set(result.matches.map(node => node.kind))) {
              const part = await host.query({kind,limit:100});
              if (part.revision !== result.revision || part.truncated) throw Error('incomplete partition: ' + kind);
              for (const node of part.matches) {
                const prior = matches.get(node.id);
                if (prior && prior.ref !== node.ref) throw Error('reference changed for ' + node.id);
                matches.set(node.id,node);
              }
            }
          }
          return { revision: result.revision, truncated: matches.size !== result.totalMatched || (result.truncated && result.totalMatched <= 100),
            total: result.totalMatched, nodes: [...matches.values()].map(node => [node.id, node.ref, ...(node.actions ?? []).slice().sort()]) };
        };
        window.__checkOldRef = async (nodeId, expectedRevision) =>
          (await uiTreeHosts.get(pinia).visualState({ nodeId, expectedRevision })).code;
`;

export async function probeActions(page, retired, revision) {
  // A module without a visible action can leave the entire tree unchanged.
  if (!retired.some(node => node.length > 2)) return [];
  return page.evaluate(([nodes, rev]) => window.__assertOldActions(nodes, rev), [retired, revision]);
}

export function checkExpanded(state) {
    assert.ok(Number.isSafeInteger(state.tree.revision));
    assert.equal(state.tree.revision, state.expanded.revision, 'shell changed during expansion');
    const { nodes, truncated, total } = state.expanded;
    assert.equal(truncated, false, 'incomplete expanded tree of ' + total);
    assert.equal(nodes.length, total);
    assert.equal(new Set(nodes.map(([id]) => id)).size, total);
    assert.equal(new Set(nodes.map(([,ref]) => ref)).size, total);
    assert.ok(nodes.every(([,ref]) => /^n[1-9][0-9]*$/.test(ref)));
}
