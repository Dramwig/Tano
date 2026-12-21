// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { createServer } from 'vite';

async function withWindows(context, run, reviewInstallations = false) {
  const server = await createServer({
    configFile: false, appType: 'custom',
    optimizeDeps: { entries: ['packages/workbench/src/composition/index.ts', 'packages/workbench/src/seed/repository.ts'] },
    cacheDir: 'node_modules/.vite/profiles-test',
    server: { host: '127.0.0.1', port: 0, watch: null },
    plugins: [{
      name: 'profile-storage-fixture',
      resolveId(id) { if (id === '/fixture-kernel.js') return id; },
      load(id) { if (id === '/fixture-kernel.js') return "export { packageBytes, parseSandboxPackage } from '@tano.page/kernel';"; },
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url !== '/fixture') return next();
          res.setHeader('Content-Type', 'text/html');
          res.end('<!doctype html><title>Profile test</title>');
        });
      },
    }],
  });
  try {
    await server.listen();
    const pages = await Promise.all([context.newPage(), context.newPage()]);
    for (const [i, page] of pages.entries()) {
      await page.goto(server.resolvedUrls.local[0] + 'fixture');
      await page.evaluate(async ({ index, reviewInstallations }) => {
        const api = await import('/packages/workbench/src/composition/index.ts');
        const product = {
          manifestVersion: 1, id: 'pair', name: 'pair', version: '1', shell: ['host'],
          modules: [{ id: 'one', enabledByDefault: false }],
        };
        const store = api.createProfileStore('pair', api.createBrowserProfileBackend('pair'));
        window.activations = 0;
        const host = {
          inspect: () => ({ product, context: { platform: 'web' }, manifestDigest: 'a'.repeat(64) }),
          prepare: async () => true, activate: async () => { window.activations++; }, restore: async () => {},
        };
        if (reviewInstallations) {
          const { readSeedInstallations } = await import('/packages/workbench/src/seed/repository.ts');
          host.readInstallations = async () => ({
            revision: localStorage.getItem('tano.seed.v1.modules') ?? 'empty',
            records: await readSeedInstallations(localStorage),
          });
        }
        window.changes = 0;
        window.unsubscribe = store.subscribe(() => window.changes++);
        window.current = async () => (await store.read())?.current.id ?? null;
        const preview = () => store.preview({
          op: 'create', id: 'profile-' + index, name: 'name',
          selection: { version: 1, distroId: 'pair', suites: [], modules: { one: Boolean(index) } },
        }, host);
        const ticket = await preview();
        window.initialCount = ticket.composition.installations.length;
        window.publish = () => store.commit(ticket, host);
        window.retry = async () => {
          const fresh = await preview();
          return [fresh.composition.installations.map(item => item.id), await store.commit(fresh, host)];
        };
        window.inspectProfiles = async () => ({
          active: (await store.read()).current.id,
          other: (await store.read((await store.conflicts())[0])).current.id,
        });
      }, { index: i, reviewInstallations });
    }
    await run(pages);
  } finally {
    await server.close();
  }
}

test('two browser windows publish one profile and preserve the other draft', async ({ context }) => {
  await withWindows(context, async pages => {
    const outcomes = await Promise.all(pages.map(page => page.evaluate(() => window.publish())));
    expect([...outcomes].sort()).toEqual(['committed', 'conflict']);
    const loser = outcomes.indexOf('conflict');
    await pages[loser].waitForFunction(() => window.changes === 1);
    for (const page of pages) {
      expect(await page.evaluate(() => window.inspectProfiles())).toEqual({
        active: 'profile-' + outcomes.indexOf('committed'), other: 'profile-' + loser,
      });
    }
  });
});

for (const scenario of ['window closure', 'publication', 'first install invalidates a zero-item preview']) {
  const interrupt = scenario === 'window closure';
  const review = scenario.startsWith('first install');
  test('profile switch waits for seed ' + scenario + ' even without invalidation events', async ({ context }) => {
    await withWindows(context, async ([seed, profile]) => {
      await seed.evaluate(async () => {
        window.unsubscribe();
        const { exclusiveSeed, openSeedRepository } = await import('/packages/workbench/src/seed/repository.ts');
        const { packageBytes, parseSandboxPackage } = await import('/fixture-kernel.js');
        const { sha256HexBytes } = await import('/packages/workbench/src/kernel-host/factory/sandbox-loader.ts');
        const id = 'test.pair';
        const pkg = parseSandboxPackage({ manifest: { id, version: '1', origin: 'user', domain: 'sandboxed', abi: 1 }, worker: '' });
        const bytes = packageBytes(pkg);
        const hash = await sha256HexBytes(bytes);
        const pause = new Promise(resolve => { window.resume = resolve; });
        window.install = exclusiveSeed(async () => {
          const before = await window.current();
          const repo = await openSeedRepository(localStorage, () => {});
          const key = 'tano.seed.v1.lineage.test';
          localStorage.setItem(key, JSON.stringify({ id, decision: 'approved', digest: hash, time: 123 }));
          repo.prepare(id, hash, key);
          window.observing = true;
          await pause;
          repo.moduleStore.save(id, [{ pkg, approvedAt: 123, bytes: bytes.length, hash }], 'history');
          return [before, await window.current()];
        });
      });
      await seed.waitForFunction(() => window.observing);
      expect(await profile.evaluate(() => window.initialCount)).toBe(0);
      await profile.evaluate(() => { window.unsubscribe(); window.switching = window.publish(); });
      await profile.waitForFunction(async () => {
        const { held, pending } = await navigator.locks.query();
        return pending.some(wait => held.some(active => active.name === wait.name)) || await window.current();
      });
      expect(await profile.evaluate(() => window.current())).toBeNull();
      if (interrupt) await seed.close();
      else expect(await seed.evaluate(() => { window.resume(); return window.install; })).toEqual([null, null]);
      if (review) {
        expect(await profile.evaluate(() => window.switching)).toBe('stale');
        expect(await profile.evaluate(async () => [window.changes, window.activations, await window.current()])).toEqual([0, 0, null]);
        expect(await profile.evaluate(() => window.retry())).toEqual([['test.pair'], 'committed']);
      } else {
        expect(await profile.evaluate(() => window.switching)).toBe('committed');
      }
      if (!interrupt) expect(await seed.evaluate(async () => [window.changes, await window.current()])).toEqual([0, 'profile-1']);
      const heads = await profile.evaluate(async () => {
        const { readSeedInstallations } = await import('/packages/workbench/src/seed/repository.ts');
        return (await readSeedInstallations(localStorage)).map(item => [item.id, item.history.length, item.enabled]);
      });
      expect(heads).toEqual(interrupt ? [] : [['test.pair', 1, true]]);
    }, review);
  });
}
