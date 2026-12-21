import { posix as path } from 'node:path';

// ADR 0005 appendix B. Distro wiring and host adapters are outside these domains.
const domains = new Set([
  'assistant', 'data-tables', 'documents', 'execution', 'files', 'git',
  'import', 'mail', 'objects', 'office-preview', 'plan-sync', 'plans',
  'plugins', 'ssh', 'suggestions', 'templates', 'ui-tree', 'updates',
]);

export function collectL2Edges(edges, source, imports) {
  const from = source.split('/')[0];
  if (!domains.has(from) || /\.(test|spec)(\.[^/]+)?\.\w+$/.test(source)) return;
  for (const { specifier } of imports) {
    if (!specifier.startsWith('.')) continue;
    const resource = specifier.replaceAll('\\', '/').split(/[?#]/)[0];
    const target = path.join(path.dirname(source), resource).split('/')[0].toLowerCase();
    if (target === from || !domains.has(target)) continue;
    if (!edges.has(source)) edges.set(source, new Set());
    edges.get(source).add(target);
  }
}

export function checkL2Ratchet(edges, entries) {
  const file = 'scripts/check/l2-domain-ratchet.json';
  const failures = [];
  for (const [source, targets] of edges) {
    for (const target of targets) {
      if (!Array.isArray(entries[source]) || !entries[source].includes(target)) {
        failures.push(`packages/distro-docs/src/${source}: disallowed L2 import into ${target} (ADR 0005 D4; use capabilities or protocol types)`);
      }
    }
  }
  for (const [source, targets] of Object.entries(entries)) {
    if (!Array.isArray(targets) || !targets.length || new Set(targets).size !== targets.length) {
      failures.push(`${file}: invalid or duplicate targets for ${source}`);
      continue;
    }
    for (const target of targets) {
      if (!edges.get(source)?.has(target)) {
        failures.push(`${file}: stale entry (${source} -> ${target}); remove it to tighten ADR 0005 D4 isolation`);
      }
    }
  }
  return failures;
}
