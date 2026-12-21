import { expect, it } from 'vitest';
import { collectModuleSpecifiers } from './module-specifiers.mjs';
import { checkL2Ratchet, collectL2Edges } from './l2-domains.mjs';

function audit(files, baseline = {}) {
  const edges = new Map();
  for (const [source, text] of Object.entries(files)) {
    collectL2Edges(edges, source, collectModuleSpecifiers(source, text, true));
  }
  return checkL2Ratchet(edges, baseline);
}

it('counts each source → target domain once, across Vue scripts and import kinds', () => {
  const source = 'mail/ui/Panel.vue';
  const files = { [source]: `
    <script lang="ts">import type { Day } from '../../plans/calendar'</script>
    <script setup lang="ts">
      import '../../plans/style.css'
      void import('../../plans/Task.vue')
      export { store } from '../../objects/index'
      type Row = import('../../data-tables/types').Row
    </script>` };
  expect(audit(files)).toEqual([
    expect.stringContaining('Panel.vue: disallowed L2 import into plans'),
    expect.stringContaining('Panel.vue: disallowed L2 import into objects'),
    expect.stringContaining('Panel.vue: disallowed L2 import into data-tables'),
  ]);
  expect(audit(files, { [source]: ['objects', 'plans', 'data-tables'] })).toEqual([]);
});

it('rejects a newly coupled file even if an edge was removed elsewhere', () => {
  const errors = audit({ 'ssh/new.ts': "void import('../plans')" }, { 'mail/old.ts': ['plans'] });
  expect(errors).toEqual([
    expect.stringContaining('ssh/new.ts: disallowed L2 import into plans'),
    expect.stringContaining('stale entry (mail/old.ts -> plans)'),
  ]);
});

it('rejects obsolete targets even if the source still has other edges', () => {
  expect(audit({ 'mail/x.ts': "import '../objects/a'" }, { 'mail/x.ts': ['objects', 'plans'] }))
    .toEqual([expect.stringContaining('stale entry (mail/x.ts -> plans)')]);
  expect(audit({}, { 'mail/x.ts': [], 'ssh/x.ts': ['plans', 'plans'] })).toHaveLength(2);
});

it('allows local imports, public protocol and host contracts, tests and distro wiring', () => {
  expect(audit({
    'mail/x.ts': `
      import './views/../inbox'
      import type { Model } from '@tano.page/protocol/objects'
      import '@tano.page/workbench'
      import '@tano.page/workspace'
      // import '../objects/private'
    `,
    'mail/x.test.ts': "import '../plans'",
    'kernel-host/factory/modules.ts': "import '../../plans'",
  })).toEqual([]);
});
