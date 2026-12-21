// SPDX-License-Identifier: Apache-2.0
// Only temporary Chromium profiles. No user workspace, model or network access.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { preview } from 'vite';

const [source, target] = process.argv.slice(2);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const builds = await Promise.all([source,target].map(async dir => hash(await readFile(resolve(dir,'index.html')))));
const dev = builds[0] === '513b53b620c54570a9e612fdb71a12ba63bc889e55da24a0970319690c470e2a';
assert.ok(dev || [
  'f6b385640d9fadb0a5fb921da9c4add544de06bed75445a2a82ac0221aad2163',
  '6ed145e6dec1a6b156ef77ba261795a64fbb83fda53ae021b2192bf2aeeb7fb1',
].includes(builds[0]));
console.log(JSON.stringify({builds}));
const servers = [];
const browser = await chromium.launch();
const open = async storageState => {
  const context = await browser.newContext({ storageState, locale: 'zh-CN', serviceWorkers: 'block' });
  await context.route('**/*', r => servers.some(s => r.request().url().startsWith(s.resolvedUrls.local[0]))
    ? r.continue() : r.abort());
  return context.newPage();
};
const current = 'tano.profiles.v1:tano.document-workbench:current';
const key = locale => 'tano.demo.markdown.' + locale + '.v1';
const read = (page, name) => page.evaluate(k => localStorage.getItem(k), name);
const editor = page => page.locator('.ProseMirror:visible').first();
const identity = page => page.evaluate(() => {
  const root = document.querySelector('#app[data-v-app], #app > [data-v-app]');
  const store = root.__vue_app__.config.globalProperties.$pinia._s.get('workspace');
  return { workspace: store.workspace?.id, file: store.activeId };
});
try {
  for (const dir of [source,target]) servers.push(await preview({
    root: resolve('apps/client'), build: { outDir: resolve(dir) },
    preview: { host:'127.0.0.1', port:43932+servers.length, strictPort:true },
  }));
  for (const locale of ['en-us','zh-cn']) {
    const old = await open();
    const other = key(locale === 'en-us' ? 'zh-cn' : 'en-us');
    await old.goto(new URL('/'+locale+'/demo/', servers[0].resolvedUrls.local[0]).href);
    await editor(old).waitFor();
    const expected = await identity(old);
    assert.equal(expected.workspace, 'demo-'+locale);
    assert.ok(expected.file);
    const marker = 'upgrade-' + randomUUID();
    await editor(old).click();
    await old.keyboard.press('Control+End');
    await old.keyboard.press('Enter');
    await old.keyboard.insertText(marker);
    await old.keyboard.press('Control+s');
    await old.waitForFunction(([k,m]) => localStorage.getItem(k)?.includes(m), [key(locale),marker]);
    await old.reload();
    await expect(editor(old)).toContainText(marker);
    const original = await editor(old).innerText();
    const state = await old.context().storageState();
    assert.equal(state.origins.length, 1);
    const untouched = await read(old,other);
    await old.context().close();
    const origin = new URL(servers[1].resolvedUrls.local[0]).origin;
    state.origins[0].origin = origin;
    const url = origin + '/p/' + expected.workspace + '/' + expected.file;
    if (process.argv.includes('--legacy-edit')) {
      const prefs = 'tano.distro.trusted-modules.v1';
      for (const reviewed of [false, true]) {
        const base = structuredClone(state);
        const saved = base.origins[0].localStorage.filter(entry => entry.name !== prefs);
        if (!reviewed) saved.push({name:prefs, value:JSON.stringify({'tano.execution':false})});
        base.origins[0].localStorage = saved;
        const migrating = await open(base);
        // Exercise a late edit after the last asynchronous integrity computation.
        // Do not change the hash, profile or the application's publication function.
        await migrating.addInitScript(({current,prefs}) => {
          if (sessionStorage.getItem('late-edit')) return;
          const digest = crypto.subtle.digest.bind(crypto.subtle);
          let checks = 0;
          crypto.subtle.digest = async (algorithm,data) => {
            const hash = await digest(algorithm,data);
            if (!localStorage.getItem(current) &&
                new TextDecoder().decode(data).includes('"currentId":"upgrade"') &&
                Object.keys(localStorage).some(k => k.startsWith(current.replace(/current$/, 'revision:'))) &&
                ++checks === 2) {
              localStorage.setItem(prefs, JSON.stringify({'tano.execution':false,'tano.plans':false}));
              sessionStorage.setItem('late-edit','yes');
            }
            return hash;
          };
        }, {current,prefs});
        await migrating.goto(url);
        if (reviewed) await migrating.locator('[data-execution-choice="false"]').click();
        await migrating.waitForFunction(() => sessionStorage.getItem('late-edit') === 'yes');
        const warning = migrating.locator(reviewed ? '[data-upgrade-review] [role=alert]' : '#tano-startup-retry');
        await expect(warning.or(editor(migrating))).toBeVisible({timeout:10000});
        assert.equal(await read(migrating,current),null,'stale legacy selection published');
        assert.equal(await editor(migrating).count(),0);
        await expect(warning).toBeVisible();
        const reload = reviewed ? migrating.locator('[data-upgrade-review] button:enabled') : warning;
        await Promise.all([migrating.waitForEvent('load'),reload.click()]);
        await editor(migrating).waitFor({timeout:16000});
        const head = await read(migrating,current);
        const restored = JSON.parse(await read(migrating,current.replace(/current$/, 'revision:')+head));
        assert.equal(restored.profiles[0].upgradeSnapshot['tano.plans'],false);
        assert.equal(restored.profiles[0].upgradeSnapshot['tano.execution'],false);
        assert.deepEqual(await identity(migrating),expected);
        assert.equal(hash(await editor(migrating).innerText()),hash(original));
        console.log(JSON.stringify({locale,reviewed,lateEdit:'preserved',head}));
        await migrating.context().close();
      }
    }
    if (process.argv.includes('--interrupt')) {
      for (const boundary of ['staged', 'published']) {
        const first = await open(state);
        const context = first.context();
        await first.goto(url);
        const choice = '[data-execution-choice="' + dev + '"]';
        await first.locator(choice).waitFor();
        const cdp = await context.newCDPSession(first);
        await cdp.send('Debugger.enable');
        // Only this throwaway renderer is instrumented. Pause just after a real storage write.
        await first.evaluate(({ current, boundary }) => {
          const save = Storage.prototype.setItem;
          Storage.prototype.setItem = function (k, v) {
            save.call(this, k, v);
            if (this === localStorage && (boundary === 'staged'
              ? k.startsWith(current.replace(/current$/, 'revision:')) : k === current)) {
              debugger;
            }
          };
        }, { current,boundary });
        const paused = new Promise(resolve => cdp.once('Debugger.paused', resolve));
        const click = first.locator(choice).click({ timeout: 10000 }).catch(() => {});
        let timer;
        try {
          await Promise.race([paused,new Promise((_,reject) => {
            timer = setTimeout(() => reject(new Error('Did not reach storage boundary')), 8000);
          })]);
        } finally { clearTimeout(timer); }
        const crashed = first.waitForEvent('crash',{timeout:10000});
        void cdp.send('Page.crash').catch(() => {});
        await crashed;
        await click;
        const next = await context.newPage();
        await next.goto(url);
        if (boundary === 'staged') {
          await next.locator(choice).waitFor();
          assert.equal(await read(next,current),null);
          const staged = await next.evaluate(k => Object.keys(localStorage).filter(
            name => name.startsWith(k.replace(/current$/, 'revision:'))),current);
          assert.equal(staged.length,1);
          assert.equal(hash(await read(next,staged[0])),staged[0].split(':').at(-1));
          await next.locator(choice).click();
        }
        await editor(next).waitFor({timeout:16000});
        const head = await read(next,current);
        const document = await read(next,current.replace(/current$/, 'revision:')+head);
        assert.equal(hash(document),head);
        assert.equal(JSON.parse(document).revision,1);
        assert.equal(JSON.parse(document).profiles[0].upgradeSnapshot['tano.execution'],dev);
        assert.deepEqual(await identity(next),expected);
        assert.equal(hash(await editor(next).innerText()),hash(original));
        assert.equal(await read(next,other),untouched);
        console.log(JSON.stringify({locale,boundary,rendererCrash:true,head,expected}));
        await context.close();
      }
    }
    const page = await open(state);
    await page.goto(url);
    const review = page.locator('[data-upgrade-review="execution"]');
    await review.waitFor({timeout:16000});
    assert.equal(await read(page,current),null);
    await page.reload();
    await review.waitFor();
    assert.equal(await read(page,current),null);
    const competing = process.argv.includes('--race') ? await page.context().newPage() : undefined;
    if (competing) {
      await competing.goto(url);
      await competing.locator('[data-upgrade-review="execution"]').waitFor();
    }
    await review.locator('[data-execution-choice="'+dev+'"]').click();
    if (competing) {
      await editor(page).waitFor();
      const winner = await read(page,current);
      assert.ok(winner);
      const published = JSON.parse(await read(page,current.replace(/current$/, 'revision:')+winner));
      assert.equal(published.profiles[0].upgradeSnapshot['tano.execution'],dev);
      await competing.locator('[data-execution-choice="'+!dev+'"]').click();
      await expect(competing.locator('[data-upgrade-review] [role=alert]')).toBeVisible();
      assert.equal(await read(competing,current),winner);
      assert.equal(await editor(competing).count(),0);
      await competing.close();
      console.log(JSON.stringify({locale, conflict:'reported',head:winner}));
    }
    for (const phase of ['migrated','restarted']) {
      await editor(page).waitFor({timeout:16000});
      const actual = await identity(page);
      console.log(JSON.stringify({locale,phase,expected,actual}));
      assert.deepEqual(actual,expected);
      await expect(editor(page)).toContainText(marker);
      assert.equal(hash(await editor(page).innerText()),hash(original));
      assert.equal(await read(page,other),untouched);
      assert.ok((await read(page,key(locale))).includes(marker));
      assert.ok(await read(page,current));
      if (phase === 'migrated') await page.reload();
    }
    await page.context().close();
  }
} finally {
  await browser.close();
  await Promise.all(servers.map(server=>server.close()));
}
