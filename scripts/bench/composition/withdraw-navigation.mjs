// SPDX-License-Identifier: Apache-2.0
// Isolated browser demo. No user data, remote requests or native IPC.
import { expandedProbe } from './expanded-probe.mjs';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

process.env.VITE_TANO_CHANNEL = 'dev';
const voice = process.argv.includes('--voice') ? await import('./voice/withdraw.mjs') : null;
const server = await createServer({
  root: 'apps/client',
  server: { host: '127.0.0.1', port: 43964, strictPort: true, hmr: false, watch: null },
  plugins: [
    {
      name: 'inspect-live-shell',
      enforce: 'pre',
      transform(code, id) {
        if (voice && id.endsWith('/assistant/components/AssistantPanel.vue')) return voice.instrument(code);
        if (process.argv.includes('--matrix') && id.endsWith('/packages/workbench/src/shell/contributions/registry.ts')) {
          const line = 'registries.set(pinia, registry);';
          assert.ok(code.includes(line));
          return code.replace(line, line + 'window.__activeMembers = registry.snapshotMembers;')
            .replace('entries, activePoints, get, service,', `
              snapshotMembers: () => Object.fromEntries(groups.value.map(group => [group.id,
                Object.fromEntries(Object.entries(group.contributions).map(([point, items]) =>
                  [point, items.map(contributionItemId).sort()]))])),
              entries, activePoints, get, service,`);
        }
        if (!id.endsWith('/packages/workbench/src/runtime.ts')) return;
        const line = 'uiTreeHosts.set(pinia, host);';
        assert.ok(code.includes(line));
        return code.replace(
          line,
          line +
            `
        ${expandedProbe}
        window.__planStore = () => pinia._s.get('plans');
        window.__assistantStore = () => pinia._s.get('assistant');
        window.__readShell = async (all = false) => {
          const result = await uiTreeHosts.get(pinia)!.inspect({format:'json',depth:8});
          const ids = [];
          function visit(node) {
            if (!node) return;
            if (all) ids.push([node.id, ...(node.actions ?? []).map(item => item.name).sort()]);
            else if (node.id.startsWith('sidebar:')) ids.push(node.id);
            for (const child of node.children ?? []) visit(child);
          }
          visit(result.root);
          return {revision:result.revision,ids,
            calendar:!!result.root?.actions?.some(action=>action.name==='open_calendar')};
        };`,
        );
      },
    },
  ],
});
await server.listen();
const profile = process.argv.includes('--restart') ? await mkdtemp(join(tmpdir(),'tano-sessions-')) : '';
const options = { locale: 'zh-CN', serviceWorkers: 'block' };
const launch = () => profile ? chromium.launchPersistentContext(profile, options) : chromium.launch(voice?.launchOptions);
let browser = await launch();
try {
  const origin = server.resolvedUrls.local[0];
  let page = profile ? browser.pages()[0] : await browser.newPage(options);
  const outside = [],
    errors = [];
  async function observe() {
    page.on('pageerror', (err) => errors.push((err.stack ?? err.message).slice(0, 1100)));
    await page.route('**/*', (r) => {
      if (r.request().url().startsWith(origin)) return r.continue();
      outside.push(r.request().resourceType());
      return r.abort();
    });
  }
  await observe();
  async function restart() {
    await browser.close();
    browser=await launch();
    page=browser.pages()[0];
    await observe();
    // No init scripts on restart. The browser must load its own disk state.
    await page.goto(origin);
    return page;
  }
  const retire = process.argv.includes('--retire-plans');
  const decline = process.argv.includes('--decline');
  const prompts = [];
  await page.addInitScript((decline) => {
    if (window !== window.top || localStorage.getItem('tano.kernel.modules.v1')) return;
    localStorage.setItem(
      'tano.distro.trusted-modules.v1',
      JSON.stringify({ 'tano.execution': false, 'tano.plans': true, 'tano.assistant': true }),
    );
    localStorage.setItem(
      'tano.kernel.modules.v1',
      JSON.stringify({
        $factoryDefaults: [],
        $disabledSeeds: decline
          ? ['tano.editor.chinese-input']
          : ['tano.editor.chinese-input', 'tano.folder-home'],
      }),
    );
  }, decline);
  if (process.argv.includes('--intervals')) await page.addInitScript(observeTicks => {
    if (window !== window.top) return;
    // Chromium owns the actual time and scheduling, including cancellations.
    const counts = new Map();
    const active = new Map();
    const schedule = window.setInterval;
    window.setInterval = function (...args) {
      const source = new Error().stack?.split('\n')[2]?.match(/distro-docs\/src\/([^?(): ]+\.ts)/)?.[1];
      if (observeTicks && source && typeof args[0] === 'function') {
        const run=args[0];
        args[0]=function (...params) {
          counts.set(handle,counts.get(handle)+1);
          return Reflect.apply(run,this,params);
        };
      }
      const handle = Reflect.apply(schedule, window, args);
      if (source) {
        active.set(handle, { handle, source, delay: args[1] });
        if (observeTicks) counts.set(handle,0);
      }
      return handle;
    };
    for (const name of ['clearInterval', 'clearTimeout']) {
      const cancel = window[name];
      window[name] = function (...args) {
        const result = Reflect.apply(cancel, window, args);
        active.delete(args[0]);
        return result;
      };
    }
    window.__activeIntervals = () => Array.from(active.values());
    if (observeTicks) window.__intervalTicks = () => Object.fromEntries(counts);
  }, process.argv.includes('--ticks'));
  if (voice) await voice.prepare(page);
  await page.goto(origin);
  // Decline all optional sandbox prompts in this throwaway browser profile.
  await page.addLocatorHandler(
    page.locator('[data-kernel-chrome="approval"] dialog[open]'),
    async (locator) => {
      prompts.push((await locator.innerText()).includes('tano.folder-home') ? 'folder' : 'other');
      await locator.press('Escape', { timeout: 3000 });
    },
    { noWaitAfter: true },
  );
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click({ timeout: 25000 });
  const read = () => page.evaluate(() => window.__readShell());
  try {
    await page.locator('.ProseMirror:visible').first().waitFor({ timeout: 60000 });
    if (voice) {
      await voice.exercise(page,click);
    } else if (process.argv.includes('--matrix')) {
      const { inspectModules } = await import('./withdraw-members.mjs');
      await inspectModules(page, click, profile ? restart : undefined);
    } else {
      const before = await read();
      console.log(JSON.stringify({ before }));
      assert.ok(before.calendar);
      const head = () =>
        page.evaluate(() => localStorage.getItem('tano.profiles.v1:tano.document-workbench:current'));
      const original = await head();
      assert.match(original, /^[a-f0-9]{64}$/);
      if (retire) {
        assert.ok(!decline);
        await page.evaluate(async () => {
          const plans = window.__planStore();
          const key = 'tano.personal-plans.v1';
          const draft = { type: 'event', archived: false, description: '', properties: { checkable: true } };
          const persisted = await plans.createPersonal({ ...draft, name: '保留' });
          const saved = localStorage.getItem(key);
          let unlock;
          const gate = new Promise(resolve => { unlock = resolve; });
          let held;
          const acquired = new Promise(resolve => { held = resolve; });
          const lock = navigator.locks.request(key, () => { held(); return gate; });
          await acquired;
          const writes = ['等待锁', '等待队列'].map(name => plans.createPersonal({ ...draft, name }));
          const results = Promise.allSettled(writes);
          window.__probe = { plans, key, saved, persisted, unlock, lock, results };
        });
        await page.waitForFunction(async () => {
          const locks = await navigator.locks.query();
          return locks.pending.some(lock => lock.name === window.__probe.key);
        }, null, { timeout: 5000 });
      }
      let previous = before;
      const cases = [
        ['日历与计划', 'sidebar:nav:events'],
        ['同页助手', 'sidebar:nav:assistant'],
        ['关系图谱', 'sidebar:btn:graph'],
      ];
      for (const [name, point, choice] of cases.flatMap((pair) =>
        ['off', 'on'].map((mode) => [...pair, mode]),
      )) {
        await click('组合');
        await click('单个模块');
        await page
          .locator('label.module')
          .filter({ hasText: name + ' ·' })
          .locator('select')
          .selectOption(choice, { timeout: 7000 });
        await click('预览并应用');
        const offset = prompts.length;
        await click('确认应用');
        if (decline) {
          await page
            .getByText(/tano.folder-home 未授权或无法启动/)
            .first()
            .waitFor({ timeout: 15000 });
          const body = await page.locator('body').innerText();
          assert.ok(!body.includes('恢复未完成'));
          assert.deepEqual(prompts.slice(offset), ['folder']);
          assert.equal(await head(), original);
          const state = await read();
          assert.deepEqual(state.ids, before.ids);
          assert.ok(state.calendar && state.ids.includes('sidebar:nav:events'));
          console.log(JSON.stringify({ declined: prompts.slice(offset), unchanged: true, state }));
          break;
        }
        await page.locator('.composition-backdrop').waitFor({ state: 'detached', timeout: 10000 });
        const state = await read();
        console.log(JSON.stringify({ name, choice, state }));
        assert.equal(state.calendar, name !== '日历与计划' || choice === 'on');
        assert.ok(state.revision > previous.revision);
        assert.deepEqual(state.ids, choice === 'off' ? before.ids.filter((id) => id !== point) : before.ids);
        if (retire && name === '日历与计划' && choice === 'off') {
          const cancelled = await page.evaluate(async () => {
            const { results, unlock, lock, key, saved } = window.__probe;
            // Pending acquisitions must settle even before the independent holder releases.
            const outcome = await Promise.race([
              results.then(items => items.map(item => item.status)),
              new Promise(resolve => setTimeout(() => resolve('timeout'), 3000)),
            ]);
            const pending = (await navigator.locks.query()).pending.filter(item => item.name === key).length;
            unlock();
            await lock;
            await results;
            return { outcome, pending, unchanged: saved === localStorage.getItem(key), removed: !window.__planStore() };
          });
          console.log(JSON.stringify({ cancelled }));
          assert.deepEqual(cancelled, { outcome: ['rejected', 'rejected'], pending: 0, unchanged: true, removed: true });
        }
        if (retire && name === '日历与计划' && choice === 'on') {
          const resumed = await page.evaluate(async () => {
            const { plans, key, saved, persisted } = window.__probe;
            const current = window.__planStore();
            await current.refreshPersonal();
            const [stale] = await Promise.allSettled([plans.createPersonal(persisted.object)]);
            return { fresh: current !== plans, stale: stale.status, unchanged: saved === localStorage.getItem(key),
              restored: current.personal.length === 1 && current.personal[0].object.id === persisted.object.id };
          });
          console.log(JSON.stringify({ resumed }));
          assert.deepEqual(resumed, { fresh: true, stale: 'rejected', unchanged: true, restored: true });
        }
        previous = state;
        assert.equal(state.ids.includes(point), choice === 'on');
      }
    }
    assert.deepEqual(outside, []);
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(-540));
    throw error;
  }
} finally {
  await browser.close();
  await server.close();
}
